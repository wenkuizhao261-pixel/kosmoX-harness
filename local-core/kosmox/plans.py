"""Versioned coordination plans for Harbor Tasks. Native plans remain attributed observations."""

from . import budget, core, evolution, routing_store, service, work_state
from .service import ServiceError, _text

OPS = frozenset({"plan.list", "plan.get", "plan.revise"})
_keys = work_state._keys


def _positive(value):
    if type(value) is not int or not 1 <= value < 2**31:
        raise ServiceError("INVALID_ARGUMENT", "Expected a positive revision")
    return value


def _scope(folder, work_id):
    db, project = core.open_project(folder)
    work = service._scope_work(db, project, work_id)
    return db, work, {"project_id": project["project_id"], "copy_id": project["copy_id"], "work_id": work_id}


def _read(store, plan_id, revision=None):
    plan_id = work_state._key(plan_id)
    if revision is None:
        return store.get("plan", plan_id)
    return store.get("plan_revision", f"{plan_id}/{_positive(revision)}")


def member_at(folder, work_id, plan_id, plan_revision, step_id, agreement_revision):
    db, _, scope = _scope(folder, work_id)
    with routing_store.transaction(db, scope, write=False) as store:
        plan = _read(store, plan_id, plan_revision)
        if not any(m["step_id"] == step_id and m["agreement_revision"] == agreement_revision
                   for m in plan["members"]):
            raise ServiceError("CONFLICT", "Task agreement is not in the specified plan revision")
        return plan


def _check(folder, work_id, ref):
    fixed = evolution._basis(folder, work_id, {"kind": "step", "step_id": ref["step_id"],
                              "revision": ref["agreement_revision"], "check_id": ref["check_id"]})
    # Check ID and agreement ownership have been verified. Fetch its actual verdict.
    page = evolution._step(folder, work_id, ref["step_id"], ref["agreement_revision"])
    while True:
        for check in page["checks"]:
            if check["check_id"] == fixed["check_id"]:
                return check["verdict"]
        cursor = page["next_checks_before"]
        if cursor is None:
            raise ServiceError("INTEGRITY", "The pinned check cannot be read")
        from . import step_agreement
        page = step_agreement.dispatch(folder, "step.read", {"work_id": work_id, "step_id": ref["step_id"],
                      "revision": ref["agreement_revision"], "checks_before": cursor}, "local-user")


def validate_edges(folder, scope, by_id, edges):
    visited = set()
    for dep in edges:
        _keys(dep, {"step_id", "agreement_revision"}, {"check_id", "deliverable", "require_check", "require_deliverable", "assessment_revision", "require_assessment"})
        target = core.checked_id(dep["step_id"], 32)
        if (target not in by_id or target in visited or _positive(dep["agreement_revision"])
                != by_id[target]["agreement_revision"]):
            raise ServiceError("INVALID_ARGUMENT", "Dependency must name a distinct plan member and its agreed revision")
        visited.add(target)
        for key in ("require_check", "require_deliverable", "require_assessment"):
            if key in dep and type(dep[key]) is not bool:
                raise ServiceError("INVALID_ARGUMENT", f"Invalid {key}")
        if "assessment_revision" in dep:
            _assessment(folder, scope["work_id"], target, dep["agreement_revision"], _positive(dep["assessment_revision"]))
        if "check_id" in dep:
            _check(folder, scope["work_id"], dep)
        if "deliverable" in dep:
            mat = dep["deliverable"]
            if not isinstance(mat, dict) or mat.get("kind") != "material":
                raise ServiceError("INVALID_ARGUMENT", "A deliverable must identify a fixed material")
            evolution._basis(folder, scope["work_id"], mat)


def _members(folder, scope, value, *, allow_empty=False):
    if not isinstance(value, list) or not (0 if allow_empty else 1) <= len(value) <= 100:
        raise ServiceError("INVALID_ARGUMENT", "Supply valid plan members")
    by_id = {}
    for row in value:
        _keys(row, {"step_id", "agreement_revision"}, {"depends_on"})
        sid = core.checked_id(row["step_id"], 32)
        if sid in by_id:
            raise ServiceError("INVALID_ARGUMENT", "A Task may occur only once in a plan revision")
        revision = _positive(row["agreement_revision"])
        evolution._step(folder, scope["work_id"], sid, revision)
        edges = row.get("depends_on", [])
        if not isinstance(edges, list) or len(edges) > 100:
            raise ServiceError("INVALID_ARGUMENT", "Invalid dependency list")
        by_id[sid] = {"step_id": sid, "agreement_revision": revision, "depends_on": edges}
    for row in by_id.values():
        validate_edges(folder, scope, by_id, row["depends_on"])
    done = set()
    def visit(sid, path):
        if sid in done:
            return
        if sid in path:
            raise ServiceError("INVALID_ARGUMENT", "Plan dependencies contain a cycle")
        for dep in by_id[sid]["depends_on"]:
            visit(dep["step_id"], path | {sid})
        done.add(sid)
    for sid in by_id:
        visit(sid, set())
    return list(by_id.values())


def _assessment(folder, work_id, step_id, agreement_revision, revision=None):
    data = {"work_id":work_id, "step_id":step_id}
    if revision is not None:
        data["assessment_revision"] = revision
    result = service.dispatch(folder, "assessment.get", data)
    if result["agreement_revision"] != agreement_revision:
        raise ServiceError("CONFLICT", "Assessment belongs to a different agreement revision")
    return result


def _view(folder, plan):
    """Observed now against this plan's fixed criteria, not historical execution state."""
    states, blocked, ready, completed = {}, {}, [], []
    work_id = plan["work_id"]
    for member in plan["members"]:
        sid = member["step_id"]
        step = evolution._step(folder, work_id, sid, member["agreement_revision"])
        states[sid] = {"status": step["status"], "current_revision": step["current_revision"],
                       "agreement_revision": member["agreement_revision"]}
    for member in plan["members"]:
        sid = member["step_id"]
        state = states[sid]
        reasons = []
        if state["current_revision"] != member["agreement_revision"]:
            reasons.append("The Task agreement has been revised")
        for dep in member["depends_on"]:
            prior = states[dep["step_id"]]
            needs_assessment = dep.get("require_assessment") or "assessment_revision" in dep
            if (not needs_assessment and prior["status"] != "completed") or prior["current_revision"] != dep["agreement_revision"]:
                reasons.append("Prerequisite did not finish under the specified agreement: " + dep["step_id"])
            if needs_assessment:
                try:
                    _assessment(folder, work_id, dep["step_id"], dep["agreement_revision"], dep.get("assessment_revision"))
                except ServiceError as exc:
                    if exc.code not in ("NOT_FOUND", "CONFLICT"):
                        raise
                    reasons.append("Prerequisite assessment is missing at this agreement: " + dep["step_id"])
            if dep.get("require_check") or "check_id" in dep:
                if not dep.get("check_id") or _check(folder, work_id, dep) != "passed":
                    reasons.append("A passing prerequisite check is missing: " + dep["step_id"])
            if dep.get("require_deliverable") and not dep.get("deliverable"):
                reasons.append("A pinned prerequisite deliverable is missing: " + dep["step_id"])
            if dep.get("deliverable"):
                evolution._basis(folder, work_id, dep["deliverable"])
        if reasons:
            blocked[sid] = reasons

    # A prerequisite may have closed outside this plan while its own control was missing.
    members = {m["step_id"]: m for m in plan["members"]}
    checked = set()
    def blocked_chain(sid):
        if sid not in checked:
            for dep in members[sid]["depends_on"]:
                prior = dep["step_id"]
                if blocked_chain(prior):
                    blocked.setdefault(sid, []).append("Prerequisite has unresolved dependencies: " + prior)
            checked.add(sid)
        return sid in blocked

    for sid, task in states.items():
        if blocked_chain(sid):
            continue
        if task["status"] == "active":
            ready.append(sid)
        elif task["status"] == "completed":
            completed.append(sid)
    outdated = []
    for ref in plan.get("synthesis", []):
        if ref["kind"] == "assessment":
            latest = service.dispatch(folder, "assessment.get", {"work_id":work_id, "step_id":ref["step_id"]})
            if latest["assessment_revision"] != ref["assessment_revision"]:
                outdated.append({"step_id":ref["step_id"], "used_revision":ref["assessment_revision"],
                                 "latest_revision":latest["assessment_revision"]})
    return {"ready": ready, "blocked": blocked, "completed": completed, "tasks": states,
            "newer_assessments": outdated}


def execution_blocker(folder, store, assignment):
    for registered in store.rows("plan"):
        auth = registered.get("authorization")
        if auth and not assignment.get("coordinator_binding_id") and (
                auth["source_message_id"] == assignment["message_id"] or
                any(member["step_id"] == assignment["step_id"] for member in registered["members"])):
            return "A plan now controls this Task or message; create an authorized assignment"
    if "plan_id" not in assignment:
        return None
    plan = _read(store, assignment["plan_id"])
    if plan["revision"] != assignment["plan_revision"]:
        original = _read(store, assignment["plan_id"], assignment["plan_revision"])
        if not (original.get("authorization") and original.get("dispatch_generation", original["revision"])
                == plan.get("dispatch_generation", plan["revision"])):
            return "The plan has been revised. Assign the Task under its current revision."
    if plan["status"] != "active":
        return "The plan is " + plan["status"]
    reasons = _view(folder, plan)["blocked"].get(assignment["step_id"])
    return "; ".join(reasons) if reasons else None


def _source(folder, work_id, source):
    _keys(source, {"text"}, {"session_id", "message_id"})
    result = {"text": _text(source["text"], "source question", 4000)}
    if "session_id" in source:
        result["session_id"] = core.checked_id(source["session_id"], 32)
        db, project = core.open_project(folder)
        root = service._scope_work(db, project, work_id)
        entry = root / "sessions" / result["session_id"] / "record.json"
        if not entry.is_file():
            raise ServiceError("NOT_FOUND", "Source session is not registered in this Work")
        record = core.read_record(entry)
        service._origin(root, project["project_id"], work_id, {k: record[k] for k in ("runtime","native_id","session_id")})
    if "message_id" in source:
        if "session_id" not in result:
            raise ServiceError("INVALID_ARGUMENT", "Native message references need a source session")
        result["message_id"] = _text(source["message_id"], "native message", 512)
    return result


def dispatch(folder, op, data, actor, origin=None, *, turn_ref=None):
    db, work, scope = _scope(folder, data.get("work_id"))
    if origin is not None:
        origin = service._origin(work, scope["project_id"], work.name, origin)
        if actor != "harness:" + origin["runtime"]:
            raise ServiceError("FORBIDDEN", "Agent does not own this session")
    elif actor.startswith("harness:"):
        raise ServiceError("FORBIDDEN", "Plan tools require a bound Work session")
    write = op == "plan.revise"
    with routing_store.transaction(db, scope, write=write) as store:
        if op == "plan.list":
            _keys(data, {"work_id"})
            return {**scope, "plans": [{k: row[k] for k in ("plan_id", "objective","revision","status")}
                                      for row in store.rows("plan")]}
        if op == "plan.get":
            _keys(data, {"work_id", "plan_id"}, {"revision"})
            plan = _read(store, data["plan_id"], data.get("revision"))
            return {**plan, "view": _view(folder, plan), **({"budget": budget.view(store, _read(store, plan["plan_id"]))} if plan.get("authorization") else {})}
        return revise_in_store(folder, work, scope, store, data, actor, origin, turn_ref)


def revise_in_store(folder, work, scope, store, data, actor, origin, turn_ref=None, *, coordinated=False):
    _keys(data, {"work_id", "plan_id", "expected_revision", "request_id", "source", "objective",
                 "completion_standard", "members", "reason"}, {"native_refs", "synthesis", "conclusion", "status", "authorization"})
    if not (actor == "local-user" or (actor.startswith("account:") and actor[8:].strip()) or origin):
        raise ServiceError("FORBIDDEN", "Plan revision needs a user or a bound agent")
    key = work_state._key(data["plan_id"])
    expected = work_state._int(data["expected_revision"], "expected plan revision")
    request = _text(data["request_id"], "request id", 128)
    fingerprint = work_state._hash(["plan.revise", data, actor, origin, turn_ref])
    prior = store.replay(actor, request, fingerprint)
    if prior:
        return prior
    old = store.get("plan", key, required=False)
    if expected != (old["revision"] if old else 0):
        raise ServiceError("CONFLICT", "Read the current plan revision before submitting")
    source = _source(folder, work.name, data["source"])
    if old and source != old["source"]:
        raise ServiceError("CONFLICT", "Preserve the original source when revising a plan")
    status = data.get("status", "active")
    if status not in ("active", "paused", "concluded", "cancelled"):
        raise ServiceError("INVALID_ARGUMENT", "Invalid plan status")
    grant = old.get("authorization") if old else None
    if "authorization" in data:
        if actor != "local-user" and not (actor.startswith("account:") and actor[8:].strip()):
            raise ServiceError("FORBIDDEN", "Only the researcher can grant or revise plan authority")
        grant = budget.authorization(store, data["authorization"])
        if old and old.get("authorization") and old["authorization"]["source_message_id"] != grant["source_message_id"]:
            raise ServiceError("CONFLICT", "A plan cannot change its authorizing user message")
        authorized_message = store.get("message", grant["source_message_id"])
        if authorized_message["text"] != source["text"]:
            raise ServiceError("CONFLICT", "Preserve the text of the authorizing user message")
    if grant and origin and not coordinated:
        raise ServiceError("FORBIDDEN", "Submit this change through the plan coordinator")
    members = _members(folder, scope, data["members"], allow_empty=grant is not None and status == "active")
    refs = data.get("native_refs", [])
    if not isinstance(refs, list) or len(refs) > 32:
        raise ServiceError("INVALID_ARGUMENT", "Invalid native references")
    native = []
    for ref in refs:
        _keys(ref, {"kind","session_id","text"}, {"message_id"})
        if ref["kind"] not in ("goal","plan"):
            raise ServiceError("INVALID_ARGUMENT", "Invalid native planning source")
        native.append({"kind":ref["kind"], **_source(folder, work.name, {k:v for k,v in ref.items() if k!="kind"})})
    refs = data.get("synthesis", [])
    if not isinstance(refs, list) or len(refs) > 16:
        raise ServiceError("INVALID_ARGUMENT", "Select up to sixteen fixed synthesis references")
    synthesis = []
    member_versions = {(m["step_id"],m["agreement_revision"]) for m in members}
    for ref in refs:
        if isinstance(ref, dict) and ref.get("kind") == "assessment":
            _keys(ref, {"kind", "step_id", "agreement_revision", "assessment_revision"})
            sid = core.checked_id(ref["step_id"], 32)
            rev = _positive(ref["agreement_revision"])
            if (sid, rev) not in member_versions:
                raise ServiceError("CONFLICT", "Assessment must belong to this plan member and agreement")
            _assessment(folder, work.name, sid, rev, _positive(ref["assessment_revision"]))
            fixed = dict(ref)
        else:
            fixed, = work_state._refs(folder, work, scope, [ref])
        if fixed not in synthesis:
            synthesis.append(fixed)
    conclusion = _text(data["conclusion"], "bounded conclusion", 4000) if "conclusion" in data else None
    if status == "concluded" and not (synthesis and conclusion):
        raise ServiceError("INVALID_ARGUMENT", "Concluding a plan requires a bounded statement and evidence")
    plan = {**scope, "plan_id": key, "revision": expected+1, "status": status,
            "source": source, "objective": _text(data["objective"],"objective",2000),
            "completion_standard": _text(data["completion_standard"],"completion standard",2000),
            "reason": _text(data["reason"],"revision reason",2000), "members":members,
            "native_refs": native, "synthesis":synthesis, "conclusion":conclusion, "actor":actor,
            "recorded_at":core.now()}
    if grant:
        plan["authorization"] = grant
        append_only = bool(old and old.get("authorization") == grant and old["status"] == status == "active"
                           and old["source"] == plan["source"] and old["objective"] == plan["objective"]
                           and old["completion_standard"] == plan["completion_standard"]
                           and len(members) > len(old["members"])
                           and all(m in members for m in old["members"])
                           and old["synthesis"] == synthesis and old["conclusion"] == conclusion)
        plan["dispatch_generation"] = old.get("dispatch_generation",old["revision"]) if append_only else plan["revision"]
        usage = budget.view(store, plan)
        if usage["available"] < 0 or usage["active"] > grant["max_parallel"]:
            raise ServiceError("CONFLICT", "Limits do not cover outstanding reservations and recorded use")
        if status == "concluded":
            state = _view(folder, plan)
            assessed = {r["step_id"] for r in synthesis if r["kind"] == "assessment"}
            if state["blocked"] or not member_versions or any(m["step_id"] not in assessed for m in members):
                raise ServiceError("CONFLICT", "Resolve dependencies and cite fixed assessments for all plan branches")
    if origin:
        plan["session_ref"] = origin
    if turn_ref and origin:
        plan["turn_ref"] = _text(turn_ref, "native message", 512)
    store.put("plan_revision", f"{key}/{expected+1}", plan)
    store.put("plan", key, plan)
    store.remember(actor, request, fingerprint, plan)
    return plan
