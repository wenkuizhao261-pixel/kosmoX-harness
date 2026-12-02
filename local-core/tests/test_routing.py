import json
import subprocess
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from kosmox import core, routing_store, service


HOST = "service:routing"


class RoutingTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        core.init_project(self.folder)
        self.work = core.create_work(self.folder, "Compare a fixed reading")["work_id"]

    def call(self, op, *, actor="local-user", work=None, **args):
        return service.dispatch(self.folder, op, {"work_id": work or self.work, **args}, actor=actor)

    def process(self, op, *, actor="local-user", **args):
        envelope = {"api": 1, "id": "request", "op": op, "args": {"work_id": self.work, **args}}
        reply = subprocess.run([sys.executable, "-B", "-m", "kosmox", "api", str(self.folder), "--actor", actor],
                               input=json.dumps(envelope) + "\n", capture_output=True,
                               text=True, encoding="utf-8", timeout=15, check=True)
        return json.loads(reply.stdout)

    def bind(self, runtime, request_id, **fields):
        return self.call("routing.bind", runtime=runtime, adapter_id="local-agent-protocol",
                         account_id="local-account", native_id="native-1", request_id=request_id, **fields)

    def conversation(self):
        source = self.bind("opencode", "primary")
        target = self.bind("codex", "delegate", conversation_id=source["conversation_id"])
        return source, target

    def send(self, source, request="send"):
        return self.call("routing.send", conversation_id=source["conversation_id"],
                         recipient_binding_id=source["binding_id"], expected_routing_revision=source["routing_revision"],
                         text="Read the reference", request_id=request)

    def assignment(self, target=None):
        source = self.bind("opencode", "primary")
        message = self.send(source)
        step = self.call("step.begin", title="Compare readings", agreement={"objective": "Read values carefully"},
                         request_id="begin")
        fields = {"target_binding_id": target["binding_id"]} if target else {
            "target_runtime": "codex", "target_adapter_id": "local-agent-protocol", "target_account_id": "local-account"}
        return self.call("routing.assign", actor=HOST, conversation_id=source["conversation_id"],
                         message_id=message["message_id"], step_id=step["step_id"], agreement_revision=1,
                         request_id="assign", **fields)

    def test_reading_legacy_work_does_not_create_store(self):
        self.assertEqual(self.call("routing.get")["conversations"], [])
        self.assertFalse((self.folder / ".kosmox" / routing_store.NAME).exists())
        native = self.call("session.bind", runtime="codex", native_id="older-native")
        self.assertEqual(native["native_id"], "older-native")
        self.assertEqual(self.call("routing.get")["bindings"], [])
        self.assertFalse((self.folder / ".kosmox" / routing_store.NAME).exists())

    def test_primary_handoff_races_with_stale_window_and_replays_original_send(self):
        source, target = self.conversation()
        first = self.send(source)
        cid = source["conversation_id"]
        changed = self.call("routing.handoff", conversation_id=cid, recipient_binding_id=target["binding_id"],
                            expected_routing_revision=1, request_id="handoff")
        self.assertEqual(changed["routing_revision"], 2)
        self.assertEqual(first, self.send(source))
        with self.assertRaises(service.ServiceError) as conflict:
            self.send(source, "other-window")
        self.assertEqual(conflict.exception.code, "CONFLICT")
        with self.assertRaises(service.ServiceError):
            self.send({**target, "routing_revision": 2})
        another_work = core.create_work(self.folder, "Unrelated")["work_id"]
        with self.assertRaises(service.ServiceError):
            self.call("routing.get", work=another_work, conversation_id=cid)

    def test_processes_claim_once_and_recover_unknown_then_late_result(self):
        assignment = self.assignment()
        attempt = self.call("routing.attempt", actor=HOST, assignment_id=assignment["assignment_id"],
                            work_revision=0, evidence=[], request_id="first-attempt")
        identity = attempt["attempt_id"]
        self.assertIsNone(attempt["target_binding_id"])

        def claim():
            return self.process("routing.claim", actor=HOST, attempt_id=identity, request_id="same-claim")

        with ThreadPoolExecutor(max_workers=2) as pool:
            receipts = list(pool.map(lambda _: claim(), range(2)))
        self.assertEqual(sorted(row["data"]["claimed"] for row in receipts), [False, True], receipts)
        queried = self.process("routing.query", actor=HOST, attempt_id=identity)["data"]
        self.assertEqual((queried["state"], queried["last_confirmed_state"]), ("unknown", "created"))

        binding = self.bind("codex", "reported-session", actor=HOST, attempt_id=identity)
        running = self.call("routing.observe", actor=HOST, attempt_id=identity, state="running",
                            native_turn_id="turn-1", receipt_ref="local-adapter:turn-started", request_id="run")
        self.assertEqual(running["target_binding_id"], binding["binding_id"])
        self.call("routing.observe", actor=HOST, attempt_id=identity, state="unknown", request_id="disconnect")
        result_fields = dict(attempt_id=identity, producer_id="codex:local-agent-protocol:local-account:native-1", execution_id="turn-1",
                             output_id="reply-1", evidence=[], text="Return with an unresolved narrow check",
                             receipt_ref="local-adapter:turn-completed")
        with self.assertRaises(service.ServiceError) as denied:
            self.call("routing.result", request_id="user-result", **result_fields)
        self.assertEqual(denied.exception.code, "FORBIDDEN")
        result = self.call("routing.result", actor=HOST, request_id="late-result", **result_fields)
        self.assertEqual(result, self.call("routing.result", actor=HOST, request_id="callback-duplicate", **result_fields))
        self.assertEqual(self.call("routing.query", attempt_id=identity)["state"], "returned")
        delivery = self.call("routing.deliver", actor=HOST, result_id=result["result_id"], request_id="return")
        self.assertEqual(delivery["recipient_binding_id"], assignment["source_binding_id"])
        self.assertEqual(len(self.call("routing.get")["results"]), 1)

    def test_context_requires_fixed_references_and_historical_agreement_stays_frozen(self):
        assignment = self.assignment()
        material = self.folder / "measurements.txt"
        material.write_text("First frozen reading", encoding="utf-8")
        pinned = self.call("material.attach", path=str(material))
        evidence = [{"kind": "material", "material_id": pinned["material_id"], "revision": pinned["revision"],
                     "locator": "line 1", "role": "input"}]
        read = {"assignment_id": assignment["assignment_id"], "work_revision": 0}
        with self.assertRaises(service.ServiceError):
            self.call("routing.attempt", **read, evidence=[{**evidence[0], "revision": "f" * 64}],
                      request_id="foreign-material")
        attempt = self.call("routing.attempt", **read, evidence=evidence, request_id="valid-material")
        material.write_text("New reading outside frozen parcel", encoding="utf-8")
        self.call("step.revise", step_id=assignment["step_id"], expected_revision=1,
                  agreement={"objective": "Review the next reading"}, reason="A later request", request_id="revise")
        self.assertEqual(attempt["agreement_revision"], 1)
        self.assertEqual(self.call("routing.query", attempt_id=attempt["attempt_id"])["evidence"][0]["revision"],
                         pinned["revision"])
        stale = self.call("routing.claim", actor=HOST, attempt_id=attempt["attempt_id"], request_id="late-claim")
        self.assertEqual((stale["claimed"], stale["state"], stale["blocked_reason"]),
                         (False, "cancelled", "stale_agreement"))

    def test_source_lookup_and_direct_claim_are_bound_and_durable(self):
        registered = self.call("session.bind", runtime="opencode", native_id="native-1")
        origin = {key: registered[key] for key in ("runtime", "native_id", "session_id")}
        binding = self.bind("opencode", "primary", actor=HOST, source_session_id=origin["session_id"])
        other = self.bind("opencode", "other", conversation_id=binding["conversation_id"])
        self.assertEqual(other["binding_id"], binding["binding_id"])
        other = self.call("routing.bind", runtime="opencode", adapter_id="local-agent-protocol",
                          account_id="other-account", native_id="native-1", request_id="other-account")
        self.send(other, "other-account-text")
        source = {"work_id": self.work, "limit": 3}
        actor = "harness:opencode"

        def lookup():
            return service.dispatch(self.folder, "routing.source", source, actor=actor, session_origin_ref=origin)["messages"]

        message = self.send(binding)
        mid = message["message_id"]
        self.assertEqual(lookup(), [])
        self.assertTrue(self.call("routing.send_claim", actor=HOST, message_id=mid, request_id="take")["claimed"])
        self.assertFalse(self.process("routing.send_claim", actor=HOST, message_id=mid, request_id="take")["data"]["claimed"])
        self.assertFalse(self.call("routing.send_claim", actor=HOST, message_id=mid, request_id="fresh-worker")["claimed"])
        self.assertEqual([row["message_id"] for row in lookup()], [mid])
        with self.assertRaises(service.ServiceError) as denied:
            service.dispatch(self.folder, "routing.get", {"work_id": self.work}, actor=actor, session_origin_ref=origin)
        self.assertEqual(denied.exception.code, "FORBIDDEN")
        with self.assertRaises(service.ServiceError):
            self.call("routing.bind", actor=HOST, runtime="opencode", adapter_id="local-agent-protocol",
                      account_id="other-account", native_id="native-1", source_session_id=origin["session_id"],
                      request_id="other-account-rebind")

    def test_uncertain_attempt_requires_explicit_retry_and_late_attempts_stay_distinct(self):
        assignment = self.assignment()
        args = dict(actor=HOST, assignment_id=assignment["assignment_id"], work_revision=0, evidence=[])
        first = self.call("routing.attempt", request_id="first", **args)
        identity = first["attempt_id"]
        self.call("routing.claim", actor=HOST, attempt_id=identity, request_id="claim")
        with self.assertRaises(service.ServiceError):
            self.call("routing.attempt", request_id="accidentally-repeated", **args)
        with self.assertRaises(service.ServiceError):
            self.call("routing.attempt", request_id="no-ack", retry_of_attempt_id=identity, **args)
        self.call("routing.cancel", attempt_id=identity, request_id="cancel")
        cancelled = self.call("routing.query", attempt_id=identity)
        self.assertIn("cancel_requested_at", cancelled)
        self.assertEqual(cancelled["state"], "unknown")
        second = self.call("routing.attempt", request_id="explicit", retry_of_attempt_id=identity,
                           acknowledge_unknown=True, **args)
        self.assertNotEqual(second["attempt_id"], identity)
        pending = self.call("routing.cancel", attempt_id=second["attempt_id"], request_id="cancel-second")
        self.assertEqual(pending["state"], "cancelled")

    def test_wrong_producer_and_premature_receipt_cannot_confirm_an_attempt(self):
        assignment = self.assignment()
        attempt = self.call("routing.attempt", assignment_id=assignment["assignment_id"], work_revision=0,
                            evidence=[], request_id="attempt")
        identity = attempt["attempt_id"]
        self.call("routing.claim", actor=HOST, attempt_id=identity, request_id="claim")
        supplied = dict(actor=HOST, attempt_id=identity, execution_id="turn-1", output_id="reply",
                        evidence=[], text="Candidate observation", receipt_ref="opaque:done")
        producer = "codex:local-agent-protocol:local-account:native-1"
        with self.assertRaises(service.ServiceError):
            self.call("routing.result", request_id="no-binding", producer_id=producer, **supplied)
        self.bind("codex", "attach", actor=HOST, attempt_id=identity)
        with self.assertRaises(service.ServiceError):
            self.call("routing.result", request_id="wrong-producer", producer_id=producer.replace("codex", "claude"), **supplied)
        self.call("routing.observe", actor=HOST, attempt_id=identity, state="failed", receipt_ref="opaque:error",
                  request_id="failed")
        conflict = self.call("routing.result", request_id="contradiction", producer_id=producer, **supplied)
        self.assertEqual(conflict["state"], "failed")
        project = self.call("routing.get")
        self.assertFalse(project["results"])
        self.assertEqual(project["receipt_conflicts"][0]["receipt"]["receipt_ref"], "opaque:done")
