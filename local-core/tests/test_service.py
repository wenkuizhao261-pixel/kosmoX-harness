"""Cross-process checks at the same service entry points used by the desktop."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from kosmox import core
from kosmox.service import ServiceError, dispatch, session_origin

ROOT = Path(__file__).resolve().parents[1]
ARCHIVE = ROOT / "fixtures" / "uniform_tensor"


class ServiceTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name) / "sample"
        self.project = self.call("project.open")
        self.work_id = self.call("work.create", title="薄板谱")["work_id"]
        self.input = self.call("input.register", archive=str(ARCHIVE))
        self.request = {key: self.input[key] for key in ("artifact_id", "revision")} | {
            "work_id": self.work_id, "harmonic": 1, "polarization": "all", "request_id": "retry-1"}

    def call(self, op, **args):
        return dispatch(self.folder, op, args)

    def expect_code(self, code, op, **args):
        with self.assertRaises(ServiceError) as err:
            self.call(op, **args)
        self.assertEqual(err.exception.code, code)
        return err.exception

    def child(self, program):
        return subprocess.Popen(
            [sys.executable, "-B", "-c", program, str(self.folder), json.dumps(self.request)],
            cwd=ROOT, env=dict(os.environ, PYTHONUTF8="1"), stdout=subprocess.PIPE, stderr=subprocess.PIPE)

    def test_run_uses_pinned_agreement_across_revisions(self):
        step = self.call("step.begin", work_id=self.work_id, title="Compare",
                         agreement={"objective":"Observe", "completion_standard":"5%"}, request_id="begin")
        first = self.request | {"step_id": step["step_id"], "agreement_revision": 1}
        started = self.call("run.submit", **first)
        self.call("step.revise", work_id=self.work_id, step_id=step["step_id"], expected_revision=1,
                  reason="stricter", agreement={"objective":"Observe", "completion_standard":"1%"}, request_id="tighten")
        self.assertEqual(self.call("run.submit", **first)["agreement_ref"], started["agreement_ref"])
        self.expect_code("CONFLICT", "run.submit", **(first | {"agreement_revision":2}))
        second = self.call("run.submit", **(first | {"agreement_revision":2, "request_id":"run-2"}))
        self.assertNotEqual(second["agreement_ref"]["agreement_sha256"], started["agreement_ref"]["agreement_sha256"])
        other = self.call("work.create", title="Independent")["work_id"]
        self.expect_code("NOT_FOUND", "run.submit", **(first | {"work_id":other,"request_id":"wrong-work"}))

    def test_inspect_returns_spectrum_without_runs_and_project_open_restores(self):
        info = self.call("input.inspect", artifact_id=self.input["artifact_id"], revision=self.input["revision"])
        self.assertEqual([x["harmonic"] for x in info["rows"]], [-2, -1, 0, 1, 2])
        self.assertAlmostEqual(info["rows"][3]["directionality"], -0.0396767529953359, delta=1e-12)
        self.assertEqual(self.call("workspace.state", work_id=self.work_id)["runs"], [])
        state = self.call("workspace.state")
        self.assertIsNone(state["work"])
        self.assertEqual(state["inputs"][0]["source_directory"], str(ARCHIVE))
        self.assertEqual(state["inputs"][0]["name"], "uniform_tensor")
        listed = self.call("input.list")
        self.assertFalse(listed["truncated"])
        self.assertEqual(listed["inputs"], [{key: state["inputs"][0][key]
                                             for key in ("artifact_id", "revision", "representation", "name")}])
        self.assertEqual(self.project, self.call("project.open"))
        self.assertEqual(self.call("capability.list")["capabilities"][0]["id"], "floquet.directionality")
        self.assertIn("standard", self.call("project.guide"))

    def test_inspected_representation_keeps_physical_frequency_and_independent_outgoing_channels(self):
        import numpy as np

        info = self.call("input.inspect", artifact_id=self.input["artifact_id"], revision=self.input["revision"])
        expected_incident = {"side": "upper", "polarization": "TE", "harmonic": 0, "order": [0, 0]}
        self.assertEqual(info["incident"], expected_incident)
        self.assertEqual(info["frequency_unit"], "omega*a/c")
        self.assertEqual(info["unit"], "fraction of incident power")
        self.assertEqual(info["directionality_unit"], "1")
        self.assertEqual(info["selector_schema"], "floquet.harmonic@1")
        self.assertEqual((info["artifact_id"], info["revision"], info["representation"]),
                         (self.input["artifact_id"], self.input["revision"], core.REPRESENTATION))
        summary = json.loads((ARCHIVE / "result.json").read_bytes())["summary"]
        incident = summary["inputs"].index(expected_incident)
        rows = {r["harmonic"]: r for r in info["rows"]}
        with np.load(ARCHIVE / "arrays.npz", allow_pickle=False) as arrays:
            amplitudes = arrays["outgoing"][:, incident]
        for channel, amp in zip(summary["outputs"], amplitudes, strict=True):
            row = rows[channel["harmonic"]]
            expected = (amp.real**2 + amp.imag**2) / summary["input_power"][incident]
            self.assertAlmostEqual(row[channel["side"] + "_" + channel["polarization"]], expected, delta=1e-15)
            self.assertAlmostEqual(row["frequency"], channel["frequency"], delta=1e-12)
        self.assertAlmostEqual(rows[1]["frequency"], 1.83, delta=1e-12)
        self.assertNotAlmostEqual(rows[1]["upper_TE"], rows[1]["upper_TM"], delta=1e-9)
        for pol in ("TE", "TM"):
            up, down = rows[1]["upper_" + pol], rows[1]["lower_" + pol]
            self.assertAlmostEqual(rows[1]["directionality_" + pol], (up - down) / (up + down), delta=1e-15)
        self.assertEqual(self.call("workspace.state", work_id=self.work_id)["runs"], [])

    def test_concurrent_duplicate_submit_creates_one_scientific_execution(self):
        program = """
import json, sys, time
from pathlib import Path
from kosmox import floquet
from kosmox.service import dispatch
folder, request = Path(sys.argv[1]), json.loads(sys.argv[2])
original = floquet.analyze
def observed(*args):
    with (folder / 'executed').open('ab') as f:
        f.write(b'X')
    time.sleep(.15)
    return original(*args)
floquet.analyze = observed
print(json.dumps(dispatch(folder, 'run.submit', request)))
"""
        children = [self.child(program) for _ in range(4)]
        results = []
        for child in children:
            out, err = child.communicate(timeout=30)
            self.assertEqual(child.returncode, 0, err)
            results.append(json.loads(out))
        self.assertEqual(len({r["run_id"] for r in results}), 1)
        self.assertEqual((self.folder / "executed").read_bytes(), b"X")
        record = self.call("run.submit", **self.request)
        self.assertEqual(record["status"], "succeeded")
        self.assertEqual(record, self.call("run.get", work_id=self.work_id, run_id=record["run_id"]))
        for different in ({"harmonic": 0}, {"polarization": "TM"}, {"work_id": self.call("work.create", title="B")["work_id"]}):
            self.expect_code("CONFLICT", "run.submit", **(self.request | different))
        self.assertEqual(len(self.call("workspace.state", work_id=self.work_id)["runs"]), 1)

    def test_crash_between_durable_claim_and_work_link_does_not_reexecute(self):
        child = self.child("""
import json, os, sys
from kosmox import core
from kosmox.service import dispatch
original = core.publish_dir
def exit_after_claim(stage, dest):
    won = original(stage, dest)
    if dest.parent.name == 'requests' and won:
        os._exit(79)
    return won
core.publish_dir = exit_after_claim
dispatch(sys.argv[1], 'run.submit', json.loads(sys.argv[2]))
""")
        _, err = child.communicate(timeout=30)
        self.assertEqual(child.returncode, 79, err)
        with patch("kosmox.floquet.analyze", side_effect=AssertionError("re-executed")):
            record = self.call("run.submit", **self.request)
        self.assertEqual(record["status"], "unknown")
        self.assertEqual(record["last_observed"], "accepted")
        self.assertEqual(self.call("workspace.state", work_id=self.work_id)["runs"][0]["run_id"], record["run_id"])
        self.assertEqual(self.call("run.get", work_id=self.work_id, run_id=record["run_id"]), record)

    def test_session_feedback_and_wrong_scope(self):
        first = self.call("run.submit", **self.request)
        other = self.call("work.create", title="另一项工作")["work_id"]
        bound = self.call("session.bind", work_id=self.work_id, runtime="opencode", native_id="native-1", title="实验")
        self.assertEqual(bound, self.call("session.bind", work_id=self.work_id, runtime="opencode", native_id="native-1"))
        added = self.call("feedback.add", work_id=self.work_id, run_id=first["run_id"], text="数值与预期吻合")
        state = self.call("workspace.state", work_id=self.work_id)
        self.assertEqual(state["sessions"], [bound])
        self.assertEqual(state["feedback"], [added])
        self.assertEqual(added["output"]["revision"], first["output"]["revision"])
        self.expect_code("NOT_FOUND", "run.get", work_id=other, run_id=first["run_id"])
        self.expect_code("NOT_FOUND", "feedback.add", work_id=other, run_id=first["run_id"], text="wrong")
        self.assertEqual(self.call("workspace.state", work_id=other)["feedback"], [])
        second_folder = self.folder.parent / "B"
        dispatch(second_folder, "project.open", {})
        with self.assertRaises(ServiceError) as err:
            dispatch(second_folder, "run.submit", self.request)
        self.assertEqual(err.exception.code, "NOT_FOUND")

    def test_failure_receipt_and_legacy_cli_records_remain_readable(self):
        legacy = core.run(self.folder, self.work_id, self.request["artifact_id"], self.request["revision"], -1, "all")
        self.assertEqual(self.call("run.get", work_id=self.work_id, run_id=legacy["run_id"]), legacy)
        corrupt = self.folder / ".kosmox" / "inputs" / self.input["artifact_id"] / self.input["revision"] / "files" / "material.npz"
        with corrupt.open("ab") as f:
            f.write(b"changed")
        err = self.expect_code("RUN_FAILED", "run.submit", **self.request)
        saved = self.call("run.get", work_id=self.work_id, run_id=err.run_id)
        self.assertEqual(saved["status"], "failed")
        self.assertEqual(self.call("run.submit", **self.request)["run_id"], err.run_id)
        self.expect_code("INTEGRITY", "input.inspect", artifact_id=self.input["artifact_id"], revision=self.input["revision"])

    def test_idempotency_and_feedback_are_scoped_to_trusted_caller(self):
        first = self.call("run.submit", **self.request)
        second = dispatch(self.folder, "run.submit", self.request, actor="harness:opencode")
        self.assertNotEqual(first["run_id"], second["run_id"])
        self.assertEqual(first["actor"], "local-user")
        self.assertEqual(second["actor"], "harness:opencode")
        self.assertEqual(second["request_id"], first["request_id"])
        self.assertEqual(second, dispatch(self.folder, "run.submit", self.request, actor="harness:opencode"))
        self.expect_code("INVALID_ARGUMENT", "run.submit", **(self.request | {"actor": "operator"}))
        feedback = dispatch(self.folder, "feedback.add", {
            "work_id": self.work_id, "run_id": second["run_id"], "text": "spotted a limit"
        }, actor="harness:opencode")
        self.assertEqual(feedback["actor"], second["actor"])

    def test_validates_the_dispatch_boundary(self):
        self.expect_code("INVALID_ARGUMENT", "workspace.state", project=self.folder)
        self.expect_code("INVALID_ARGUMENT", "run.submit", **(self.request | {"harmonic": True}))
        self.expect_code("INVALID_ARGUMENT", "run.submit", **(self.request | {"polarization": "mix"}))
        self.expect_code("INVALID_ARGUMENT", "work.create", title=" ")
        self.expect_code("UNKNOWN_OPERATION", "unknown.command")

    def test_workspace_window_is_bounded_and_shows_latest_work_revision(self):
        second = self.call("work.create", title="Second")["work_id"]
        self.call("work.update", work_id=second, expected_revision=1, title="Revised research")
        with patch("kosmox.service.LIMIT", 1):
            state = self.call("workspace.state", work_id=second)
        self.assertTrue(state["truncated"]["works"])
        self.assertEqual([w["title"] for w in state["works"]], ["Revised research"])
        self.assertEqual(state["work"]["work_revision"], 2)

    def test_connection_resolves_scoped_origin_and_another_session_cannot_claim_its_run(self):
        con_a, con_b = "a" * 32, "b" * 32
        def bind(connection, native):
            return self.call("session.bind", connection_id=connection, work_id=self.work_id,
                             runtime="opencode", native_id=native)
        first = bind(con_a, "native-a")
        second = bind(con_b, "native-b")
        def resolve(connection):
            return session_origin(self.folder, self.work_id, connection, "opencode")
        trusted = {"actor":"harness:opencode", "session_origin_ref":resolve(con_a)}
        a = dispatch(self.folder, "run.submit", self.request, **trusted)
        self.assertEqual(a["session_ref"], {k: first[k] for k in ("session_id", "runtime", "native_id")})
        request = json.loads((self.folder / ".kosmox" / "works" / self.work_id /
                              "runs" / a["run_id"] / "request.json").read_bytes())
        self.assertEqual(request["session_ref"], a["session_ref"])
        bind("c" * 32, "native-a")
        self.assertEqual(a, dispatch(self.folder, "run.submit", self.request, actor="harness:opencode",
                                     session_origin_ref=resolve("c" * 32)))
        with self.assertRaises(ServiceError) as err:
            dispatch(self.folder, "run.submit", self.request, actor="harness:opencode", session_origin_ref=resolve(con_b))
        self.assertEqual(err.exception.code, "CONFLICT")
        b = dispatch(self.folder, "run.submit", self.request | {"request_id":"b-key"},
                     actor="harness:opencode", session_origin_ref=resolve(con_b))
        self.assertNotEqual(a["run_id"], b["run_id"])
        self.assertEqual(b["session_ref"]["session_id"], second["session_id"])
        with self.assertRaises(ServiceError) as occupied:
            bind(con_a, "native-misbound")
        self.assertEqual(occupied.exception.code, "CONFLICT")
        state = self.call("workspace.state", work_id=self.work_id)
        self.assertEqual(len(state["sessions"]), 2)
        self.assertEqual({r["session_ref"]["native_id"] for r in state["runs"]}, {"native-a", "native-b"})

    def test_forged_and_wrong_work_session_references_are_rejected(self):
        con = "a" * 32
        self.call("session.bind", work_id=self.work_id, runtime="opencode", native_id="native", connection_id=con)
        ref = session_origin(self.folder, self.work_id, con, "opencode")
        self.expect_code("INVALID_ARGUMENT", "run.submit", **(self.request | {"session_ref":ref}))
        other = self.call("work.create", title="B")["work_id"]
        for work_id, connection, runtime, code in ((other, con, "opencode", "NOT_FOUND"),
                (self.work_id, "d"*32, "opencode", "NOT_FOUND"), (self.work_id, con, "codex", "CONFLICT"),
                (self.work_id, "invalid", "opencode", "INVALID_ARGUMENT")):
            with self.assertRaises(ServiceError) as err:
                session_origin(self.folder, work_id, connection, runtime)
            self.assertEqual(err.exception.code, code)
        for args, actor, origin, code in ((self.request, "local-user", ref, "CONFLICT"),
                (self.request, "harness:opencode", ref | {"native_id":"fake"}, "CONFLICT"),
                (self.request | {"work_id":other}, "harness:opencode", ref, "NOT_FOUND")):
            with self.assertRaises(ServiceError) as err:
                dispatch(self.folder, "run.submit", args, actor=actor, session_origin_ref=origin)
            self.assertEqual(err.exception.code, code)
        self.assertEqual(self.call("workspace.state", work_id=self.work_id)["runs"], [])
