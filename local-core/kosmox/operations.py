"""Resolve the bundled local directionality release and journal its actual invocation."""
import math
from pathlib import Path

import numpy as np

from . import core, floquet, research, service, step_agreement, work_state, workpoint


OPS = {"operation.catalog", "operation.adopt", "operation.invoke", "operation.get", "operation.run_execution", "operation.assess_execution", "operation.recover_execution"}
KEY = "operation.directionality.release"
CHECKER = "directionality-output/1"
INVOKE = {"work_id", "operation_id", "contract_version", "release_id", "artifact_id", "revision",
          "harmonic", "step_id", "agreement_revision", "request_id"}


def _release():
    manifest = {"capability_id": "floquet.directionality", "operation_id": "directionality", "contract_version": "1",
                "implementation": {"id": "kosmox.floquet.analyze", "sha256": core.digest(Path(floquet.__file__))},
                "numpy_version": np.__version__, "connector_version": None, "resource": "local-cpu",
                "input_representation": core.REPRESENTATION, "output_check": CHECKER}
    return {**manifest, "release_id": work_state._hash(manifest)}


def _scope(folder, args):
    db, project = core.open_project(folder)
    work = research._storage_path(service._scope_work(db, project, args.get("work_id")))
    return db, project, work


def _active(state):
    return next((item for item in state["items"] if item["kind"] == "decision" and item["id"] == KEY
                 and item["status"] == "accepted"), None)


def _request(project, work, actor, request):
    return "invoke:" + work_state._hash([project["project_id"], project["copy_id"], work.name, actor, request])


def _identity(ref):
    return {k: ref[k] for k in ("operation_id", "contract_version", "release_id")}


def _run(folder, work, run_id):
    run = service._show(folder, work.name, core.checked_id(run_id, 32))
    if not run.get("operation_ref"):
        raise service.ServiceError("NOT_FOUND", "No invocation receipt for this operation in this Work")
    return run


def _integration(work, run):
    if run["status"] != "succeeded":
        return {"status":"not_applicable"}
    receipt = work / "runs" / run["run_id"] / "operation-integration" / "record.json"
    if not receipt.exists():
        return {"status":"pending"}
    workpoint._regular(receipt)
    result = core.read_record(receipt)
    if any(result.get(k) != run[k] for k in ("run_id","project_id","copy_id","work_id")):
        raise service.ServiceError("INTEGRITY", "Integration receipt does not match this Run")
    return result


def _check(run):
    output = run["result"]
    upper, lower = output["upper"], output["lower"]
    total = upper + lower
    expected = (upper-lower)/total if total else None
    valid = (all(math.isfinite(v) and v >= 0 for v in (upper, lower)) and
             all(output[k] == v for k,v in run["input"]["selection"].items()) and
             (output["directionality"] is None if expected is None else
              isinstance(output["directionality"], (float,int)) and math.isclose(expected,output["directionality"],abs_tol=1e-12)))
    return ("passed" if valid else "failed",
            "Selected harmonic and polarization checked. Upper and lower power fractions and their normalized difference "
            f"were compared to the operation contract: upper={upper}, lower={lower}, directionality={output['directionality']}.")


def _integrate(folder, work, run):
    previous = _integration(work, run)
    if previous["status"] != "pending":
        return previous
    rid = run["run_id"]
    location = work / "runs" / rid
    material = research.material_attach(folder, {"work_id":work.name,"path":str(location / "final/output.json")})
    if material["revision"] != run["output"]["revision"]:
        raise service.ServiceError("INTEGRITY", "Registered output differs from the Run output")
    agreement = run["agreement_ref"]
    verdict, description = _check(run)
    check = step_agreement.dispatch(folder, "step.check", {
        "work_id":work.name,"step_id":agreement["step_id"],"agreement_revision":agreement["revision"],
        "run_id":rid,"request_id":"invoke-check:"+rid,"observed":description,"verdict":verdict,
        "limitations":"Output-contract check only. The scientific interpretation and the Task's other acceptance criteria remain separate."
    }, "service:directionality", check_criterion=CHECKER)
    evidence = [{"kind":"material", "role":"deliverable","material_id":material["material_id"],
                 "revision":material["revision"],"locator":"$.result"},
                {"kind":"step","role":"check","step_id":agreement["step_id"],"revision":agreement["revision"],"check_id":check["check_id"]},
                {"kind":"run","role":"reference","run_id":rid}]
    result_key = "run."+rid
    for attempt in range(4):
        state = work_state.dispatch(folder, "work.state", {"work_id": work.name})
        existing = next((row for row in state["items"] if (row["kind"],row["id"]) == ("result",result_key)),None)
        if existing:
            # Another user may have adopted the result between the state commit and
            # the final integration receipt. Verify its original operation event.
            cursor = 0
            original = None
            while original is None:
                page = work_state.dispatch(folder, "work.history", {"work_id":work.name, "after_revision":cursor,
                                          "through_revision":existing["revision"], "limit":100})
                original = next((e for e in page["events"] if e["request_id"] == "invoke-result:"+rid
                    and e["actor"] == "service:directionality" and any(v["kind"] == "result" and
                        v["id"] == result_key for v in e["changes"])), None)
                cursor = page["next_after"]
                if cursor is None:
                    break
            if original is None:
                raise service.ServiceError("CONFLICT","The invocation output identifier is already in use")
            revision = original["revision"]
            break
        args = {"work_id":work.name,"request_id":"invoke-result:"+rid,"expected_revision":state["revision"],
            "changes":[{"kind":"result","id":result_key,"status":"proposed","text":f"Directionality for harmonic {run['input']['selection']['harmonic']}",
                        "scope":run["result"]["scope"], "evidence":evidence}]}
        try:
            revision = work_state.dispatch(folder, "work.commit", args, "service:directionality")["revision"]
            break
        except service.ServiceError as exc:
            if exc.code != "CONFLICT" or attempt == 3:
                raise
    integration = {k:run[k] for k in ("project_id","copy_id","work_id","run_id")}
    integration.update(status="recorded", state_revision=revision,result_id=result_key, material=evidence[0],
                       check={**evidence[1],"verdict":verdict,"criterion":CHECKER})
    if not research._publish(location / "operation-integration", integration):
        return _integration(work, run)
    return integration


def _reply(folder, work, run, repair=False):
    if repair and run["status"] == "succeeded":
        try:
            integration = _integrate(folder, work, run)
        except (service.ServiceError, OSError, research.ResearchError) as exc:
            integration = {"status":"pending","error":{"code":getattr(exc, "code", "IO_ERROR"), "message":str(exc)}}
    else:
        integration = _integration(work, run)
    return {**run, "request_id":run["operation_ref"]["request_id"], "integration":integration}


def dispatch(folder, op, args, actor, origin=None, turn_ref=None, loaded_skill_sha256=None):
    folder = Path(folder)
    from . import goldstone, solver_run
    if op in ("operation.run_execution","operation.assess_execution","operation.recover_execution"):
        return solver_run.operation(folder,op,args,actor)
    db, project, work = _scope(folder,args)
    if op == "operation.catalog":
        work_state._keys(args, {"work_id"})
        state = work_state.dispatch(folder,"work.state",args)
        decision = _active(state)
        return {"operations":[_release(), *goldstone.catalog()],"adopted_release_id":decision["text"] if decision else None,
                "work_revision":state["revision"],"work_id":work.name}
    if op == "operation.adopt":
        work_state._keys(args, {"work_id", "release_id", "expected_revision", "request_id"})
        manifest = _release()
        if args["release_id"] != manifest["release_id"]:
            raise service.ServiceError("NOT_FOUND","Release unavailable in this installation")
        return work_state.dispatch(folder, "work.commit", {**{k:args[k] for k in ("work_id","expected_revision","request_id")},
            "changes":[{"kind":"decision","id":KEY,"status":"accepted","text":manifest["release_id"],
                        "scope":"Use this local release of floquet.directionality in this Work"}]}, actor, origin, turn_ref=turn_ref)
    if op == "operation.get":
        if "run_id" in args:
            work_state._keys(args, {"work_id","run_id"})
            rid = args["run_id"]
        else:
            work_state._keys(args, {"work_id","request_id"})
            req = _request(project,work,actor,service._text(args["request_id"],"request id",128))
            rid = core.request_run_id(project["project_id"],actor,req)
        return _reply(folder, work, _run(folder,work,rid))
    work_state._keys(args, INVOKE, {"polarization"})
    request = service._text(args["request_id"],"request id",128)
    harmonic, pol = args["harmonic"], args.get("polarization","all")
    if type(harmonic) is not int or not -16 <= harmonic <= 16 or pol not in ("all","TE","TM"):
        raise service.ServiceError("INVALID_ARGUMENT","Choose an integer harmonic and polarization all, TE or TM")
    args = {**args, "polarization":pol}
    fingerprint = work_state._hash([args,actor])
    req = _request(project,work,actor,request)
    rid = core.request_run_id(project["project_id"],actor,req)
    if origin is not None:
        origin = service._origin(work,project["project_id"],work.name,origin)
        if actor != "harness:"+origin["runtime"]:
            raise service.ServiceError("CONFLICT","Caller does not own this session")
    if turn_ref is not None:
        if origin is None:
            raise service.ServiceError("INVALID_ARGUMENT","This native message needs a bound session")
        turn_ref = service._text(turn_ref,"native turn",512)
    if (db / "requests" / rid).is_dir():
        run = _run(folder,work,rid)
        if run["operation_ref"]["intent_sha256"] != fingerprint:
            raise service.ServiceError("CONFLICT","This request is bound to another invocation")
        return _reply(folder,work,run,repair=True)
    manifest = _release()
    if _identity(manifest) != _identity(args):
        raise service.ServiceError("NOT_FOUND","Local operation contract or release unavailable")
    state = work_state.dispatch(folder,"work.state",{"work_id":work.name})
    decision = _active(state)
    if not decision or decision["text"] != manifest["release_id"]:
        raise service.ServiceError("FORBIDDEN","This Work has not adopted the requested release")
    core.guide(folder)
    agreement = service.run_agreement(folder,args,actor)
    step = step_agreement.dispatch(folder,"step.read",{"work_id":work.name,"step_id":args["step_id"]},actor)
    if step["status"] != "active" or step["revision"] != args["agreement_revision"]:
        raise service.ServiceError("CONFLICT","Read the active Task's current agreement before invoking")
    service._scope_input(db,project,args["artifact_id"],args["revision"])
    ref = {**manifest,"request_id":request,"intent_sha256":fingerprint,
           "authorization":{"scope":"local-compute","actor":actor,"work_id":work.name,
                            "decision_id":KEY,"work_revision":decision["revision"]},
           "loaded_skill_versions":[], "project_guide_hashes":project["guides"]}
    # A verified pinned guide is available in the Work. Only an observing harness
    # can attest that it actually loaded a Skill on a particular model request.
    if loaded_skill_sha256 is not None:
        if not origin or core.checked_id(loaded_skill_sha256,64) != project["guides"]["SKILL.md"]:
            raise service.ServiceError("CONFLICT","Loaded Skill does not match this session's pinned project guidance")
        ref["loaded_skill_versions"] = [{"guide":"SKILL.md","sha256":loaded_skill_sha256,"source":"session_host"}]
    if turn_ref and origin:
        ref["turn_ref"] = turn_ref
    try:
        run = core.run(folder,work.name,args["artifact_id"],args["revision"],harmonic,pol,request_id=req,
                       actor=actor,session_ref=origin,agreement_ref=agreement,operation_ref=ref)
    except (core.RunFailed, core.RequestConflict):
        run = _run(folder,work,rid)
        if run["operation_ref"]["intent_sha256"] != fingerprint:
            raise service.ServiceError("CONFLICT","This request is bound to another invocation")
    return _reply(folder,work,run,repair=True)
