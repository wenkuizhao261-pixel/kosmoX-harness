import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ThreadBlock } from "@ai4s/shared";
import { FilePreview, SessionFilesPane } from "@/app/routes/FilesPage";
import { RunsPane } from "@/app/routes/RunsPage";
import { SubagentPane } from "@/components/thread/SubagentPane";
import { TrajectoryPane } from "@/components/thread/TrajectoryPane";
import { CodeViewer } from "@/components/code-viewer/CodeViewer";
import { ImageSelection } from "./ImageSelection";
import { useRuntimeStore } from "@/lib/runtime";
import { validHistoryRef } from "@/lib/nativeHistoryRef";
import type { FileRoot } from "@/lib/artifactFile";
import { loadWorkFileBytes, workFileDigest } from "@/lib/workFileBytes";
import type { ResearchWork } from "@/lib/kosmoxResearch";
import { isWithin, samePath } from "@/lib/workspacePath";
import { isGatewayWeb } from "@/lib/webMode";
import type { WorkView } from "./workViewState";
import { WorkSelectionProvider, describeWorkSelection, type WorkSelection } from "./WorkSelectionContext";

type FileView = Extract<WorkView, {kind: "file"}>;
interface Props {
  view: WorkView;
  project?: { id:string; name:string; path:string } | null;
  work?: ResearchWork;
  sessionDir?: string;
  sessionId?: string | null;
  onOpen: (view:WorkView) => void;
  onClose: () => void;
  onDiscuss?: (text:string) => void;
  onCanvas?: () => void;
}
const EMPTY_BLOCKS: ThreadBlock[] = [];
export async function verifyWorkFile(bytes: ArrayBuffer, revision: string): Promise<boolean> {
  return (await workFileDigest(bytes)) === revision.toLowerCase();
}

// Keep historical material read-only. Render only the exact bytes that were verified.
function PinnedFile({view, root}: {view: FileView; root: FileRoot}) {
  const {t} = useTranslation("session");
  const [result, setResult] = useState<{source?: string; url?: string; pdf?: boolean; error?: boolean}>();
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | undefined;
    setResult(undefined);
    async function read() {
      if (!view.revision || !/^[a-f\d]{64}$/i.test(view.revision)) throw Error("Invalid revision");
      const {bytes, type} = await loadWorkFileBytes(view.path, root, root === "workspace" ? view.directory : undefined, controller.signal);
      if (!await verifyWorkFile(bytes, view.revision)) throw Error("Different version");
      if (controller.signal.aborted) return;
      if (/^image\/(png|jpeg|webp|gif|bmp)$/.test(type) || type === "application/pdf") {
        objectUrl = URL.createObjectURL(new Blob([bytes], {type}));
        setResult({url:objectUrl,pdf:type === "application/pdf"});
      } else {
        if (new Uint8Array(bytes,0,Math.min(bytes.byteLength,4096)).includes(0)) throw Error("binary");
        setResult({source:new TextDecoder("utf-8",{fatal:true}).decode(bytes)});
      }
    }
    void read().catch(()=>{ if (!controller.signal.aborted) setResult({error:true}); });
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [view.path,view.revision,view.directory,root]);
  if (!result || result.error) return <p role="status" className="p-4 text-sm text-muted">{t(result ? "contentRefs.revisionUnavailable" : "contentRefs.reading")}</p>;
  if (result.url) return result.pdf ? <iframe title={view.name} className="h-full w-full" src={result.url}/> : <ImageSelection filename={view.name} src={result.url}/>;
  return <CodeViewer code={result.source ?? ""} language={view.name.split(".").pop()}/>;
}

function ViewTrace({id,onClose,onReturn,onDiscuss}: {id:string;onClose:()=>void;onReturn:()=>void;onDiscuss?: (text:string)=>void}) {
  const thread = useRuntimeStore(s=>s.threads[id]);
  const loadHistory = useRuntimeStore(s=>s.loadHistory);
  const connected = useRuntimeStore(s=>s.status);
  const runtime = useRuntimeStore(s=>s.acpSessions[id]?.agentId ?? "opencode");
  const valid = validHistoryRef(runtime, id);
  useEffect(()=>{if(valid && connected==="ready") void loadHistory(id);},[id,loadHistory,connected,valid]);
  return <TrajectoryPane blocks={valid ? thread?.blocks ?? EMPTY_BLOCKS : EMPTY_BLOCKS} onClose={onClose}
    historyUnavailable={!valid || !!thread?.historyError || connected!=="ready"} onReturn={onReturn}
    onRetry={valid && connected==="ready" && thread?.historyError ? ()=>void loadHistory(id) : undefined}
    onAddExcerpt={onDiscuss ? excerpt => onDiscuss(["Session · "+id,"Turn "+excerpt.turn+" · #"+excerpt.row,excerpt.text].join("\n")) : undefined}/>;
}

export function WorkViewContent({view,project,work,sessionDir,sessionId,onOpen,onClose,onDiscuss,onCanvas}:Props) {
  const {t} = useTranslation("session");
  const active = useRuntimeStore(s=>s.workspace);
  const linked = useRuntimeStore(s=>s.projects.find(p=>p.id===project?.id)?.linked);
  const prefix = [project?.name,work?.title,work && "Work ID · "+work.id].filter(Boolean).join(" / ");
  const discuss = onDiscuss ? (text:string)=>onDiscuss([prefix,text].filter(Boolean).join("\n")) : undefined;
  if (view.kind === "materials") {
    return <div className="flex h-full min-h-0 flex-col">
      {!!work?.materials?.length && <details open className="max-h-[40%] shrink-0 overflow-auto border-b border-border px-3 py-2 text-sm">
        <summary className="cursor-pointer font-medium">{t("contentRefs.registered")}</summary>
        {work.materials.map(material => <button key={material.id + material.revision}
          className="flex w-full items-baseline justify-between gap-2 py-1.5 text-left hover:text-link"
          title={material.revision} onClick={() => {
            if (material.path && project) onOpen({kind:"file",directory:project.path,projectScoped:true,
              path:material.path,name:material.name,revision:material.revision});
            else onOpen({kind:"record",nodeId:"material:"+material.id+"@"+material.revision,title:material.name});
          }}>
          <span className="truncate">{material.name}</span><code className="text-xs text-muted">{material.revision.slice(0,10)}</code>
        </button>)}
      </details>}
      <div className="min-h-0 flex-1"><SessionFilesPane sessionId={sessionId || "project"} sessionDir={sessionDir}
        projectId={project?.id} onClose={onClose} onOpenFile={entry=>onOpen({kind:"file",path:entry.path,name:entry.name,
          directory:project?.path || sessionDir || "",projectScoped:!!project})}/></div>
    </div>;
  }
  if (view.kind === "trace") return <ViewTrace id={view.sessionId} onClose={onClose}
    onReturn={()=>onOpen({kind:"canvas"})} onDiscuss={discuss}/>;
  if (view.kind === "runs") return <RunsPane sessionId={view.sessionId} onClose={onClose}/>;
  if (view.kind === "agents") return <SubagentPane sessionId={view.sessionId} onClose={onClose}/>;
  if (view.kind === "file") {
    const possible = view.projectScoped ? !!project && samePath(view.directory,project.path)
      : !!view.directory && (project ? (samePath(view.directory,project.path) || isWithin(view.directory,project.path) ||
        !!linked?.some(l=>samePath(l.path,view.directory))) : samePath(view.directory,sessionDir));
    if (!possible || !view.path || /[\\/]/.test(view.path[0]) || /^[A-Za-z]:/.test(view.path) || view.path.split(/[\\/]/).includes("..")) {
      return <p role="status" className="p-4 text-sm text-muted">{t("contentRefs.fileUnavailable")}</p>;
    }
    const root:FileRoot = view.projectScoped && project ? `project:${project.id}` : "workspace";
    // Tauri workspace-scoped file operations follow the active native folder.
    if (root === "workspace" && !isGatewayWeb && (!active || !samePath(view.directory,active))) {
      return <p role="status" className="p-4 text-sm text-muted">{t("contentRefs.fileUnavailable")}</p>;
    }
    const fileRef = [view.path, view.revision ? "SHA-256 · "+view.revision : t("contentRefs.workingFile")].join("\n");
    const add = discuss ? (selection: WorkSelection, displayedRevision?: string) => {
      const version = view.revision || displayedRevision;
      const snapshot = version ? "SHA-256 · " + version : t("contentRefs.workingFile");
      discuss([view.path, snapshot, describeWorkSelection(selection)].join("\n"));
    } : undefined;
    return <section className="flex h-full min-h-0 min-w-0 flex-col">
      {(discuss || onCanvas) && <div className="flex items-center justify-end gap-3 border-b border-border px-3 py-1">
        {onCanvas && <button className="text-xs text-link" onClick={onCanvas}>{t("workCanvas.place")}</button>}
        {discuss && <button className="text-xs text-link" onClick={()=>discuss(fileRef)}>{t("contentRefs.addFile")}</button>}
      </div>}
      <div className="min-h-0 flex-1 overflow-auto">
        <WorkSelectionProvider onAdd={add}>
          {view.revision ? <PinnedFile view={view} root={root}/> : <FilePreview entry={{name:view.name,path:view.path,isDir:false,size:0,modified:0}}
            root={root} directory={root==="workspace" ? view.directory : undefined} onClose={onClose}/>}
        </WorkSelectionProvider>
      </div>
    </section>;
  }
  const item = view.kind === "run" ? work?.runs?.find(r=>r.id===view.runId) : view.kind === "event" ? work?.events.find(e=>e.id===view.eventId) : undefined;
  if (!item) return <p className="p-4 text-sm text-muted">{t("contentRefs.recordUnavailable")}</p>;
  return <section className="space-y-3 overflow-auto p-5">
    <h2 className="font-serif text-xl">{"title" in item ? item.title || t("contentRefs.entry") : t("contentRefs.run")}</h2>
    <dl className="space-y-1 text-sm">{Object.entries(item).filter(([,value])=>typeof value==="string" && value).map(([key,value])=>
      <div key={key} className="flex flex-wrap gap-2"><dt className="text-muted">{t("contentRefs.fields."+key,{defaultValue:key})}</dt><dd className="break-all">{String(value)}</dd></div>)}</dl>
    {"outputPath" in item && item.outputPath && item.outputRevision && project && <button className="text-sm text-link"
      onClick={()=>onOpen({kind:"file",directory:project.path,projectScoped:true,path:item.outputPath!,name:item.outputPath!.split("/").pop()!,revision:item.outputRevision})}>{t("contentRefs.openOutput")}</button>}
    {discuss && <button className="block text-sm text-link" onClick={()=>discuss([item.id, "detail" in item ? item.detail : item.status].join("\n"))}>{t("contentRefs.addEntry")}</button>}
  </section>;
}
