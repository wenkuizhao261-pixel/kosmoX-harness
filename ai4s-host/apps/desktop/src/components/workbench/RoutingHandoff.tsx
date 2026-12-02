import { useState } from "react";
import { useTranslation } from "react-i18next";
import { bindPane, routingKey, workRouting, type PaneIdentity, type RoutingContinuation,
  type RoutingConversation, type RoutingEvidence, type RoutingPlan, type RoutingProjection, type RoutingScope } from "@/lib/workRouting";

type Props = {
  scope: RoutingScope;
  pane: PaneIdentity;
  conversation: RoutingConversation;
  projection: RoutingProjection;
  plan?: RoutingPlan;
  busy: boolean;
  perform: (action: () => Promise<void>) => Promise<void>;
  readProof: (ref: RoutingEvidence) => Promise<void>;
  onSaved: (conversationId: string) => void;
};

function evidenceId(ref: RoutingEvidence) {
  const {name: _name, title: _title, ...fixed} = ref as RoutingEvidence & {name?:string; title?:string};
  return JSON.stringify(fixed);
}

function evidenceLabel(ref: RoutingEvidence) {
  if (ref.kind === "change") return ref.change_id;
  const location = ref.locator ? " · " + ref.locator : "";
  if (ref.kind === "material") return [ref.name ?? ref.material_id, ref.revision].join(" · ") + location;
  if (ref.kind === "step") return [ref.title ?? ref.step_id, "r" + ref.revision, ref.check_id].filter(Boolean).join(" · ") + location;
  return ref.run_id + location;
}

export function RoutingHandoff({scope,pane,conversation,projection,plan,busy,perform,readProof,onSaved}: Props) {
  const {t} = useTranslation("session");
  const [editing, setEditing] = useState(false);
  const [includedPlan, setIncludedPlan] = useState("");
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [source, setSource] = useState("");
  const [blocker, setBlocker] = useState("");
  const [next, setNext] = useState("");
  const planKey = plan && JSON.stringify([plan.plan_id, plan.revision]);
  const includePlan = !!planKey && includedPlan === planKey;
  const assignments = projection.assignments.filter(a => a.conversation_id === conversation.conversation_id);
  const assignmentIds = new Set(assignments.map(a => a.assignment_id));
  const results = projection.results.filter(r => assignmentIds.has(r.assignment_id));
  const attempts = projection.attempts.filter(a => assignmentIds.has(a.assignment_id));
  const candidates: RoutingEvidence[] = [
    ...assignments.map(a => ({kind:"step" as const, step_id:a.step_id, revision:a.agreement_revision})),
    ...attempts.flatMap(a => a.evidence), ...results.flatMap(r => r.evidence),
  ];
  if (plan) {
    candidates.push(...(plan.synthesis ?? []));
    for (const member of plan.members) {
      candidates.push({kind:"step",step_id:member.step_id,revision:member.agreement_revision});
      for (const d of member.depends_on) {
        candidates.push({kind:"step",step_id:d.step_id,revision:d.agreement_revision,...(d.check_id ? {check_id:d.check_id} : {})});
        if (d.deliverable) candidates.push(d.deliverable);
      }
    }
  }
  const evidence = [...new Map(candidates.map(ref => [evidenceId(ref), ref])).entries()];
  const sourceMessages = projection.messages.filter(m => m.conversation_id === conversation.conversation_id && m.claim_id);
  const toggle = (key: string, value: boolean) => setSelected(prev => ({...prev, [key]:value}));
  const currentRecipient = projection.bindings.find(b=>b.binding_id === conversation.active_recipient_binding_id);
  const isPrimary = currentRecipient?.runtime === pane.runtime && currentRecipient.native_id === pane.nativeId;
  const save = async () => {
    const continuation: RoutingContinuation = {
      ...(includePlan && plan ? {plan_id:plan.plan_id,plan_revision:plan.revision} : {}),
      ...(source ? {source_message_id:source} : {}),
      evidence: evidence.filter(([id]) => selected[id]).map(([id]) => JSON.parse(id) as RoutingEvidence),
      result_ids: results.filter(r => selected[r.result_id]).map(r => r.result_id),
      blocker:blocker.trim(), next_action:next.trim(),
    };
    const bound = await bindPane(scope,pane,conversation.conversation_id);
    if (bound.runtime !== pane.runtime || bound.native_id !== pane.nativeId ||
        bound.conversation_id !== conversation.conversation_id || !bound.source_session_id)
      throw new Error(t("routing.unavailable"));
    const receipt = await workRouting(scope,"routing.handoff",{conversation_id:conversation.conversation_id,
      expected_routing_revision:conversation.routing_revision,recipient_binding_id:bound.binding_id,continuation,
      request_id:await routingKey(["handoff",conversation.conversation_id,conversation.routing_revision,bound.binding_id,continuation])});
    if (receipt.active_recipient_binding_id !== bound.binding_id || receipt.conversation_id !== conversation.conversation_id)
      throw new Error(t("routing.unavailable"));
    onSaved(conversation.conversation_id);
    setEditing(false);
  };
  if (isPrimary) return null;
  if (!editing) return <button type="button" className="rounded border px-2 py-1" disabled={busy}
    onClick={() => setEditing(true)}>{t("routing.prepare")}</button>;
  return <fieldset data-testid="routing-handoff" disabled={busy} className="space-y-2 rounded border p-2">
    <legend>{t("routing.prepare")}</legend>
    <p>{t("routing.recipient")} · {pane.runtime} / {pane.nativeId} · r{conversation.routing_revision}</p>
    {plan && <label className="block"><input type="checkbox" checked={includePlan}
      onChange={e => setIncludedPlan(e.target.checked ? planKey! : "")}/> {t("routing.includePlan")} · {plan.objective} · r{plan.revision}</label>}
    {!!sourceMessages.length && <label className="block">{t("routing.source")} <select value={source} onChange={e => setSource(e.target.value)}>
      <option value="">{t("routing.none")}</option>
      {sourceMessages.map(m => <option key={m.message_id} value={m.message_id}>{m.text.slice(0,180)} · {m.message_id}</option>)}
    </select></label>}
    {!!evidence.length && <fieldset><legend>{t("routing.includeEvidence")}</legend>
      {evidence.map(([id,ref]) => <div key={id}><label><input type="checkbox" checked={!!selected[id]}
        onChange={e=>toggle(id,e.target.checked)}/> {evidenceLabel(ref)}</label>
        <button type="button" className="mx-2 underline" onClick={() => void perform(()=>readProof(ref))}>{t("routing.preview")}</button></div>)}
    </fieldset>}
    {!!results.length && <fieldset><legend>{t("routing.includeResults")}</legend>
      {results.map((r,i) => <label key={r.result_id} className="block"><input type="checkbox" checked={!!selected[r.result_id]}
        onChange={e=>toggle(r.result_id,e.target.checked)}/> {i===results.length-1 && t("routing.last")+" · "}{r.result_id}
        <span className="block whitespace-pre-wrap">{r.text}</span></label>)}</fieldset>}
    <label className="block">{t("routing.blocker")}<textarea maxLength={2000} value={blocker} onChange={e=>setBlocker(e.target.value)}/></label>
    <label className="block">{t("routing.next")}<textarea maxLength={2000} value={next} onChange={e=>setNext(e.target.value)}/></label>
    <button type="button" className="rounded border px-2 py-1" disabled={!next.trim() || (!includePlan && !source)}
      onClick={() => void perform(save)}>{t("routing.handoff")}</button>
  </fieldset>;
}
