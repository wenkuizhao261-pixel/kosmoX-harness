from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from kosmox import core, plans, routing_store, service
from kosmox.routing_context import select_text


class CoordinationPlanTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        core.init_project(self.root)
        self.w = core.create_work(self.root, "Investigate a discrepancy")["work_id"]

    def call(self, op, **args):
        return service.dispatch(self.root, op, {"work_id":self.w, **args})

    def task(self, key):
        return self.call("step.begin", title=key, request_id=key, agreement={"objective":key})["step_id"]

    def base(self, members):
        return dict(plan_id="compare", expected_revision=0, request_id="open-plan",
                    source={"text":"Why do the two programs disagree?"}, objective="Compare identical inputs",
                    completion_standard="Bound a reproducible discrepancy", reason="Establish controls", members=members)

    def test_dependency_results_versions_handoff_and_replay(self):
        self.assertEqual(self.call("plan.list")["plans"], [])
        self.assertFalse((self.root/".kosmox"/routing_store.NAME).exists())
        a,b = self.task("Build reference"), self.task("Compare results")
        rows = [{"step_id":a,"agreement_revision":1},{"step_id":b,"agreement_revision":1,
                 "depends_on":[{"step_id":a,"agreement_revision":1,"require_check":True}]}]
        args = self.base(rows)
        rev1 = self.call("plan.revise", **args)
        self.assertEqual(self.call("plan.revise", **args), rev1)
        first = self.call("plan.get", plan_id="compare")
        self.assertEqual(first["view"]["ready"], [a])
        self.assertIn(b, first["view"]["blocked"])
        check = self.call("step.check",step_id=a,agreement_revision=1,verdict="passed",
                          observed="The reference uses the specified input",request_id="reference-ok")
        self.call("step.end", step_id=a,expected_revision=1,status="completed",outcome="Reference fixed",request_id="end")
        dep={**rows[1]["depends_on"][0],"check_id":check["check_id"]}
        current={**args,"request_id":"add-check","expected_revision":1,
                 "reason":"Reference checked","members":[rows[0],{**rows[1],"depends_on":[dep]}]}
        self.call("plan.revise", **current)
        self.assertEqual(self.call("plan.get", plan_id="compare")["view"]["ready"], [b])
        self.assertEqual(self.call("plan.get",plan_id="compare",revision=1)["members"],rev1["members"])
        self.assertEqual(plans.member_at(self.root,self.w,"compare",2,b,1)["revision"],2)
        self.assertEqual(self.call("plan.revise", **args), rev1)
        with self.assertRaisesRegex(service.ServiceError,"current plan revision"):
            self.call("plan.revise", **{**args,"request_id":"stale"})
        with self.assertRaisesRegex(service.ServiceError,"bounded statement"):
            self.call("plan.revise", **{**current,"expected_revision":2,"request_id":"early","status":"concluded"})
        self.assertEqual(self.call("work.state")["revision"],0)

    def test_dispatch_waits_for_plan_controls_and_rechecks_before_sending(self):
        a, b, c = self.task("Calibrate"), self.task("Generate"), self.task("Compare")
        members = [{"step_id": s, "agreement_revision": 1} for s in (a, b, c)]
        members[1]["depends_on"] = [{**members[0], "require_check": True}]
        members[2]["depends_on"] = [{"step_id": b, "agreement_revision": 1}]
        args = self.base(members)
        self.call("plan.revise", **args)
        # B closed independently, but C still depends on missing evidence from A.
        self.call("step.end", step_id=b, expected_revision=1, status="completed",
                  outcome="Generated outside the plan", request_id="close-b")
        self.assertIn(c, self.call("plan.get", plan_id="compare")["view"]["blocked"])
        binding = self.call("routing.bind", runtime="opencode", adapter_id="native", account_id="local",
                            native_id="source", request_id="bind")
        message = self.call("routing.send", conversation_id=binding["conversation_id"],
                            recipient_binding_id=binding["binding_id"], expected_routing_revision=1,
                            text="Compare the calibrated results", request_id="send")
        assignment = dict(conversation_id=binding["conversation_id"], message_id=message["message_id"],
                          target_runtime="codex", target_adapter_id="acp", target_account_id="local",
                          step_id=c, agreement_revision=1, plan_id="compare")
        assigned = self.call("routing.assign", **assignment, plan_revision=1, request_id="assign-before-control")
        attempt = dict(work_revision=0, evidence=[], assignment_id=assigned["assignment_id"])
        with self.assertRaisesRegex(service.ServiceError, "unresolved dependencies"):
            self.call("routing.attempt", **attempt, request_id="before-control")
        check = self.call("step.check", step_id=a, agreement_revision=1, verdict="passed",
                          observed="Control within tolerance", request_id="control")
        self.call("step.end", step_id=a, expected_revision=1, status="completed",
                  outcome="Control checked", request_id="close-a")
        members[1]["depends_on"][0]["check_id"] = check["check_id"]
        self.call("plan.revise", **{**args, "expected_revision": 1, "request_id": "pin-control"})
        assigned = self.call("routing.assign", **assignment, plan_revision=2, request_id="assign-after-control")
        attempt["assignment_id"] = assigned["assignment_id"]
        queued = self.call("routing.attempt", **attempt, request_id="enqueue")
        self.call("plan.revise", **{**args, "expected_revision": 2, "request_id": "pause", "status": "paused"})
        claimed = service.dispatch(self.root, "routing.claim", {"work_id": self.w,
                    "attempt_id": queued["attempt_id"], "request_id": "claim"}, actor="service:routing")
        self.assertFalse(claimed["claimed"])
        self.assertIn("revised", claimed["blocked_reason"])
        self.assertEqual(self.call("routing.query", attempt_id=queued["attempt_id"])["state"], "cancelled")
        self.assertEqual(self.call("routing.attempt", **attempt, request_id="enqueue"), queued)
        self.assertEqual(self.call("plan.get", plan_id="compare", revision=2)["status"], "active")

    def test_reject_foreign_cycle_and_invented_native_source(self):
        a,b=self.task("A"), self.task("B")
        left={"step_id":a,"agreement_revision":1}
        right={"step_id":b,"agreement_revision":1}
        with self.assertRaisesRegex(service.ServiceError,"cycle"):
            self.call("plan.revise",**self.base([{**left,"depends_on":[right]},{**right,"depends_on":[left]}]))
        with self.assertRaises(service.ServiceError):
            self.call("plan.revise",**self.base([{**left,"step_id":"e"*32}]))
        with self.assertRaisesRegex(service.ServiceError,"not registered"):
            self.call("plan.revise",**{**self.base([left]),"native_refs":[{"kind":"goal","text":"target","session_id":"a"*32}]})
        self.assertEqual(self.call("plan.list")["plans"],[])

    def test_material_disclosure_is_exact(self):
        text='{"public":[0,{"a/b":2}],"hidden":"excluded"}'
        self.assertEqual(select_text(text,"/public/1/a~1b"),{"/public/1/a~1b":2})
        self.assertEqual(select_text("line1\nline2\nline3","lines 2-2"),"line2")
        for loc in ("$.public.*", "/missing", "/public/00", "lines 2-100", "free text locator"):
            with self.subTest(loc=loc), self.assertRaises(service.ServiceError):
                select_text(text,loc)
