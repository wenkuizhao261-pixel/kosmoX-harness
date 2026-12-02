"""Execute an authorized, claimed solver attempt with one fixed input and durable Run."""
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory

from . import core, goldstone, research, routing, routing_store, service, step_agreement, work_state, workpoint

METHODS = {goldstone.SPECTRUM, goldstone.SYMMETRY}


def input_ref(attempt):
    refs = [r for r in attempt["evidence"] if r["kind"] == "material" and r.get("locator") in (None,"$")]
    if len(refs) != 1:
        raise service.ServiceError("INVALID_ARGUMENT","Choose one complete standing-mode model material revision")
    return {k:refs[0][k] for k in ("kind","material_id","revision")}


def grant(folder, args, actor):
    if actor != "service:routing":
        raise service.ServiceError("FORBIDDEN","Only the owning execution host can spend this grant")
    db, project = core.open_project(folder)
    work = service._scope_work(db,project,args["work_id"])
    scope = {k:project[k] for k in ("project_id","copy_id")} | {"work_id":work.name}
    with routing_store.transaction(db,scope,write=False) as store:
        at = store.get("attempt",core.checked_id(args["attempt_id"],32))
        ass = store.get("assignment",at["assignment_id"])
        if (not at.get("target_binding_id") or args["claim_id"] != at.get("claim_id") or
            ass.get("responsibility") != "executor" or ass.get("capability") not in METHODS or
            at.get("cancel_requested_at") or at["state"] in ("cancelled","failed","returned")):
            raise service.ServiceError("FORBIDDEN","No active bound solver grant")
        binding = store.get("binding",at["target_binding_id"])
        if not binding.get("source_session_id"):
            raise service.ServiceError("FORBIDDEN","The executor must have bound its actual source session")
        origin = {"runtime":binding["runtime"],"native_id":binding["native_id"],"session_id":binding["source_session_id"]}
        release = next(m for m in goldstone.catalog() if m["operation_id"] == ass["capability"])
        expected = ass.get("release_id")
        if not expected or expected != release["release_id"]:
            raise service.ServiceError("CONFLICT","The assigned solver release is unavailable")
        return work,scope,at,release,origin


def run_id(scope, attempt):
    return work_state._hash([scope,attempt["attempt_id"],"projected-solver/1"])[:32]


def _record(work, scope, at, release, origin, folder):
    rid = run_id(scope,at)
    ref = input_ref(at)
    agreement = service.run_agreement(folder,{"work_id":work.name,"step_id":at["step_id"],"agreement_revision":at["agreement_revision"]},"service:routing")
    op = {**release,"request_id":at["attempt_id"],"assignment_id":at["assignment_id"],"attempt_id":at["attempt_id"]}
    run = {"schema":"kosmox.run/1", **scope,"run_id":rid,"requested_at":core.now(),"status":"accepted",
           "input":ref,"agreement_ref":agreement,"session_ref":origin,"operation_ref":op,"method":release["implementation"]}
    loc = core.storage_path(work) / "runs" / rid
    with TemporaryDirectory(dir=work) as tmp:
        stage = Path(tmp)/"run"
        stage.mkdir()
        core.write_record(stage/"request.json",run)
        if not core.publish_dir(stage,loc):
            return core.show(folder,work.name,rid)
    try:
        research.material_read(folder,{"work_id":work.name,"material_id":ref["material_id"],"revision":ref["revision"]})
        source=core.storage_path(work)/"research"/"materials"/ref["material_id"]/ref["revision"]/"content"
        if workpoint._regular(source).st_size > 2_000_000:
            raise ValueError("Projected model exceeds 2 MB")
        content=source.read_bytes()
        if hashlib.sha256(content).hexdigest()!=ref["revision"]:
            raise ValueError("Model bytes differ from their frozen revision")
        measurement=goldstone.solve(release["operation_id"],json.loads(content))
        with TemporaryDirectory(dir=loc) as tmp:
            stage=Path(tmp)/"final";stage.mkdir()
            out={"schema":"kosmox.result/1","produced_by":rid,"project_id":scope["project_id"],"result":measurement}
            core.write_record(stage/"output.json",out)
            run.update(status="succeeded",finished_at=core.now(),result=measurement,
                       output={"artifact_id":rid,"revision":core.digest(stage/"output.json"),"file":"final/output.json"})
            core.write_record(stage/"receipt.json",run);stage.rename(loc/"final")
    except (OSError, ValueError, KeyError, TypeError, ArithmeticError, IndexError) as exc:
        run.update(status="failed",finished_at=core.now(),error=str(exc))
        with TemporaryDirectory(dir=loc) as tmp:
            stage=Path(tmp)/"final";stage.mkdir()
            core.write_record(stage/"receipt.json",run);stage.rename(loc/"final")
    return run


def operation(folder, op, args, actor):
    required={"work_id","attempt_id","claim_id"}
    work_state._keys(args, required | ({"text","execution_id"} if op=="operation.assess_execution" else set()))
    work,scope,at,release,origin=grant(folder,args,actor)
    method=release["operation_id"]
    rid = run_id(scope, at)
    answer_dir = core.storage_path(work) / "runs" / rid / "native-answer"
    if op=="operation.recover_execution" and not (answer_dir / "record.json").exists():
        return {"recovered":False}
    if op=="operation.run_execution":
        run=_record(work,scope,at,release,origin,folder)
    else:
        run=core.show(folder,work.name,run_id(scope,at))
    if run["status"]!="succeeded":
        return {"run_id":run["run_id"],"status":run["status"],"error":run.get("error")}
    r=run["result"]
    output=research.material_attach(folder,{"work_id":work.name,"path":str(core.storage_path(work)/"runs"/run["run_id"]/"final/output.json")})
    if output["revision"]!=run["output"]["revision"]:
        raise service.ServiceError("INTEGRITY","Solver output does not match the Run receipt")
    summary=({k:r[k] for k in ("relative_defects","threshold","passed","scope")} if method==goldstone.SYMMETRY else
             {"grids":[{k:v for k,v in grid.items() if k!="spectrum"} for grid in r["grids"]],
              "threshold":r["threshold"],"passed":r["passed"],"scope":r["scope"]})
    check=step_agreement.dispatch(folder,"step.check",{"work_id":work.name,"step_id":at["step_id"],
        "agreement_revision":at["agreement_revision"],"observed":json.dumps(summary,sort_keys=True),"limitations":r["scope"],
        "verdict":"passed" if r["passed"] else "failed","request_id":"solver-check:"+run["run_id"],"run_id":run["run_id"]},
        "service:"+method,check_criterion=release["output_check"])
    refs=[{"kind":"run","run_id":run["run_id"]},{"kind":"material","material_id":output["material_id"],"revision":output["revision"],"locator":"$.result"},
          {"kind":"step","step_id":at["step_id"],"revision":at["agreement_revision"],"check_id":check["check_id"]}]
    reply={"run_id":run["run_id"],"status":"succeeded","measurements":summary,"evidence":refs}
    if op in ("operation.assess_execution","operation.recover_execution"):
        if op == "operation.assess_execution":
            answer = {"attempt_id":at["attempt_id"],"session_ref":origin,
                      "execution_id":core.checked_id(args["execution_id"].replace("-",""),32),
                      "text":service._text(args["text"],"native answer",4000)}
            if not research._publish(answer_dir,answer) and core.read_record(answer_dir/"record.json") != answer:
                raise service.ServiceError("CONFLICT","This execution already returned a different answer")
        else:
            answer = core.read_record(answer_dir/"record.json")
        if answer["attempt_id"] != at["attempt_id"] or answer["session_ref"] != origin:
            raise service.ServiceError("INTEGRITY","The saved native answer does not belong to this execution")
        reply["assessment"]=service.dispatch(folder,"step.assess",{"work_id":work.name,"step_id":at["step_id"],
            "agreement_revision":at["agreement_revision"],"expected_assessment_revision":0,"body":answer["text"],
            "scope":r["scope"],"limitations":r["scope"],"evidence":refs,"request_id":"solver-assessment:"+at["attempt_id"],
            "status":"completed","attempt_id":at["attempt_id"]},actor="harness:"+origin["runtime"],session_origin_ref=origin)
        with routing_store.transaction(core.open_project(folder)[0], scope, write=False) as store:
            binding = store.get("binding", at["target_binding_id"])
        actual = answer["execution_id"]
        reply["routed"] = routing.dispatch(folder, "routing.result", {
            "work_id":work.name,"attempt_id":at["attempt_id"],"producer_id":":".join(binding[k] for k in ("runtime","adapter_id","account_id","native_id")),
            "execution_id":actual, "output_id":"task-assessment", "text":answer["text"],"evidence":refs,
            "receipt_ref":"acp:"+at["attempt_id"]+":"+actual+":end_turn:native-text",
            "request_id":"routed-assessment:"+at["attempt_id"]},"service:routing")
    return reply
