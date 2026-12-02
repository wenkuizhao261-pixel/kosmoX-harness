import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  Columns2,
  ClipboardList,
  PencilRuler,
  File,
  FolderOpen,
  GitFork,
  LayoutDashboard,
  Pin,
  PinOff,
  Route,
  Network,
  ChevronRight,
  Home,
  Layers3,
  Box,
  History,
  X,
} from "lucide-react";
import { ResearchOverview } from "./ResearchOverview";
import { WorkOperationDialog } from "./WorkOperationDialog";
import { Dim0WorkCanvas } from "./Dim0WorkCanvas";
import type { CanvasBlock } from "@/lib/canvasContext";
import { isTauri } from "@/lib/tauri";
import type { ViewedWork } from "@/lib/useWorkRoute";
import {
  ResearchGraph,
  ResearchGraphRecord,
  type GraphOpenTarget,
} from "./ResearchGraph";
import { ResearchThread } from "./ResearchThread";
import { WorkViewContent } from "./ViewContent";
import { ResearchSteps } from "./ResearchSteps";
import { SpectrumLibrary, SpectrumPane } from "./SpectrumWorkspace";
import type { SpectrumRef } from "@/lib/kosmoxSpectrum";
import { useProjectBriefs } from "./useProjectBriefs";
import { sessionWorks } from "@/lib/kosmoxResearch";
import { createdResearchScope, registerDraftResearchScope } from "@/lib/draftResearchScope";
import {
  closeView,
  compareSpectrum,
  openView,
  splitView,
  useViewedWork,
  useWorkLayout,
  viewId,
  type WorkView,
} from "./workViewState";
import { acpAgentFor, useRuntimeStore } from "@/lib/runtime";
import css from "./WorkViewWorkspace.module.css";

interface Props {
  project?: { id: string; name: string; path: string };
  sessionDir?: string;
  sessionId?: string;
  paneKey: string;
  draftKey?: string;
  visible: boolean;
  requested: WorkView | null;
  consumeRequest: () => void;
  onDiscuss?: (text: string) => void;
  onCanvasBlock?: (block: CanvasBlock) => void;
  onRoutingScope?: (scope: ViewedWork | null) => void;
  routingPanel?: React.ReactNode;
}

export function WorkViewWorkspace({
  project,
  sessionDir,
  sessionId,
  paneKey,
  draftKey,
  visible,
  requested,
  consumeRequest,
  onDiscuss,
  onCanvasBlock,
  onRoutingScope,
  routingPanel,
}: Props) {
  const { t } = useTranslation("session");
  const loc = useLocation();
  const [rememberedWork, rememberWork] = useViewedWork(project?.id);
  const entry = loc.state as {
    researchProjectId?: string;
    researchWorkId?: string;
    researchSurface?: "graph"|"steps"|"trace"|"materials"|"overview";
  } | null;
  const explicitWork = project && entry?.researchProjectId === project.id ? entry.researchWorkId : undefined;
  const runtimeId = useRuntimeStore(s=>sessionId ? s.acpSessions[sessionId]?.agentId || "opencode" : "");
  const draftRuntime = useRuntimeStore(s => draftKey ? acpAgentFor(s, draftKey) ?? "opencode" : "opencode");
  const routeScope = JSON.stringify([project?.id, runtimeId, sessionId]);
  const created = sessionId && project && draftKey ? createdResearchScope(sessionId,runtimeId,project.id) : undefined;
  const inherited = created && created.draftKey === draftKey ? created.workId : "";
  const [target,setTarget] = useState<{scope:string; work:string; options:string[]}>({scope:"",work:"",options:[]});
  const workId = sessionId ? (target.scope===routeScope ? target.work : explicitWork || inherited) : rememberedWork;
  useLayoutEffect(() => {
    onRoutingScope?.(visible && project && workId
      ? { projectId: project.id, workId, folder: project.path, runtime: runtimeId || draftRuntime, nativeId: sessionId ?? null }
      : null);
  }, [visible, project?.id, project?.path, workId, runtimeId, draftRuntime, sessionId, onRoutingScope]);
  useLayoutEffect(()=>{
    if (!sessionId && draftKey && project && workId) {
      return registerDraftResearchScope(draftKey,project.id,workId,project.path);
    }
  },[sessionId,draftKey,project?.id,project?.path,workId]);
  const chooseWork = (work:string) => {
    rememberWork(work);
    if (sessionId) setTarget(old=>({scope:routeScope,work,options:old.scope===routeScope?old.options:[]}));
  };
  useEffect(()=>{
    if (!project || !sessionId || explicitWork || !visible) return;
    let current=true;
    sessionWorks(project.id,runtimeId,sessionId).then(options=>{
      if (current) setTarget(previous=>{
        const selected = previous.scope===routeScope ? previous.work : inherited;
        return {scope:routeScope,work:options.includes(selected)?selected:options.length===1?options[0]:"",options};
      });
    }).catch(()=>{if(current) setTarget(previous=>previous.scope===routeScope?previous:{scope:routeScope,work:inherited,options:[]});});
    return ()=>{current=false;};
  },[project?.id,sessionId,runtimeId,explicitWork,visible,routeScope,inherited]);
  const handled = useRef("");
  useEffect(() => {
    if (
      !visible ||
      !project ||
      entry?.researchProjectId !== project.id ||
      handled.current === loc.key
    )
      return;
    handled.current = loc.key;
    chooseWork(entry.researchWorkId || "");
  }, [
    loc.key,
    project,
    entry?.researchProjectId,
    entry?.researchWorkId,
    visible,
    chooseWork,
  ]);
  const { data, refresh } = useProjectBriefs(visible && project ? [project.id] : [], workId || undefined);
  const summary = project ? data[project.id] : undefined;
  const work = summary?.works.find((w) => w.id === workId);
  const scope = JSON.stringify(
    project
      ? ["project", project.id, workId]
      : ["session", sessionId || paneKey],
  );
  const [layout, update] = useWorkLayout(scope);
  const [atlas, setAtlas] = useState(false);
  const [viewsOpen, setViewsOpen] = useState(false);
  const routedSurface=useRef("");
  useEffect(()=>{
    if(!visible || !workId || !entry?.researchSurface || routedSurface.current===loc.key ||
      entry.researchWorkId!==workId || entry.researchProjectId!==project?.id) return;
    const surface=entry.researchSurface;
    if(surface==="trace" && !sessionId)return;
    if(!["graph","steps","trace","materials","overview"].includes(surface))return;
    routedSurface.current=loc.key;
    const view:WorkView=surface==="trace"?{kind:"trace",sessionId:sessionId!}:{kind:surface};
    update(previous=>openView(previous,view));
  },[loc.key,entry?.researchSurface,entry?.researchWorkId,entry?.researchProjectId,workId,project?.id,sessionId,visible,update]);
  const [visited, setVisited] = useState<Set<string>>(() => new Set());
  const knownScope = useRef(scope);
  const sessions = useRuntimeStore((s) => s.sessions);
  const readOnly = useRuntimeStore((s) => s.webReadOnly);
  const [canvasFile,setCanvasFile]=useState<{path:string;revision?:string;id:string;scope:string}>();
  useEffect(() => {
    const scoped = knownScope.current === scope;
    knownScope.current = scope;
    setVisited((prev) => {
      const active = [
        layout.primary,
        ...(layout.secondary ? [layout.secondary] : []),
      ];
      const next = new Set(
        scoped
          ? [...prev].filter((id) => layout.tabs.some((tab) => id === tab.id))
          : [],
      );
      for (const id of active) next.add(id);
      return scoped &&
        next.size === prev.size &&
        [...next].every((id) => prev.has(id))
        ? prev
        : next;
    });
  }, [scope, layout.tabs, layout.primary, layout.secondary]);
  // Legacy chat file links and native pane actions become addressed views once.
  // Consume only on a visible screen to keep a background conversation from stealing focus.
  useEffect(() => {
    if (!visible || !requested) return;
    update((previous) => openView(previous, requested));
    consumeRequest();
  }, [requested, visible, consumeRequest, update]);
  const open = (view: WorkView) =>
    update((previous) => openView(previous, view));
  const graphOpen = (target: GraphOpenTarget) => {
    if (target.kind === "file" && project) {
      open({
        kind: "file",
        path: target.path,
        name: target.title,
        directory: project.path,
        projectScoped: true,
        revision: target.revision,
      });
    } else if (target.kind === "trace") {
      open({ kind: "trace", sessionId: target.sessionId });
    } else if (target.kind === "record") {
      open({ kind: "record", nodeId: target.nodeId, title: target.title });
    }
  };
  function label(view: WorkView) {
    switch (view.kind) {
      case "canvas":
        return t("workCanvas.title");
      case "steps":
        return t("researchSteps.title");
      case "spectra":
        return t("spectrumWorkspace.library");
      case "spectrum":
        return t(view.mode === "chart" ? "spectrumWorkspace.chartTab" : "spectrumWorkspace.tableTab",
          { name: view.input.name, revision: view.input.revision.slice(0, 8) });
      case "overview":
        return t("viewWorkspace.overview");
      case "graph":
        return t("viewWorkspace.graph");
      case "materials":
        return t("viewWorkspace.materials");
      case "file":
        return view.name;
      case "record":
        return view.title;
      case "trace":
      case "agents":
      case "runs": {
        const name =
          sessions.find((s) => s.id === view.sessionId)?.title ||
          view.sessionId;
        return t(("viewWorkspace." + view.kind) as "viewWorkspace.trace", {
          name,
        });
      }
      case "run":
        return t("viewWorkspace.run", { id: view.runId });
      case "event":
        return t("viewWorkspace.event", { id: view.eventId });
    }
  }
  function canvas(view: WorkView, close: () => void) {
    if (view.kind === "canvas") {
      if (!project || !workId || !isTauri) return <p role="status">{t("viewWorkspace.chooseWork")}</p>;
      return <Dim0WorkCanvas key={scope} projectId={project.id} workId={workId} paneKey={paneKey} onBlock={onCanvasBlock} file={canvasFile?.scope===scope?canvasFile:undefined}
        work={work} sessionId={sessionId} sessionTitle={sessions.find(s=>s.id===sessionId)?.title} openView={open}/>;
    }
    if (view.kind === "steps") {
      if (!project || !work) return <p role="status">{t("viewWorkspace.chooseWork")}</p>;
      return <ResearchSteps key={scope} projectId={project.id} work={work} readOnly={readOnly} onChanged={refresh}/>;
    }
    if (view.kind === "spectra" || view.kind === "spectrum") {
      if (!project || !workId) return <p role="status">{t("viewWorkspace.chooseWork")}</p>;
      const source = { projectId: project.id, workId };
      const compare = (input: SpectrumRef) =>
        update(previous => compareSpectrum(previous, input));
      if (view.kind === "spectra") return <SpectrumLibrary scope={source} onOpen={compare} readOnly={readOnly}/>;
      return <SpectrumPane scope={source} input={view.input} mode={view.mode} readOnly={readOnly}
        onCompare={() => compare(view.input)} onDiscuss={onDiscuss} onFinished={refresh}/>;
    }
    if (view.kind === "overview")
      return (
        <ResearchOverview
          project={project}
          workSelection={{ id: workId, change: chooseWork }}
          onDiscuss={onDiscuss}
        />
      );
    if (view.kind === "graph" || view.kind === "record") {
      if (!project || !work)
        return (
          <div className={css.empty} role="status">
            <span>
              {t(
                summary?.truncated || summary?.availability === "unavailable"
                  ? "viewWorkspace.unavailable"
                  : "viewWorkspace.chooseWork",
              )}
            </span>
            <button onClick={() => open({ kind: "overview" })}>
              {t("viewWorkspace.overview")}
            </button>
          </div>
        );
      const props = {
        projectId: project.id,
        work,
        onOpen: graphOpen,
        onDiscuss,
      };
      return view.kind === "graph" ? (
        <ResearchThread key={scope} projectId={project.id} work={work} onChanged={refresh} sourceGraph={<ResearchGraph {...props} truncated={summary?.truncated}/>}/>
      ) : (
        <ResearchGraphRecord {...props} nodeId={view.nodeId} />
      );
    }
    return (
      <WorkViewContent
        onCanvas={isTauri && project && workId && view.kind==="file" && view.projectScoped ? () => {
          setCanvasFile({path:view.path,revision:view.revision,id:crypto.randomUUID(),scope}); open({kind:"canvas"});
        } : undefined}
        view={view}
        project={project}
        work={work}
        sessionId={sessionId}
        sessionDir={sessionDir}
        onOpen={open}
        onClose={close}
        onDiscuss={onDiscuss}
      />
    );
  }
  const current =
    layout.focus === "secondary" && layout.secondary
      ? layout.secondary
      : layout.primary;
  const show = (v: WorkView) => open(v);
  const currentView=layout.tabs.find(tab=>tab.id===current)?.view;
  const currentLabel=currentView && label(currentView);
  const nativeBoard=!!(isTauri && workId);
  const shortcuts = [
    ...(isTauri ? [{view:{kind:"canvas"} as WorkView, title:t("workCanvas.title"),icon:PencilRuler,disabled:!workId}] : []),
    {
      view: { kind: "overview" } as WorkView,
      title: t("workbench.progress"),
      icon: LayoutDashboard,
    },
    {
      view: { kind: "steps" } as WorkView,
      title: t("researchSteps.title"),
      icon: ClipboardList,
      disabled: !work,
    },
    {
      view: { kind: "graph" } as WorkView,
      title: t("viewWorkspace.graph"),
      icon: GitFork,
      disabled: !work,
    },
    {
      view: { kind: "materials" } as WorkView,
      title: t("workbench.files"),
      icon: FolderOpen,
      disabled: !project && !sessionDir,
    },
    {
      view: { kind: "trace", sessionId: sessionId || "" } as WorkView,
      title: t("workbench.trajectory"),
      icon: Route,
      disabled: !sessionId,
    },
  ];
  return (
    <div
      className={css.workspace}
      data-testid="work-view-workspace"
      data-work={workId || undefined}
      data-work-canvas={nativeBoard && currentView?.kind==="canvas"}
    >
      {project && workId && visible && <WorkOperationDialog key={scope} projectId={project.id} workId={workId} readOnly={readOnly} onChanged={refresh}/>}
      {routingPanel}
      <nav className={css.breadcrumb} aria-label={t("workbench.workspace")}>
        <Link to="/" title={t("workbench.openHome")} aria-label={t("workbench.openHome")}><Home size={14}/></Link>
        {project&&<><ChevronRight size={12}/><Link to={"/projects/"+encodeURIComponent(project.id)} data-testid="work-parent-project">{project.name}</Link></>}
        <ChevronRight size={12}/><strong>{work?.title || t("workbench.workspace")}</strong>
      </nav>
      {sessionId && !workId && target.scope===routeScope && target.options.length>1 && (
        <select aria-label={t("viewWorkspace.chooseWork")} value="" onChange={e=>chooseWork(e.target.value)}>
          <option value="">{t("viewWorkspace.chooseWork")}</option>
          {target.options.map(id=><option key={id} value={id}>{summary?.works.find(w=>w.id===id)?.title||id}</option>)}
        </select>
      )}
      <div className={css.switchboard}>
        <button type="button" data-testid="work-atlas-toggle" className={css.toggle} aria-expanded={atlas}
          onClick={()=>{
            if(nativeBoard && currentView?.kind==="canvas" && work){
              window.dispatchEvent(new CustomEvent("kosmox:focus-work-index",{detail:{projectId:project?.id,workId}}));return;
            }
            setAtlas(v=>!v);setViewsOpen(false);
          }}><Network size={15}/>{t("workbench.workIndex")}</button>
        <button type="button" data-testid="work-views-toggle" className={css.toggle} aria-expanded={viewsOpen}
          onClick={()=>{setViewsOpen(v=>!v);setAtlas(false);}}><Layers3 size={15}/>{currentLabel}<span>{layout.tabs.length}</span></button>
        {nativeBoard && currentView?.kind!=="canvas" && <button className={css.toggle} onClick={()=>show({kind:"canvas"})}><PencilRuler size={14}/>{t("workCanvas.title")}</button>}
      </div>
      <div
        className={css.tools} hidden={!atlas}
        role="toolbar"
        aria-label={t("workbench.views")}
      >
        {shortcuts.map(({ view, title, icon: Icon, disabled }) => (
          <button
            type="button"
            key={view.kind}
            aria-label={title}
            title={title}
            disabled={disabled}
            data-testid={"work-open-"+view.kind}
            onClick={() => {show(view);setAtlas(false);}}
          >
            <Icon size={14} />
            <span>{title}</span>
          </button>
        ))}
        <Link className={css.resource} to="/skills" state={{researchProjectId:project?.id,researchWorkId:workId}}><Box size={14}/>{t("workbench.resources")}</Link>
        {sessionId && <button type="button" onClick={()=>{show({kind:"runs",sessionId});setAtlas(false);}}><History size={14}/>{t("viewWorkspace.runs",{name:sessions.find(s=>s.id===sessionId)?.title||sessionId})}</button>}
        <button
          type="button"
          className={css.split}
          aria-label={t(
            layout.secondary ? "viewWorkspace.single" : "viewWorkspace.split",
          )}
          aria-pressed={!!layout.secondary}
          onClick={() => {
            setAtlas(false);
            update((previous) =>
              splitView(
                previous,
                previous.primary === "overview"
                  ? { kind: work ? "graph" : "materials" }
                  : { kind: "overview" },
              ),
            );}}
        >
          <Columns2 size={15} />
          <span>
            {t(
              layout.secondary ? "viewWorkspace.single" : "viewWorkspace.split",
            )}
          </span>
        </button>
      </div>
      <div
        className={css.strip} hidden={!viewsOpen}
        role="tablist"
        aria-label={t("viewWorkspace.openViews")}
      >
        {layout.tabs.map((tab) => {
          const title = label(tab.view);
          const Icon =
            tab.view.kind === "graph"
              ? GitFork
              : tab.view.kind === "overview"
                ? LayoutDashboard
                : tab.view.kind === "materials"
                  ? FolderOpen
                  : File;
          return (
            <div
              className={css.tabGroup}
              key={tab.id}
              data-current={current === tab.id}
              data-shown={
                tab.id === layout.primary || tab.id === layout.secondary
              }
            >
              <button
                type="button"
                role="tab"
                aria-selected={tab.id === current}
                title={title}
                onClick={() => {show(tab.view);setViewsOpen(false);}}
              >
                <Icon size={12} />
                <span>{title}</span>
              </button>
              <button
                type="button"
                title={t(
                  tab.pinned ? "viewWorkspace.unpin" : "viewWorkspace.pin",
                  { name: title },
                )}
                aria-label={t(
                  tab.pinned ? "viewWorkspace.unpin" : "viewWorkspace.pin",
                  { name: title },
                )}
                onClick={() =>
                  update((prev) => ({
                    ...prev,
                    tabs: prev.tabs.map((tt) =>
                      tt.id === tab.id ? { ...tt, pinned: !tt.pinned } : tt,
                    ),
                  }))
                }
              >
                {tab.pinned ? <PinOff size={12} /> : <Pin size={12} />}
              </button>
              {!tab.pinned && (
                <button
                  type="button"
                  aria-label={t("viewWorkspace.close", { name: title })}
                  title={t("viewWorkspace.close", { name: title })}
                  onClick={() => update((prev) => closeView(prev, tab.id))}
                >
                  <X size={12} />
                </button>
              )}
            </div>
          );
        })}
      </div>
      <div className={css.panes} data-split={!!layout.secondary}>
        {layout.tabs.map((tab) => {
          // The slot names identify CSS layout positions and are never displayed.
          /* eslint-disable i18next/no-literal-string */
          const slot =
            tab.id === layout.primary
              ? "primary"
              : tab.id === layout.secondary
                ? "secondary"
                : undefined;
          /* eslint-enable i18next/no-literal-string */
          if (!slot && (!visited.has(tab.id) || knownScope.current !== scope))
            return null;
          const focus = () => {
            if (slot && slot !== layout.focus)
              update((prev) => ({ ...prev, focus: slot }));
          };
          return (
            <section
              key={scope + tab.id}
              role="tabpanel"
              aria-label={label(tab.view)}
              className={css.pane}
              hidden={!slot}
              data-slot={slot}
              data-focused={slot === layout.focus}
              onFocusCapture={focus}
              onPointerDownCapture={focus}
            >
              {layout.secondary && slot && (
                <button
                  className={css.paneHead}
                  onClick={focus}
                  title={t("viewWorkspace.target")}
                >
                  {label(tab.view)}
                </button>
              )}
              <div className={css.canvas}>
                {canvas(tab.view, () =>
                  update((prev) => closeView(prev, viewId(tab.view))),
                )}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
