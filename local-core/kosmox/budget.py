"""Hard plan limits in dispatch units. All mutations use the surrounding routing transaction."""
from . import core, work_state
from .service import ServiceError, _text


def authorization(store, value):
    work_state._keys(value, {"source_message_id", "coordinator_binding_id", "max_attempts", "max_parallel", "targets"})
    msg = store.get("message", core.checked_id(value["source_message_id"], 32))
    binding = store.get("binding", core.checked_id(value["coordinator_binding_id"], 32))
    if not msg.get("claim_id") or binding["conversation_id"] != msg["conversation_id"] or not binding.get("source_session_id"):
        raise ServiceError("FORBIDDEN", "Choose a submitted message and a registered coordinator in its conversation")
    for key in ("max_attempts", "max_parallel"):
        if type(value[key]) is not int or not 1 <= value[key] <= 10000:
            raise ServiceError("INVALID_ARGUMENT", "Supply positive bounded dispatch limits")
    targets = value["targets"]
    if not isinstance(targets, list) or not 1 <= len(targets) <= 64:
        raise ServiceError("INVALID_ARGUMENT", "Choose authorized execution targets")
    fixed = []
    for t in targets:
        work_state._keys(t, {"runtime", "adapter_id", "account_id", "responsibility"}, {"capability", "release_id"})
        if t["responsibility"] not in ("executor", "reviewer") or (t["responsibility"] == "executor") != ("capability" in t):
            raise ServiceError("INVALID_ARGUMENT", "Choose a reviewer or an executor with a specific capability")
        target = {k: _text(v, k, 160) for k,v in t.items()}
        if target["responsibility"] == "executor":
            from .goldstone import catalog
            method = next((manifest for manifest in catalog() if manifest["capability_id"] == target["capability"]), None)
            if not method or ("release_id" in target and target["release_id"] != method["release_id"]):
                raise ServiceError("CONFLICT", "Selected method release is not installed")
            target["release_id"] = method["release_id"]
        elif "release_id" in target:
            raise ServiceError("INVALID_ARGUMENT", "A reviewer does not invoke a method release")
        if target not in fixed:
            fixed.append(target)
    return {**value, "targets": fixed}


def view(store, plan):
    grant = plan["authorization"]
    rows = [r for r in store.rows("budget_entry") if r["plan_id"] == plan["plan_id"]]
    reserved = sum(r["state"] == "reserved" for r in rows)
    spent = sum(r["state"] == "spent" for r in rows)
    return {"unit": "dispatch", "limit": grant["max_attempts"], "parallel_limit": grant["max_parallel"],
            "reserved": reserved, "spent": spent, "available": grant["max_attempts"] - reserved - spent, "active": reserved}


def reserve(store, plan, key):
    prior = store.get("budget_entry", key, required=False)
    if prior:
        if prior["plan_id"] == plan["plan_id"] and prior["state"] == "reserved":
            return prior
        raise ServiceError("CONFLICT", "Reservation already settled or owned by another plan")
    usage = view(store, plan)
    if usage["available"] < 1:
        raise ServiceError("BUDGET_EXHAUSTED", "The plan has no remaining dispatch units")
    if usage["active"] >= usage["parallel_limit"]:
        raise ServiceError("CAPACITY_BUSY", "The authorized concurrent dispatches are occupied")
    return store.put("budget_entry", key, {"key": key, "plan_id": plan["plan_id"], "state": "reserved", "reserved_at": core.now()})


def finish(store, plan_id, key, consumed, receipt):
    entry = store.get("budget_entry", key)
    state = "spent" if consumed else "released"
    if entry["plan_id"] != plan_id:
        raise ServiceError("FORBIDDEN", "Reservation belongs to another plan")
    if entry["state"] != "reserved":
        if entry["state"] == state and entry["receipt"] == receipt:
            return entry
        raise ServiceError("CONFLICT", "Reservation already settled under another receipt")
    return store.put("budget_entry", key, {**entry, "state": state, "receipt": _text(receipt, "settlement receipt", 512),
                                            "settled_at": core.now()})
