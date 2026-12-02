import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
from kosmox import core, goldstone, routing, service, solver_run


class SolverReceipts(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder=Path(tmp.name)
        core.init_project(self.folder)
        self.work=core.create_work(self.folder,"Bounded solver")["work_id"]
        self.host="service:routing"

    def call(self,op,actor="local-user",**fields):
        return service.dispatch(self.folder,op,{"work_id":self.work,**fields},actor=actor)

    def test_return_journal_recovers_after_assessment_before_delivery(self):
        native=self.call("session.bind",runtime="main",native_id="a")
        binding=self.call("routing.bind",self.host,runtime="main",adapter_id="main",account_id="local",native_id="a",
                          source_session_id=native["session_id"],request_id="initial")
        message=self.call("routing.send",conversation_id=binding["conversation_id"],recipient_binding_id=binding["binding_id"],
                          expected_routing_revision=1,text="Does this tensor commute?",request_id="msg")
        self.call("routing.send_claim",self.host,message_id=message["message_id"],request_id="send")
        task=self.call("step.begin",title="Verify symmetry",agreement={"objective":"Check coefficients"},request_id="start")
        member={"step_id":task["step_id"],"agreement_revision":1}
        target={"runtime":"codex","adapter_id":"acp","account_id":"local","responsibility":"executor","capability":goldstone.SYMMETRY}
        self.call("plan.revise",plan_id="p",expected_revision=0,source={"text":message["text"]},objective="test",reason="test",
                  completion_standard="coefficient residual",members=[member],request_id="plan",
                  authorization={"source_message_id":message["message_id"],"coordinator_binding_id":binding["binding_id"],
                                 "max_parallel":1,"max_attempts":1,"targets":[target]})
        assignment=self.call("routing.assign",conversation_id=binding["conversation_id"],message_id=message["message_id"],**member,
                  plan_id="p",plan_revision=1,target_runtime="codex",target_adapter_id="acp",target_account_id="local",
                  responsibility="executor",capability=goldstone.SYMMETRY,request_id="assign")
        generator=np.zeros((9,9));generator[1,0]=1;generator[0,1]=-1
        data={"omega":list(range(1,10)),"state":[1]+[0]*17,"kerr":np.zeros((9,9,9,9)).tolist(),
              "generator":generator.tolist(),"schema":goldstone.REPRESENTATION,"frequency":1,"eta":.02,"ratio":.1,"phase":0}
        for key in ["uniform","odd","damping"]:
            data[key]=np.eye(9).tolist()
        source=self.folder/"model.json";source.write_bytes(json.dumps(data).encode())
        material=self.call("material.attach",path=str(source))
        ref={k:material[k] for k in ("material_id","revision")}|{"kind":"material"}
        attempt=self.call("routing.attempt",assignment_id=assignment["assignment_id"],request_id="attempt",evidence=[ref],work_revision=0)
        aid=attempt["attempt_id"]
        grant=self.call("routing.claim",self.host,attempt_id=aid,request_id="claim")
        auth={"attempt_id":aid,"claim_id":grant["claim_id"]}
        with self.assertRaises(service.ServiceError):
            self.call("operation.run_execution",self.host,**auth)
        actor=self.call("session.bind",runtime="codex",native_id="recipient")
        self.call("routing.bind",self.host,runtime="codex",native_id="recipient",source_session_id=actor["session_id"],
                  adapter_id="acp",account_id="local",attempt_id=aid,request_id="pin")
        with self.assertRaises(service.ServiceError):
            self.call("operation.run_execution",**auth)
        with self.assertRaises(service.ServiceError):
            self.call("operation.run_execution",self.host,**{**auth,"claim_id":"0"*32})
        result=self.call("operation.run_execution",self.host,**auth)
        self.assertEqual(result["status"],"succeeded")
        self.assertFalse(result["measurements"]["passed"])
        self.assertFalse(self.call("operation.recover_execution",self.host,**auth)["recovered"])
        for state in ("dispatched","accepted","running"):
            self.call("routing.observe",self.host,attempt_id=aid,state=state,receipt_ref=state,request_id=state)
        original=routing.dispatch
        def fail_result(folder,op,*args,**kwargs):
            if op=="routing.result":
                raise OSError("process crashed between independent commits")
            return original(folder,op,*args,**kwargs)
        with patch.object(routing,"dispatch",side_effect=fail_result),self.assertRaisesRegex(service.ServiceError,"between independent commits"):
            self.call("operation.assess_execution",self.host,**auth,text="Unequal frequencies break the assumed symmetry.",execution_id="a"*32)
        saved=self.call("assessment.get",step_id=task["step_id"])
        self.assertEqual(saved["assessment_revision"],1)
        with patch.object(goldstone,"solve",side_effect=AssertionError("solver ran twice")):
            recovered=self.call("operation.recover_execution",self.host,**auth)
        self.assertEqual(recovered["assessment"]["event_id"],saved["event_id"])
        self.assertEqual(recovered["routed"]["attempt_id"],aid)
        self.assertEqual(core.show(self.folder,self.work)["runs"],[result["run_id"]])
        self.assertEqual(self.call("plan.get",plan_id="p")["budget"]["spent"],1)


if __name__=="__main__":
    unittest.main()
