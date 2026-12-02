import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { RoutingHandoff } from "./RoutingHandoff";
import { readStep } from "@/lib/researchSteps";
import { loadProjectResearch } from "@/lib/kosmoxResearch";
import { locateEvidence } from "@/lib/changeSource";
import { workRouting, type PaneIdentity, type RoutingAssignment, type RoutingBinding,
  type RoutingConversation, type RoutingEvidence, type RoutingProjection, type RoutingScope, type RoutingPlan } from "@/lib/workRouting";

type Reviewer = {enabled:boolean;available:boolean;runtime:string;adapter_id:string;account_id:string};
const terminal = new Set(["failed","returned","cancelled"]);
const actionClass = "rounded border px-2 py-1 disabled:opacity-50";
const label = (b: RoutingBinding) => [b.runtime,b.account_id,b.native_id].join(" / ");

export function WorkRoutingPanel({scope,projection,pane,refresh,onHandoff,onDetailSend}:{
  scope:RoutingScope; projection:RoutingProjection; pane?:PaneIdentity; refresh:()=>Promise<void>;
  onHandoff:(id:string)=>void;
  onDetailSend:(a:RoutingAssignment,b:RoutingBinding,c:RoutingConversation,text:string)=>Promise<void>;
}) {
  const {t}=useTranslation("session");
  const [open,setOpen] = useState(false);
  const [reviewer,setReviewer] = useState<Reviewer>();
  const [notice,setNotice] = useState("");
  const [busy,setBusy] = useState(false);
  const locked = useRef(false);
  const [picked,setPicked] = useState("");
  const [drafts,setDrafts] = useState<Record<string,string>>({});
  const [allowRetry,setAllowRetry] = useState("");
  const [proof,setProof] = useState("");
  const [plans,setPlans] = useState<Pick<RoutingPlan,"plan_id"|"objective"|"revision">[]>([]);
  const [plan,setPlan] = useState<RoutingPlan>();
  const [revision,setRevision] = useState("");
  const selected = projection.conversations.find(c=>c.conversation_id===picked) ?? projection.conversations[0];
  useEffect(()=>{
    if (!open) return;
    let current=true;
    invoke<Reviewer>("routing_review_status").then(r=>{if(current)setReviewer(r);})
      .catch(()=>{if(current)setNotice("The desktop reviewer is unavailable.");});
    workRouting(scope,"plan.list",{}).then(data=>{if(current)setPlans(data.plans);})
      .catch(()=>{if(current)setNotice("The Work plan list is unavailable.");});
    void refresh();
    return ()=>{current=false;};
  },[open,refresh,scope.projectId,scope.workId]);
  async function perform(fn:()=>Promise<void>) {
    if(locked.current)return;
    locked.current=true; setBusy(true); setNotice("");
    try { await fn(); }
    catch(e) { setNotice(e instanceof Error ? e.message : typeof e==="string"?e:JSON.stringify(e)); }
    finally { await refresh(); locked.current=false; setBusy(false); }
  }
  async function readProof(ref:RoutingEvidence) {
    if(ref.kind==="step"){
      const step=await readStep(scope,ref.step_id,ref.revision);
      setProof(JSON.stringify({title:step.title,agreement:step.agreement,checks:step.checks},null,2)); return;
    }
    const research=await loadProjectResearch(scope.projectId,scope.workId);
    const work=research.works.find(w=>w.id===scope.workId);
    if(ref.kind==="material"){
      const material = await workRouting(scope, "material.read", {material_id:ref.material_id, revision:ref.revision});
      if(material.preview === null || material.revision !== ref.revision) throw new Error("Preview unavailable for this version.");
      const selected = locateEvidence(material.preview, ref.locator);
      if(ref.locator && selected === undefined) throw new Error("Selection unavailable in this material preview.");
      setProof(selected ?? material.preview.slice(0,8000)); return;
    }
    const row=ref.kind==="run"?work?.runs?.find(r=>r.id===ref.run_id):work?.changes?.find(c=>c.change_id===ref.change_id);
    if(!row)throw new Error("This evidence is unavailable in the Work record.");
    setProof(JSON.stringify(row,null,2));
  }
  return <details data-testid="work-routing-panel" className="max-h-[45vh] shrink-0 overflow-auto border-b px-3 py-1 text-xs"
    onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary className="cursor-pointer font-medium">{t("routing.title")}</summary>
    {open && <div className="space-y-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={actionClass} disabled={busy} onClick={()=>void perform(async()=>{await refresh();})}>{t("routing.refresh")}</button>
        {reviewer && <><span>{t("routing.review")} · {reviewer.account_id} · {t(reviewer.enabled?"routing.enabled":reviewer.available?"routing.disabled":"routing.unavailable")}</span>
          <button data-testid="routing-review-toggle" className={actionClass} disabled={busy || (!reviewer.available && !reviewer.enabled)}
            onClick={()=>void perform(async()=>setReviewer(await invoke<Reviewer>("routing_review_set_enabled",{enabled:!reviewer.enabled})))}>
            {t(reviewer.enabled?"routing.disable":"routing.enable")}</button></>}
      </div>
      {plans.length>0 && <section className="space-y-1">
        <h4>{t("routing.plans")}</h4>
        {plans.map(p=><button key={p.plan_id} className={actionClass} disabled={busy} onClick={()=>void perform(async()=>{
          setPlan(await workRouting(scope,"plan.get",{plan_id:p.plan_id,revision:p.revision}));setRevision(String(p.revision));
        })}>{p.objective} · r{p.revision}</button>)}
        {plan && <div>
          <p>{plan.objective} · r{plan.revision} · {plan.status}</p>
          <p>{t("routing.source")} · {plan.source.text}</p><p>Completion criterion · {plan.completion_standard}</p>
          <p>Revision reason · {plan.reason}</p>
          {plan.members.map(member=><p key={member.step_id}>Task {member.step_id} · agreement r{member.agreement_revision}
            {member.depends_on.map(d=><span key={d.step_id}> · requires {d.step_id} r{d.agreement_revision}{d.check_id && " · Check "+d.check_id}
              {d.deliverable && " · "+d.deliverable.material_id+" / "+d.deliverable.revision}</span>)}</p>)}
          {plan.view && Object.entries(plan.view.blocked).map(([task,reasons])=><p key={task}>Blocked {task} · {reasons.join(", ")}</p>)}
          {plan.conclusion && <p>{plan.conclusion}</p>}
          {plan.synthesis?.map((item,i)=><button key={i} className={actionClass} onClick={()=>void perform(()=>readProof(item))}>Open synthesis evidence · {item.kind}</button>)}
          <label>{t("routing.revision")} <input className="w-16" type="number" min="1" value={revision} onChange={e=>setRevision(e.target.value)}/></label>
          <button className={actionClass} disabled={busy || !Number.isSafeInteger(Number(revision)) || Number(revision)<1} onClick={()=>void perform(async()=>{
            setPlan(await workRouting(scope,"plan.get",{plan_id:plan.plan_id,revision:Number(revision)}));
          })}>{t("routing.openRevision")}</button>
        </div>}
      </section>}
      {!selected && <p>{t("routing.empty")}</p>}
      {selected && <>
        <select aria-label={t("routing.conversation")} value={selected.conversation_id} onChange={e=>setPicked(e.target.value)}>
          {projection.conversations.map(c=><option key={c.conversation_id}>{c.conversation_id}</option>)}</select>
        <p>{t("routing.primary")} · {projection.bindings.filter(b=>b.binding_id===selected.active_recipient_binding_id).map(label)} · r{selected.routing_revision}</p>
        {pane && <RoutingHandoff key={JSON.stringify([selected.conversation_id,pane.runtime,pane.nativeId])}
          scope={scope} pane={pane} conversation={selected} projection={projection} plan={plan} busy={busy}
          perform={perform} readProof={readProof} onSaved={id=>{onHandoff(id);setNotice(t("routing.handoffSaved"));}}/>}
        {projection.messages.filter(m=>m.conversation_id===selected.conversation_id).map(m=>
          <details key={m.message_id}><summary>{t("routing.message")} · {m.message_id} · {t(m.claim_id?"routing.claim":"routing.recorded")}</summary>
            <p>{t("routing.recipient")} · {m.recipient_binding_id}</p><p className="whitespace-pre-wrap">{m.text}</p></details>)}
        {projection.assignments.filter(a=>a.conversation_id===selected.conversation_id).map(a=>{
          const attempts=projection.attempts.filter(t=>t.assignment_id===a.assignment_id);
          const target=projection.bindings.find(b=>b.binding_id===(attempts[attempts.length - 1]?.target_binding_id ?? a.target_binding_id));
          return <article key={a.assignment_id} className="space-y-2 rounded border p-2">
            <p>Task {a.step_id} · agreement r{a.agreement_revision}</p>
            <p>{a.target.runtime} / {a.target.adapter_id} / {a.target.account_id} · assignment {a.assignment_id}</p>
            {attempts.map(at=><div key={at.attempt_id} className="space-y-1">
              <p>Attempt {at.attempt_id} · {at.state} · last confirmed {at.last_confirmed_state} · Work r{at.work_revision}</p>
              {at.cancel_requested_at && <p>Cancellation requested</p>}
              {at.blocked_reason && <p>{at.blocked_reason}</p>}
              {at.observations?.map((o,i)=><p key={i}>{o.state} · {o.receipt_ref}</p>)}
              {at.evidence.map((item,i)=><button key={i} className={actionClass} disabled={busy}
                onClick={()=>void perform(()=>readProof(item))}>{item.kind} · {item.kind==="material"?item.name ?? item.material_id:
                  item.kind==="step"?item.title ?? item.step_id:item.kind==="run"?item.run_id:item.change_id}
                  {"revision" in item && " · "+item.revision}{"locator" in item && item.locator && " · "+item.locator}</button>)}
              <div className="flex flex-wrap gap-2">
                <button className={actionClass} disabled={busy} onClick={()=>void perform(async()=>{
                  const q=await workRouting(scope,"routing.query",{attempt_id:at.attempt_id});
                  setNotice("Original attempt "+q.attempt_id+" · "+q.state);
                })}>{t("routing.query")}</button>
                {!terminal.has(at.state) && !at.cancel_requested_at && <button className={actionClass} disabled={busy}
                  onClick={()=>void perform(async()=>{await workRouting(scope,"routing.cancel",{attempt_id:at.attempt_id,
                    request_id:"cancel:"+at.attempt_id});})}>{t("routing.cancel")}</button>}
                {attempts[attempts.length - 1]===at && (terminal.has(at.state) || at.state==="unknown") &&
                  <button className={actionClass} disabled={busy || !reviewer?.enabled} onClick={()=>{
                    if(at.state==="unknown" && allowRetry!==at.attempt_id){setAllowRetry(at.attempt_id);return;}
                    void perform(async()=>{
                      const evidence=at.evidence.map(item=>{const {name:_name,title:_title,...p}=item as RoutingEvidence & {name?:string;title?:string};return p;});
                      await workRouting(scope,"routing.attempt",{assignment_id:a.assignment_id,work_revision:at.work_revision,evidence,
                        retry_of_attempt_id:at.attempt_id,...(at.state==="unknown"?{acknowledge_unknown:true}:{}),
                        request_id:"retry:"+at.attempt_id});setAllowRetry("");
                    });
                  }}>{t(allowRetry===at.attempt_id?"routing.retryUnknown":"routing.retry")}</button>}
              </div>
              {projection.results.filter(r=>r.attempt_id===at.attempt_id).map(r=><section key={r.result_id} className="rounded bg-surface p-2">
                <strong>{t("routing.result")} · {r.result_id}</strong><p className="whitespace-pre-wrap">{r.text}</p>
                <p>Produced by {r.producer_id} · execution {r.execution_id} · output {r.output_id}</p>
                <p>{t("routing.receipt")} · {r.receipt_ref}</p>
                {r.evidence.map((item,i)=><button key={i} className={actionClass} onClick={()=>void perform(()=>readProof(item))}>
                  Open evidence · {item.kind}</button>)}
                <p>{t(projection.deliveries.some(d=>d.result_id===r.result_id)?"routing.delivered":"routing.deliveryPending")}</p>
              </section>)}
            </div>)}
            {target?.source_session_id && <form onSubmit={e=>{e.preventDefault();const text=drafts[a.assignment_id]?.trim();if(text)void perform(async()=>{
              await onDetailSend(a,target,selected,text); setDrafts(prev=>({...prev,[a.assignment_id]:""}));});}}>
              <label>Detail message to {label(target)}<textarea value={drafts[a.assignment_id] ?? ""} disabled={busy}
                onChange={e=>setDrafts({...drafts,[a.assignment_id]:e.target.value})}/></label>
              <button className={actionClass} disabled={busy}>Send to reviewer session</button>
            </form>}
          </article>;
        })}
      </>}
      {proof && <pre className="max-h-40 overflow-auto whitespace-pre-wrap">{proof}</pre>}
      {notice && <p role="status">{notice}</p>}
    </div>}
  </details>;
}
