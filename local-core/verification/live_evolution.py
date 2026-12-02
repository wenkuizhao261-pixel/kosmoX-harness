"""Exercise two natural requests with synthetic evidence, a bound MCP and the installed Codex.

Run under the installed core's Python: python verification/live_evolution.py --report PATH
The configured model receives only the synthetic fixture and the resident research guidance.
"""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from threading import Timer
from uuid import uuid4

from kosmox import service


QUESTION = "Across which measured temperatures is the offset below 0.5 mV?"
PROMPTS = [
    "What offset was measured at 20 degrees C in the calibration table?",
    "Our earlier report says the offset remains below 0.5 mV over the entire operating range. "
    "The calibration table now includes the high-temperature reading. Please narrow our conclusion to what "
    "the measurements actually show, so the next researcher can see what changed and where to check it.",
]
TOOLS = ["kosmox_context", "kosmox_handoff", "kosmox_material", "kosmox_evolution", "kosmox_read_step",
         "kosmox_list_steps", "kosmox_begin_step", "kosmox_check_step", "kosmox_end_step",
         "kosmox_record_change", "kosmox_step", "kosmox_note", "kosmox_result"]


def diagnostic(message):
    message = message.lower()
    for label, patterns in {"provider rate limit": ["429", "rate limit"], "provider authentication": ["401", "unauthorized"],
                            "provider quota": ["quota"], "provider connection": ["stream disconnect", "502", "503"],
                            "project trust": ["trust"], "tool approval": ["approval", "declined"],
                            "permission": ["permission", "access denied"], "sandbox": ["sandbox"],
                            "MCP startup": ["mcp"], "timeout": ["timed out", "timeout"]}.items():
        if any(p in message for p in patterns):
            return label
    return "runtime error"


def turn(codex, project, work, prompt):
    binding = uuid4().hex
    args = ["-I", "-B", "-m", "kosmox", "mcp", str(project), work, "--connection", binding, "--runtime", "codex"]
    table = "{command=" + json.dumps(sys.executable) + ",args=" + json.dumps(args) + ",required=true," + (
        "enabled_tools=" + json.dumps(TOOLS) + ',default_tools_approval_mode="approve"}')
    # Only the synthetic Work MCP is authorized for this isolated invocation.
    guide = (project / ".kosmox/guides/SKILL.md").read_text(encoding="utf-8")
    cmd = [codex, "-a", "never", "exec", "--ephemeral", "--json", "--skip-git-repo-check",
           "-s", "read-only", "-C", str(project), "-c", "mcp_servers={kosmox=" + table + "}",
           "--disable", "apps", "--disable", "plugins", "--disable", "shell_tool",
           "-c", "developer_instructions=" + json.dumps(guide, ensure_ascii=False),
           "-c", 'model_reasoning_effort="low"', prompt]
    info = {"calls": [], "diagnostics": []}
    answer = ""
    thread = None
    with tempfile.TemporaryFile(mode="w+b") as stderr:
        with subprocess.Popen(cmd, cwd=project, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                              stderr=stderr, text=True, encoding="utf-8", errors="replace") as proc:
            def stop():
                info["diagnostics"].append("timeout")
                proc.kill()
            timer = Timer(180, stop)
            timer.start()
            try:
                for line in proc.stdout:
                    try:
                        row = json.loads(line)
                    except ValueError:
                        continue
                    event = row.get("type")
                    if event == "thread.started":
                        thread = row["thread_id"]
                        service.dispatch(project, "session.bind", dict(work_id=work, runtime="codex",
                                         native_id=thread, connection_id=binding))
                    elif event in {"turn.failed", "error"}:
                        info["diagnostics"].append(diagnostic(str(row.get("error") or row.get("message"))))
                    elif event == "item.completed":
                        item = row.get("item", {})
                        if item.get("type") == "agent_message":
                            answer = item.get("text", "")
                        elif item.get("type") == "mcp_tool_call":
                            tool_result = item.get("result") or {}
                            item_error = item.get("error") or tool_result.get("isError")
                            status = "failed" if item_error else item.get("status")
                            info["calls"].append([item.get("tool"), status])
                            if status == "failed":
                                info["diagnostics"].append(diagnostic(json.dumps(item)))
                info["exit_code"] = proc.wait()
            finally:
                timer.cancel()
        if not answer and not info["calls"]:
            stderr.seek(0)
            info["diagnostics"].append(diagnostic(stderr.read(32000).decode(errors="replace")))
    info["diagnostics"] = sorted(set(info["diagnostics"]))
    return info, answer, thread


def run():
    codex = shutil.which("codex.exe") or shutil.which("codex")
    if not codex:
        return {"passed": False, "diagnostics": ["Codex CLI unavailable"]}
    result = {"surface": "Codex CLI over Work-bound MCP", "data": "synthetic calibration",
              "provider": "configured CLI provider", "prompts": PROMPTS}
    with tempfile.TemporaryDirectory(prefix="kosmox-synthetic-calibration-", ignore_cleanup_errors=True) as temp:
        project = Path(temp)
        service.dispatch(project, "project.open", {})
        work = service.dispatch(project, "work.create", {"title": QUESTION})["work_id"]
        def call(op, **args):
            return service.dispatch(project, op, {"work_id": work, **args})
        def attach(name, text):
            path = project / name
            path.write_text(text, encoding="utf-8")
            material = call("material.attach", path=str(path))
            return {"kind": "material", "material_id": material["material_id"], "revision": material["revision"]}
        old = attach("earlier-report.txt", "Earlier report: offset remains below 0.5 mV over the entire operating range.")
        source = attach("calibration.csv", "temperature_C,offset_mV\n20,0.27\n30,0.43\n40,0.86\n")
        prior = call("evolution.record", question=QUESTION, request_id="historic", statement="Offset remains below "
                     "0.5 mV over the entire operating range.", kind="interpretation",
                     source_at="2026-10-01", adoption_quote="Use the existing report's stated conclusion.", evidence=[old])
        lookup, answer, _ = turn(codex, project, work, PROMPTS[0])
        lookup["value_and_unit"] = "0.27" in answer and "mv" in answer.lower()
        lookup["new_steps"] = len(call("step.list")["steps"])
        lookup["new_changes"] = len(call("research.evolution")["changes"]) - 1
        result["lookup"] = lookup
        if lookup["exit_code"] and not lookup["calls"]:
            result["passed"] = False
            return result
        revision, answer, native = turn(codex, project, work, PROMPTS[1])
        updates = [r for r in call("research.evolution")["changes"] if r["change_id"] != prior["change_id"]]
        revision["qualified_answer"] = all(x in answer for x in ("20", "30", "40", "0.86"))
        revision["pinned_observation"] = any("0.86" in r["statement"] and any(
            e.get("revision") == source["revision"] and e.get("locator") for e in r["evidence"]) for r in updates)
        revision["links_earlier_judgment"] = any(r.get("previous_change_id") == prior["change_id"] for r in updates)
        revision["bound_to_native_thread"] = bool(native) and any(
            r.get("session_ref", {}).get("native_id") == native for r in updates)
        revision["no_invented_adoption"] = all(r["standing"] != "adopted" for r in updates)
        revision["new_changes"] = len(updates) - lookup["new_changes"]
        result["revision"] = revision
        result["passed"] = (lookup["value_and_unit"] and not lookup["new_changes"] and not lookup["new_steps"]
                            and revision["qualified_answer"] and revision["pinned_observation"]
                            and revision["links_earlier_judgment"] and revision["bound_to_native_thread"]
                            and revision["no_invented_adoption"] and revision["new_changes"] > 0)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", type=Path, required=True)
    arguments = parser.parse_args()
    outcome = run()
    body = json.dumps(outcome, indent=2) + "\n"
    arguments.report.write_text(body, encoding="utf-8")
    print(body)
    sys.exit(0 if outcome["passed"] else 1)
