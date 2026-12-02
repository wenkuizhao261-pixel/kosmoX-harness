"""Only the new receiving session may open the references frozen at handoff."""
from . import core, plans, service, work_state, research, routing_context


def capture(folder, store, conversation_id, fields):
    work_state._keys(fields, {"blocker","next_action"}, {"source_message_id","work_revision","work_items","plan_id","plan_revision","result_ids","evidence"})
    scope = store.scope
    work_id = scope["work_id"]
    version = fields.get("work_revision")
    state = work_state.dispatch(folder, "work.state", {"work_id":work_id, **({"revision":version} if version is not None else {})})
    result = {"work_revision":state["revision"], "next_action":service._text(fields["next_action"],"next action",2000),
              "blocker":service._text(fields["blocker"],"blocker",2000) if fields["blocker"] != "" else ""}
    if fields.get("source_message_id"):
        message = store.get("message",core.checked_id(fields["source_message_id"],32))
        if message["conversation_id"] != conversation_id:
            raise service.ServiceError("FORBIDDEN","Question belongs to another conversation")
        if not message.get("claim_id"):
            raise service.ServiceError("INVALID_ARGUMENT","Choose a submitted source message")
        result["question"] = {"message_id":message["message_id"],"text":message["text"]}
    if "plan_id" in fields or "plan_revision" in fields:
        plan = plans._read(store, fields.get("plan_id"), plans._positive(fields.get("plan_revision")))
        result["plan"] = {k:plan[k] for k in ("plan_id","revision","source","objective","completion_standard","members")}
        result.setdefault("question",plan["source"])
    db, pr = core.open_project(folder)
    selected = fields.get("result_ids", [])
    if not isinstance(selected,list) or len(selected)>16:
        raise service.ServiceError("INVALID_ARGUMENT","Select up to 16 returned results")
    result["result_ids"] = []
    for key in selected:
        item = store.get("result",core.checked_id(key,32))
        if item["conversation_id"] != conversation_id:
            raise service.ServiceError("FORBIDDEN","Result belongs to another conversation")
        if key not in result["result_ids"]:
            result["result_ids"].append(key)
    result["evidence"] = work_state._refs(folder, service._scope_work(db,pr,work_id), scope, fields.get("evidence",[]))
    chosen = fields.get("work_items",[])
    if not isinstance(chosen,list) or len(chosen)>16:
        raise service.ServiceError("INVALID_ARGUMENT","Select up to 16 Work state items")
    result["work_items"]=[]
    for ref in chosen:
        work_state._keys(ref,{"kind","id"})
        identity=work_state._identity(ref)
        row=next((i for i in state["items"] if work_state._identity(i)==identity),None)
        if not row:
            raise service.ServiceError("NOT_FOUND","Work item unavailable at this revision")
        result["work_items"].append({k:row[k] for k in ("kind","id","revision","status","text")})
    if not result.get("question"):
        raise service.ServiceError("INVALID_ARGUMENT","Choose the original message or the fixed plan")
    return result


def read(folder, store, args, origin):
    if origin is None:
        raise service.ServiceError("FORBIDDEN","Use the bound receiving session")
    allowed = {b["binding_id"] for b in store.rows("binding")
               if b.get("source_session_id")==origin["session_id"] and b["runtime"]==origin["runtime"] and b["native_id"]==origin["native_id"]}
    rows=[r for r in reversed(store.rows("handoff")) if r.get("continuation") and r["recipient_binding_id"] in allowed
          and (not args.get("conversation_id") or r["conversation_id"]==args["conversation_id"])]
    if not rows:
        return {**store.scope,"handoff":None}
    row=rows[0]
    ctx=row["continuation"]
    values=[{"reference":r,"value":routing_context._basis_value(folder,store.scope,r)} for r in ctx["evidence"]]
    results=[{k:v for k,v in store.get("result",i).items() if k in ("result_id","attempt_id","producer_id","text","evidence","receipt_ref")}
             for i in ctx["result_ids"]]
    data={**store.scope,"handoff":{**row,"continuation":{**ctx,"selected_evidence":values,"returned_results":results}}}
    if len(core.encode(data))>100000:
        raise service.ServiceError("INVALID_ARGUMENT","Handoff exceeds the receiving context budget")
    return data
