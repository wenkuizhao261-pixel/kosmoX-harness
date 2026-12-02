import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { inspectSpectrum, listSpectra, registerSpectrum, runSpectrum, spectrumFocus } from "@/lib/kosmoxSpectrum";
import type { Polarization, SpectrumData, SpectrumMode, SpectrumRef } from "@/lib/kosmoxSpectrum";
import { SpectrumView } from "./SpectrumView";

interface Scope { projectId: string; workId: string }

export function SpectrumLibrary({ scope, onOpen, readOnly }: {
  scope: Scope; onOpen: (ref: SpectrumRef) => void; readOnly: boolean;
}) {
  const { t } = useTranslation("session");
  const [listing, setListing] = useState<{inputs: SpectrumRef[]; truncated: boolean}>();
  const [error, setError] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [folder, setFolder] = useState("");
  const [saving, setSaving] = useState(false);
  const alive = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const { projectId, workId } = scope;
  useEffect(() => {
    let stale = false;
    setError(false);
    listSpectra({projectId, workId}).then(value => { if (!stale) setListing(value); })
      .catch(() => { if (!stale) setError(true); });
    return () => { stale = true; };
  }, [projectId, workId, generation]);
  return <section className="grid content-start gap-4 overflow-auto p-4 text-sm">
    <div className="flex items-center justify-between">
      <h2 className="font-serif text-lg">{t("spectrumWorkspace.library")}</h2>
      <button type="button" onClick={() => setGeneration(v => v + 1)}>{t("spectrumWorkspace.refresh")}</button>
    </div>
    {error && <div role="alert">{t("spectrumWorkspace.catalogError")}</div>}
    {!listing && !error && <p role="status">{t("spectrumWorkspace.loading")}</p>}
    {listing?.inputs.length === 0 && <p>{t("spectrumWorkspace.empty")}</p>}
    {listing?.inputs.map(input => <button type="button" key={input.artifact_id + input.revision}
      className="flex justify-between gap-2 rounded-input border border-faint p-2 text-start hover:bg-surface-2"
      title={input.revision} onClick={() => onOpen(input)}>
      <span>{input.name}</span><code>{input.revision.slice(0,12)}</code>
    </button>)}
    {listing?.truncated && <p role="status">{t("spectrumWorkspace.truncated")}</p>}
    {!readOnly && <form className="grid gap-2" onSubmit={async e => {
      e.preventDefault();
      if (!folder.trim() || saving) return;
      setSaving(true); setError(false);
      try {
        const ref = await registerSpectrum(scope, folder.trim());
        if (alive.current) { setFolder(""); setGeneration(v => v + 1); onOpen(ref); }
      } catch { if (alive.current) setError(true); }
      finally { if (alive.current) setSaving(false); }
    }}>
      <label className="grid gap-1">{t("spectrumWorkspace.folder")}
        <input value={folder} onChange={e => setFolder(e.target.value)}
          className="rounded-input border border-faint bg-surface px-2 py-1.5" />
      </label>
      <button type="submit" disabled={!folder.trim() || saving} className="justify-self-start text-link disabled:opacity-50">
        {t("spectrumWorkspace.register")}
      </button>
    </form>}
  </section>;
}

interface Choice { harmonic: number | null; polarization: Polarization }
const initial: Choice = { harmonic: null, polarization: "all" };
// One transient choice per Work and exact revision, shared across panes and sessions.
const choices = new Map<string, Choice>();
const changed = new Set<() => void>();
function subscribe(fn: () => void) { changed.add(fn); return () => { changed.delete(fn); }; }
function choose(key: string, choice: Choice) {
  choices.delete(key);
  choices.set(key, choice);
  if (choices.size > 256) choices.delete(choices.keys().next().value!);
  changed.forEach(fn => fn());
}

const pending = new Map<string, Promise<SpectrumData>>();
function read(scope: Scope, ref: SpectrumRef, key: string) {
  const inFlight = pending.get(key);
  if (inFlight) return inFlight;
  const next = inspectSpectrum(scope, ref).finally(() => pending.delete(key));
  pending.set(key, next);
  return next;
}

export function SpectrumPane({ scope, input, mode, onCompare, onDiscuss, onFinished, readOnly }: {
  scope: Scope; input: SpectrumRef; mode: SpectrumMode; onCompare: () => void;
  onDiscuss?: (text: string) => void; onFinished: () => void; readOnly: boolean;
}) {
  const { t } = useTranslation("session");
  const key = JSON.stringify([scope.projectId, scope.workId, input.artifact_id, input.revision]);
  const choice = useSyncExternalStore(subscribe, () => choices.get(key) ?? initial);
  const [data, setData] = useState<SpectrumData>();
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<string>("");
  const retry = useRef<{focus: string; id: string} | null>(null);
  const alive = useRef(false);
  const {projectId, workId} = scope;
  const {artifact_id, revision, representation, name} = input;
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  useEffect(() => {
    let stale = false;
    setData(undefined); setFailed(false);
    read({projectId,workId}, {artifact_id,revision,representation,name}, key)
      .then(result => { if (!stale) setData(result); })
      .catch(() => { if (!stale) setFailed(true); });
    return () => {stale = true;};
  }, [key, projectId, workId, artifact_id, revision, representation, name, reload]);
  if (!data) return <div role="status" className="p-4 text-sm text-muted">{t(failed ? "spectrumWorkspace.unavailable" : "spectrumWorkspace.loading")}
    {failed && <button type="button" className="ms-2 text-link" onClick={() => setReload(v=>v+1)}>{t("spectrumWorkspace.refresh")}</button>}
  </div>;
  const harmonic = data.rows.some(row => row.harmonic === choice.harmonic) ? choice.harmonic : null;
  const {polarization} = choice;
  const discuss = () => {
    if (harmonic === null || !onDiscuss) return;
    const focus = spectrumFocus(scope, data, harmonic, polarization);
    onDiscuss(t("spectrumWorkspace.focus", {name, harmonic, polarization, revision: revision.slice(0,12)}) +
      "\n\n```json\n" + JSON.stringify(focus) + "\n```");
  };
  const execute = async () => {
    if (readOnly || harmonic === null || busy) return;
    const selected = JSON.stringify([key, harmonic, polarization]);
    if (retry.current?.focus !== selected) {
      // getRandomValues also works for a phone on a plain-HTTP LAN gateway.
      const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2,"0")).join("");
      retry.current = {focus: selected, id};
    }
    const requestId = retry.current.id;
    setBusy(true); setOutcome("");
    try {
      const receipt = await runSpectrum(scope, data, harmonic, polarization, requestId);
      if (receipt.status === "succeeded" || receipt.status === "failed") retry.current = null;
      if (alive.current) {
        const numeric = receipt.result?.directionality;
        const status = receipt.status === "succeeded" ? "spectrumWorkspace.completed"
          : receipt.status === "failed" ? "spectrumWorkspace.failed" : "spectrumWorkspace.unknown";
        setOutcome(t(status, {harmonic, polarization, id:receipt.run_id,
          value:numeric == null ? t("spectrumWorkspace.undefined") : numeric.toPrecision(10)}));
        onFinished();
      }
    } catch { if (alive.current) setOutcome(t("spectrumWorkspace.runError")); }
    finally { if (alive.current) setBusy(false); }
  };
  return <>
    <SpectrumView mode={mode} data={data} harmonic={harmonic} polarization={polarization}
      onSelect={h=>choose(key,{harmonic:h,polarization})}
      onPolarization={p=>choose(key,{harmonic,polarization:p})}
      onCompare={onCompare} onDiscuss={onDiscuss && discuss} onRun={readOnly ? undefined : execute} busy={busy}/>
    {outcome && <p role="status" className="break-all border-t border-faint px-3 py-2 text-xs">{outcome}</p>}
  </>;
}
