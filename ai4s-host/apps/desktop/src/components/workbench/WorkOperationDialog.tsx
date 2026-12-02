import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { inspectSpectrum, listSpectra } from "@/lib/kosmoxSpectrum";
import type { SpectrumRef, SpectrumData } from "@/lib/kosmoxSpectrum";
import { listSteps, type StepSummary } from "@/lib/researchSteps";
import { gatewayGet, gatewayPost, isGatewayWeb } from "@/lib/webMode";
import { isTauri } from "@/lib/tauri";
import { invoke } from "@tauri-apps/api/core";

type Scope = { projectId: string; workId: string };
type Operation = { operation_id: string; contract_version: string; release_id: string };
type Catalog = { operations: Operation[]; work_revision: number; adopted_release_id: string | null };
type Receipt = { run_id: string; status: string; result?: { directionality: number | null; upper: number; lower: number }; integration?: { status: string } };
type InvokeRequest = { action: "invoke"; request_id: string } & Record<string, string | number>;
type Request = { action: "catalog" } | { action: "adopt"; request_id: string; expected_revision: number; release_id: string }
  | InvokeRequest | { action: "get"; request_id: string };

async function operation<T>(scope: Scope, request: Request): Promise<T> {
  if (isGatewayWeb) {
    const path = "/v1/projects/" + encodeURIComponent(scope.projectId) + "/works/" + encodeURIComponent(scope.workId) + "/operations";
    const result = request.action === "catalog" ? await gatewayGet<T>(path) : await gatewayPost<T>(path, request);
    if (result != null) return result;
  } else if (isTauri) {
    return invoke<T>("project_operation", { ...scope, request });
  }
  throw Error("Operation service unavailable");
}

export function WorkOperationDialog({ projectId, workId, readOnly, onChanged }: Scope & { readOnly: boolean; onChanged: () => void }) {
  const { t } = useTranslation("session");
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef<InvokeRequest>();
  const adoption = useRef<{ revision: number; id: string }>();
  const [catalog, setCatalog] = useState<Catalog>();
  const [inputs, setInputs] = useState<SpectrumRef[]>([]);
  const [steps, setSteps] = useState<StepSummary[]>([]);
  const [picked, setPicked] = useState("");
  const [material, setMaterial] = useState<SpectrumData>();
  const [harmonic, setHarmonic] = useState("");
  const [polarization, setPolarization] = useState("all");
  const [step, setStep] = useState("");
  const [receipt, setReceipt] = useState<Receipt>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const scope = { projectId, workId };
  const active = steps.find(row => row.step_id === step);
  const available = catalog?.operations[0];
  const canRun = available && catalog?.adopted_release_id === available.release_id && active && material && harmonic !== "";

  useEffect(() => {
    let live = true;
    function open(event: Event) {
      const request = (event as CustomEvent<Scope>).detail;
      if (request?.projectId !== projectId || request.workId !== workId || !dialog.current || dialog.current.open) return;
      dialog.current.showModal();
      setBusy(true);
      setFailed(false);
      const selected = { projectId, workId };
      void Promise.all([operation<Catalog>(selected,{ action: "catalog" }), listSpectra(selected), listSteps(selected)])
        .then(([info, spectra, tasks]) => {
          if (!live) return;
          setCatalog(info);
          setInputs(spectra.inputs);
          const openSteps = tasks.steps.filter(row => row.status === "active");
          setSteps(openSteps);
          setStep(previous => openSteps.some(row => row.step_id === previous) ? previous : openSteps[0]?.step_id || "");
        })
        .catch(() => { if (live) setFailed(true); })
        .finally(() => { if (live) setBusy(false); });
    }
    window.addEventListener("kosmox:open-operation", open);
    return () => { live = false; window.removeEventListener("kosmox:open-operation", open); };
  }, [projectId, workId]);

  useEffect(() => {
    let live = true;
    setMaterial(undefined);
    setHarmonic("");
    const input = inputs.find(ref => ref.artifact_id + ref.revision === picked);
    if (input) void inspectSpectrum({ projectId, workId }, input).then(value => {
      if (!live) return;
      setMaterial(value);
      setHarmonic(String((value.rows.find(row => row.harmonic === 1) ?? value.rows[0]).harmonic));
    }).catch(() => { if (live) setFailed(true); });
    return () => {live = false;};
  }, [projectId, workId, inputs, picked]);

  async function submit(action: "adopt" | "invoke" | "get") {
    if (busy || readOnly || !catalog || !available) return;
    setBusy(true);
    setFailed(false);
    try {
      if (action === "adopt") {
        const revision = catalog.work_revision;
        if (adoption.current?.revision !== revision) adoption.current = {revision, id:crypto.randomUUID()};
        await operation(scope,{ action, release_id: available.release_id, expected_revision: revision, request_id: adoption.current.id });
        setCatalog(await operation<Catalog>(scope, { action: "catalog" }));
        onChanged();
      } else {
        if (!pending.current && action === "invoke" && material && active && canRun) {
          pending.current = { action, operation_id: available.operation_id, contract_version: available.contract_version,
            release_id: available.release_id, artifact_id: material.artifact_id, revision: material.revision, harmonic: Number(harmonic),
            polarization, step_id: active.step_id, agreement_revision: active.revision, request_id: crypto.randomUUID() };
        }
        if (!pending.current) return;
        const request = action === "get" ? { action, request_id: pending.current.request_id } as const : pending.current;
        setReceipt(await operation<Receipt>(scope,request));
        onChanged();
      }
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  function clearRequest() {
    pending.current = undefined;
    setReceipt(undefined);
    setFailed(false);
  }
  const terminal = receipt?.status === "succeeded" || receipt?.status === "failed" || receipt?.status === "cancelled";
  const fieldsLocked = busy || !!pending.current;
  return <dialog ref={dialog} className="w-[min(34rem,calc(100vw-2rem))] rounded-card border border-border bg-surface p-5 text-text shadow-pop backdrop:bg-black/25" aria-label={t("workOperation.open")}>
    <div className="grid gap-3 text-sm">
      <header className="flex items-center justify-between gap-4">
        <h2 className="font-serif text-xl">{t("workOperation.open")}</h2>
        <button type="button" onClick={() => dialog.current?.close()}>{t("workCanvas.close")}</button>
      </header>
      {available && <>
        <p>{t("workOperation.directionality")} <code className="text-xs text-muted" title={available.release_id}>{available.release_id.slice(0,12)}</code></p>
        {catalog?.adopted_release_id !== available.release_id && !readOnly && <button type="button" onClick={() => void submit("adopt")} disabled={busy} className="justify-self-start text-link">{t("workOperation.adopt")}</button>}
        <label className="grid gap-1">{t("workOperation.input")}
          <select disabled={fieldsLocked} value={picked} onChange={e => setPicked(e.target.value)}>
            <option value="">{t("workOperation.choose")}</option>
            {inputs.map(ref => <option key={ref.artifact_id + ref.revision} value={ref.artifact_id + ref.revision}>{ref.name} · {ref.revision.slice(0,8)}</option>)}
          </select>
        </label>
        {material && <div className="grid grid-cols-2 gap-2">
          <label>{t("workOperation.harmonic")} <select disabled={fieldsLocked} value={harmonic} onChange={e => setHarmonic(e.target.value)}>
            {material.rows.map(row => <option key={row.harmonic}>{row.harmonic}</option>)}
          </select></label>
          <label>{t("workOperation.channel")} <select disabled={fieldsLocked} value={polarization} onChange={e => setPolarization(e.target.value)}>
            <option value="all">{t("workOperation.all")}</option><option>TE</option><option>TM</option>
          </select></label>
        </div>}
        <label className="grid gap-1">{t("workOperation.step")}
          <select disabled={fieldsLocked} value={step} onChange={e => setStep(e.target.value)}>
            <option value="">{t("workOperation.choose")}</option>
            {steps.map(row => <option key={row.step_id} value={row.step_id}>{row.title} · {row.revision}</option>)}
          </select>
        </label>
        {!steps.length && <p className="text-muted">{t("workOperation.noStep")}</p>}
        {!readOnly && <div className="flex flex-wrap gap-3">
          <button type="button" disabled={busy || (pending.current ? !!terminal && receipt?.integration?.status !== "pending" : !canRun)} onClick={() => void submit("invoke")} className="text-link disabled:opacity-40">
            {t(pending.current ? "workOperation.retry" : "workOperation.run")}
          </button>
          {pending.current && <button type="button" disabled={busy} onClick={() => void submit("get")}>{t("workOperation.lookup")}</button>}
          {terminal && receipt?.integration?.status !== "pending" && <button type="button" disabled={busy} onClick={clearRequest}>{t("workOperation.new")}</button>}
        </div>}
      </>}
      {failed && <p role="alert">{t("workOperation.error")}{pending.current && " · " + pending.current.request_id}</p>}
      {busy && <p role="status">{t("workOperation.working")}</p>}
      {receipt && <output className="rounded-card border border-border p-3">
        <span>{t("workOperation.receipt")} · {t("workOperation.status." + receipt.status as "workOperation.status.succeeded", {defaultValue:receipt.status})} · <code>{receipt.run_id}</code></span>
        {receipt.result && <p>{t("workOperation.directionality")} · {receipt.result.directionality ?? "—"}</p>}
        {receipt.integration?.status === "pending" && <p>{t("workOperation.pending")}</p>}
      </output>}
    </div>
  </dialog>;
}
