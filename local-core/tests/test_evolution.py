import json
import os
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory

from kosmox import core, service, transport


class EvolutionTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.project = Path(temp.name)
        core.init_project(self.project)
        self.work = core.create_work(self.project, "Thresholds")["work_id"]
        source = self.project / "values.csv"
        source.write_text("fold,onset\n0.6,0.8\n", encoding="utf-8")
        self.ref = self.attach(source, "row 2")

    def call(self, op, **args):
        return service.dispatch(self.project, op, {"work_id": self.work, **args})

    def attach(self, path, locator):
        pinned = self.call("material.attach", path=str(path))
        return {"kind": "material", **{k: pinned[k] for k in ("material_id", "revision")}, "locator": locator}

    def args(self, **kwargs):
        return dict(dict(request_id="observe", question="How are the thresholds ordered?",
                         kind="observation", statement="The fold precedes axial linear onset.",
                         evidence=[self.ref], source_at="2026-11-22"), **kwargs)

    def test_scoped_revisions_and_headline_survive_routine_activity(self):
        step = self.call("step.begin", title="Check thresholds", agreement={"objective": "Compare both models"},
                         request_id="open")["step_id"]
        compare = self.call("step.begin", title="Repeat", agreement={"objective": "Validate the fit"},
                            request_id="open2")["step_id"]
        self.call("step.end", step_id=step, expected_revision=1, outcome="Table recorded.",
                  request_id="closed", status="completed")
        original = self.call("evolution.record", **self.args(evidence=[self.ref,
            {"kind": "step", "step_id": step, "revision": 1}, {"kind": "step", "step_id": compare, "revision": 1}]))
        self.assertEqual(len(original["evidence"]), 3)
        self.assertEqual(original["source_at"], "2026-11-22")
        self.assertNotEqual(original["recorded_at"], original["source_at"])
        self.call("note.add", text="Legend redrawn")
        via_mcp = lambda name, args: transport.call_tool(self.project, self.work, name, args, runtime="codex")
        candidate = via_mcp("kosmox_record_change", self.args(request_id="interpret", kind="interpretation",
                            statement="Finite-amplitude preparation still needs a seed test.",
                            open_question="Which initial conditions reach the stripe?",
                            previous_change_id=original["change_id"]))
        self.assertEqual(via_mcp("kosmox_evolution", {})["headline"], original)
        self.assertEqual(candidate["standing"], "proposed")
        adopted = self.call("evolution.adopt", change_id=candidate["change_id"], request_id="clicked")
        self.assertEqual(self.call("evolution.adopt", change_id=candidate["change_id"], request_id="twice"), adopted)
        self.assertEqual((adopted["standing"], adopted["source_at"], adopted["previous_change_id"]),
                         ("adopted", "2026-11-22", candidate["change_id"]))
        review = self.call("evolution.record", **self.args(request_id="challenged", kind="challenge",
                          statement="The new repeat disagrees under the fixed condition.",
                          previous_change_id=adopted["change_id"], next_step_id=compare))
        history = via_mcp("kosmox_evolution", {})
        self.assertEqual(history["headline"]["change_id"], review["change_id"])
        self.assertEqual(history["headline"]["standing"], "needs_review")
        self.assertEqual(via_mcp("kosmox_evolution", {"change_id": original["change_id"]}), original)
        self.assertEqual(self.call("work.handoff")["headline"], history["headline"])
        self.assertTrue(any(e["kind"] == "note" for e in history["events"]))

    def test_evidence_and_adoption_boundaries(self):
        foreign = core.create_work(self.project, "Other")["work_id"]
        for patch in ({"evidence": []}, {"evidence": [{"kind": "material", "material_id": "a" * 32}]},
                      {"evidence": [{**self.ref, "revision": "f" * 64}]},
                      {"kind": "challenge"}, {"next_step_id": "b" * 32}, {"work_id": foreign},
                      {"source_at": "2026-11-00"}):
            with self.subTest(patch=patch), self.assertRaises(service.ServiceError):
                self.call("evolution.record", **self.args(**patch))
        candidate = self.args(kind="interpretation")
        with self.assertRaises(service.ServiceError):
            service.dispatch(self.project, "evolution.record", {"work_id": self.work, **candidate,
                             "adoption_quote": "yes"}, actor="harness:codex")
        proposed = transport.call_tool(self.project, self.work, "kosmox_record_change", candidate, runtime="codex")
        self.assertIsNone(self.call("research.evolution")["headline"])
        with self.assertRaises(service.ServiceError):
            service.dispatch(self.project, "evolution.adopt", {"work_id": self.work, "change_id": proposed["change_id"],
                             "request_id": "fake-click"}, actor="harness:codex")
        with self.assertRaises(service.ServiceError):
            self.call("evolution.get", work_id=foreign, change_id=proposed["change_id"])
        self.assertEqual(self.call("work.handoff")["changes"], [proposed])

    def test_a_working_agreement_alone_does_not_ground_an_observation(self):
        opened = self.call("step.begin", title="Check a working threshold",
                           agreement={"objective": "Check the measurement"}, request_id="begin")
        ref = {"kind": "step", "step_id": opened["step_id"], "revision": 1}
        with self.assertRaises(service.ServiceError):
            self.call("evolution.record", **self.args(evidence=[ref]))
        check = self.call("step.check", step_id=opened["step_id"], agreement_revision=1,
                          verdict="undetermined", observed="One part of the range was measured", request_id="check")
        closed = self.call("step.end", step_id=opened["step_id"], expected_revision=1,
                           status="completed", outcome="Range remains open", request_id="end")
        evidence = {**ref, "check_id": check["check_id"]}
        recorded = self.call("evolution.record", **self.args(evidence=[evidence]))
        self.assertEqual(recorded["evidence"][0]["check_id"], check["check_id"])
        self.assertEqual(closed["status"], "completed")

    def test_focus_and_retries(self):
        self.call("work.update", expected_revision=1, focus="How are the thresholds ordered?")
        args = self.args()
        with ThreadPoolExecutor(max_workers=4) as pool:
            entries = list(pool.map(lambda _: self.call("evolution.record", **args), range(8)))
        self.assertTrue(all(entry == entries[0] for entry in entries))
        with self.assertRaisesRegex(service.ServiceError, "different research change"):
            self.call("evolution.record", **self.args(statement="Changed"))
        second = self.call("evolution.record", **self.args(request_id="B", source_at="2026-11-23", question="Other?"))
        result = self.call("research.evolution")
        self.assertEqual([r["change_id"] for r in result["changes"]], [second["change_id"], entries[0]["change_id"]])
        self.assertEqual(result["headline"]["change_id"], entries[0]["change_id"])

    def test_attributed_adoption_requires_one_proposal_and_exact_affirmation(self):
        native = self.call("session.bind", runtime="opencode", native_id="session-a")
        proposal = self.call("evolution.record", **self.args(kind="interpretation"))
        options = dict(change_id=proposal["change_id"], request_id="submit", native_session="session-a", runtime="opencode")
        instruction = "请采纳：“" + proposal["statement"] + "”"
        for wrong in ("不" + instruction, "“" + instruction + "”", instruction + "？", "请继续",
                      "文献中写道：" + instruction, instruction + "，先不要执行"):
            with self.assertRaises(service.ServiceError):
                self.call("evolution.adopt", **options, expression=wrong)
        with self.assertRaises(service.ServiceError):
            self.call("evolution.adopt", **{**options, "native_session": "different-session"}, expression=instruction)
        duplicate = self.call("evolution.record", **self.args(kind="interpretation", request_id="other", question="Elsewhere?"))
        with self.assertRaises(service.ServiceError):
            self.call("evolution.adopt", **options, expression=instruction)
        self.call("evolution.adopt", change_id=duplicate["change_id"], request_id="explicit-button")
        adopted = self.call("evolution.adopt", **options, expression=instruction)
        self.assertEqual(adopted["adoption_quote"], instruction)
        self.assertEqual(adopted["session_ref"]["session_id"], native["session_id"])
        self.assertEqual(adopted["adoption_action"], "composer")

    @unittest.skipUnless(os.getenv("KOSMOX_FLOQUET_ARCHIVE"), "Set KOSMOX_FLOQUET_ARCHIVE to the historical project")
    def test_read_only_floquet_archive(self):
        archive = Path(os.environ["KOSMOX_FLOQUET_ARCHIVE"])
        raw = archive / "sptc_toolbox/results/zhen_open_sptc/zhen_goldstone_claim_audit_20261122/threshold_response.json"
        report = archive / "docs/research/zhen_goldstone_claim_audit_20261122.md"
        original_hashes = [core.digest(p) for p in (raw, report)]
        refs = [self.attach(report, "lines 40-49"), self.attach(raw, "$.axial_onset")]
        entry = self.call("evolution.record", **self.args(
            question="零场能否在集体 EP 工作点起振？", statement="两种截断模型在有限条纹折点处的轴向零场扰动均衰减。",
            evidence=refs, scope="九模与十七模，F=1.2，奇/均泵峰值比 0.1，各自重新定位相位。",
            open_question="有限种子的制备路径仍待验证。"))
        returned = transport.call_tool(self.project, self.work, "kosmox_handoff", {}, runtime="codex")["headline"]
        self.assertEqual(returned, entry)
        material = returned["evidence"][1]
        fixed = transport.call_tool(self.project, self.work, "kosmox_material",
                                    {k: material[k] for k in ("material_id", "revision")})
        values = json.loads(fixed["preview"])["axial_onset"]
        self.assertEqual([(v["model"], round(100 * v["eta_fold"], 6), round(100 * v["axial_linear_onset"], 6))
                          for v in values], [("nine", 0.639674, 0.798015), ("seventeen", 0.639494, 0.799021)])
        self.assertTrue(all(v["zero_field_axial_growth_at_fold"] < 0 for v in values))
        self.assertEqual(original_hashes, [core.digest(p) for p in (raw, report)])
