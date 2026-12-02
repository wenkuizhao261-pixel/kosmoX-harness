import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useParams, useSearchParams, useNavigate } from "react-router-dom";
import { Bot, FolderOpen, Layers3, MessageSquare, Plus, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ProjectDim0Board, type ProjectResearchRef } from "@/components/workbench/ProjectDim0Board";
import { ProjectResearchFocus } from "@/components/workbench/ProjectResearchFocus";
import { useProjectBriefs } from "@/components/workbench/useProjectBriefs";
import { SessionView } from "@/components/session/SessionView";
import { resumeOptions, verifyOlderWorkSessions } from "@/components/research-canvas/resumeResearchWork";
import { getClient, draftKeyFor, useRuntimeStore } from "@/lib/runtime";
import { findLeaf, leaves, projectOf, useLayoutStore } from "@/lib/layout";
import { useUiStore } from "@/lib/store";
import { addCanvasBlock, type CanvasBlock } from "@/lib/canvasContext";
import { useProjectSessions, projectSessionPath } from "@/lib/projectSessions";
import type { ProjectCanvasSession } from "@/lib/projectResearchScene";
import { projectBoardCall } from "@/lib/projectBoardApi";
import { researchToolsPath } from "@/lib/researchToolsRoute";
import { registerDraftResearchScope } from "@/lib/draftResearchScope";
import { isTauri } from "@/lib/tauri";
import { isGatewayWeb } from "@/lib/webMode";
import css from "./ProjectCanvasPage.module.css";

export function ProjectOverviewPage() {
  const { projectId } = useParams();
  return projectId ? <ProjectWorkspace key={projectId} id={projectId} /> : null;
}

type DockChat = {leaf:string;workId?:string};
// Routes may unmount while the user is in Settings. Keep pane identities, not a second transcript.
const projectDocks = new Map<string,{open:boolean;chat:DockChat|null;draft:DockChat|null}>();
function projectDock(id:string) {
  let dock=projectDocks.get(id);
  if(!dock){dock={open:false,chat:null,draft:null};projectDocks.set(id,dock);}
  return dock;
}
function liveChat(id:string) {
  const record=projectDock(id).chat;
  if (!record) return null;
  return useLayoutStore.getState().groups.some(g=>projectOf(g)===id && g.tree && findLeaf(g.tree,record.leaf)) ? record : null;
}
type Discussion = {text:string; workId?:string; blocks?:CanvasBlock[]};
function ProjectWorkspace({id}: {id:string}) {
  const {t} = useTranslation(["pages","session","common","nav"]);
  const [params,setParams] = useSearchParams();
  const navigate = useNavigate();
  const focus = params.get("work") || "";
  const sourceKind = params.get("sourceKind"), sourceId = params.get("sourceId"), sourceRevision = params.get("sourceRevision");
  const sourceRef = useMemo(() => focus && sourceKind && sourceId && sourceRevision
    ? {workId:focus,kind:sourceKind,id:sourceId,revision:sourceRevision} : undefined,
    [focus,sourceKind,sourceId,sourceRevision]);
  const project = useRuntimeStore(s=>s.projects.find(p=>p.id===id));
  const loaded = useRuntimeStore(s=>s.projectsLoaded);
  const readOnly = useRuntimeStore(s=>s.webReadOnly);
  const {data,loading,refresh} = useProjectBriefs([id], focus || undefined);
  const research = data[id];
  const works = research?.works ?? [];
  const work = works.find(x=>x.id===focus);
  const sessionParam=params.get("session"), runtimeParam=params.get("runtime");
  const requested=useMemo(()=>sessionParam && runtimeParam ? {runtime:runtimeParam,nativeId:sessionParam} : undefined,[sessionParam,runtimeParam]);
  const sessions=useProjectSessions(id,works,requested);
  const selected=sessions.find(row=>row.nativeId===sessionParam && row.runtime===runtimeParam);
  const connected=useRuntimeStore(s=>s.status==="ready");
  const [overviewRequest,requestOverview]=useState(0);
  const [directory,showDirectory] = useState(false);
  const [sessionChoices,setSessionChoices] = useState<{nativeId:string;runtime:string}[]>([]);
  const [creating,setCreating] = useState(false);
  const [title,setTitle] = useState("");
  const [busy,setBusy] = useState(false);
  const [notice,setNotice] = useState("");
  const [chat,setChat] = useState<DockChat|null>(()=>liveChat(id));
  const [agentOpen,setAgentOpen] = useState(()=>!readOnly && projectDock(id).open);
  const requestedKey=JSON.stringify([id,sessionParam,runtimeParam]);
  const routeKey=useRef(requestedKey); routeKey.current=requestedKey;
  function showAgent(open:boolean) {projectDock(id).open=open;setAgentOpen(open);}
  const leaf = chat?.leaf;
  const sid = useLayoutStore(s=>{
    if (!leaf) return null;
    for (const group of s.groups) {
      const pane=group.tree && findLeaf(group.tree,leaf);
      if(pane) return pane.sessionId;
    }
    return null;
  });
  const alive = useRef(true), preparing = useRef(false);
  const focusToken = useRef(focus);
  focusToken.current = focus;
  const freeCanvas=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{ if(freeCanvas.current) freeCanvas.current.inert=Boolean(focus); },[focus]);
  const directoryButton=useRef<HTMLButtonElement>(null), directoryBox=useRef<HTMLDivElement>(null);
  useEffect(()=>{alive.current=true;return ()=>{alive.current=false;};},[]);
  useLayoutEffect(()=>{
    if(chat?.workId && !sid && project)
      return registerDraftResearchScope(draftKeyFor(chat.leaf),project.id,chat.workId,project.path);
  },[chat,sid,project]);
  useLayoutEffect(() => {
    setSessionChoices([]);
    setNotice("");
  }, [id,focus]);
  const exitDirectory = () => {showDirectory(false); directoryButton.current?.focus();};
  useEffect(()=>{
    if(!directory)return;
    const outside=(e:PointerEvent)=>{if(e.target instanceof Node && !directoryBox.current?.contains(e.target))showDirectory(false);};
    const esc=(e:KeyboardEvent)=>{if(e.key==="Escape"){e.preventDefault();exitDirectory();}};
    document.addEventListener("pointerdown",outside);
    document.addEventListener("keydown",esc);
    return ()=>{document.removeEventListener("pointerdown",outside);document.removeEventListener("keydown",esc);};
  },[directory]);
  function selectWork(workId="", toOverview=true) {
    const next=new URLSearchParams(params);
    for(const dimension of ["sourceKind","sourceId","sourceRevision","change","view"]) next.delete(dimension);
    if(workId) next.set("work",workId);
    else {
      next.delete("work");
      if(toOverview) {next.set("view","overview");requestOverview(n=>n+1);}
    }
    setParams(next);
    exitDirectory();
  }
  function openSource(ref:ProjectResearchRef) {
    const next=new URLSearchParams(params);
    next.delete("view");
    next.set("work",ref.workId);next.set("sourceKind",ref.kind);next.set("sourceId",ref.id);next.set("sourceRevision",String(ref.revision));
    setParams(next);
    exitDirectory();
  }
  function openConversation(row:ProjectCanvasSession) {
    showAgent(true);
    navigate(projectSessionPath(id,params.toString(),row));
  }
  useEffect(()=>{
    if(sessionParam) showAgent(true);
  },[requestedKey]);
  useEffect(()=>{
    if(!selected) return;
    const layout=useLayoutStore.getState();
    const leafId=layout.groups.filter(g=>projectOf(g)===id && g.tree)
      .flatMap(g=>leaves(g.tree!)).find(p=>p.sessionId===selected.nativeId && !p.content && !p.artifact)?.id
      ?? layout.openInNewGroup(selected.nativeId,id);
    const target={leaf:leafId};
    projectDock(id).chat=target;
    setChat(previous=>previous?.leaf===leafId ? previous : target);
  },[id,selected?.runtime,selected?.nativeId]);
  const readableSid=sessionParam ? (selected && selected.nativeId===sid ? sid : null) : sid;
  useEffect(()=>{
    if(agentOpen && readableSid && connected) void useRuntimeStore.getState().openSession(readableSid);
  },[agentOpen,readableSid,connected]);
  const previousView=useRef("");
  const view=params.get("view") || "";
  useEffect(()=>{
    if(view==="overview" && previousView.current!==view) requestOverview(n=>n+1);
    previousView.current=view;
  },[view]);
  function selectDraft() {
    const dock=projectDock(id);
    const draft=dock.draft;
    const valid=draft && useLayoutStore.getState().groups.some(group=>{
      const pane=group.tree && findLeaf(group.tree,draft.leaf);
      return projectOf(group)===id && pane && !pane.sessionId;
    });
    dock.chat=valid ? draft : null;
    setChat(dock.chat);
    const next=new URLSearchParams(params);next.delete("session");next.delete("runtime");
    setParams(next);showAgent(true);
  }
  function syncNativeConversation(nativeId:string|null) {
    if (!alive.current) return;
    const next=new URLSearchParams(window.location.search);
    if(nativeId) {
      next.set("session",nativeId);
      next.set("runtime",useRuntimeStore.getState().acpSessions[nativeId]?.agentId || "opencode");
    } else {
      next.delete("runtime");next.delete("session");
      if(chat) projectDock(id).draft=chat;
    }
    setParams(next,{replace:true});
  }
  function closeConversation() {
    showAgent(false);
    if(sessionParam || runtimeParam) {
      const next=new URLSearchParams(params);next.delete("session");next.delete("runtime");
      setParams(next,{replace:true});
    }
  }
  function resumeTools(sessionId:string) {
    if (!isGatewayWeb) useLayoutStore.getState().openSessionEphemeral(sessionId,id);
    navigate(researchToolsPath(sessionId, {researchProjectId:id, researchWorkId:focus}));
  }
  async function openTools() {
    if (!work || !project || busy) return;
    setBusy(true);
    setNotice("");
    try {
      const runtime=useRuntimeStore.getState();
      const {active,options}=resumeOptions(work,runtime.sessions,
        sid=>runtime.acpSessions[sid]?.agentId || "opencode",sid=>!!runtime.runningSessions[sid]);
      if (active) return resumeTools(active.nativeId);
      if (options.length) return setSessionChoices(options);
      const old=await verifyOlderWorkSessions(work,runtime.sessions,async sid=>{
        const client=getClient();
        if (!client) throw Error("Session service unavailable");
        return client.sessionMeta(sid);
      });
      if (!alive.current || focusToken.current!==focus) return;
      if (old.found.length===1) return resumeTools(old.found[0].nativeId);
      if (old.found.length) return setSessionChoices(old.found);
      if (old.unavailable || readOnly) return setNotice(t(old.unavailable?"atlas.sessionsUnavailable":"atlas.readOnly"));
      const pane=useLayoutStore.getState().openInNewGroup(null,id);
      await runtime.startDraftInWorkspace(project.path,draftKeyFor(pane));
      if (alive.current && focusToken.current===focus) navigate(researchToolsPath(null, {researchProjectId:id, researchWorkId:focus}));
    } catch { if(alive.current) setNotice(t("projectBoard.chatError")); }
    finally { if(alive.current) setBusy(false); }
  }
  async function discuss(context:Discussion) {
    if(!project || readOnly || preparing.current) return;
    const owner=context.workId || focus || undefined;
    if(owner && owner!==work?.id) return;
    preparing.current=true;setBusy(true);setNotice("");
    try {
      if(sessionParam && !readableSid) return;
      let target=liveChat(id);
      if(!target){
        const next=useLayoutStore.getState().openInNewGroup(null,id);
        await useRuntimeStore.getState().startDraftInWorkspace(project.path,draftKeyFor(next));
        target={leaf:next,workId:owner};
        if(!alive.current || routeKey.current!==requestedKey) return;
        projectDock(id).chat=target;
        projectDock(id).draft=target;
      }
      if(!alive.current || routeKey.current!==requestedKey || (context.text && focusToken.current!==focus))return;
      if(!sid && owner && (context.text || context.workId)) {target={...target,workId:owner};projectDock(id).chat=target;}
      setChat(target);
      const slot=target.leaf===chat?.leaf && sid ? sid : draftKeyFor(target.leaf);
      for(const block of context.blocks ?? []) addCanvasBlock(slot,block);
      if(context.text) useUiStore.getState().setComposerDraft(context.text);
      showAgent(true);
    } catch {if(alive.current)setNotice(t("projectBoard.chatError"));}
    finally{preparing.current=false;if(alive.current)setBusy(false);}
  }
  const workflow=params.get("compose");
  const handled=useRef("");
  useEffect(()=>{
    if(!project || readOnly || (focus && !work) || (sessionParam && !readableSid))return;
    if (workflow!=="analyze" && workflow!=="audit"){handled.current="";return;}
    if (handled.current===workflow || preparing.current)return;
    handled.current=workflow;
    const rest=new URLSearchParams(params);
    rest.delete("compose");
    setParams(rest,{replace:true});
    void discuss({text:t(workflow==="audit" ? "nav:commandPalette.prompts.audit" : "nav:commandPalette.prompts.analyze")});
  },[workflow,params,id,project,work,focus,readOnly,busy,sessionParam,readableSid]);
  useEffect(()=>{
    if (!agentOpen || sessionParam || chat || !project || readOnly || (focus && !work) || workflow || preparing.current) return;
    void discuss({text:""});
  },[agentOpen,chat,project,readOnly,focus,work,workflow,sessionParam]);
  async function createWork() {
    if(!project || busy || readOnly || !title.trim())return;
    setBusy(true);setNotice("");
    try{
      const made=await projectBoardCall<{work_id:string}>("project_canvas_create_work",{projectId:id,title:title.trim()});
      if(!alive.current)return;
      setTitle("");setCreating(false);refresh();selectWork(made.work_id);
    }catch{if(alive.current)setNotice(t("projectBoard.createError"));}
    finally{if(alive.current)setBusy(false);}
  }
  if(!project)return <p className={css.empty} role="status">{t(loaded?"research.missingProject":"research.loadingProject")}</p>;
  return <section className={css.page} data-testid="project-workspace" aria-label={project.name} data-chat={agentOpen || undefined}>
    <div className={css.stage}>
      <div className={css.plane} ref={freeCanvas} aria-hidden={Boolean(focus)}>
        {(isTauri || isGatewayWeb) && <ProjectDim0Board projectId={id} hidden={!!focus} readOnly={readOnly} works={works} sessions={sessions} projectName={project.name} activeSession={selected} onOpenSession={openConversation} overviewRequest={overviewRequest} onOpenWork={selectWork} onOpenResearch={openSource} onDiscuss={readOnly?undefined:discuss}/>}
      </div>
      {focus && (work ?
        <ProjectResearchFocus key={work.id} projectId={id} work={work} sessions={sessions} activeSession={selected} onOpenSession={openConversation} onReturnToPage={()=>selectWork("",false)} sourceRef={sourceRef} onStart={readOnly?undefined:()=>void discuss({text:"",workId:work.id})} changeId={params.get("change")||undefined} onExit={()=>selectWork()}/> :
        <div className={css.empty} role="status"><p>{t(loading || !research ? "research.readingRecords":"projectBoard.missingWork")}</p>
          <button type="button" onClick={()=>selectWork()}>{t("projectBoard.back")}</button></div>)}
    </div>
    <div className={css.commands} ref={directoryBox}>
      <button type="button" ref={directoryButton} data-testid="project-board-directory" aria-expanded={directory}
        onClick={()=>showDirectory(v=>!v)}><Layers3 size={15}/>{t("projectBoard.research")}</button>
      {(!readOnly || agentOpen || selected) && <button type="button" disabled={busy} aria-expanded={agentOpen} onClick={()=>agentOpen?closeConversation():void discuss({text:""})}><Bot size={15}/>{t("session:workbench.agent")}</button>}
      {directory && <div className={css.directory} data-testid="project-board-research-list">
        <button type="button" aria-pressed={!focus} onClick={()=>selectWork()}><FolderOpen size={15}/>{t("projectBoard.free")}</button>
        {works.map(row=><button type="button" key={row.id} data-work-id={row.id} aria-pressed={row.id===focus}
          onClick={()=>selectWork(row.id)}><span>{row.title}</span></button>)}
        {research?.availability==="unavailable" && <button type="button" onClick={refresh}>{t("research.refreshRecords")}</button>}
        {!readOnly && <button type="button" onClick={()=>setCreating(v=>!v)}><Plus size={15}/>{t("projectBoard.create")}</button>}
        {creating && <form onSubmit={e=>{e.preventDefault();void createWork();}}>
          <input aria-label={t("projectBoard.question")} placeholder={t("projectBoard.question")} autoFocus required maxLength={240} value={title} onChange={e=>setTitle(e.target.value)}/>
          <button type="submit" disabled={busy || !title.trim()}>{t("projectBoard.create")}</button>
        </form>}
        {work && <button data-testid="project-work-tools" type="button" disabled={busy} onClick={()=>void openTools()}><MessageSquare size={15}/>{t("projectBoard.workTools")}</button>}
        {sessionChoices.map(ref=><button type="button" key={ref.runtime+ref.nativeId} onClick={()=>resumeTools(ref.nativeId)}>
          {useRuntimeStore.getState().sessions.find(s=>s.id===ref.nativeId)?.title || ref.nativeId} · {ref.runtime}
        </button>)}
      </div>}
    </div>
    {agentOpen && (chat || sessionParam) && <aside aria-label={t("session:workbench.agent")} className={css.agent} data-testid="project-agent">
      <header><strong>{selected?.title || (sid && sessions.find(s=>s.nativeId===sid)?.title) || t("session:workbench.agent")}</strong><button type="button" aria-label={t("session:workbench.hideAgent")} onClick={closeConversation}><X size={15}/></button></header>
      {sessions.length>0 && <div className={css.sessionSwitch}>
        <select aria-label={t("projectBoard.switchConversation")} value={JSON.stringify([selected?.runtime || sessions.find(s=>s.nativeId===sid)?.runtime || "",readableSid || ""])}
          onChange={e=>{const row=sessions.find(s=>JSON.stringify([s.runtime,s.nativeId])===e.target.value);if(row)openConversation(row);else selectDraft();}}>
          {!readOnly && <option value={JSON.stringify(["",""])}>{t("projectBoard.draft")}</option>}
          {sessions.map(s=><option key={JSON.stringify([s.runtime,s.nativeId])} value={JSON.stringify([s.runtime,s.nativeId])}>{s.title || s.nativeId}</option>)}
        </select>
      </div>}
      {chat && (!sessionParam || readableSid) ?
        <SessionView key={chat.leaf} sessionId={readableSid} leafId={chat.leaf} focused conversationOnly onDockSessionChange={syncNativeConversation} solo={false} chromeAsTitlebar={false}/> :
        <p className={css.empty} role="status">{t(!connected || loading || selected ? "research.readingRecords" : "projectBoard.sessionUnavailable")}</p>}
    </aside>}
    {notice && <p className={css.notice} role="alert">{notice}</p>}
  </section>;
}
