"""Set up a disposable Work handoff and record calls to the production MCP transport."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import sys

from kosmox import service, transport


def long_path(path):
    value = str(path.resolve())
    if os.name != "nt" or value.startswith("\\\\?\\"):
        return value
    if value.startswith("\\\\"):
        return "\\\\?\\UNC\\" + value[2:]
    return "\\\\?\\" + value


def audit_mcp(audit, args):
    original = transport.mcp_reply

    def observe(folder, work, req, *arguments, **options):
        response = original(folder, work, req, *arguments, **options)
        if req.get("method") == "tools/call":
            result = response["result"]
            audit_record = {"name": req["params"]["name"], "error": result.get("isError", False),
                            "result": json.loads(result["content"][0]["text"])}
            with audit.open("a", encoding="utf8") as out:
                print(json.dumps(audit_record), file=out)
        return response

    transport.mcp_reply = observe
    return transport.serve(["mcp", *args, "--only-tool", "kosmox_route_recall"])


def prepare(case, arguments):
    seed = json.loads((case / "seed.json").read_bytes())
    prior = json.loads((case / "codex-review.json").read_bytes())
    original = Path(seed["project_path"])
    project, mode, *options = arguments
    project = Path(project)
    if mode == "copy":
        shutil.copytree(long_path(original), long_path(project), ignore=shutil.ignore_patterns(".git"))
        return seed["work_id"]

    def call(op, fields=None, actor="local-user", folder=project):
        return service.dispatch(folder, op, {"work_id": seed["work_id"], **(fields or {})},
                                actor=actor, workspace_root=folder)

    connection, native = options
    state = call("routing.get")
    result = next(row for row in state["results"] if row["result_id"] == prior["result"]["result_id"])
    cid = result["conversation_id"]
    conversation = next(row for row in state["conversations"] if row["conversation_id"] == cid)
    assert native not in {row["native_id"] for row in state["bindings"]}
    session = call("session.bind", {"runtime": "codex", "native_id": native, "connection_id": connection})
    binding = call("routing.bind", {"runtime": "codex", "adapter_id": "codex-acp", "account_id": "default",
        "native_id": native, "source_session_id": session["session_id"], "conversation_id": cid,
        "request_id": "fresh-bind"}, "service:routing")
    assignment = next(row for row in state["assignments"] if row["assignment_id"] == result["assignment_id"])
    attempt = next(row for row in state["attempts"] if row["attempt_id"] == result["attempt_id"])
    identifiers = {"kind", "material_id", "step_id", "revision", "check_id", "locator", "role"}
    continuation = {"source_message_id": assignment["message_id"], "work_revision": attempt["work_revision"],
        "plan_id": seed["plan_id"], "plan_revision": seed["plan_revision"], "result_ids": [result["result_id"]],
        "evidence": [{k: v for k, v in ref.items() if k in identifiers} for ref in attempt["evidence"]],
        "blocker": os.environ["KOSMOX_RECALL_BLOCKER"], "next_action": os.environ["KOSMOX_RECALL_NEXT_ACTION"]}
    changed = call("routing.handoff", {"conversation_id": cid, "recipient_binding_id": binding["binding_id"],
        "expected_routing_revision": conversation["routing_revision"], "continuation": continuation, "request_id": "fresh-handoff"})
    unchanged = next(row for row in call("routing.get", folder=original)["conversations"] if row["conversation_id"] == cid)
    assert unchanged["active_recipient_binding_id"] == conversation["active_recipient_binding_id"]
    return {"recipient": binding["binding_id"], "source_binding": conversation["active_recipient_binding_id"],
        "original_routing_revision": unchanged["routing_revision"], "copy_routing_revision": changed["routing_revision"],
        "conversation_id": cid, "plan_revision": seed["plan_revision"], "result_id": result["result_id"],
        "attempt_id": result["attempt_id"], "original_active_binding_preserved": True,
        "core_transport_sha256": hashlib.sha256(Path(transport.__file__).read_bytes()).hexdigest()}


if __name__ == "__main__":
    if sys.argv[1] == "mcp":
        raise SystemExit(audit_mcp(Path(sys.argv[2]), sys.argv[3:]))
    print(json.dumps(prepare(Path(sys.argv[2]), sys.argv[3:]), ensure_ascii=True))
