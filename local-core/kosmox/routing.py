"""Product conversations and durable attribution for delegated executions."""
import hashlib
from contextlib import nullcontext
from uuid import uuid4

from . import budget, core, plans, routing_store, service, step_agreement, work_state
from .service import ServiceError, _text


FIELDS = {
    "routing.get": ((), ("conversation_id",)),
    "routing.source": ((), ("conversation_id", "limit")),
    "routing.recall": ((), ("conversation_id",)),
    "routing.bind": (("runtime", "adapter_id", "account_id", "native_id"),
                     ("conversation_id", "attempt_id", "source_session_id")),
    "routing.send": (("conversation_id", "recipient_binding_id", "expected_routing_revision", "text"),
                     ("assignment_id", "message_type")),
    "routing.send_claim": (("message_id",), ()),
    "routing.handoff": (("conversation_id", "expected_routing_revision", "recipient_binding_id"), ("continuation",)),
    "routing.assign": (("conversation_id", "message_id", "step_id", "agreement_revision"),
                       ("target_binding_id", "target_runtime", "target_adapter_id", "target_account_id",
                        "plan_id", "plan_revision", "responsibility", "capability", "continuation_token")),
    "routing.attempt": (("assignment_id", "work_revision", "evidence"),
                        ("retry_of_attempt_id", "acknowledge_unknown")),
    "routing.claim": (("attempt_id",), ()),
    "routing.context": (("attempt_id", "claim_id"), ()),
    "routing.observe": (("attempt_id", "state"), ("native_turn_id", "receipt_ref", "confirmed_not_sent")),
    "routing.query": (("attempt_id",), ()),
    "routing.cancel": (("attempt_id",), ()),
    "routing.result": (("attempt_id", "producer_id", "execution_id", "output_id", "evidence"),
                       ("text", "receipt_ref")),
    "routing.deliver": (("result_id",), ()),
}
OPS = frozenset(FIELDS)
READS = {"routing.get", "routing.recall", "routing.source", "routing.query", "routing.context"}
HOST = "service:routing"
HOST_ONLY = {"routing.send_claim", "routing.claim", "routing.context", "routing.observe", "routing.result", "routing.deliver"}
COLLECTIONS = {"conversation": "conversations", "binding": "bindings", "message": "messages", "handoff": "handoffs",
               "assignment": "assignments", "attempt": "attempts", "result": "results", "delivery": "deliveries",
               "receipt_conflict": "receipt_conflicts"}
TERMINAL = {"returned", "failed", "cancelled"}
OBSERVATIONS = {
    "dispatched": {"accepted", "running", "failed", "cancelled", "unknown"},
    "accepted": {"running", "failed", "cancelled", "unknown"},
    "running": {"failed", "cancelled", "unknown"},
}


def _fail(message, code="CONFLICT"):
    raise ServiceError(code, message)


def _hash(data):
    return hashlib.sha256(core.encode(data)).hexdigest()


def _id(data, field):
    return core.checked_id(data[field], 32)


def _resource(store, kind, data, field=None):
    return store.get(kind, _id(data, field or kind + "_id"))


def _new(store, kind, body, identity=None):
    identity = identity or uuid4().hex
    return store.put(kind, identity, {**store.scope, kind + "_id": identity, "created_at": core.now(), **body})


def _binding(store, conversation, data, field="recipient_binding_id"):
    binding = _resource(store, "binding", data, field)
    if binding["conversation_id"] != conversation["conversation_id"]:
        _fail("Binding belongs to another conversation", "NOT_FOUND")
    return binding


def _project(store, data):
    if "conversation_id" in data:
        conversation = _resource(store, "conversation", data)
        matched = conversation["conversation_id"]
    else:
        matched = None
    return {**store.scope, **{key: [row for row in store.rows(kind)
                                  if matched is None or row["conversation_id"] == matched]
                             for kind, key in COLLECTIONS.items()}}


def _source_messages(store, data, origin):
    if origin is None:
        _fail("Source messages require a registered runtime session", "FORBIDDEN")
    limit = work_state._int(data.get("limit", 8), "message limit")
    if not 1 <= limit <= 20:
        _fail("Read one to twenty source messages", "INVALID_ARGUMENT")
    conversation_id = _id(data, "conversation_id") if "conversation_id" in data else None
    binding_ids = {row["binding_id"] for row in store.rows("binding")
                   if row.get("source_session_id") == origin["session_id"] and row["runtime"] == origin["runtime"]
                   and row["native_id"] == origin["native_id"]
                   and (conversation_id is None or row["conversation_id"] == conversation_id)}
    fields = ("conversation_id", "message_id", "recipient_binding_id", "message_type", "text", "created_at")
    messages = [{k: row[k] for k in fields} for row in reversed(store.rows("message"))
                if row.get("claim_id") and row["recipient_binding_id"] in binding_ids]
    return {**store.scope, "messages": messages[:limit]}


def _bind(store, data, actor):
    target = {key: _text(data[key], key, 500 if key == "native_id" else 160)
              for key in ("runtime", "adapter_id", "account_id", "native_id")}
    attempt = None
    if "attempt_id" in data:
        if actor != HOST:
            _fail("Attaching a native session requires the product host", "FORBIDDEN")
        attempt = _resource(store, "attempt", data)
        if not attempt.get("claim_id") or attempt["last_confirmed_state"] in TERMINAL:
            _fail("Only a claimed, live attempt can attach a native session")
        if any(target.get(key) != value for key, value in attempt["target"].items()):
            _fail("Native session does not match the frozen attempt target")
        cid = attempt["conversation_id"]
        if "conversation_id" in data and _id(data, "conversation_id") != cid:
            _fail("Native session does not match the attempt conversation")
        conversation = store.get("conversation", cid)
    else:
        conversation = _resource(store, "conversation", data) if "conversation_id" in data else _new(
            store, "conversation", {"routing_revision": 0, "active_recipient_binding_id": None})
    cid = conversation["conversation_id"]
    bid = _hash([cid, target])[:32]
    binding = store.get("binding", bid, required=False) or _new(store, "binding", {
        "conversation_id": cid, **target,
    }, bid)
    if "source_session_id" in data:
        if actor != HOST:
            _fail("Attaching a trusted session source requires the product host", "FORBIDDEN")
        source_session_id = _id(data, "source_session_id")
        prior = store.get("source_binding", source_session_id, required=False)
        if prior and prior["target"] != target:
            _fail("Native session provenance is already associated with a different target")
        if binding.get("source_session_id", source_session_id) != source_session_id:
            _fail("Binding already has a different session source")
        store.put("source_binding", source_session_id, {"target": target})
        binding["source_session_id"] = source_session_id
        store.put("binding", bid, binding)
    if attempt is not None:
        if attempt.get("target_binding_id", bid) not in (None, bid):
            _fail("Attempt already belongs to another native session")
        attempt["target_binding_id"] = bid
        store.put("attempt", attempt["attempt_id"], attempt)
    if conversation["active_recipient_binding_id"] is None:
        conversation = {**conversation, "active_recipient_binding_id": bid, "routing_revision": 1}
        store.put("conversation", cid, conversation)
    return {**binding, "routing_revision": conversation["routing_revision"],
            "active_recipient_binding_id": conversation["active_recipient_binding_id"]}


def _check_route(conversation, data):
    if work_state._int(data["expected_routing_revision"], "routing revision") != conversation["routing_revision"]:
        _fail("Conversation routing changed; check the intended recipient")


def _send(store, data, actor):
    conversation = _resource(store, "conversation", data)
    binding = _binding(store, conversation, data)
    message_type = data.get("message_type", "primary")
    if message_type not in ("primary", "detail"):
        _fail("Unknown user message type", "INVALID_ARGUMENT")
    _check_route(conversation, data)
    body = {"conversation_id": conversation["conversation_id"], "recipient_binding_id": binding["binding_id"],
            "routing_revision": conversation["routing_revision"], "sender": actor,
            "message_type": message_type, "text": _text(data["text"], "message text", 64000)}
    if message_type == "primary" and binding["binding_id"] != conversation["active_recipient_binding_id"]:
        _fail("Message recipient is no longer the active binding")
    if "assignment_id" in data:
        assignment = _resource(store, "assignment", data)
        targets = {assignment["target_binding_id"]}
        targets.update(row.get("target_binding_id") for row in store.rows("attempt")
                       if row["assignment_id"] == assignment["assignment_id"])
        if assignment["conversation_id"] != conversation["conversation_id"] or (
            message_type == "detail" and binding["binding_id"] not in targets
        ):
            _fail("Message does not match the assignment")
        body["assignment_id"] = assignment["assignment_id"]
    elif message_type == "detail":
        _fail("A delegated detail message needs an assignment", "INVALID_ARGUMENT")
    return _new(store, "message", body)


def _handoff(store, data, actor, folder):
    conversation = _resource(store, "conversation", data)
    binding = _binding(store, conversation, data)
    _check_route(conversation, data)
    cid, bid = conversation["conversation_id"], binding["binding_id"]
    if bid == conversation["active_recipient_binding_id"]:
        return conversation
    from . import routing_handoff
    continuation = routing_handoff.capture(folder, store, cid, data["continuation"]) if "continuation" in data else None
    store.put("handoff", uuid4().hex, {
        "continuation": continuation,
        "conversation_id": cid, "from_binding_id": conversation["active_recipient_binding_id"],
        "recipient_binding_id": bid, "previous_routing_revision": conversation["routing_revision"],
        "actor": actor, "at": core.now(),
    })
    return store.put("conversation", cid, {**conversation, "active_recipient_binding_id": bid,
                                           "routing_revision": conversation["routing_revision"] + 1})


def _send_claim(store, data):
    message = _resource(store, "message", data)
    if message.get("claim_id"):
        return {**message, "claimed": False}
    message.update(claim_id=uuid4().hex, claimed_at=core.now())
    store.put("message", message["message_id"], message)
    return {**message, "claimed": True}


def _agreement(folder, data):
    return step_agreement.dispatch(folder, "step.read", {
        "work_id": data["work_id"], "step_id": _id(data, "step_id"), "revision": data["agreement_revision"],
    }, HOST)


def _require_source(store, binding_id, origin):
    if origin is None:
        return
    binding = store.get("binding", binding_id)
    if (origin["runtime"], origin["native_id"], origin["session_id"]) != (
        binding["runtime"], binding["native_id"], binding.get("source_session_id")
    ):
        _fail("The source message belongs to another runtime session", "FORBIDDEN")


def _assign(store, data, folder, actor, origin):
    conversation = _resource(store, "conversation", data)
    source = _resource(store, "message", data)
    target_fields = {"target_runtime", "target_adapter_id", "target_account_id"}
    if "target_binding_id" in data:
        if target_fields & data.keys():
            _fail("Use a binding or a native target, one at a time", "INVALID_ARGUMENT")
        binding = _binding(store, conversation, data, "target_binding_id")
        target = {key: binding[key] for key in ("runtime", "adapter_id", "account_id", "native_id")}
        target_binding_id = binding["binding_id"]
    else:
        if not target_fields <= data.keys():
            _fail("Supply the target runtime, adapter and account", "INVALID_ARGUMENT")
        target = {key[7:]: _text(data[key], key, 160) for key in target_fields}
        target_binding_id = None
    if source["conversation_id"] != conversation["conversation_id"]:
        _fail("Source message belongs to another conversation", "NOT_FOUND")
    if origin is not None and not source.get("claim_id"):
        _fail("The source message has not been submitted for sending")
    agreement = _agreement(folder, data)
    if agreement["current_revision"] != data["agreement_revision"] or agreement["status"] != "active":
        _fail("Assignment requires an active Task and its current agreement")
    body = {"conversation_id": conversation["conversation_id"], "message_id": source["message_id"],
            "source_binding_id": source["recipient_binding_id"], "target_binding_id": target_binding_id, "target": target,
            "step_id": agreement["step_id"], "agreement_revision": agreement["revision"], "actor": actor}
    role = data.get("responsibility", "reviewer")
    if role not in ("executor","reviewer") or (role == "executor") != ("capability" in data):
        _fail("Choose a reviewer or an executor with a fixed capability", "INVALID_ARGUMENT")
    body["responsibility"] = role
    if role == "executor":
        body["capability"] = _text(data["capability"], "execution capability", 160)
    grant = None
    if "plan_id" in data or "plan_revision" in data:
        work_state._keys({k: v for k, v in data.items() if k.startswith("plan_")}, {"plan_id", "plan_revision"})
        declared = plans.member_at(folder, data["work_id"], data["plan_id"], data["plan_revision"],
                        data["step_id"], data["agreement_revision"])
        body.update(plan_id=data["plan_id"], plan_revision=data["plan_revision"])
        current = plans._read(store, data["plan_id"])
        grant = current.get("authorization")
        if grant:
            if current["status"] != "active" or current["revision"] != declared["revision"]:
                _fail("New assignments require the current active plan revision")
            if grant["source_message_id"] != source["message_id"]:
                _fail("Assignment must originate at the plan's authorizing message","FORBIDDEN")
            target_grant = {k:target[k] for k in ("runtime","adapter_id","account_id")}
            target_grant["responsibility"] = role
            if role == "executor":
                target_grant["capability"] = body["capability"]
            allowed = next((entry for entry in grant["targets"] if all(entry.get(k) == v for k,v in target_grant.items())), None)
            if allowed is None:
                _fail("Target or operation is outside plan authority","FORBIDDEN")
            if role == "executor":
                body["release_id"] = allowed["release_id"]
            if origin is not None:
                from . import continuation
                continuation.validate_lease(store, current, origin, data.get("continuation_token"))
            body["coordinator_binding_id"] = grant["coordinator_binding_id"]
            body["cause"] = {"source_message_id": source["message_id"], "plan_id": current["plan_id"],
                             "plan_revision": current["revision"], "step_id": body["step_id"],
                             "agreement_revision":body["agreement_revision"]}
            # One responsibility under an unchanged agreement cannot start multiple
            # independent retry chains via separate, even concurrent, assignment requests.
            identity = _hash(["authorized-assignment", current["plan_id"], current.get("dispatch_generation"),
                              body["step_id"], body["agreement_revision"], target, role, body.get("capability")])[:32]
            prior = store.get("assignment", identity, required=False)
            if prior:
                return prior
            return _new(store, "assignment", body, identity)
    if "continuation_token" in data or role == "executor":
        _fail("Executing an operation requires a plan authorization","FORBIDDEN")
    for plan in store.rows("plan"):
        auth = plan.get("authorization")
        if auth and (auth["source_message_id"] == source["message_id"] or
                     any(m["step_id"] == body["step_id"] for m in plan["members"])):
            _fail("Supply the plan that authorizes this responsibility","FORBIDDEN")
    _require_source(store, source["recipient_binding_id"], origin)
    return _new(store, "assignment", body)


def _evidence(store, folder, refs):
    db, project = core.open_project(folder)
    work = service._scope_work(db, project, store.scope["work_id"])
    return work_state._refs(folder, work, store.scope, refs)


def _attempt(store, data, folder, origin):
    assignment = _resource(store, "assignment", data)
    _require_source(store, assignment.get("coordinator_binding_id",assignment["source_binding_id"]), origin)
    predecessors = [row for row in store.rows("attempt") if row["assignment_id"] == assignment["assignment_id"]]
    retry = data.get("retry_of_attempt_id")
    acknowledgement = data.get("acknowledge_unknown", False)
    if type(acknowledgement) is not bool:
        _fail("Acknowledgement must be boolean", "INVALID_ARGUMENT")
    if predecessors:
        previous = predecessors[-1]
        if retry != previous["attempt_id"]:
            _fail("A new attempt requires explicitly retrying the latest attempt")
        if previous["state"] not in TERMINAL and not acknowledgement:
            _fail("The earlier attempt may still run. Acknowledge its state before a new attempt")
        if previous["state"] not in TERMINAL and origin is not None:
            _fail("The researcher must acknowledge a possibly active attempt", "FORBIDDEN")
    elif retry is not None or acknowledgement:
        _fail("No previous attempt belongs to this assignment", "INVALID_ARGUMENT")
    work_revision = work_state._int(data["work_revision"], "Work revision")
    work_state.dispatch(folder, "work.state", {"work_id": data["work_id"], "revision": work_revision})
    agreement = _agreement(folder, {**data, "step_id": assignment["step_id"],
                                    "agreement_revision": assignment["agreement_revision"]})
    if agreement["status"] != "active" or agreement["current_revision"] != assignment["agreement_revision"]:
        _fail("A new attempt requires the current agreement of an active Task")
    blocker = plans.execution_blocker(folder, store, assignment)
    if blocker:
        _fail(blocker)
    evidence = _evidence(store, folder, data["evidence"])
    return _new(store, "attempt", {
        "conversation_id": assignment["conversation_id"], "assignment_id": assignment["assignment_id"],
        "target_binding_id": assignment["target_binding_id"], "target": assignment["target"],
        "state": "created", "last_confirmed_state": "created", "work_revision": work_revision,
        "step_id": agreement["step_id"], "agreement_revision": agreement["revision"], "evidence": evidence,
        "responsibility": assignment.get("responsibility","reviewer"),
        **({k:assignment[k] for k in ("capability", "release_id")} if "capability" in assignment else {}),
        "request_id": data["request_id"], "observations": [], "retry_of_attempt_id": retry,
    })


def _claim(store, data, folder):
    attempt = _resource(store, "attempt", data)
    if attempt["state"] != "created":
        _fail("Attempt has already been claimed; query its state")
    agreement = _agreement(folder, attempt)
    if agreement["status"] != "active" or agreement["current_revision"] != attempt["agreement_revision"]:
        blocker = "stale_agreement"
    else:
        assignment = store.get("assignment", attempt["assignment_id"])
        blocker = plans.execution_blocker(folder, store, assignment)
    if blocker:
        attempt.update(state="cancelled", last_confirmed_state="cancelled", blocked_reason=blocker)
        store.put("attempt", attempt["attempt_id"], attempt)
        return {**attempt, "claimed": False}
    if "plan_id" in assignment:
        plan = plans._read(store, assignment["plan_id"])
        if plan.get("authorization"):
            if attempt.get("responsibility") == "executor":
                from .goldstone import catalog
                if not any(r["capability_id"] == attempt["capability"] and r["release_id"] == attempt["release_id"] for r in catalog()):
                    attempt.update(state="cancelled", last_confirmed_state="cancelled", blocked_reason="method_release_changed")
                    store.put("attempt", attempt["attempt_id"], attempt)
                    return {**attempt, "claimed": False}
            budget.reserve(store,plan,attempt["attempt_id"])
            attempt.update(budget_plan_id=plan["plan_id"], assigned_plan_revision=assignment["plan_revision"],
                           claimed_plan_revision=plan["revision"])
    attempt.update(state="unknown", claim_id=uuid4().hex, claimed_at=core.now())
    store.put("attempt", attempt["attempt_id"], attempt)
    return {**attempt, "claimed": True}


def _query_attempt(store, data, origin):
    attempt = _resource(store, "attempt", data)
    assignment = store.get("assignment", attempt["assignment_id"])
    _require_source(store, assignment.get("coordinator_binding_id",assignment["source_binding_id"]), origin)
    return attempt


def _attempt_projection(store, data, origin):
    attempt = _query_attempt(store, data, origin)
    identity = attempt["attempt_id"]
    return {**attempt, "results": [row for row in store.rows("result") if row["attempt_id"] == identity]}


def _cancel(store, data, origin):
    attempt = _query_attempt(store, data, origin)
    if attempt["last_confirmed_state"] in TERMINAL:
        return attempt
    if not attempt.get("claim_id"):
        attempt.update(state="cancelled", last_confirmed_state="cancelled")
    else:
        attempt.setdefault("cancel_requested_at", core.now())
    return store.put("attempt", attempt["attempt_id"], attempt)


def _receipt_conflict(store, attempt, receipt):
    identity = _hash([attempt["attempt_id"], receipt])[:32]
    conflict = store.get("receipt_conflict", identity, required=False) or _new(store, "receipt_conflict", {
        "conversation_id": attempt["conversation_id"], "attempt_id": attempt["attempt_id"],
        "last_confirmed_state": attempt["last_confirmed_state"], "receipt": receipt,
    }, identity)
    return {**attempt, "receipt_conflict_id": conflict["receipt_conflict_id"]}


def _observe(store, data):
    attempt = _resource(store, "attempt", data)
    state = data["state"]
    if state == "returned":
        _fail("A returned attempt needs a result receipt", "INVALID_ARGUMENT")
    if state not in ("dispatched", "accepted", "running", "failed", "cancelled", "unknown"):
        _fail("Unknown attempt observation", "INVALID_ARGUMENT")
    confirmed = attempt["last_confirmed_state"]
    not_sent = data.get("confirmed_not_sent", False)
    if type(not_sent) is not bool or not_sent and (
        state not in {"failed","cancelled"} or confirmed not in {"created",state} or
        any(r["state"] in {"dispatched","accepted","running"} for r in attempt["observations"])):
        _fail("Only a terminal pre-dispatch receipt can release an unused reservation","INVALID_ARGUMENT")
    observation = {"state": state}
    for key in ("native_turn_id", "receipt_ref"):
        if key in data:
            observation[key] = _text(data[key], key, 512)
    if state in TERMINAL and (attempt.get("claim_id") or state == "failed") and "receipt_ref" not in observation:
        _fail("A terminal observation requires an attributable receipt", "INVALID_ARGUMENT")
    if state in {"accepted", "running"} and not (attempt.get("target_binding_id") and observation.get("receipt_ref")):
        _fail("A native session and receipt are required to confirm execution")
    if "native_turn_id" in observation and attempt.get("native_turn_id", observation["native_turn_id"]) != observation["native_turn_id"]:
        _fail("Attempt already belongs to another native turn")
    if confirmed in TERMINAL and confirmed != state:
        if not observation.get("receipt_ref") or state not in TERMINAL:
            _fail("A terminal observation conflicts with a later receipt")
        return _receipt_conflict(store, attempt, observation)
    if confirmed == "created":
        if state != "cancelled" and not attempt.get("claim_id"):
            _fail("Attempt has not been claimed")
    elif state != confirmed and state not in OBSERVATIONS.get(confirmed, set()):
        _fail("Attempt observation would regress its confirmed state")
    if confirmed in TERMINAL and state == confirmed:
        # A second report of the same terminal state cannot spend the reservation twice.
        return attempt
    if "native_turn_id" in observation:
        attempt["native_turn_id"] = observation["native_turn_id"]
    if state in TERMINAL and "budget_plan_id" in attempt and confirmed not in TERMINAL:
        budget.finish(store,attempt["budget_plan_id"],attempt["attempt_id"],not not_sent,observation["receipt_ref"])
    attempt["observations"].append({**observation, "at": core.now()})
    attempt["state"] = state
    if state != "unknown":
        attempt["last_confirmed_state"] = state
    return store.put("attempt", attempt["attempt_id"], attempt)


def _result(store, data, folder, actor):
    attempt = _resource(store, "attempt", data)
    if not attempt.get("claim_id") or not attempt.get("target_binding_id"):
        _fail("Result cannot be attributed without a claimed and bound attempt")
    binding = store.get("binding", attempt["target_binding_id"])
    producer = [binding[k] for k in ("runtime", "adapter_id", "account_id", "native_id")]
    ids = {k: _text(data[k], k, 1000 if k == "producer_id" else 512)
           for k in ("producer_id", "execution_id", "output_id")}
    if ids["producer_id"] != ":".join(producer):
        _fail("Result producer does not match the frozen target session")
    if attempt.get("execution_id", ids["execution_id"]) != ids["execution_id"]:
        _fail("Attempt already belongs to another actual execution")
    if attempt.get("native_turn_id", ids["execution_id"]) != ids["execution_id"]:
        _fail("Result execution does not match the observed native turn")
    output_id = _hash([producer, ids["execution_id"], ids["output_id"]])[:32]
    body = {"conversation_id": attempt["conversation_id"], "assignment_id": attempt["assignment_id"],
            "attempt_id": attempt["attempt_id"], **ids, "actor": actor,
            "evidence": _evidence(store, folder, data["evidence"])}
    for key in ("text", "receipt_ref"):
        if key in data:
            body[key] = _text(data[key], key, 4000 if key == "text" else 512)
    if not body["evidence"] and "text" not in body:
        _fail("A result needs an output reference or attributed text", "INVALID_ARGUMENT")
    if "receipt_ref" not in body:
        _fail("Result requires an attributable receipt", "INVALID_ARGUMENT")
    if attempt["last_confirmed_state"] in {"failed", "cancelled"}:
        return _receipt_conflict(store, attempt, {"state": "returned", **body})
    prior = store.get("result", output_id, required=False)
    if prior:
        if any(prior.get(k) != v for k, v in body.items() if k != "receipt_ref"):
            _fail("Execution output already has another result receipt")
        return prior
    if "budget_plan_id" in attempt and attempt["last_confirmed_state"] != "returned":
        budget.finish(store,attempt["budget_plan_id"],attempt["attempt_id"],True,body["receipt_ref"])
    result = _new(store, "result", body, output_id)
    attempt.update(state="returned", last_confirmed_state="returned", execution_id=ids["execution_id"])
    store.put("attempt", attempt["attempt_id"], attempt)
    return result


def _deliver(store, data, actor):
    result = _resource(store, "result", data)
    assignment = store.get("assignment", result["assignment_id"])
    identity = result["result_id"]
    return store.get("delivery", identity, required=False) or _new(store, "delivery", {
        "conversation_id": result["conversation_id"], "assignment_id": assignment["assignment_id"],
        "result_id": identity, "recipient_binding_id": assignment["source_binding_id"], "actor": actor,
    }, identity)


def dispatch(folder, op, args, actor, session_origin_ref=None):
    required, optional = FIELDS[op]
    work_state._keys(args, {*required, "work_id", *(() if op in READS else ("request_id",))}, optional)
    db, project = core.open_project(folder)
    work = service._scope_work(db, project, args["work_id"])
    scope = {"project_id": project["project_id"], "copy_id": project["copy_id"], "work_id": work.name}
    origin = None
    human = actor == "local-user" or actor.startswith("account:") and bool(actor[8:].strip())
    if actor != HOST and (op in HOST_ONLY or not human):
        if op not in {"routing.assign", "routing.attempt", "routing.query", "routing.cancel", "routing.source", "routing.recall"} or not (
            actor.startswith("harness:") and session_origin_ref is not None
        ):
            _fail("Routing command requires the product host or researcher", "FORBIDDEN")
        origin = service._origin(work, scope["project_id"], scope["work_id"], session_origin_ref)
        if actor != "harness:" + origin["runtime"]:
            _fail("Caller does not own the source session", "FORBIDDEN")
    from .coord_lock import coordination_lock
    with coordination_lock(db) if op == "routing.claim" else nullcontext(), routing_store.transaction(db, scope, write=op not in READS) as store:
        if op == "routing.get":
            return _project(store, args)
        if op == "routing.recall":
            from . import routing_handoff
            return routing_handoff.read(folder, store, args, origin)
        if op == "routing.source":
            return _source_messages(store, args, origin)
        if op == "routing.query":
            return _attempt_projection(store, args, origin)
        if op == "routing.context":
            attempt = _resource(store, "attempt", args)
            if _id(args, "claim_id") != attempt.get("claim_id") or attempt["last_confirmed_state"] in TERMINAL or attempt.get("cancel_requested_at"):
                _fail("Context is unavailable to an unclaimed, cancelled or terminal attempt", "FORBIDDEN")
            from . import routing_context
            return routing_context.render(folder, store, attempt)
        request = _text(args["request_id"], "routing request identifier", 128)
        fingerprint = _hash([op, args, origin])
        replay = store.replay(actor, request, fingerprint)
        if replay is not None:
            return {**replay, "claimed": False} if op in {"routing.claim", "routing.send_claim"} else replay
        if op == "routing.bind" and "source_session_id" in args:
            service._origin(work, scope["project_id"], scope["work_id"], {
                "runtime": args["runtime"], "native_id": args["native_id"], "session_id": args["source_session_id"],
            })
        handlers = {
            "routing.bind": lambda: _bind(store, args, actor),
            "routing.send": lambda: _send(store, args, actor),
            "routing.send_claim": lambda: _send_claim(store, args),
            "routing.handoff": lambda: _handoff(store, args, actor, folder),
            "routing.assign": lambda: _assign(store, args, folder, actor, origin),
            "routing.attempt": lambda: _attempt(store, args, folder, origin),
            "routing.cancel": lambda: _cancel(store, args, origin),
            "routing.claim": lambda: _claim(store, args, folder),
            "routing.observe": lambda: _observe(store, args),
            "routing.result": lambda: _result(store, args, folder, actor),
            "routing.deliver": lambda: _deliver(store, args, actor),
        }
        receipt = handlers[op]()
        store.remember(actor, request, fingerprint, receipt)
        return receipt
