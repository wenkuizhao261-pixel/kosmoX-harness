"""Run the packaged osd local capability and offline exchange workflow in a synthetic project."""

from importlib.metadata import version
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
from uuid import uuid4

from kosmox import core, service


def run(exe, resources, archive=None):
    with TemporaryDirectory(prefix="kosmox-exchange-") as temp:
        base = Path(temp)
        workspace = base / "projects"
        root = workspace / "projects" / "Research"
        state = base / "state"
        (state / "runtime").mkdir(parents=True)
        (state / "runtime" / "base-workspace.txt").write_text(
            str(workspace), encoding="utf-8"
        )
        root.mkdir(parents=True)
        core.init_project(root)
        manifest = core.open_project(root)[1]
        host = str(uuid4())
        marker = root / ".openscience"
        marker.mkdir()
        (marker / "project.json").write_text(
            json.dumps({"id": host, "name": "Research", "createdAt": 1, "version": 1}),
            encoding="utf-8",
        )
        (marker / "kosmox.json").write_text(
            json.dumps(
                {
                    "schema": "kosmox.ai4s-bridge/1",
                    "ai4s_project_id": host,
                    "project_id": manifest["project_id"],
                    "copy_id": manifest["copy_id"],
                }
            ),
            encoding="utf-8",
        )
        a = core.create_work(root, "Reproduce")["work_id"]
        b = core.create_work(root, "Independent application")["work_id"]
        env = {**os.environ, "KOSMOX_PYTHON": sys.executable, "PYTHONUTF8": "1"}
        calls = 0

        def api(w, cmd, args=None, error=None):
            nonlocal calls
            calls += 1
            child = subprocess.run(
                [
                    exe,
                    "work-exchange",
                    cmd,
                    "--project",
                    host,
                    "--work",
                    w,
                    "--state-dir",
                    str(state),
                    "--resources",
                    resources,
                ],
                env=env,
                input=json.dumps(args or {}),
                capture_output=True,
                encoding="utf-8",
                timeout=35,
            )
            if error:
                assert (
                    child.returncode != 0 and error.lower() in child.stderr.lower()
                ), (cmd, child.stderr)
                return
            assert child.returncode == 0, (cmd, child.stderr, child.stdout)
            return json.loads(child.stdout)

        def sci(op, **args):
            return service.dispatch(
                root,
                op,
                {"work_id": a, **args},
                actor="harness:opencode",
                session_origin_ref=session,
            )

        registry = workspace / ".openscience"
        registry.mkdir(exist_ok=True)
        (registry / "compute.json").write_text(
            json.dumps(
                {"machines": [{"host": "demo-queue", "caps": {"slurm": "24.11"}}]}
            ),
            encoding="utf-8",
        )
        env_resources = api(a, "resources")
        assert any(
            item.get("provider") == "slurm" and item["reachable"] == "unknown"
            for item in env_resources["resources"]
        )
        assert any(item["kind"] == "skill" for item in env_resources["resources"])
        assert any(item["kind"] == "capability" for item in env_resources["resources"])
        code = b"def scale(x):\n    return x * 2\n"
        (root / "scale.py").write_bytes(code)
        session_result = service.dispatch(
            root,
            "session.bind",
            {"work_id": a, "runtime": "opencode", "native_id": "example-session"},
        )
        session = {k: session_result[k] for k in ["runtime", "native_id", "session_id"]}

        run_receipt = None
        input_ref = None
        if archive:
            input_ref = service.dispatch(
                root, "input.register", {"archive": str(archive)}
            )
            run_receipt = service.dispatch(
                root,
                "run.submit",
                {
                    "work_id": a,
                    "artifact_id": input_ref["artifact_id"],
                    "revision": input_ref["revision"],
                    "harmonic": 1,
                    "polarization": "TE",
                    "request_id": "publication-sample",
                },
            )
            assert run_receipt["status"] == "succeeded"

        def record(title, case):
            head = sci(
                "step.begin",
                title=title,
                agreement={"objective": title},
                request_id=str(uuid4()),
            )
            step = head["step_id"]
            check = sci(
                "step.check",
                step_id=step,
                agreement_revision=1,
                observed=case,
                verdict="passed",
                request_id=str(uuid4()),
                **({"run_id": run_receipt["run_id"]} if run_receipt else {}),
            )
            sci(
                "step.end",
                step_id=step,
                expected_revision=1,
                status="completed",
                outcome="Checked",
                request_id=str(uuid4()),
            )
            return step, check["check_id"]

        s1, c1 = record("Independent sample", "Input 3 -> 6")
        s2, c2 = record("Negative control", "Input 0 -> 0")
        cand = {
            "requestId": "c1",
            "capability": "scale",
            "path": "scale.py",
            "purpose": "Double a numeric input",
        }
        candidate = api(a, "candidate", cand)
        assert api(a, "candidate", cand) == candidate
        api(a, "candidate", {**cand, "purpose": "Other"}, error="different arguments")
        evidence = {
            "candidate": candidate["candidate"],
            "applicability": "Scalar finite numbers",
            "limitations": "No units",
            "checks": [
                {"case": "negative", "stepId": s2, "checkId": c2},
                {"case": "independent", "stepId": s1, "checkId": c1},
            ],
            "requestId": "q1",
        }
        api(
            a,
            "qualify",
            {**evidence, "checks": evidence["checks"][:1]},
            error="both independent",
        )
        qualified = api(a, "qualify", evidence)
        release = api(
            a,
            "release",
            {
                "requestId": "v1",
                "qualification": qualified["qualification"],
                "version": "1.0",
            },
        )
        origin = {"projectId": host, "workId": a}
        api(
            b,
            "read",
            {"kind": "release", "revision": release["release"]},
            error="unavailable",
        )
        adopted = api(
            b,
            "adopt",
            {"requestId": "a1", "from": origin, "release": release["release"]},
        )
        (root / "scale.py").write_bytes(code.replace(b"* 2", b"* 3"))
        assert (
            api(a, "candidate", {**cand, "requestId": "c2"})["candidate"]
            != candidate["candidate"]
        )
        restored = api(b, "implementation", {"release": adopted["release"]})
        assert base64.b64decode(restored["data"]) == code
        assert api(b, "resources")["adoptions"] == [
            {"capability": "scale", "release": adopted["release"]}
        ]
        batch = {"requestId": "batch-one", "steps": [s1, s2], "threshold": 2}
        assert api(a, "seal", {**batch, "steps": [s1]})["status"] == "pending"
        assert api(a, "seal", batch)["status"] == "incomplete"
        batch["exports"] = [
            {
                "runtime": "opencode",
                "nativeId": "example-session",
                "complete": True,
                "turns": [{"id": "turn-1", "text": "Synthetic agreement"}],
            },
            {
                "runtime": "codex",
                "nativeId": "unreferenced",
                "complete": True,
                "turns": [{"id": "r", "text": "READ-ONLY SESSION"}],
            },
        ]
        assert (
            api(
                a, "seal", {**batch, "exports": [{**batch["exports"][0], "turns": []}]}
            )["status"]
            == "incomplete"
        )
        if run_receipt:
            run_folder = (
                root
                / ".kosmox"
                / "works"
                / a
                / "runs"
                / run_receipt["run_id"]
                / "final"
            )
            pinned_input_dir = (
                root
                / ".kosmox"
                / "inputs"
                / input_ref["artifact_id"]
                / input_ref["revision"]
            )
            for path in [
                run_folder / "receipt.json",
                run_folder / "output.json",
                pinned_input_dir / "files" / "arrays.npz",
            ]:
                previous = path.read_bytes()
                try:
                    path.unlink()
                    partial = api(a, "seal", batch)
                    assert partial["status"] == "incomplete" and any(
                        g.get("run") == run_receipt["run_id"] for g in partial["gaps"]
                    )
                finally:
                    path.write_bytes(previous)
        packed = api(a, "seal", batch)
        assert packed["status"] == "sealed" and packed["sessions"] == 1
        delivery = {
            "requestId": "receive-one",
            "from": origin,
            "batch": packed["batch"],
        }
        received = api(b, "receive", delivery)
        assert api(b, "receive", delivery) == received
        manifest = api(b, "read", {"kind": "batch", "revision": received["batch"]})
        assert len(manifest["steps"]) == 2 and [
            s["nativeId"] for s in manifest["sessions"]
        ] == ["example-session"]
        if run_receipt:
            item = manifest["runs"][run_receipt["run_id"]]
            assert (
                item["receipt"]
                == hashlib.sha256(
                    (run_folder / "receipt.json").read_bytes()
                ).hexdigest()
            )
            assert (
                item["output"]["revision"]
                == hashlib.sha256((run_folder / "output.json").read_bytes()).hexdigest()
            )
            assert set(item["input"]["members"]) == set(core.MEMBERS)
        for address in manifest["objects"]:
            member = api(
                b, "batch-member", {"batch": packed["batch"], "member": address}
            )
            raw = base64.b64decode(member["data"])
            assert hashlib.sha256(raw).hexdigest() == address
        corrupt = manifest["sessions"][0]["export"]
        with sqlite3.connect(root / ".kosmox" / "works" / a / "exchange.sqlite3") as cx:
            cx.execute("UPDATE objects SET raw=? WHERE hash=?", (b"bad", corrupt))
        cx.close()
        api(
            b,
            "receive",
            {**delivery, "requestId": "verify-corruption"},
            error="altered",
        )
        assert (
            api(b, "read", {"kind": "receipt", "revision": received["receipt"]})[
                "batch"
            ]
            == packed["batch"]
        )
        return {
            "status": "passed",
            "calls": calls,
            "surface": f"Local osd executable, core {version('kosmox-local-core')} and two disposable registered Works",
            "checks": [
                "Bundled skills and a scientific provider discovered",
                "Two recorded scientific checks linked to the fixed candidate and adopter recovered original implementation after source edit",
                "Pending below threshold and incomplete on absent or empty native export; one shared session sealed and independent read-only session omitted",
                "Receiver retries returned the same receipt and every received object's full SHA-256 matched",
                "Damaged material from the source was rejected and original receiver snapshot remained usable",
            ]
            + (
                [
                    "Removing the actual linked Run receipt, fixed input member, or output prevented sealing. Restored evidence and every input/output member remained verifiable in the receiving Work."
                ]
                if run_receipt
                else []
            ),
        }


if __name__ == "__main__":
    args = argparse.ArgumentParser()
    args.add_argument("executable")
    args.add_argument("resources")
    args.add_argument("--report")
    args.add_argument(
        "--archive",
        help="Run the scientific-receipt checks against a local Floquet input archive",
    )
    options = args.parse_args()
    report = run(
        str(Path(options.executable).resolve()),
        str(Path(options.resources).resolve()),
        Path(options.archive).resolve() if options.archive else None,
    )
    result = json.dumps(report, indent=2)
    if options.report:
        Path(options.report).write_text(result + "\n", encoding="utf-8")
    print(result)
