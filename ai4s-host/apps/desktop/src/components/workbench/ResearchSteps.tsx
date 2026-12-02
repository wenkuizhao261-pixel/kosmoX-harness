import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  agreementFields, listSteps, readStep, writeStep,
  type Agreement, type StepChange, type StepDetail, type StepStatus, type StepSummary, type Verdict,
} from "@/lib/researchSteps";
import type { ResearchWork } from "@/lib/kosmoxResearch";
import css from "./ResearchSteps.module.css";

type EditMode = "begin" | "revise" | "check" | "end" | null;
type Props = { projectId: string; work: ResearchWork; readOnly: boolean; onChanged: () => void };
const verdictOptions: Verdict[] = ["undetermined", "passed", "failed"];
const outcomeOptions: Exclude<StepStatus,"active">[] = ["completed", "failed", "interrupted"];

function AgreementEditor({ initial }: { initial?: Agreement }) {
  const { t } = useTranslation("session");
  return <fieldset className={css.agreement}>
    <legend>{t("researchSteps.agreement")}</legend>
    {agreementFields.map(key => <label key={key}>{t(`researchSteps.${key}` as const)}
      <textarea name={key} rows={2} required={key === "objective"} defaultValue={initial?.[key] ?? ""}/>
    </label>)}
  </fieldset>;
}

export function ResearchSteps({ projectId, work, readOnly, onChanged }: Props) {
  const { t } = useTranslation("session");
  const workId = work.id;
  const [rows, setRows] = useState<StepSummary[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [selected, select] = useState("");
  const [revision, atRevision] = useState<number>();
  const [detail, setDetail] = useState<StepDetail>();
  const [mode, edit] = useState<EditMode>(null);
  const [loading, setLoading] = useState(true);
  const [paging, setPaging] = useState(false);
  const [loadingChecks, setLoadingChecks] = useState(false);
  const detailRequest = useRef(0);
  const [failure, setFailure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [generation, refresh] = useState(0);
  const alive = useRef(false);
  const inFlight = useRef(false);
  const retry = useRef<{ key: string; id: string } | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  useEffect(() => {
    let stale = false;
    setLoading(true);
    setFailure(false);
    listSteps({ projectId, workId }).then(data => {
      if (!stale) { setRows(data.steps); setNext(data.next_cursor); }
    }).catch(() => { if (!stale) setFailure(true); })
      .finally(() => { if (!stale) setLoading(false); });
    return () => { stale = true; };
  }, [projectId, workId, generation]);
  useEffect(() => {
    let stale = false;
    setDetail(undefined);
    setLoadingChecks(false);
    detailRequest.current += 1;
    if (selected) {
      readStep({ projectId, workId }, selected, revision)
        .then(value => { if (!stale) setDetail(value); })
        .catch(() => { if (!stale) setFailure(true); });
    }
    return () => { stale = true; };
  }, [projectId, workId, selected, revision, generation]);

  function open(id: string, version?: number) {
    edit(null); setFailure(false); select(id); atRevision(version);
  }
  async function loadEarlierChecks() {
    const before = detail?.next_checks_before;
    if (!detail || !before || loadingChecks) return;
    const request = detailRequest.current;
    setLoadingChecks(true);
    try {
      const page = await readStep({projectId, workId}, selected, detail.revision, before);
      if (alive.current && request === detailRequest.current) {
        setDetail(current => {
          if (!current || current.next_checks_before !== before) return current;
          const known = new Set(current.checks.map(check => check.check_id));
          return {...current, next_checks_before: page.next_checks_before,
            checks: [...page.checks.filter(check => !known.has(check.check_id)), ...current.checks]};
        });
      }
    } catch {
      if (alive.current && request === detailRequest.current) setFailure(true);
    } finally {
      if (alive.current && request === detailRequest.current) setLoadingChecks(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (readOnly || !mode || inFlight.current) return;
    const fields = new FormData(event.currentTarget);
    const value = (name: string) => String(fields.get(name) ?? "").trim();
    let change: StepChange;
    if (mode === "begin" || mode === "revise") {
      const agreement: Agreement = { objective: value("objective") };
      for (const key of agreementFields) if (value(key)) agreement[key] = value(key);
      if (!agreement.objective) return;
      if (mode === "begin") change = { action: mode, title:value("title"), agreement };
      else if (detail) change = { action: mode, expected_revision: detail.current_revision, agreement, reason:value("reason") };
      else return;
    } else if (mode === "check" && detail) {
      change = { action: mode, agreement_revision:detail.revision, observed:value("observed"), verdict:value("verdict") as Verdict };
      if (value("limitations")) change.limitations = value("limitations");
      if (value("run_id")) change.run_id = value("run_id");
    } else if (mode === "end" && detail) {
      change = { action: mode, expected_revision:detail.current_revision, status:value("status") as Exclude<StepStatus,"active">, outcome:value("outcome") };
    } else return;
    const step = mode === "begin" ? null : selected;
    const key = JSON.stringify([projectId, workId, step, change]);
    if (retry.current?.key !== key) {
      const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), n=>n.toString(16).padStart(2,"0")).join("");
      retry.current = { key, id };
    }
    inFlight.current = true;
    setBusy(true); setFailure(false);
    try {
      const result = await writeStep({ projectId, workId }, step, change, retry.current.id);
      if (!alive.current) return;
      retry.current = null;
      open(result.step_id); refresh(n => n + 1); onChanged();
    } catch { if (alive.current) setFailure(true); }
    finally { inFlight.current = false; if (alive.current) setBusy(false); }
  }
  const active = detail?.status === "active";
  const history = work.events.filter(entry=>entry.kind === "step" && !rows.some(row=>row.step_id===entry.id));
  return <section className={css.page} aria-label={t("researchSteps.title")}>
    <header>
      <h2>{t("researchSteps.title")}</h2>
      <button type="button" disabled={busy || paging} onClick={()=>{edit(null); refresh(n=>n+1);}}>{t("researchSteps.refresh")}</button>
      {!readOnly && <button type="button" disabled={busy} onClick={()=>{ select(""); atRevision(undefined); edit("begin"); setFailure(false); }}>{t("researchSteps.new")}</button>}
    </header>
    {failure && <p role="alert">{t("researchSteps.error")}</p>}
    {loading && <p role="status">{t("researchSteps.loading")}</p>}
    {rows.length > 0 && <div className={css.list} aria-label={t("researchSteps.title")}>
      {rows.map(row => <button type="button" key={row.step_id} disabled={busy} aria-pressed={row.step_id===selected}
        onClick={()=>open(row.step_id)}><strong>{row.title}</strong><small>{t(`researchSteps.${row.status}` as const)} · {t("researchSteps.version", {n:row.revision})}</small></button>)}
      {next && <button type="button" disabled={paging || busy || loading} onClick={async()=>{
        setPaging(true);
        try {
          const data = await listSteps({projectId,workId}, next);
          if (alive.current) { setRows(old=>[...old,...data.steps.filter(row=>!old.some(prev=>prev.step_id===row.step_id))]); setNext(data.next_cursor); }
        } catch { if (alive.current) setFailure(true); }
        finally { if (alive.current) setPaging(false); }
      }}>{t("researchSteps.more")}</button>}
    </div>}
    {!rows.length && !loading && !failure && !mode && <p>{t("researchSteps.empty")}</p>}

    {detail && selected && mode !== "begin" && <article className={css.detail}>
      <h3>{detail.title}</h3>
      <div className={css.meta}>
        <span>{t(`researchSteps.${detail.status}` as const)}</span>
        <label>{t("researchSteps.viewRevision")}
          <select value={detail.revision} disabled={busy} onChange={e=>open(selected,Number(e.target.value))}>
            {[...new Set([detail.revision,detail.current_revision,...detail.revisions.map(r=>r.revision)])]
              .sort((a,b)=>b-a).map(n=><option key={n} value={n}>{t("researchSteps.version",{n})}</option>)}
          </select>
        </label>
        {detail.truncated?.revisions && <form className={css.meta} onSubmit={event=>{
          event.preventDefault();
          const target = Number(new FormData(event.currentTarget).get("version"));
          if (Number.isInteger(target) && target >= 1 && target <= detail.current_revision) open(selected, target);
        }}>
          <label>{t("researchSteps.versionNumber")}<input name="version" type="number" min={1} max={detail.current_revision} required/></label>
          <button type="submit" disabled={busy}>{t("researchSteps.openVersion")}</button>
        </form>}
        {detail.revision !== detail.current_revision && <span>{t("researchSteps.historical")}</span>}
      </div>
      <dl>{agreementFields.filter(k=>detail.agreement[k]).map(k=><div key={k}><dt>{t(`researchSteps.${k}` as const)}</dt><dd>{detail.agreement[k]}</dd></div>)}</dl>
      {detail.revisions.find(r=>r.revision===detail.revision)?.reason && <p>{t("researchSteps.reason")} · {detail.revisions.find(r=>r.revision===detail.revision)?.reason}</p>}
      <p className={css.meta}>
        {!!detail.before && <span>{t("researchSteps.before")}</span>}
        {!!detail.after && <span>{t("researchSteps.after")}</span>}
      </p>
      <h4>{t("researchSteps.records")}</h4>
      {!!detail.next_checks_before && <button type="button" disabled={busy || loadingChecks}
        onClick={loadEarlierChecks}>{t("researchSteps.earlierChecks")}</button>}
      {detail.checks.length === 0 && <p>{t("researchSteps.noChecks")}</p>}
      {detail.checks.map(c=><div className={css.check} key={c.check_id}>
        <button type="button" disabled={busy} onClick={()=>open(selected,c.agreement_revision)}>{t("researchSteps.version",{n:c.agreement_revision})}</button>
        <strong>{t(`researchSteps.${c.verdict}` as const)}</strong>
        <span>{c.actor} · {new Date(c.at).toLocaleString()}</span>
        <p>{c.observed}</p>
        {c.limitations && <p>{t("researchSteps.limitations")} · {c.limitations}</p>}
        {c.run_id && <code>{c.run_id}</code>}
      </div>)}
      {detail.end?.outcome && <p>{t("researchSteps.outcome")} · {detail.end.outcome}</p>}
      {!mode && active && !readOnly && <div className={css.actions}>
        <button type="button" onClick={()=>edit("check")}>{t("researchSteps.check")}</button>
        {detail.revision===detail.current_revision && <>
          <button type="button" onClick={()=>edit("revise")}>{t("researchSteps.revise")}</button>
          <button type="button" onClick={()=>edit("end")}>{t("researchSteps.end")}</button>
        </>}
      </div>}
    </article>}
    {mode && !readOnly && <form key={[mode,selected,detail?.revision].join(".")} onSubmit={submit}>
      <fieldset disabled={busy} className={css.form}>
        <legend>{t(`researchSteps.${mode}` as const)}</legend>
        {mode==="begin" && <label>{t("researchSteps.name")}<input name="title" required maxLength={240}/></label>}
        {(mode==="begin" || mode==="revise") && <AgreementEditor initial={mode==="revise"?detail?.agreement:undefined}/>}
        {mode==="revise" && <label>{t("researchSteps.reason")}<textarea name="reason" required/></label>}
        {mode==="check" && <>
          <label>{t("researchSteps.observed")}<textarea name="observed" required/></label>
          <label>{t("researchSteps.verdict")}<select name="verdict" defaultValue="undetermined">
            {verdictOptions.map(v=><option key={v} value={v}>{t(`researchSteps.${v}` as const)}</option>)}
          </select></label>
          <label>{t("researchSteps.limitations")}<textarea name="limitations"/></label>
          <label>{t("researchSteps.run")}<select name="run_id" defaultValue="">
            <option value="">{t("researchSteps.none")}</option>
            {(work.runs??[]).map(r=><option key={r.id} value={r.id}>{r.method || r.id} · {r.id.slice(0,8)}</option>)}
          </select></label>
        </>}
        {mode==="end" && <>
          <label>{t("researchSteps.status")}<select name="status" defaultValue="completed">
            {outcomeOptions.map(v=><option key={v} value={v}>{t(`researchSteps.${v}` as const)}</option>)}
          </select></label>
          <label>{t("researchSteps.outcome")}<textarea name="outcome" required/></label>
        </>}
        <div className={css.actions}><button type="submit">{t("researchSteps.save")}</button>
          <button type="button" onClick={()=>{edit(null);setFailure(false);}}>{t("researchSteps.cancel")}</button></div>
      </fieldset>
      {busy && <p role="status">{t(mode==="begin"||mode==="end"?"researchSteps.savingWorkspace":"researchSteps.saving")}</p>}
    </form>}
    {history.length>0 && <details className={css.legacy}><summary>{t("researchSteps.previous")}</summary>
      {history.map(entry=><p key={entry.id}><strong>{entry.title}</strong> · {entry.outcome || entry.detail}</p>)}
    </details>}
  </section>;
}
