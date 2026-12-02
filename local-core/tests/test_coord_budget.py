import json
import subprocess
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from kosmox import core, service


HOST = "service:routing"


class PlanDispatchTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        core.init_project(self.root)
        self.work = core.create_work(self.root, "Compare controls")["work_id"]
        native = self.call("session.bind", runtime="main", native_id="initial")
        self.origin = {k:native[k] for k in ("runtime","native_id","session_id")}
        binding = self.call("routing.bind", actor=HOST, runtime="main", adapter_id="main", account_id="one",
                            native_id="initial", source_session_id=native["session_id"], request_id="bind")
        self.cid = binding["conversation_id"]
        msg = self.call("routing.send", conversation_id=self.cid,recipient_binding_id=binding["binding_id"],
                        expected_routing_revision=1,text="What explains the discrepancy?",request_id="message")
        self.message = msg["message_id"]
        self.call("routing.send_claim", actor=HOST,message_id=self.message, request_id="submitted")
        self.target = dict(runtime="codex",adapter_id="acp",account_id="local",responsibility="reviewer")
        self.grant = dict(coordinator_binding_id=binding["binding_id"],source_message_id=self.message,
                          max_parallel=1,max_attempts=1,targets=[self.target])
        self.base = dict(plan_id="plan",source={"text":msg["text"]},objective="Locate the cause",reason="Need controls",
                         completion_standard="State which explanation fits the controls")

    def call(self,op,actor="local-user",**fields):
        return service.dispatch(self.root,op,{"work_id":self.work,**fields},actor=actor)

    def revise(self,members,rev=0,**more):
        return self.call("plan.revise",**self.base,expected_revision=rev,request_id="rev"+str(rev),
                         members=members,**({"authorization":self.grant} if not rev else {}),**more)

    def task(self,title):
        step=self.call("step.begin",title=title,agreement={"objective":title},request_id=title)
        return {"step_id":step["step_id"],"agreement_revision":1}

    def assign(self,member,rev=1,request=None,**extra):
        fields={"target_runtime":"codex","target_adapter_id":"acp","target_account_id":"local",
                **member,"responsibility":"reviewer",**extra}
        return self.call("routing.assign",conversation_id=self.cid,message_id=self.message,
                         request_id=request or "assign-"+member["step_id"],plan_id="plan",plan_revision=rev,**fields)

    def attempt(self,member,rev=1):
        a=self.assign(member,rev)
        return self.call("routing.attempt",assignment_id=a["assignment_id"],request_id="new"+a["assignment_id"],
                         work_revision=0,evidence=[])["attempt_id"]

    def claim_process(self,attempt):
        req={"api":1,"id":1,"op":"routing.claim","args":{"work_id":self.work,"attempt_id":attempt,"request_id":"claim"+attempt}}
        done=subprocess.run([sys.executable,"-B","-m","kosmox","api",str(self.root),"--actor",HOST],
                            input=json.dumps(req)+"\n",capture_output=True,encoding="utf-8",check=True,timeout=20)
        return json.loads(done.stdout)

    def usage(self):
        return self.call("plan.get",plan_id="plan")["budget"]

    def test_two_processes_contend_for_last_unit_and_release_only_on_unsent_receipt(self):
        a,b=self.task("compute"),self.task("review")
        self.revise([a,b])
        attempts=[self.attempt(m) for m in (a,b)]
        with ThreadPoolExecutor(2) as pool:
            outcomes=list(pool.map(self.claim_process,attempts))
        self.assertCountEqual([row["ok"] for row in outcomes],[True,False])
        granted=next(row["data"]["attempt_id"] for row in outcomes if row["ok"])
        pending=next(attempt for attempt in attempts if attempt!=granted)
        self.assertEqual(self.usage()["reserved"],1)
        self.call("routing.observe",actor=HOST,attempt_id=granted,state="unknown",request_id="lost")
        self.assertFalse(self.claim_process(pending)["ok"])
        self.call("routing.observe",actor=HOST,attempt_id=granted,state="failed",request_id="never-sent",
                  receipt_ref="transport-settings-invalid",confirmed_not_sent=True)
        self.assertTrue(self.claim_process(pending)["ok"])
        self.call("routing.observe",actor=HOST,attempt_id=pending,state="dispatched",request_id="send",receipt_ref="sent")
        with self.assertRaises(service.ServiceError):
            self.call("routing.observe",actor=HOST,attempt_id=pending,state="failed",request_id="false-unsent",
                      receipt_ref="invalid",confirmed_not_sent=True)
        for key in ["cancelled","duplicate-terminal"]:
            self.call("routing.observe",actor=HOST,attempt_id=pending,state="cancelled",request_id=key,receipt_ref="cancelled")
        usage=self.usage()
        self.assertEqual((usage["reserved"],usage["spent"],usage["available"]),(0,1,0))

    def test_independent_append_preserves_pending_claim_and_original_revision(self):
        a=self.task("numerical")
        self.revise([a])
        aid=self.attempt(a)
        b=self.task("theoretical")
        self.revise([a,b],1)
        grant=self.claim_process(aid)["data"]
        self.assertEqual((grant["assigned_plan_revision"],grant["claimed_plan_revision"]),(1,2))
        mapping=self.assign(a,2,request="same-duty-another-key")
        self.assertEqual(grant["assignment_id"],mapping["assignment_id"])

    def test_authority_cannot_be_bypassed_by_assigning_task_without_plan(self):
        a=self.task("numerical")
        self.revise([a])
        kwargs=dict(conversation_id=self.cid,message_id=self.message,**a,target_runtime="codex",
                    target_adapter_id="acp",target_account_id="other",request_id="unauthorized")
        with self.assertRaisesRegex(service.ServiceError,"outside plan authority"):
            self.call("routing.assign",**kwargs,plan_id="plan",plan_revision=1)
        with self.assertRaisesRegex(service.ServiceError,"Supply the plan"):
            self.call("routing.assign",**kwargs)
        with self.assertRaisesRegex(service.ServiceError,"coordinator"):
            service.dispatch(self.root,"plan.revise",{"work_id":self.work,**self.base,"expected_revision":1,
                             "members":[a],"request_id":"escape"},actor="harness:main",session_origin_ref=self.origin)

    def test_executor_keeps_method_version_and_rejects_a_changed_release_at_claim(self):
        from unittest.mock import patch
        from kosmox import goldstone
        a=self.task("Compute")
        target={**self.target, "responsibility":"executor", "capability":goldstone.SYMMETRY}
        self.grant["targets"]=[target]
        opened=self.revise([a])
        fixed=opened["authorization"]["targets"][0]["release_id"]
        duty=self.assign(a,responsibility="executor",capability=goldstone.SYMMETRY)
        attempt=self.call("routing.attempt",assignment_id=duty["assignment_id"],request_id="start",work_revision=0,evidence=[])
        self.assertEqual(attempt["release_id"],fixed)
        with patch.object(goldstone, "catalog", return_value=[]):
            grant=self.call("routing.claim",actor=HOST,attempt_id=attempt["attempt_id"],request_id="claim")
        self.assertEqual((grant["claimed"],grant["blocked_reason"]),(False,"method_release_changed"))
        self.assertEqual(self.usage()["available"],1)

    def test_negative_assessment_unblocks_synthesis_without_passing_a_check(self):
        a,b=self.task("Symmetry"),self.task("Explain observations")
        dependency={**a,"require_assessment":True}
        members=[a,{**b,"depends_on":[dependency]}]
        self.revise(members)
        self.assertIn(b["step_id"],self.call("plan.get",plan_id="plan")["view"]["blocked"])
        self.call("step.check",**a,observed="Fixed term broke symmetry",verdict="failed",request_id="negative")
        self.call("step.assess",**a,body="Symmetry fails under the fixed term",scope="specified model",
                           limitations="Other models untested",evidence=[],expected_assessment_revision=0,
                           status="completed",request_id="assess")
        self.assertIn(b["step_id"],self.call("plan.get",plan_id="plan")["view"]["ready"])
        self.call("step.assess",**b,body="No symmetry proof",scope="specified model",limitations="Numerical check pending",
                  evidence=[],expected_assessment_revision=0,status="completed",request_id="assess-b")
        refs=[{"kind":"assessment",**m,"assessment_revision":1} for m in [a,b]]
        self.revise(members,1,status="concluded",synthesis=refs,conclusion="The assumed symmetry is absent.")
        self.assertEqual(self.call("plan.get",plan_id="plan")["synthesis"],refs)
