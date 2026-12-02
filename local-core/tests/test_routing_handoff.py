import json
import tempfile
import unittest
from pathlib import Path
from kosmox import core, service, transport


class HandoffTests(unittest.TestCase):
    def test_precise_handoff_is_bound_to_recipient_and_fixed_revision(self):
        with tempfile.TemporaryDirectory() as folder:
            project = Path(folder)
            core.init_project(project)
            work = core.create_work(project, "Investigate a measurement")["work_id"]
            def call(op, **fields):
                return service.dispatch(project,op,{"work_id":work,**fields},actor="service:routing")
            def bind(runtime, native, connection, **fields):
                registered = call("session.bind",runtime=runtime,native_id=native,connection_id=connection)
                return call("routing.bind",runtime=runtime,adapter_id=runtime,account_id="default",native_id=native,
                            source_session_id=registered["session_id"],request_id="bind-"+runtime,**fields)
            first = bind("opencode","initial","a"*32)
            cid = first["conversation_id"]
            second = bind("codex","next","b"*32,conversation_id=cid)
            msg = call("routing.send",conversation_id=cid,recipient_binding_id=first["binding_id"],
                       expected_routing_revision=1,request_id="question",text="Which observation is reproducible?")
            call("routing.send_claim",message_id=msg["message_id"],request_id="initial-send")
            path = project / "observation.json"
            path.write_text('{"x":3,"unselected":"omitted-neighbor"}',encoding="utf-8")
            material = call("material.attach",path=str(path))
            ref = {"kind":"material","material_id":material["material_id"],"revision":material["revision"],"locator":"/x"}
            continuation = {"source_message_id":msg["message_id"],"work_revision":0,"blocker":"Need a second instrument",
                            "next_action":"Repeat the reading","evidence":[ref]}
            report = call("routing.handoff",conversation_id=cid,expected_routing_revision=1,
                          recipient_binding_id=second["binding_id"],continuation=continuation,request_id="transfer")
            self.assertEqual(report["routing_revision"],2)
            path.write_text('{"x":7}',encoding="utf-8")
            def recall(runtime, connection):
                return transport.call_tool(project,work,"kosmox_route_recall",{"conversation_id":cid},connection,runtime)
            saved = recall("codex","b"*32)["handoff"]["continuation"]
            self.assertEqual(saved["selected_evidence"][0]["value"],{"/x":3})
            self.assertNotIn("omitted-neighbor", json.dumps(saved))
            self.assertEqual(saved["work_revision"],0)
            self.assertEqual(saved["question"]["text"],msg["text"])
            self.assertIsNone(recall("opencode","a"*32)["handoff"])
            with self.assertRaises(service.ServiceError):
                recall("codex","a"*32)
