"""Durable, fenced decisions for an authorized product plan."""
import time
from uuid import uuid4

from . import budget, core, plans, routing_store, service, step_agreement, work_state
from .coord_lock import coordination_lock
from .service import ServiceError, _text

LEASE_SECONDS = 300
FIELDS = {
    "coordination.get": (set(), set()),
    "coordination.claim": ({"request_id"}, set()),
    "coordination.decide": ({"request_id", "token", "expected_revision", "action", "reason"},
                            {"tasks", "conclusion", "synthesis"}),
}
HOST = "service:routing"


def _coordinator(store, plan, origin):
    grant = plan.get("authorization")
    if not grant:
        raise ServiceError("FORBIDDEN", "This plan has no coordination authority")
    binding = store.get("binding", grant["coordinator_binding_id"])
    if origin and (origin["session_id"], origin["native_id"], origin["runtime"]) != (
        binding.get("source_session_id"), binding["native_id"], binding["runtime"]
    ):
        raise ServiceError("FORBIDDEN", "This session does not coordinate this plan")
    return binding["binding_id"]


def validate_lease(store, plan, origin, token):
    owner = _coordinator(store, plan, origin)
    lease = store.get("coord_lease", plan["plan_id"], required=False)
    if (not lease or lease["token"] != token or lease["binding_id"] != owner
            or lease["revision"] != plan["revision"] or plan["status"] != "active"
            or lease["expires_at"] <= time.time() or lease["status"] != "claimed"):
        raise ServiceError("CONFLICT", "The coordinator needs a current claim for this plan revision")
    return lease


def _events(folder, store, plan):
    # Reads also catch assessments that predate membership. Work-level outbox entries
    # are immutable; this per-plan projection may be reconstructed after any crash.
    members = {(m["step_id"], m["agreement_revision"]) for m in plan["members"]}
    events = {"plan/" + str(plan["revision"]): {"kind": "plan", "revision": plan["revision"]}}
    cursor = 0
    while members:
        page = step_agreement.dispatch(folder, "assessment.outbox",
            {"work_id": store.scope["work_id"], "after": cursor, "limit": 100}, HOST)
        for item in page["events"]:
            if (item["step_id"], item["agreement_revision"]) in members:
                events["assessment/" + item["event_id"]] = {"kind":"assessment", **item}
        if not page["truncated"]:
            break
        cursor = page["next_cursor"]
    # Faults without a result also wake the coordinator. Unknown never implies permission to retry.
    for attempt in store.rows("attempt"):
        receipt_state = attempt["state"]
        if receipt_state not in ("cancelled","failed","unknown"):
            continue
        if receipt_state == "unknown" and not any(o.get("state") == "unknown" for o in attempt["observations"]):
            continue
        assignment = store.get("assignment", attempt["assignment_id"])
        if assignment.get("plan_id") == plan["plan_id"] and (assignment["step_id"], assignment["agreement_revision"]) in members:
            events["attempt/" + attempt["attempt_id"] + "/" + receipt_state] = {
                "kind":"attempt", "attempt_id":attempt["attempt_id"], "step_id":assignment["step_id"],
                "state":receipt_state, "last_confirmed_state":attempt["last_confirmed_state"]}
    for row in store.rows("result"):
        assignment = store.get("assignment", row["assignment_id"])
        if assignment.get("plan_id") == plan["plan_id"] and (assignment["step_id"], assignment["agreement_revision"]) in members:
            events["result/" + row["result_id"]] = {"kind":"result", "result_id":row["result_id"],
                                                     "step_id":assignment["step_id"]}
    return {key: val for key, val in events.items()
            if not store.get("coord_done", plan["plan_id"] + "/" + key, required=False)}


def _claim(store, plan, events, owner):
    pid = plan["plan_id"]
    prior = store.get("coord_lease", pid, required=False)
    if prior and prior["status"] == "claimed":
        if (prior["expires_at"] > time.time() and prior["revision"] == plan["revision"]
                and prior["binding_id"] == owner and plan["status"] == "active"):
            return {"claimed":False,"reason":"in_progress"}
        # A coordinator model turn may already have run. Charge its single dispatch unit.
        budget.finish(store, pid, prior["budget_key"], True, "fenced/" + prior["token"])
        store.put("coord_lease", pid, {**prior, "status":"expired"})
    if not events or plan["status"] != "active":
        return {"claimed":False,"reason":"no_pending_decision"}
    token = uuid4().hex
    key = "decision/" + token
    try:
        budget.reserve(store, plan, key)
    except ServiceError as exc:
        if exc.code not in ("CAPACITY_BUSY", "BUDGET_EXHAUSTED"):
            raise
        return {"claimed":False,"reason":exc.code.lower()}
    keys = list(events)[:100]
    lease = {"plan_id":pid,"binding_id":owner,"token":token,"revision":plan["revision"],
             "budget_key":key,"expires_at":time.time()+LEASE_SECONDS,"status":"claimed","events":keys}
    store.put("coord_lease", pid, lease)
    return {"claimed":True,"token":token,"expires_at":lease["expires_at"],"revision":plan["revision"],
            "events":[events[k] for k in keys]}


def _result(plan, action, reason, request):
    return {"plan_id":plan["plan_id"],"revision":plan["revision"],"action":action,"reason":reason,
            "request_id":request,"at":core.now()}


def _write_decision(folder, store, work, plan, cmd, actor, origin, turn):
    action = cmd["action"]
    request = cmd["request_id"]
    reason = _text(cmd["reason"], "decision reason", 2000)
    if action not in ("append","wait","discuss","conclude"):
        raise ServiceError("INVALID_ARGUMENT","Unknown coordination decision")
    extras = set(cmd) & {"tasks","conclusion","synthesis"}
    if extras != {"append":{"tasks"},"conclude":{"synthesis","conclusion"}}.get(action, set()):
        raise ServiceError("INVALID_ARGUMENT","Decision payload does not match its action")
    tasks = cmd.get("tasks", [])
    if action == "append":
        if not isinstance(tasks,list) or not 1 <= len(tasks) <= 12 or len(plan["members"])+len(tasks)>100:
            raise ServiceError("INVALID_ARGUMENT","Append one to twelve independent, bounded Task specifications")
        for task in tasks:
            work_state._keys(task, {"title","agreement"}, {"depends_on"})
            step_agreement._arguments("step.begin", {"work_id":work.name,"request_id":request,
                                                       "title":task["title"],"agreement":task["agreement"]})
            deps = task.get("depends_on", [])
            if not isinstance(deps, list) or len(deps)>100:
                raise ServiceError("INVALID_ARGUMENT","Supply a list of prerequisite tasks")
            by_id = {m["step_id"]: m for m in plan["members"]}
            plans.validate_edges(folder, store.scope, by_id, deps)
    result = _result(plan, action, reason, request)
    if action == "append":
        intent_id = work_state._hash([store.scope, plan["plan_id"], cmd["token"], request])
        commands = [{"work_id":work.name,"assessment_required":True,"title":t["title"],"agreement":t["agreement"],
                     "request_id":"coord-step-"+work_state._hash([intent_id,i])} for i,t in enumerate(tasks)]
        store.put("coord_intent", intent_id, {"id":intent_id,"plan_id":plan["plan_id"],"base":plan["revision"],
              "commands":commands,"dependencies":[t.get("depends_on",[]) for t in tasks],"state":"pending",
              "grant":plan["authorization"],"result":result,"origin":origin,"turn":turn,"actor":actor})
        result = {**result,"intent_id":intent_id}
    elif action == "discuss":
        plan = _revise(folder, work, store, plan, actor, origin, turn, request, reason, status="paused")
        result["revision"] = plan["revision"]
    elif action == "conclude":
        plan = _revise(folder, work, store, plan, actor, origin, turn, request, reason,
                       status="concluded", conclusion=cmd["conclusion"], synthesis=cmd["synthesis"])
        result["revision"] = plan["revision"]
    return result


def _revise(folder, work, store, plan, actor, origin, turn, request, reason, **updates):
    fields = {k: plan[k] for k in ("plan_id","work_id","source","objective","completion_standard","members","native_refs","synthesis")}
    fields.update(request_id="coord-plan-"+work_state._hash([plan["plan_id"],request,plan["revision"]]),
                  expected_revision=plan["revision"], reason=reason)
    fields.update(updates)
    return plans.revise_in_store(folder,work,store.scope,store,fields,actor,origin,turn,coordinated=True)


def _apply(folder, db, work, scope, pid, workspace):
    # The decision has durably authorized these exact commands. Only idempotent
    # Harbor writes occur between the two routing transactions.
    with routing_store.transaction(db,scope,write=False) as store:
        rows = [i for i in store.rows("coord_intent") if i["plan_id"] == pid and i["state"] == "pending"]
    for i in rows:
        with routing_store.transaction(db,scope,write=False) as store:
            plan = plans._read(store,pid)
            usable = plan["status"] == "active" and plan["revision"] == i["base"] and plan.get("authorization") == i["grant"]
        additions = []
        if usable:
            for cmd,deps in zip(i["commands"],i["dependencies"],strict=True):
                s = step_agreement.dispatch(folder, "step.begin", cmd, i["actor"], i["origin"],
                                            turn_ref=i["turn"], workspace_root=workspace)
                additions.append({"step_id":s["step_id"],"agreement_revision":s["revision"],"depends_on":deps})
        else:
            # A prior process may have created only some Tasks before the plan changed.
            for cmd, deps in zip(i["commands"], i["dependencies"], strict=True):
                prior = step_agreement.lookup_step_request(folder, work.name, i["actor"], cmd["request_id"])
                if prior:
                    additions.append({"step_id": prior["step_id"], "agreement_revision": prior["revision"],
                                      "depends_on": deps})
        with routing_store.transaction(db,scope,write=True) as store:
            current = store.get("coord_intent",i["id"])
            if current["state"] != "pending":
                continue
            plan = plans._read(store,pid)
            status = "needs_revision"
            if usable and plan["revision"] == i["base"] and plan["status"] == "active":
                try:
                    plan = _revise(folder,work,store,plan,i["actor"],i["origin"],i["turn"],i["id"],
                                   i["result"]["reason"],members=plan["members"]+additions)
                    status = "applied"
                except ServiceError as exc:
                    if exc.code not in ("CONFLICT","NOT_FOUND","INVALID_ARGUMENT"):
                        raise
            store.put("coord_intent",i["id"],{**i,"state":status,"tasks":additions,"revision":plan["revision"]})


def dispatch(folder, op, args, actor, ref=None, *, workspace_root=None, turn_ref=None):
    if op not in FIELDS:
        raise ServiceError("UNKNOWN_OPERATION","Unknown coordination command")
    required, optional = FIELDS[op]
    work_state._keys(args, {"work_id","plan_id"}|required, optional)
    db,work,scope = plans._scope(folder,args["work_id"])
    origin = service._origin(work,scope["project_id"],work.name,ref) if ref is not None else None
    user = actor == "local-user" or (actor.startswith("account:") and bool(actor[8:].strip()))
    if origin and actor != "harness:" + origin["runtime"] or not (user or origin or actor == HOST):
        raise ServiceError("FORBIDDEN","Use the registered plan coordinator")
    pid = work_state._key(args["plan_id"])
    with routing_store.transaction(db,scope,write=False) as store:
        plan = plans._read(store,pid)
        _coordinator(store,plan,origin)
    if op == "coordination.get":
        with routing_store.transaction(db,scope,write=False) as store:
            plan = plans._read(store,pid)
            _coordinator(store,plan,origin)
            pending = list(_events(folder,store,plan).values())
            lease = store.get("coord_lease",pid,required=False)
            held = bool(lease and lease["status"] == "claimed" and lease["revision"] == plan["revision"]
                        and lease["binding_id"] == plan["authorization"]["coordinator_binding_id"]
                        and lease["expires_at"] > time.time())
            usage = budget.view(store,plan)
            availability = (plan["status"] if plan["status"] != "active" else "in_progress" if held else
                            "waiting" if not pending else "budget_exhausted" if not usage["available"] else
                            "capacity_busy" if usage["active"] >= usage["parallel_limit"] else "ready")
            return {"plan_id":pid,"revision":plan["revision"],"status":plan["status"],"availability":availability,
                    "pending":pending,"lease_expires_at":lease["expires_at"] if held else None,
                    "budget":usage,"decisions":[r for r in store.rows("coord_decision") if r["plan_id"]==pid],
                    "appends":[{k:r.get(k) for k in ("id","state","tasks","revision")} for r in store.rows("coord_intent") if r["plan_id"]==pid]}
    request = _text(args["request_id"],"request id",128)
    owner_key = actor + ("/"+origin["session_id"] if origin else "")
    storage_key = "coord/"+work_state._hash([pid,request])
    fingerprint = work_state._hash([op,args,origin])
    # This first repair is safe for either a claiming host or a retried decision.
    _apply(folder,db,work,scope,pid,workspace_root)
    with coordination_lock(db), routing_store.transaction(db,scope,write=True) as store:
        plan = plans._read(store,pid)
        owner = _coordinator(store,plan,origin)
        result = store.replay(owner_key,storage_key,fingerprint)
        replayed = result is not None
        if replayed and op == "coordination.claim":
            return {"claimed": False, "reason": "already_processed"}
        if not replayed and op == "coordination.claim":
            result = _claim(store,plan,_events(folder,store,plan),owner)
        elif result is None:
            lease = validate_lease(store,plan,origin,args["token"])
            if work_state._int(args["expected_revision"],"plan revision") != plan["revision"]:
                raise ServiceError("CONFLICT","Coordinator saw an earlier plan")
            result = _write_decision(folder,store,work,plan,args,actor,origin,turn_ref)
            result["sources"] = list(lease["events"])
            for key in lease["events"]:
                store.put("coord_done",pid+"/"+key,{"key":key})
            budget.finish(store,pid,lease["budget_key"],True,"decision/"+lease["token"])
            store.put("coord_lease",pid,{**lease,"status":"decided"})
            store.put("coord_decision",lease["token"],result)
        if not replayed:
            store.remember(owner_key,storage_key,fingerprint,result)
    if "intent_id" in result:
        _apply(folder,db,work,scope,pid,workspace_root)
        with routing_store.transaction(db,scope,write=False) as store:
            i = store.get("coord_intent",result["intent_id"])
            return {**result, "append_state":i["state"],"tasks":i.get("tasks",[]),"revision":i.get("revision",result["revision"])}
    return result
