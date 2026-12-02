"""Kill coordinator clients on both sides of the Harbor/plan write boundary."""
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from kosmox import core, service


CHILD = """
import json
import os
import sys
from pathlib import Path
from kosmox import continuation, service
project, mode, op = sys.argv[1:]
envelope = json.load(sys.stdin)
if mode == "before-harbor":
    original = continuation._apply
    def before(folder, db, work, scope, pid, workspace):
        with continuation.routing_store.transaction(db, scope, write=False) as store:
            if any(row["state"] == "pending" for row in store.rows("coord_intent")):
                os._exit(79)
        return original(folder, db, work, scope, pid, workspace)
    continuation._apply = before
elif mode == "after-harbor":
    original = continuation.step_agreement.dispatch
    def after(folder, op, args, *etc, **kwargs):
        receipt = original(folder, op, args, *etc, **kwargs)
        if op == "step.begin":
            os._exit(79)
        return receipt
    continuation.step_agreement.dispatch = after
try:
    value = service.dispatch(Path(project), op, envelope["args"], actor=envelope["actor"],
                             session_origin_ref=envelope.get("origin"))
    print(json.dumps({"result":value}))
except service.ServiceError as exc:
    print(json.dumps({"error":exc.code}))
"""


class ContinuationRecoveryTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        core.init_project(self.folder)
        self.work = core.create_work(self.folder, "Interpret calibration")["work_id"]
        self.first = self.origin("model-one")
        self.bound = self.bind(self.first, "first")
        self.source = "Check calibration."
        self.message = self.call("routing.send", conversation_id=self.bound["conversation_id"],
                                 recipient_binding_id=self.bound["binding_id"], expected_routing_revision=1,
                                 request_id="msg", text=self.source)["message_id"]
        self.call("routing.send_claim", actor="service:routing", message_id=self.message, request_id="sent")
        self.step = self.call("step.begin", title="Compare sensor", agreement={"objective":"Compare with baseline"},
                              assessment_required=True, request_id="step")["step_id"]
        self.members = [{"step_id":self.step,"agreement_revision":1}]
        self.revision(0,self.bound["binding_id"])

    def call(self, op, *, actor="local-user", origin=None, **args):
        return service.dispatch(self.folder, op, {"work_id":self.work,**args},
                                actor=actor, session_origin_ref=origin)

    def origin(self, native_id):
        row = self.call("session.bind", runtime="codex", native_id=native_id)
        return {key:row[key] for key in ("runtime","native_id","session_id")}

    def bind(self, origin, request, **fields):
        return self.call("routing.bind", actor="service:routing", runtime=origin["runtime"],
                         native_id=origin["native_id"], source_session_id=origin["session_id"],
                         adapter_id="acp",account_id="primary", request_id=request,**fields)

    def revision(self, old, binding):
        return self.call("plan.revise", plan_id="calibrate", source={"text":self.source}, objective="Calibrate",
                         completion_standard="State the limits", reason="Choose the coordinator", expected_revision=old,
                         request_id=f"plan-{old}", members=self.members, authorization={
                             "coordinator_binding_id":binding, "source_message_id":self.message,
                             "max_attempts":10,"max_parallel":2,
                             "targets":[{"runtime":"codex","adapter_id":"acp","account_id":"primary","responsibility":"reviewer"}]})

    def process(self, op, *, mode="normal", origin=None, **args):
        native = origin or self.first
        payload = {"actor":"harness:"+native["runtime"],"origin":native,
                   "args":{"work_id":self.work,"plan_id":"calibrate",**args}}
        child = subprocess.run([sys.executable, "-B", "-c", CHILD, str(self.folder), mode, op],
                               input=json.dumps(payload), capture_output=True, encoding="utf-8", timeout=30)
        if mode != "normal":
            self.assertEqual(child.returncode, 79, child.stderr + child.stdout)
            return
        self.assertEqual(child.returncode, 0, child.stderr)
        return json.loads(child.stdout)

    def claim(self, request="claim"):
        return self.process("coordination.claim",request_id=request)["result"]

    def appending(self, lease):
        return dict(token=lease["token"], expected_revision=lease["revision"], request_id="append",
                    action="append", reason="Check a second reference for drift",
                    tasks=[{"title":"Test standard B","agreement":{"objective":"Compare standard B"}},
                           {"title":"Test standard C","agreement":{"objective":"Compare standard C"}}])

    def crashed_append(self, mode, intermediate_tasks):
        lease = self.claim()
        fields = self.appending(lease)
        self.process("coordination.decide",mode=mode, **fields)
        self.assertEqual(len(self.call("step.list")["steps"]), intermediate_tasks)
        before = self.process("coordination.get")["result"]
        self.assertEqual(len(before["decisions"]), 1)
        self.assertEqual(before["budget"]["spent"], 1)
        self.assertEqual(before["appends"][0]["state"],"pending")
        result = self.process("coordination.decide", **fields)["result"]
        replay = self.process("coordination.decide", **fields)["result"]
        self.assertEqual(replay, result)
        self.assertEqual(result["append_state"], "applied")
        task_ids = {row["step_id"] for row in result["tasks"]}
        plan = self.call("plan.get", plan_id="calibrate")
        self.assertEqual((len(task_ids),plan["revision"]),(2,2))
        self.assertEqual({row["step_id"] for row in plan["members"]}, {self.step} | task_ids)
        self.assertEqual(len(self.call("step.list")["steps"]),3)
        self.assertEqual(self.process("coordination.get")["result"]["budget"]["spent"],1)

    def test_process_exit_after_durable_decision(self):
        self.crashed_append("before-harbor", 1)

    def test_process_exit_after_first_of_two_harbor_writes(self):
        self.crashed_append("after-harbor", 2)

    def test_revised_plan_preserves_only_the_harbor_task_created_before_exit(self):
        lease = self.claim()
        fields = self.appending(lease)
        self.process("coordination.decide", mode="after-harbor", **fields)
        originals = {row["step_id"] for row in self.call("step.list")["steps"]}
        self.assertEqual(len(originals), 2)
        self.revision(1, self.bound["binding_id"])
        result = self.process("coordination.decide", **fields)["result"]
        self.assertEqual(result["append_state"], "needs_revision")
        self.assertEqual({row["step_id"] for row in result["tasks"]}, originals - {self.step})
        self.assertEqual({row["step_id"] for row in self.call("step.list")["steps"]}, originals)
        self.assertEqual(len(self.call("plan.get", plan_id="calibrate")["members"]), 1)

    def test_same_id_claim_has_a_single_external_dispatch_owner(self):
        with ThreadPoolExecutor(max_workers=2) as pool:
            receipts = list(pool.map(lambda _: self.claim(), range(2)))
        self.assertCountEqual([row["claimed"] for row in receipts], [False, True])
        owner = next(row for row in receipts if row["claimed"])
        self.assertFalse(any(row.get("token") for row in receipts if not row["claimed"]))
        self.assertEqual(self.process("coordination.get")["result"]["budget"]["reserved"], 1)
        self.process("coordination.decide", expected_revision=1,token=owner["token"],
                     request_id="wait",action="wait",reason="Need the empirical reading")
        self.assertFalse(self.claim()["claimed"])

    def test_changed_coordinator_fences_both_old_binding_and_token(self):
        old = self.claim()
        other = self.origin("model-two")
        replacement = self.bind(other,"second",conversation_id=self.bound["conversation_id"])
        self.revision(1,replacement["binding_id"])
        action = dict(token=old["token"],expected_revision=1,request_id="stale",action="wait",reason="Need verification")
        self.assertEqual(self.process("coordination.decide",**action)["error"],"FORBIDDEN")
        self.assertEqual(self.process("coordination.decide",origin=other,**action)["error"],"CONFLICT")
        fresh = self.process("coordination.claim", origin=other, request_id="fresh")["result"]
        self.assertTrue(fresh["claimed"])
        self.assertNotEqual(fresh["token"],old["token"])
        self.assertEqual(self.process("coordination.get",origin=other)["result"]["budget"]["spent"],1)

    def test_failed_attempt_wakes_coordinator_without_starting_another_execution(self):
        lease = self.claim()
        assignment = self.call("routing.assign", conversation_id=self.bound["conversation_id"],
            message_id=self.message, step_id=self.step, agreement_revision=1,
            target_runtime="codex", target_adapter_id="acp", target_account_id="primary",
            plan_id="calibrate", plan_revision=1, request_id="review-assignment")
        attempt = self.call("routing.attempt", assignment_id=assignment["assignment_id"], work_revision=0,
                            evidence=[], request_id="review-attempt")
        self.process("coordination.decide", expected_revision=1, token=lease["token"], action="wait",
                     request_id="await-review", reason="Wait for the assigned reviewer")
        self.call("routing.claim", actor="service:routing", attempt_id=attempt["attempt_id"], request_id="host-got")
        self.call("routing.observe", actor="service:routing", attempt_id=attempt["attempt_id"], state="failed",
                  confirmed_not_sent=True, receipt_ref="account-not-configured", request_id="failed-review")
        follow = self.claim("review-failed")
        self.assertEqual([(e["kind"],e["state"]) for e in follow["events"]], [("attempt","failed")])
        self.assertEqual(len(self.call("routing.get")["attempts"]), 1)

    def test_discussion_waits_for_a_human_even_after_new_assessment(self):
        claim = self.claim()
        response = self.process("coordination.decide", expected_revision=1,token=claim["token"],action="discuss",
                                request_id="scope-change",reason="A cryogenic run would exceed the original question.")
        self.assertIn("result",response)
        self.call("step.assess",step_id=self.step,agreement_revision=1,expected_assessment_revision=0,
                  body="Reference observation is still unavailable.",scope="Current data",limitations="No acquisition",
                  evidence=[],status="interrupted",request_id="assessment")
        self.assertFalse(self.claim("unexpected-wake")["claimed"])
        current = self.call("plan.get",plan_id="calibrate")
        self.revision(current["revision"],self.bound["binding_id"])
        self.assertTrue(self.claim("explicit-resume")["claimed"])

    def test_invalid_prerequisite_does_not_consume_the_observation_or_create_work(self):
        claim = self.claim()
        fields = self.appending(claim)
        fields["tasks"][0]["depends_on"] = [{"step_id":self.step,"agreement_revision":1,"check_id":"0"*32}]
        result = self.process("coordination.decide", **fields)
        self.assertIn("error", result)
        self.assertEqual(len(self.call("step.list")["steps"]),1)
        current = self.process("coordination.get")["result"]
        self.assertFalse(current["decisions"])
        self.assertEqual(current["budget"]["spent"],0)
        self.assertTrue(current["pending"])
