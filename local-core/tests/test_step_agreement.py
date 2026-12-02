from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from uuid import uuid4

from kosmox import core, service, step_agreement, workpoint


class AgreementTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name) / "first"
        self.project = core.init_project(self.folder)
        self.work = core.create_work(self.folder, "Check our measurements")["work_id"]
        self.source = self.folder / "input.csv"
        self.source.write_text("sample,reading\na,2\n", encoding="utf-8")
        self.a1 = {"objective": "Compare the estimate", "completion_standard": "Relative error below 5%",
                   "check_method": "Compare to the independent reference"}
        self.a2 = {**self.a1, "completion_standard": "Relative error below 1%"}

    def call(self, op, **args):
        return service.dispatch(self.folder, op, {"work_id": self.work, **args})

    def begin(self):
        return self.call("step.begin", title="Measure error", agreement=self.a1, request_id="start")

    @unittest.skipUnless(os.name == "nt", "Windows canonical path form")
    def test_native_windows_data_directory_with_uri_special_characters(self):
        root = Path(self.folder.parent / "project # 3%")
        core.init_project(root)
        w = core.create_work(root, "Compare")["work_id"]
        verbatim = Path(chr(92) * 2 + "?" + chr(92) + str(root))
        self.assertEqual(service.dispatch(verbatim, "step.list", {"work_id": w})["steps"], [])
        self.assertFalse((root / ".kosmox" / step_agreement.DB_NAME).exists())
        # Both path spellings name the same database.
        req = {"work_id": w, "request_id": "native-start", "agreement": self.a1, "title": "Verify"}
        opened = service.dispatch(verbatim, "step.begin", req)
        self.assertEqual(service.dispatch(root, "step.begin", req), opened)
        for path in (root, verbatim):
            read = service.dispatch(path, "step.read", {"work_id": w, "step_id": opened["step_id"]})
            self.assertEqual(read["before"], opened["checkpoint"])

    def test_snapshot_and_revisions_across_sessions_and_work_handoff(self):
        self.assertEqual(self.call("work.handoff")["agreements"], [])
        self.assertFalse((self.folder / ".kosmox" / step_agreement.DB_NAME).exists())
        start = self.begin()
        sid = start["step_id"]
        self.assertEqual(start["checkpoint"], self.begin()["checkpoint"])
        self.assertEqual(start["revision"], 1)
        self.call("step.check", step_id=sid, agreement_revision=1, observed="3%", verdict="passed",
                  request_id="first-check")
        native = self.call("session.bind", runtime="codex", native_id="thread-2")
        origin = {k:native[k] for k in ("session_id","runtime","native_id")}
        edited = service.dispatch(self.folder, "step.revise",
            {"work_id":self.work, "step_id":sid, "expected_revision":1, "agreement":self.a2,
             "reason":"A tighter precision is needed", "request_id":"revise"},
            actor="harness:codex", session_origin_ref=origin, turn_ref="turn-5")
        self.assertEqual((edited["revision"], edited["actor"], edited["session_ref"], edited["turn_ref"]),
                         (2, "harness:codex", origin, "turn-5"))
        old = self.call("step.read", step_id=sid, revision=1)
        self.assertEqual((old["agreement"],old["current_revision"]), (self.a1,2))
        self.source.write_text("sample,reading\na,5\n", encoding="utf-8")
        self.call("step.check", step_id=sid, agreement_revision=2, observed="3%", verdict="failed",
                  request_id="second-check")
        self.call("step.check", step_id=sid, agreement_revision=1, observed="3%", verdict="passed",
                  request_id="independent-review")
        end = self.call("step.end", step_id=sid, expected_revision=2, status="completed",
                        outcome="Comparison complete; the tighter condition was missed", request_id="end")
        self.source.unlink()
        self.assertEqual(end,self.call("step.end",step_id=sid,expected_revision=2,status="completed",
                outcome="Comparison complete; the tighter condition was missed",request_id="end"))
        read = self.call("step.read", step_id=sid)
        self.assertEqual(read["agreement"], self.a2)
        self.assertEqual([(c["agreement_revision"],c["verdict"]) for c in read["checks"]],
                         [(1,"passed"),(2,"failed"),(1,"passed")])
        before = workpoint.verify(self.folder/".kosmox",read["before"]["manifest_sha256"])
        after = workpoint.verify(self.folder/".kosmox",read["after"]["manifest_sha256"])
        self.assertNotEqual(before["files"],after["files"])
        legacy = self.call("work.handoff")
        self.assertEqual(legacy["agreements"][0]["status"], "completed")
        self.assertIn("tighter",legacy["steps"][0]["outcome"])
        self.assertEqual(self.begin(),start)
        with self.assertRaisesRegex(service.ServiceError, "already ended"):
            self.call("step.revise",step_id=sid,expected_revision=2,agreement=self.a1,reason="late",request_id="late")

    def test_concurrent_requests_conflicts_and_bounded_read(self):
        with ThreadPoolExecutor(2) as pool:
            first, repeat = list(pool.map(lambda _: self.begin(), range(2)))
        self.assertEqual(first,repeat)
        step = first["step_id"]
        with self.assertRaisesRegex(service.ServiceError, "different change"):
            self.call("step.begin",title="another",agreement=self.a1,request_id="start")
        def edit(note):
            try:
                return self.call("step.revise",step_id=step,expected_revision=1,agreement=self.a2,
                                 reason=note,request_id=note)["revision"]
            except service.ServiceError as e:
                return e.code
        with ThreadPoolExecutor(2) as pool:
            results = list(pool.map(edit, ["one", "two"]))
        self.assertCountEqual(results, ["CONFLICT",2])
        with patch.object(step_agreement, "MAX_RECENT", 2):
            for i in range(3):
                self.call("step.check",step_id=step,agreement_revision=1,observed=str(i),verdict="undetermined",
                          request_id=f"check-{i}")
            read = self.call("step.read",step_id=step)
        self.assertTrue(read["truncated"]["checks"])
        self.assertEqual([r["observed"] for r in read["checks"]],["1","2"])
        early = self.call("step.read", step_id=step, checks_before=read["next_checks_before"])
        self.assertEqual([c["observed"] for c in early["checks"]], ["0"])

    def test_check_attaches_real_run_and_preserves_earlier_criterion_in_graph(self):
        sid = self.begin()["step_id"]
        self.call("step.revise",step_id=sid,expected_revision=1,agreement=self.a2,reason="Tighten precision",
                  request_id="revise")
        specimen = Path(__file__).resolve().parents[1] / "fixtures" / "uniform_tensor"
        source = service.dispatch(self.folder, "input.register", {"archive": str(specimen)})
        run = self.call("run.submit", artifact_id=source["artifact_id"], revision=source["revision"],
                        harmonic=1, request_id="run")
        check = self.call("step.check", step_id=sid, agreement_revision=1, observed="3%", verdict="passed",
                          request_id="confirmed", run_id=run["run_id"])
        self.assertEqual((check["method"],check["input"],check["output"]), (run["method"],run["input"],run["output"]))
        report, = self.call("work.handoff")["validations"]
        self.assertEqual((report["run_id"],report["criterion"]),(run["run_id"],self.a1["completion_standard"]))

    def test_rejected_requests_foreign_step_run_session_and_path(self):
        a = self.begin()
        other = core.create_work(self.folder, "Another study")["work_id"]
        with self.assertRaisesRegex(service.ServiceError,"unavailable"):
            self.call("step.read", work_id=other, step_id=a["step_id"])
        with self.assertRaisesRegex(service.ServiceError,"documented"):
            self.call("step.begin",title="bad",agreement=self.a1,request_id="scope-spoof",workspace_root="elsewhere")
        with self.assertRaisesRegex(service.ServiceError,"documented"):
            self.call("step.revise",step_id=a["step_id"],expected_revision=1,agreement=self.a2,
                      reason="try",actor="member:x",request_id="source-spoof")
        native = self.call("session.bind",runtime="codex",native_id="thread",work_id=other)
        origin = {k:native[k] for k in ("session_id","runtime","native_id")}
        with self.assertRaisesRegex(service.ServiceError,"unavailable"):
            service.dispatch(self.folder,"step.check",{"work_id":self.work,"step_id":a["step_id"],"agreement_revision":1,
                "observed":"actual","verdict":"failed","request_id":"foreign"},actor="harness:codex",session_origin_ref=origin)
        with self.assertRaisesRegex(service.ServiceError,"unavailable"):
            self.call("step.check",step_id=a["step_id"],agreement_revision=1,observed="actual",verdict="failed",
                      request_id="missing-run",run_id=uuid4().hex)
        self.assertEqual(self.call("step.read",step_id=a["step_id"])["checks"],[])

    def test_failure_and_lost_receipt_recovery(self):
        with patch.object(step_agreement, "_project_step", side_effect=OSError("interrupted")):
            with self.assertRaises(service.ServiceError):
                self.begin()
        saved = self.call("step.list")["steps"][0]
        with patch.object(workpoint,"capture", side_effect=AssertionError("duplicate capture")):
            receipt = self.begin()
        self.assertEqual(saved["step_id"],receipt["step_id"])
        self.assertEqual(self.call("work.handoff")["steps"][0]["step_id"], receipt["step_id"])
        ending = dict(step_id=receipt["step_id"], expected_revision=1, status="failed",
                      outcome="Invalid input", request_id="finish")
        with patch.object(workpoint, "_scan", side_effect=PermissionError("file unavailable")) as scanner:
            end = self.call("step.end", **ending)
        self.assertEqual(scanner.call_count, 2)
        self.assertIsNone(end["checkpoint"])
        self.assertEqual(end["capture"], {"status":"missing", "reason":"capture_io", "attempts":2})
        self.assertEqual(self.call("step.end", **ending), end)
        read = self.call("step.read", step_id=receipt["step_id"])
        self.assertEqual((read["status"], read["after"], read["end"]), ("failed", None, end))

    def test_first_read_failure_retries_before_returning_the_checkpoint(self):
        real = workpoint._store_file
        attempts = []
        def read(folder, path, signature):
            if path.samefile(self.source):
                attempts.append(path)
                if len(attempts) == 1:
                    raise PermissionError("temporarily unavailable")
            return real(folder, path, signature)
        with patch.object(workpoint, "_store_file", side_effect=read):
            receipt = self.begin()
        self.assertEqual(len(attempts), 2)
        self.assertTrue(receipt["continue_research"])
        self.assertEqual(receipt["capture"], {"status":"captured", "attempts":2})
        self.source.write_text("changed after receipt")
        content = workpoint.verify(self.folder/".kosmox",receipt["checkpoint"]["manifest_sha256"])
        row = next(r for r in content["files"] if r["path"] == self.source.name)
        blob = self.folder / ".kosmox/workpoints/blobs" / row["sha256"]
        self.assertEqual(blob.read_text(), "sample,reading\na,2\n")

    def test_budget_gap_is_immutable_and_does_not_prevent_research(self):
        with patch.dict(os.environ, {"KOSMOX_CHECKPOINT_FILE_BYTES":"1"}):
            with patch.object(workpoint, "_store_file", side_effect=AssertionError("over-budget copy")):
                begin = self.begin()
        self.assertIsNone(begin["checkpoint"])
        self.assertEqual(begin["capture"], {"status":"missing", "reason":"budget_exceeded", "attempts":2})
        self.assertTrue(begin["continue_research"])
        self.source.write_text("observation after beginning")
        self.assertEqual(self.begin(), begin)
        sid = begin["step_id"]
        self.call("step.check", step_id=sid, agreement_revision=1, observed="observed", verdict="undetermined",
                  request_id="check-after-gap")
        end = self.call("step.end", step_id=sid, expected_revision=1, status="completed",
                        outcome="Observation recorded", request_id="end-after-gap")
        self.assertEqual(end["capture"], {"status":"captured", "attempts":1})
        read = self.call("step.read", step_id=sid)
        self.assertEqual((read["before"], read["begin"]["capture"], read["after"]),
                         (None, begin["capture"], end["checkpoint"]))

    def test_scope_and_corruption_cannot_become_a_missing_checkpoint(self):
        req = {"work_id":self.work, "title":"Measure", "agreement":self.a1, "request_id":"bad-scope"}
        with self.assertRaises(service.ServiceError):
            service.dispatch(self.folder, "step.begin", req, workspace_root=self.folder.parent)
        self.assertEqual(self.call("step.list")["steps"], [])
        begin = self.begin()
        manifest = workpoint.verify(self.folder/".kosmox",begin["checkpoint"]["manifest_sha256"])
        row = next(r for r in manifest["files"] if r["path"] == self.source.name)
        (self.folder / ".kosmox/workpoints/blobs" / row["sha256"]).write_bytes(b"corrupt")
        with self.assertRaises(service.ServiceError):
            self.call("step.end", step_id=begin["step_id"], expected_revision=1, status="completed",
                      outcome="Finished", request_id="corrupt")
        self.assertEqual(self.call("step.read", step_id=begin["step_id"])["status"], "active")

    def test_list_pagination_and_handoff_limit(self):
        steps = []
        for i in range(10):
            item = self.call("step.begin",title=f"Study {i}",agreement=self.a1,request_id=str(i))
            steps.append(item["step_id"])
        a = self.call("step.list",limit=5)
        b = self.call("step.list",limit=5,cursor=a["next_cursor"])
        self.assertTrue(a["truncated"])
        self.assertFalse(b["truncated"])
        self.assertEqual(set(steps), {e["step_id"] for e in a["steps"]+b["steps"]})
        self.assertEqual(len(self.call("work.handoff")["agreements"]),8)


if __name__ == "__main__":
    unittest.main()
