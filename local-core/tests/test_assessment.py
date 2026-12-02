import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from kosmox import assessment, core, service, step_agreement


class AssessmentTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        core.init_project(self.folder)
        self.work = core.create_work(self.folder, "Compare the boundary conditions")["work_id"]
        self.step = self.call("step.begin", title="Check symmetry", agreement={"objective": "Is translation continuous?"},
                              assessment_required=True, request_id="open")["step_id"]
        observed = self.call("step.check", step_id=self.step, agreement_revision=1, observed="Edge translates differently",
                             verdict="failed", request_id="edge")
        self.report = dict(step_id=self.step, agreement_revision=1, expected_assessment_revision=0,
                           body="The boundary breaks translation symmetry.", scope="Finite interval",
                           evidence=[{"kind":"step", "step_id":self.step, "revision":1, "check_id":observed["check_id"]}],
                           limitations="Other boundaries were not tested.", request_id="final")
        self.markdown = self.folder / ".kosmox" / "works" / self.work / "research" / "steps" / self.step / "assessment.md"

    def call(self, op, *, actor="local-user", origin=None, work=None, **fields):
        return service.dispatch(self.folder, op, dict(work_id=work or self.work, **fields), actor=actor,
                                session_origin_ref=origin)

    def test_counterevidence_closes_and_revisions_do_not_change_original_closure(self):
        with self.assertRaisesRegex(service.ServiceError, "assessment"):
            self.call("step.end", step_id=self.step, expected_revision=1, status="completed", outcome="Skip", request_id="skip")
        first = self.call("step.assess", **self.report, status="completed")
        self.assertEqual(first["assessment_revision"], 1)
        self.assertEqual(self.call("step.read", step_id=self.step)["end"]["event_id"], first["event_id"])
        self.assertEqual(self.markdown.read_bytes(), first["body"].encode())
        second = self.call("step.assess", **{**self.report, "body":"Counterexample under one boundary.",
                                             "request_id":"edit", "expected_assessment_revision":1})
        self.assertFalse(second["closes_task"])
        self.assertEqual(second["status"], "completed")
        self.assertEqual(self.call("assessment.get", step_id=self.step, assessment_revision=1)["body"], first["body"])
        self.assertEqual(self.call("step.read", step_id=self.step)["end"]["event_id"], first["event_id"])
        self.assertEqual(self.call("assessment.get", step_id=self.step)["assessment_revision"], 2)
        with self.assertRaisesRegex(service.ServiceError, "current agreement and assessment"):
            self.call("step.assess", **{**self.report, "request_id":"stale"})
        page = self.call("assessment.outbox", limit=1)
        self.assertTrue(page["truncated"])
        tail = self.call("assessment.outbox", after=page["next_cursor"])
        self.assertEqual([page["events"][0]["event_id"], tail["events"][0]["event_id"]],
                         [first["event_id"], second["event_id"]])
        self.assertFalse(self.call("assessment.outbox", after=tail["next_cursor"])["events"])

    def test_after_commit_failure_replays_once_and_keeps_a_local_edit(self):
        with patch.object(assessment, "project", side_effect=OSError("disk unavailable")), self.assertRaises(service.ServiceError):
            self.call("step.assess", **self.report, status="completed")
        stored = self.call("assessment.get", step_id=self.step)
        self.assertTrue(stored["closes_task"])
        recovered = self.call("step.assess", **self.report, status="completed")
        self.assertEqual((recovered["event_id"],recovered["projection"]), (stored["event_id"], "saved"))
        self.markdown.unlink()
        self.call("step.assess", **self.report, status="completed")
        self.assertEqual(self.markdown.read_bytes(), self.report["body"].encode())
        self.markdown.write_bytes(b"Local unpublished revision")
        rest = self.call("step.assess", **{**self.report, "request_id":"edit", "body":"A supported revision",
                                           "expected_assessment_revision":1})
        self.assertEqual(rest["projection"], "local_edits")
        self.assertEqual(self.markdown.read_bytes(), b"Local unpublished revision")
        self.assertEqual(len(self.call("assessment.outbox")["events"]), 2)

    def test_only_fixed_evidence_in_this_work_and_bound_executor_can_submit(self):
        other = core.create_work(self.folder, "Other project work")["work_id"]
        upstream = self.call("step.begin", work=other, title="Other run", agreement={"objective":"Other"}, request_id="other")
        with self.assertRaises(service.ServiceError):
            self.call("step.assess", **{**self.report,"evidence":[{"kind":"step","step_id":upstream["step_id"],"revision":1}]})
        self.assertFalse(self.call("assessment.outbox")["events"])
        native = self.call("session.bind", runtime="codex", native_id="not-assigned")
        origin = {k:native[k] for k in ("runtime","native_id","session_id")}
        with self.assertRaisesRegex(service.ServiceError,"bound executor"):
            self.call("step.assess", **self.report, actor="harness:codex", origin=origin)
        self.call("step.assess", **self.report)
        self.assertFalse(self.call("assessment.outbox", work=other)["events"])
        with self.assertRaisesRegex(service.ServiceError,"unavailable"):
            self.call("assessment.get", step_id=self.step, work=other)

    def test_native_executor_owns_assessment_while_coordinator_controls_agreement(self):
        def native(name):
            row = self.call("session.bind", runtime=name, native_id="native-" + name)
            return {k:row[k] for k in ("runtime","native_id","session_id")}

        host = "service:routing"
        source, executor, other = [native(x) for x in ("opencode", "codex", "other")]
        bound = self.call("routing.bind", actor=host, runtime="opencode", native_id=source["native_id"],
                          source_session_id=source["session_id"], account_id="default", adapter_id="acp", request_id="bind")
        message = self.call("routing.send", conversation_id=bound["conversation_id"], recipient_binding_id=bound["binding_id"],
                            expected_routing_revision=1, text="Test symmetry", request_id="question")
        self.call("routing.send_claim", actor=host, message_id=message["message_id"], request_id="submit")
        target = {"runtime":"codex", "adapter_id":"acp", "account_id":"default", "responsibility":"executor",
                  "capability":"floquet.goldstone.symmetry"}
        plan = self.call("plan.revise", plan_id="test", source={"text":"Test symmetry"}, objective="Test symmetry",
                         reason="Compare", completion_standard="Record observations", expected_revision=0,
                         members=[{"step_id":self.step,"agreement_revision":1}], request_id="plan",
                         authorization={"source_message_id":message["message_id"],"coordinator_binding_id":bound["binding_id"],
                                        "max_attempts":1,"max_parallel":1,"targets":[target]})
        assignment = self.call("routing.assign", actor=host, conversation_id=bound["conversation_id"], message_id=message["message_id"],
                               step_id=self.step, agreement_revision=1, target_runtime="codex", target_account_id="default",
                               target_adapter_id="acp", responsibility="executor", capability="floquet.goldstone.symmetry",
                               plan_id=plan["plan_id"],plan_revision=1,request_id="assign")
        task = self.call("routing.attempt", actor=host, assignment_id=assignment["assignment_id"], work_revision=0,
                         evidence=[], request_id="attempt")
        attempt = task["attempt_id"]
        self.call("routing.claim", actor=host, attempt_id=attempt, request_id="claim")
        self.call("routing.bind", actor=host, runtime="codex", native_id=executor["native_id"],
                  source_session_id=executor["session_id"], account_id="default", adapter_id="acp",
                  attempt_id=attempt, request_id="bound-attempt")
        self.call("routing.observe", actor=host, attempt_id=attempt, state="running", receipt_ref="native:started", request_id="run")
        for who in (other, source):
            with self.assertRaises(service.ServiceError) as err:
                self.call("step.assess", actor="harness:"+who["runtime"], origin=who, attempt_id=attempt, **self.report)
            self.assertEqual(err.exception.code, "FORBIDDEN")
        revised = dict(step_id=self.step, expected_revision=1, reason="Change method", request_id="modify",
                       agreement={"objective":"Is translation continuous?", "check_method":"Repeat on a larger grid"})
        with self.assertRaisesRegex(service.ServiceError, "responsible coordinator"):
            self.call("step.revise", actor="harness:codex",origin=executor,**revised)
        with self.assertRaisesRegex(service.ServiceError, "scope"):
            self.call("step.revise", actor="harness:opencode",origin=source,
                      **{**revised,"agreement":{"objective":"Start a new project"}})
        ok = self.call("step.assess", actor="harness:codex", origin=executor, attempt_id=attempt, **self.report)
        self.assertEqual(ok["session_ref"],executor)
        bumped = self.call("step.revise", actor="harness:opencode",origin=source,**revised)
        self.assertEqual(bumped["revision"],2)
        with self.assertRaises(service.ServiceError):
            self.call("step.assess", actor="harness:codex", origin=executor, attempt_id=attempt,
                      **{**self.report,"agreement_revision":2,"expected_assessment_revision":1,"request_id":"late"})

    def test_assessment_projection_refuses_hardlinked_manuscript(self):
        protected = self.folder / "researcher.md"
        protected.write_bytes(b"Private draft")
        try:
            os.link(protected, self.markdown)
        except OSError as exc:
            self.skipTest(str(exc))
        with self.assertRaisesRegex(service.ServiceError, "multiple links"):
            self.call("step.assess", **self.report)
        self.assertEqual(protected.read_bytes(), b"Private draft")
        self.assertEqual(self.call("assessment.get", step_id=self.step)["assessment_revision"], 1)

    def test_read_old_project_before_harbor_is_used(self):
        fresh = self.folder / "legacy"
        core.init_project(fresh)
        work = core.create_work(fresh, "No Tasks")["work_id"]
        self.assertEqual(service.dispatch(fresh, "assessment.outbox", {"work_id":work})["events"], [])
        with self.assertRaises(service.ServiceError) as missing:
            service.dispatch(fresh, "assessment.get", {"work_id":work, "step_id":"a"*32})
        self.assertEqual(missing.exception.code, "NOT_FOUND")
        self.assertFalse((fresh / ".kosmox" / step_agreement.DB_NAME).exists())
