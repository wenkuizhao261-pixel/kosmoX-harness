from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
import shutil
import sqlite3
from tempfile import TemporaryDirectory
import unittest

from kosmox import core, research, service, work_state


def item(kind, key, status, text, **options):
    return {"kind": kind, "id": key, "status": status, "text": text, **options}


class WorkStateTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name) / "Project #1"
        self.project = core.init_project(self.root)
        self.work = core.create_work(self.root, "Boundary response")["work_id"]
        data = self.root / "comparison.csv"
        data.write_text("solver,offset\nV1,0.8\nV2,0.1\n", encoding="utf-8")
        saved = research.material_attach(self.root, {"work_id": self.work, "path": str(data)})
        self.ref = {"kind": "material", "material_id": saved["material_id"], "revision": saved["revision"], "locator": "lines 2-3"}
        self.result = item("result", "table", "adopted", "Boundary comparison", evidence=[self.ref])
        self.question = item("question", "edge", "open", "Which boundary scheme converges?")
        self.decision = item("decision", "baseline", "accepted", "Use solver V2 for the next comparison.",
                             links=[{"kind": "result", "id": "table"}])
        self.action = item("action", "verify", "decided", "Validate solver V2.",
                           links=[{"kind": "question", "id": "edge"}, {"kind": "decision", "id": "baseline"}])

    def call(self, operation, **params):
        return work_state.dispatch(self.root, operation, {"work_id": self.work, **params})

    def commit(self, expected, request, *changes, actor="local-user", **kw):
        return work_state.dispatch(self.root, "work.commit", {"work_id": self.work, "expected_revision": expected,
                             "request_id": request, "changes": list(changes), **kw}, actor)

    def test_resume_historical_pins_and_reconstruction(self):
        zero = self.call("work.state")
        self.assertEqual((zero["revision"], zero["items"]), (0, []))
        self.assertFalse((self.root / ".kosmox/work-state-v1.sqlite3").exists())
        first = self.commit(0, "first", self.action, self.question, self.decision, self.result)
        self.assertEqual(first["revision"], 1)
        using = self.call("work.state")
        self.assertEqual(len(using["items"]), 4)
        data = next(row for row in using["items"] if row["kind"] == "result")["evidence"][0]
        self.assertEqual((data["revision"], data["locator"], data["name"]), (self.ref["revision"], "lines 2-3", "comparison.csv"))
        self.commit(1, "block", {**self.action, "status": "blocked", "blocked_by": "Need boundary mesh"},
                    actor="harness:codex", occurred_at="2026-10-02")
        current = self.call("work.state")
        self.assertEqual(self.call("work.state", rebuild=True), current)
        self.assertEqual(self.call("work.state", revision=1), {k:v for k,v in using.items() if k != "legacy_current"})
        self.assertEqual(self.call("work.state", revision=0), {k:v for k,v in zero.items() if k != "legacy_current"})
        first_page = self.call("work.history", limit=1)
        self.assertEqual((first_page["next_after"], first_page["events"][0]), (1, first))
        self.commit(2, "resume", {**self.action, "status": "in_progress"}, actor="harness:codex")
        last = self.call("work.history", after_revision=1, through_revision=first_page["revision"])["events"]
        self.assertEqual([e["occurred_at"] for e in last], ["2026-10-02"])
        self.assertGreater(last[0]["cursor"], first["cursor"])
        self.assertNotIn("blocked_by", self.call("work.state")["items"][0])

    def test_races_replay_and_atomic_failure(self):
        def attempt(i):
            try:
                return self.commit(0, str(i), self.question)["request_id"]
            except service.ServiceError as exc:
                return exc.code
        with ThreadPoolExecutor(4) as executor:
            finished = list(executor.map(attempt, range(4)))
        self.assertEqual(finished.count("CONFLICT"), 3)
        winner = next(x for x in finished if x != "CONFLICT")
        self.assertEqual(self.commit(0, winner, self.question)["revision"], 1)
        with self.assertRaisesRegex(service.ServiceError, "different Work change"):
            self.commit(0, winner, self.result)
        with self.assertRaises(service.ServiceError):
            self.commit(1, "bad", self.result, {**self.action, "links": [{"kind": "question", "id": "other"}]})
        self.assertEqual([row["kind"] for row in self.call("work.state")["items"]], ["question"])
        self.assertEqual(self.commit(1, "bad", self.result)["revision"], 2)

    def test_authority_resolution_and_fixed_evidence(self):
        self.commit(0, "open", self.question, {**self.decision, "status": "proposed", "links": []}, actor="harness:opencode")
        for bad in [self.decision, self.result, {**self.question, "status": "resolved"},
                    {**self.action, "status": "in_progress"}]:
            with self.subTest(bad=bad), self.assertRaises(service.ServiceError):
                self.commit(1, "refuse", bad, actor="harness:opencode")
        self.commit(1, "decide", self.decision, self.result, self.action)
        with self.assertRaises(service.ServiceError):
            self.commit(2, "rewrite", {**self.action, "text": "Execute a different instruction", "status": "in_progress"},
                        actor="harness:opencode")
        self.commit(2, "go", {**self.action, "status": "in_progress"}, actor="harness:opencode")
        self.commit(3, "done", {**self.action, "status": "completed", "evidence": [self.ref]}, actor="harness:opencode")
        with self.assertRaises(service.ServiceError):
            self.commit(4, "bad-ref", {**self.result, "evidence": [{**self.ref, "revision": "0" * 64}]})
        with self.assertRaises(service.ServiceError):
            self.commit(4, "stale-action", {**self.action, "status": "decided"})
        q = next(x for x in self.call("work.state")["items"] if x["kind"] == "question")
        self.assertEqual(q["status"], "open")
        self.commit(4, "settle", {**self.question, "status": "resolved", "links": [{"kind": "decision", "id": "baseline"}]})

    def test_scope_cursors_and_fork(self):
        other = core.create_work(self.root, "Independent comparison")["work_id"]
        a = self.commit(0, "session-1", self.result)
        with self.assertRaises(service.ServiceError):
            work_state.dispatch(self.root, "work.commit", {"work_id": other, "changes": [self.result],
                                "expected_revision": 0, "request_id": "foreign"})
        b = self.call("work.commit", work_id=other, changes=[self.question], expected_revision=0, request_id="new")
        self.assertGreater(b["cursor"], a["cursor"])
        self.assertEqual(b["revision"], 1)
        cloned = self.root.parent / "fork"
        shutil.copytree(self.root, cloned)
        metadata = cloned / ".kosmox/project.json"
        core.write_record(metadata, {**core.read_record(metadata), "copy_id":"e"*32})
        result = work_state.dispatch(cloned, "work.state", {"work_id":self.work})
        self.assertEqual((result["revision"],result["items"]), (0, []))

    def test_history_cannot_silently_skip_a_missing_event(self):
        self.commit(0, "begin", self.question)
        self.commit(1, "finish", self.result)
        with closing(sqlite3.connect(self.root / ".kosmox/work-state-v1.sqlite3")) as conn:
            conn.execute("DELETE FROM work_events WHERE revision=1")
            conn.commit()
        for op, args in [("work.state", {}), ("work.state", {"rebuild":True}), ("work.history", {})]:
            with self.subTest(op=op), self.assertRaisesRegex(service.ServiceError, "incomplete"):
                self.call(op, **args)

    def test_snapshot_loss_is_recoverable_without_mutating_history(self):
        self.commit(0, "start", self.question, self.result)
        saved = self.call("work.state")
        with closing(sqlite3.connect(self.root / ".kosmox/work-state-v1.sqlite3")) as conn:
            conn.execute("DELETE FROM work_snapshots")
            conn.commit()
        self.assertEqual(self.call("work.state"), saved)
        self.assertEqual(self.call("work.state", rebuild=True), saved)
        self.assertEqual(self.commit(1, "go", self.action, self.decision)["revision"], 2)

    def test_legacy_metadata_has_its_own_clock_and_no_implicit_state_commits(self):
        research.work_update(self.root, {"work_id": self.work, "expected_revision": 1,
                             "focus": "Quantify edge bias", "reason": "Choose the comparison"})
        state = self.call("work.state")
        self.assertEqual(state["revision"], 0)
        self.assertEqual(state["legacy_current"], {"title":"Boundary response", "focus":"Quantify edge bias",
                          "status":"active", "work_revision":2})
        self.assertFalse((self.root / ".kosmox/work-state-v1.sqlite3").exists())
        self.commit(0, "manage", self.question)
        pinned = self.call("work.state", revision=1)
        research.work_update(self.root, {"work_id": self.work, "expected_revision": 2, "title": "Updated title"})
        self.assertEqual(self.call("work.state", revision=1), pinned)
        self.assertNotIn("legacy_current", pinned)

    def test_evidence_roles_and_explicit_action_priority_survive_reorder(self):
        ref = {**self.ref, "role":"deliverable"}
        a = {**self.action, "priority":2, "links":[]}
        b = item("action", "compare", "decided", "Compare the old response", priority=1)
        self.commit(0, "plan", a, b, {**self.result, "evidence":[ref]})
        with self.assertRaises(service.ServiceError):
            self.commit(1, "silent-reorder", {**a, "priority":0, "status":"in_progress"}, actor="harness:codex")
        self.commit(1, "switch", {**a, "priority":1}, {**b, "priority":2})
        current = self.call("work.state")["items"]
        by_priority = sorted((row for row in current if row["kind"] == "action"), key=lambda r:r["priority"])
        self.assertEqual([row["id"] for row in by_priority], ["verify","compare"])
        self.assertEqual(next(r for r in current if r["kind"] == "result")["evidence"][0]["role"], "deliverable")

    @unittest.skipUnless(__import__("os").name == "nt", "Windows verbatim project paths")
    def test_native_verbatim_project_path(self):
        root = Path(chr(92) * 2 + "?" + chr(92) + str(self.root))
        row = work_state.dispatch(root, "work.commit", {"work_id": self.work,"expected_revision":0,
                                  "request_id":"open","changes":[self.question]})
        self.assertEqual(self.call("work.state")["revision"], row["revision"])
