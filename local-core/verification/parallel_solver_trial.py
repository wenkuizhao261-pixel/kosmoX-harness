"""Exercise two native Codex ACP executors through the desktop background worker.

Usage: python verification/parallel_solver_trial.py MODEL_JSON NEW_FOLDER WORKER_MJS BRIDGE_MJS CODEX
Uses the explicitly provided, installed Core interpreter for the host subprocesses.
"""
import json
import os
from pathlib import Path
import subprocess
import sys
import time
from datetime import datetime
from kosmox import core, goldstone, service


def main(model, output, worker, bridge, codex):
    output.mkdir(parents=True,exist_ok=False)
    project=output/"project";project.mkdir()
    core.init_project(project)
    work=core.create_work(project,"Axial Goldstone hypothesis")["work_id"]
    def call(op, actor="local-user", **fields):
        return service.dispatch(project,op,{"work_id":work,**fields},actor=actor)
    source=call("session.bind",runtime="opencode",native_id="parallel-acceptance-driver")
    binding=call("routing.bind","service:routing",runtime="opencode",adapter_id="opencode",account_id="default",
                 native_id=source["native_id"],source_session_id=source["session_id"],request_id="bind")
    question="在提供的九模条纹模型和归档基态上验证轴向平移 Goldstone 假设，并指出结论的适用范围。"
    cid=binding["conversation_id"]
    msg=call("routing.send",conversation_id=cid,recipient_binding_id=binding["binding_id"],expected_routing_revision=1,text=question,request_id="user-goal")
    call("routing.send_claim","service:routing",message_id=msg["message_id"],request_id="send-root")
    material=call("material.attach",path=str(model))
    basis={"kind":"material","material_id":material["material_id"],"revision":material["revision"]}
    members=[]; cases=[]
    for cap, title in ((goldstone.SYMMETRY,"检验给定九模模型系数的平移生成元恒等式。"),
                       (goldstone.SPECTRUM,"独立计算 q=0 平移切向量的双周期回归和近单位谱子空间。")):
        step=call("step.begin",request_id=cap,title=title,agreement={"objective":title,"completion_standard":"依据计算量给出有范围的判断，说明局限。"})
        target={"runtime":"cli-codex","adapter_id":"codex-acp","account_id":"default","responsibility":"executor","capability":cap}
        cases.append({"target":target,"step":step["step_id"]});members.append({"step_id":step["step_id"],"agreement_revision":1})
    call("plan.revise",plan_id="parallel",expected_revision=0,source={"text":question},objective=question,reason="Check both branches on the same fixed model",
         completion_standard="Fixed evidence from two independent branches",members=members,request_id="plan",
         authorization={"coordinator_binding_id":binding["binding_id"],"source_message_id":msg["message_id"],
                        "max_attempts":2,"max_parallel":2,"targets":[b["target"] for b in cases]})
    for idx,c in enumerate(cases):
        t=c["target"]
        a=call("routing.assign",conversation_id=cid,message_id=msg["message_id"],step_id=c["step"],agreement_revision=1,
            target_runtime=t["runtime"],target_adapter_id=t["adapter_id"],target_account_id=t["account_id"],
            responsibility=t["responsibility"],capability=t["capability"],plan_id="parallel",plan_revision=1,request_id="assign-"+str(idx))
        c["attempt"]=call("routing.attempt",assignment_id=a["assignment_id"],request_id="attempt-"+str(idx),evidence=[basis],work_revision=0)["attempt_id"]
    profile=output/"private-host";profile.mkdir()
    control={"enabled":True,"scopes":[{"records":str(project),"workspace":str(project),"work_id":work}],
             "profile":str(profile),"python":sys.executable,"bridge":str(bridge),"codex":str(codex)}
    host=subprocess.Popen(["node",str(worker)],stdin=subprocess.PIPE,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,
                          creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
    overlap=False
    try:
        for _ in range(240):
            host.stdin.write((json.dumps(control)+"\n").encode());host.stdin.flush()
            time.sleep(1)
            state=call("routing.get")
            attempts=state["attempts"]
            if len([a for a in attempts if a.get("target_binding_id") and a["last_confirmed_state"] in ("dispatched","accepted","running")])==2:
                overlap=True
            if all(a["state"] in ("failed","cancelled","returned") for a in attempts) and (len(state["deliveries"])==2 or any(a["state"]!="returned" for a in attempts)):
                break
    finally:
        host.stdin.close()
        try: host.wait(timeout=10)
        except subprocess.TimeoutExpired: host.kill();host.wait()
    report={"scope":"The explicit test driver registered both tasks, their budget and assignments. A desktop worker launched two real native Codex sessions. The selected local solver produced each branch's fresh measurements.", "work_id":work,"overlapping_prompts":overlap,"cases":[]}
    for c in cases:
        attempt=call("routing.query",attempt_id=c["attempt"]);obs=attempt["observations"]
        result=attempt["results"][0] if attempt["results"] else {}
        row={"attempt_id":c["attempt"],"task":c["step"],"capability":c["target"]["capability"],"state":attempt["state"],"observations":obs,
             "result_id":result.get("result_id"),"executor":result.get("producer_id")}
        if result:
            row["assessment"]=call("assessment.get",step_id=c["step"])
            run=next(r["run_id"] for r in result["evidence"] if r["kind"]=="run")
            row["run"]=core.show(project,work,run)
        report["cases"].append(row)
    # Derive exact overlap when both native intervals fit between polling ticks.
    if all(c["result_id"] for c in report["cases"]):
        starts=[next(datetime.fromisoformat(v["at"]) for v in r["observations"] if v["state"]=="dispatched") for r in report["cases"]]
        ends=[datetime.fromisoformat(call("routing.query",attempt_id=r["attempt_id"])["results"][0]["created_at"]) for r in report["cases"]]
        report["interval_overlap_seconds"]=(min(ends)-max(starts)).total_seconds()
        report["overlapping_prompts"] |= report["interval_overlap_seconds"]>0
    report["passed"]=bool(report["overlapping_prompts"] and all(c["state"]=="returned" and c["run"]["status"]=="succeeded" for c in report["cases"]))
    (output/"verification.json").write_bytes(core.encode(report))
    print(json.dumps({"passed":report["passed"],"cases":[[r["capability"],r["state"],r["observations"][-1:] ] for r in report["cases"]]}))
    if not report["passed"]:
        raise SystemExit(1)


if __name__=="__main__":
    main(*(Path(a).resolve() for a in sys.argv[1:]))
