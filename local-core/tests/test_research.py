"""Everyday research records operate independently of a scientific plugin or GUI."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from uuid import uuid4

from kosmox import core, research


class ResearchTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.project = self.root / "project A"
        self.other = self.root / "project B"
        for project in (self.project, self.other):
            core.init_project(project)
        self.work = core.create_work(self.project, "同一问题")["work_id"]
        self.other_work = core.create_work(self.other, "同一问题")["work_id"]

    def call(self, operation, **args):
        return research.OPS[operation](self.project, {"work_id": self.work, **args})

    def test_reopen_and_concurrent_work_update(self):
        self.assertEqual(self.call("research.state")["work_revision"], 1)

        def update(focus):
            try:
                return self.call("work.update", expected_revision=1, focus=focus, status="paused")["focus"]
            except research.ResearchError as ex:
                return ex.code

        with ThreadPoolExecutor(2) as pool:
            results = list(pool.map(update, ("判断方向", "补足记录")))
        self.assertEqual(results.count("revision_conflict"), 1)
        state = self.call("research.state")
        self.assertIn(state["focus"], results)
        self.assertEqual((state["work_revision"], state["status"]), (2, "paused"))
        with self.assertRaises(research.ResearchError):
            self.call("work.update", expected_revision=2, status="closed")
        self.call("work.update", expected_revision=2, title="新问题", focus="")
        source = ("from kosmox import research; import json,sys; "
                  "print(json.dumps(research.research_state(sys.argv[1], {'work_id':sys.argv[2]})))")
        result = subprocess.run([sys.executable, "-B", "-c", source, str(self.project), self.work],
                                cwd=self.root, env={**os.environ, "PYTHONPATH": str(Path(__file__).resolve().parents[1])},
                                text=True, capture_output=True, check=True)
        state = json.loads(result.stdout)
        self.assertEqual((state["title"], state["focus"], state["work_revision"]), ("新问题", "", 3))

    def test_entries_validate_scope_and_run(self):
        # An accepted receipt suffices to link a note about work still in progress.
        run_id = uuid4().hex
        run = self.project / ".kosmox" / "works" / self.work / "runs" / run_id
        run.mkdir()
        pid = core.open_project(self.project)[1]["project_id"]
        core.write_record(run / "request.json", {"project_id": pid, "work_id": self.work,
                                                 "run_id": run_id, "status": "accepted"})
        step = self.call("step.record", title="读数据", objective="核对版本", outcome="归档有原件", run_id=run_id)
        note = self.call("note.add", text="需要复查坐标", run_id=run_id)
        state = self.call("research.state")
        self.assertEqual((state["steps"], state["notes"]), ([step], [note]))
        self.assertNotIn("feedback", state)
        for op, args in (("step.record", {"title":"复查", "objective":"查原件"}),
                         ("note.add", {"text":"另一项目"})):
            with self.assertRaises(research.ResearchError) as exc:
                research.OPS[op](self.other, {"work_id":self.other_work, "run_id":run_id, **args})
            self.assertEqual(exc.exception.code, "reference_unavailable")
        with self.assertRaises(research.ResearchError):
            research.research_state(self.other, {"work_id": self.work})
        self.assertEqual(research.research_state(self.other, {"work_id": self.other_work})["notes"], [])

    def test_independent_validation_and_scoped_handoff(self):
        spec = core.register(self.project, Path(__file__).resolve().parents[1] / "fixtures" / "uniform_tensor")
        run = core.run(self.project, self.work, spec["artifact_id"], spec["revision"], 1, "all")
        args = {"run_id":run["run_id"], "criterion":"D must be positive", "observed":str(run["result"]["directionality"]),
                "verdict":"failed", "limitations":"Only this archived input."}
        check = self.call("validation.record", **args)
        self.assertEqual(check["verdict"], "failed")
        self.assertEqual(check["run_status"], "succeeded")
        for key in ("input","output","method"):
            self.assertEqual(check[key], run[key])
        self.assertEqual(self.call("research.state")["validations"], [check])
        self.call("work.update", expected_revision=1, focus="Recheck power", status="active")
        self.call("step.record", title="Derive", objective="Compare", run_id=run["run_id"])
        source = self.root / "reference.txt"
        source.write_text("private-material-bytes", encoding="utf-8")
        material = self.call("material.attach", path=source)
        self.call("note.add", text="Inspect both sides")
        brief = self.call("work.handoff")
        self.assertEqual(brief["focus"], "Recheck power")
        self.assertEqual(brief["validations"][0]["validation_id"], check["validation_id"])
        self.assertEqual(brief["runs"][0]["run_id"], run["run_id"])
        self.assertEqual(brief["materials"][0]["revision"], material["revision"])
        self.assertNotIn("private-material-bytes", json.dumps(brief))
        with self.assertRaises(ValueError):
            research.validation_record(self.other, {"work_id":self.other_work, **args})
        self.assertEqual(research.work_handoff(self.other, {"work_id":self.other_work})["validations"], [])
        with self.assertRaises(research.ResearchError):
            self.call("validation.record", **dict(args, verdict="succeeded"))
        self.assertEqual(core.show(self.project, self.work, run["run_id"]), run)

    def test_handoff_and_state_record_limits(self):
        for i in range(102):
            self.call("note.add", text=str(i))
        self.call("note.add", text="x"*2000)
        recent = self.call("research.state")
        brief = self.call("work.handoff")
        self.assertEqual(len(recent["notes"]), 100)
        self.assertEqual(len(brief["notes"]), 8)
        self.assertTrue(recent["truncated"]["notes"] and brief["truncated"]["notes"])
        self.assertIn("101", [n["text"] for n in brief["notes"]])
        self.assertLessEqual(max(len(n["text"]) for n in brief["notes"]), 321)
        self.assertNotIn("0", [n["text"] for n in recent["notes"]])
        with self.assertRaises(research.ResearchError):
            self.call("note.add", text="x"*4001)

    def test_evolution_reads_source_facts_without_creating_files_or_runs(self):
        def snapshot():
            return {p.relative_to(self.project):p.read_bytes() if p.is_file() else None
                    for p in self.project.rglob("*")}
        before = snapshot()
        self.assertEqual(self.call("research.evolution")["events"], [])
        self.assertEqual(snapshot(), before)
        self.call("work.update", expected_revision=1, focus="核对边带", reason="表格与图的符号相反")
        self.call("work.update", expected_revision=2, title="重查原始端口", status="paused")
        step = self.call("step.record", title="读取归档", objective="核对上下侧", outcome="标签对齐")
        self.call("note.add", text="尚未检查连续极限")
        asset = core.register(self.project, Path(__file__).resolve().parents[1] / "fixtures" / "uniform_tensor")
        run = core.run(self.project, self.work, asset["artifact_id"], asset["revision"], 1, "all")
        self.call("validation.record", run_id=run["run_id"], criterion="D > 0",
                  observed=str(run["result"]["directionality"]), verdict="failed", limitations="只核对该归档")
        before = snapshot()
        timeline = self.call("research.evolution")
        self.assertEqual(before, snapshot())
        self.assertEqual(timeline["work_id"], self.work)
        self.assertFalse(timeline["truncated"])
        events = timeline["events"]
        self.assertEqual([e["kind"] for e in events], ["work_revision","work_revision","step","note","validation"])
        self.assertEqual(events[0]["previous"]["focus"], "")
        self.assertEqual(events[0]["current"]["focus"], "核对边带")
        self.assertEqual(events[0]["reason"], "表格与图的符号相反")
        self.assertNotIn("reason", events[1])
        self.assertEqual(events[1]["previous"]["status"], "active")
        self.assertEqual(events[1]["current"]["status"], "paused")
        self.assertEqual(events[2]["at"], step["created_at"])
        self.assertIn("核对上下侧", events[2]["detail"])
        self.assertIn("标签对齐", events[2]["detail"])
        self.assertNotIn("run_id", events[2])
        self.assertEqual(events[3]["detail"], "尚未检查连续极限")
        self.assertEqual(events[4]["run_id"], run["run_id"])
        self.assertIn("不通过", events[4]["title"])
        self.assertIn("只核对该归档", events[4]["detail"])
        with self.assertRaises(research.ResearchError):
            research.research_evolution(self.other, {"work_id":self.work})
        self.assertEqual(research.research_evolution(self.other, {"work_id":self.other_work})["events"], [])

    def test_evolution_limit_keeps_predecessor_outside_visible_window(self):
        for i in range(1, 43):
            self.call("work.update", expected_revision=i, focus=str(i))
        timeline = self.call("research.evolution")
        self.assertTrue(timeline["truncated"])
        self.assertEqual(len(timeline["events"]), 40)
        first = timeline["events"][0]
        self.assertEqual((first["previous"]["work_revision"], first["previous"]["focus"]), (3, "2"))
        self.assertEqual((first["current"]["work_revision"], first["current"]["focus"]), (4, "3"))
        self.assertEqual(timeline["events"][-1]["current"]["focus"], "42")

    def test_explicit_run_basis_belongs_to_this_work_and_revision(self):
        asset = core.register(self.project, Path(__file__).resolve().parents[1] / "fixtures" / "uniform_tensor")
        receipt = core.run(self.project, self.work, asset["artifact_id"], asset["revision"], 1, "all")
        base = {"expected_revision":1, "focus":"复核差值", "reason":"读数发生变化", "basis_run_id":receipt["run_id"]}
        same_title = core.create_work(self.project, "同一问题")["work_id"]
        for folder, other in ((self.project, same_title), (self.other, self.other_work)):
            with self.assertRaises(ValueError):
                research.work_update(folder, {**base, "work_id":other})
            self.assertEqual(research.research_evolution(folder, {"work_id":other})["events"], [])
        first = self.call("work.update", **base)
        self.assertEqual(first["basis_run_id"], receipt["run_id"])
        self.assertEqual(self.call("research.evolution")["events"][0]["run_id"], receipt["run_id"])
        second = self.call("work.update", expected_revision=2, focus="检查下一项")
        for key in ("reason", "basis_run_id"):
            self.assertNotIn(key, second)
        events = self.call("research.evolution")["events"]
        self.assertNotIn("run_id", events[1])
        self.assertNotIn("reason", events[1])
        self.assertEqual(events[0]["reason"], base["reason"])
        self.assertEqual(events[0]["run_id"], receipt["run_id"])

    def test_fixed_material_revisions_and_bounded_preview(self):
        source = self.root / "测量.txt"
        content = b"a" * (research.PREVIEW_BYTES - 1) + "中".encode()
        source.write_bytes(content)
        original = self.call("material.attach", path=str(source))
        self.assertEqual(original["revision"], hashlib.sha256(content).hexdigest())
        self.assertEqual(self.call("material.attach", path=str(source)), original)
        read = {"material_id": original["material_id"], "revision": original["revision"]}
        source.write_bytes(b"\x00\xffimage")
        binary = self.call("material.attach", path=str(source))
        self.assertEqual(binary["material_id"], original["material_id"])
        self.assertNotEqual(binary["revision"], original["revision"])
        source.unlink()
        preview = self.call("material.read", **read)
        self.assertEqual(preview["preview"], "a" * (research.PREVIEW_BYTES - 1))
        self.assertTrue(preview["truncated"])
        self.assertIsNone(self.call("material.read", material_id=binary["material_id"], revision=binary["revision"])["preview"])
        self.assertEqual(len(self.call("research.state")["materials"]), 2)
        with self.assertRaises(research.ResearchError):
            research.material_read(self.other, {"work_id": self.other_work, **read})
        loc = self.project / ".kosmox" / "works" / self.work / "research" / "materials"
        with (loc / original["material_id"] / original["revision"] / "content").open("r+b") as handle:
            handle.write(b"X")
        with self.assertRaises(research.ResearchError) as err:
            self.call("material.read", **read)
        self.assertEqual(err.exception.code, "source_changed")


if __name__ == "__main__":
    unittest.main()
