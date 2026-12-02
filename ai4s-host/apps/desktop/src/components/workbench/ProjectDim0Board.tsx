import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type RefObject } from "react";
import { ArrowUpRight, FilePlus2, Files, Layers3, MessageSquare, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { projectBoardCall } from "@/lib/projectBoardApi";
import { projectOverviewScene, wrapSceneText, type CanvasSessionActions, type ResearchSceneItem } from "@/lib/projectResearchScene";
import type { ResearchWork } from "@/lib/kosmoxResearch";
import { ResearchSceneCanvas } from "./ResearchSceneCanvas";
import { projectDropPosition, projectMaterial, projectMaterialReference, projectMaterialLimit, projectUploadAccept, selectionExcerpt, type ProjectSelection } from "@/lib/projectBoardMaterial";
import type { CanvasBlock } from "@/lib/canvasContext";
import { isTauri } from "@/lib/tauri";
import { BoardMaterialReaders } from "./BoardMaterialReaders";
import css from "./ProjectDim0Board.module.css";

type Identity = { projectId: string; copyId: string; boardKey: string };
type Discussion = {text: string; workId?: string; blocks?: CanvasBlock[]};
type Props = CanvasSessionActions & {projectId: string; projectName?:string; overviewRequest?:number; readOnly?: boolean; hidden?: boolean; onDiscuss?: (context:Discussion)=>void;
  works?: ResearchWork[]; onOpenWork?:(workId:string)=>void;
  onOpenResearch?: (ref:ProjectResearchRef)=>void};
type Point = {x:number; y:number};
type Wire = Record<string,unknown>;
const channel = "kosmox.dim0/v1";
const contents = new Map<string,Promise<unknown>>();
const placements = new Map<string,(name:string,revision:string,move:boolean)=>boolean>();
export interface ProjectResearchRef {workId:string;kind:string;id:string;revision:string|number}
export interface ProjectResearchNote extends ProjectResearchRef {title:string;text:string}
type BoundResearch = ProjectResearchRef & {schema:"kosmox.domain-ref/1";projectId:string;copyId:string};
interface NativeProjectSurface extends Window {
  kosmoxProjectFreeSpot?:()=>Point|undefined;
  kosmoxProjectBind?:()=>void;
  kosmoxProjectPlacement?:(name:string,revision:string,move:boolean)=>boolean;
  kosmoxProjectResearch?:(ref:BoundResearch,move:boolean)=>boolean;
  kosmoxProjectAddResearch?:(ref:BoundResearch,title:string,text:string)=>void;
  kosmoxProjectDomainRefs?:(ids:string[])=>Array<BoundResearch|null>;
}
const researchSurfaces = new Map<string,{
  locate:(item:ProjectResearchRef,move:boolean)=>boolean;place:(item:ProjectResearchNote)=>Promise<boolean>;
}>();
export function locateProjectResearch(projectId:string,item:ProjectResearchRef,move=true) {
  return researchSurfaces.get(projectId)?.locate(item,move) ?? false;
}
export async function placeProjectResearch(projectId:string,item:ProjectResearchNote) {
  return researchSurfaces.get(projectId)?.place(item) ?? false;
}

export function locateProjectMaterial(projectId:string,name:string,revision:string,move=true) {
  return placements.get(projectId)?.(name,revision,move) ?? false;
}

function boardStore<T>(scope: string, action: ()=>Promise<T>): Promise<T> {
  const task = (contents.get(scope) || Promise.resolve()).catch(()=>undefined).then(action);
  contents.set(scope,task);
  void task.finally(()=>{if(contents.get(scope)===task) contents.delete(scope);}).catch(()=>undefined);
  return task;
}

function emit(frame: HTMLIFrameElement, boardKey:string, pageId:string, fields:Wire) {
  frame.contentWindow?.postMessage({...fields,workId:boardKey,pageId},window.location.origin);
}

function callFrame(frame:HTMLIFrameElement, boardKey:string, pageId:string, kind:"put"|"capture"|"flush", fields:Wire={}) {
  const id=crypto.randomUUID(),source=frame.contentWindow;
  const response={put:"placed",capture:"selection",flush:"kosmox.dim0.flushed"}[kind];
  return new Promise<Wire>((resolve,reject)=>{
    const cleanup=()=>{window.clearTimeout(timer);window.removeEventListener("message",receive);};
    const receive=(event:MessageEvent)=>{
      const m=event.data;
      if(event.origin!==window.location.origin || event.source!==source || m?.workId!==boardKey || m.pageId!==pageId ||
          (kind==="flush"?m.requestId:m.id)!==id || (kind!=="flush" && m.channel!==channel)) return;
      if(m.type!==response && m.type!=="error") return;
      cleanup();if(m.error) reject(Error(String(m.error)));else resolve(m);
    };
    const timer=window.setTimeout(()=>{cleanup();reject(Error("The board did not confirm this change."));},20000);
    window.addEventListener("message",receive);
    emit(frame,boardKey,pageId,kind==="flush"?{type:"kosmox.dim0.flush",requestId:id}:{channel,type:kind,id,...fields});
  });
}

function Page({projectId, identity, pageId, readOnly, onReady, frame, onPlaced, reportError, revision}:{
  projectId:string; identity:Identity; pageId:string; readOnly:boolean; frame:RefObject<HTMLIFrameElement>;
  onReady:(b:boolean)=>void; onPlaced:(e:boolean)=>void; reportError:(reason:string)=>void; revision:MutableRefObject<number>;
}) {
  const {t}=useTranslation("session");
  const [ready,markReady]=useState(false);
  const scope=identity.boardKey+"."+pageId;
  const post=useCallback((m:Wire)=>{if(frame.current)emit(frame.current,identity.boardKey,pageId,m);},[frame,identity.boardKey,pageId]);
  useLayoutEffect(()=>{
    let active=true;
    const current=frame.current;
    const args={projectId,pageId};
    async function receive(event:MessageEvent) {
      const m=event.data;
      if(!current || event.origin!==window.location.origin || event.source!==current.contentWindow ||
          m?.workId!==identity.boardKey || m.pageId!==pageId) return;
      if(m.channel==="kosmox.project-board" && m.type==="request-ready"){post({channel,type:"ping"});return;}
      if(m.channel===channel && m.type==="ready"){
        (current.contentWindow as NativeProjectSurface|null)?.kosmoxProjectBind?.();
        markReady(true);onReady(true);return;
      }
      if(m.channel===channel && m.type==="placed"){onPlaced(true);return;}
      if(typeof m.requestId!=="string" || !["kosmox.dim0.load","kosmox.dim0.save"].includes(m.type)) return;
      const load=m.type==="kosmox.dim0.load",type=load?"kosmox.dim0.loaded":"kosmox.dim0.saved";
      try{
        if(load){
          const result=await boardStore(scope,()=>projectBoardCall<{document:unknown;revision:number}>("canvas_project_page_load",args));
          if(!active)return;
          revision.current=result.revision;
          onPlaced(Boolean(result.document && !isEmptyArchive(result.document)));
          post({type,requestId:m.requestId,...result});
        }else{
          // A read-only renderer may initialize its private, in-memory board;
          // none of these housekeeping writes leave the iframe.
          const rev=readOnly ? m.expectedRevision+1 : await boardStore(scope,()=>projectBoardCall<number>(
            "canvas_project_page_save",{...args,document:m.document,expectedRevision:m.expectedRevision,requestId:m.requestId}));
          if(!active)return;
          if(!readOnly){ revision.current=rev; onPlaced(!isEmptyArchive(m.document)); }
          post({type,requestId:m.requestId,revision:rev});
        }
      }catch(e){if(active){reportError(String(e));post({type,requestId:m.requestId,error:String(e)});}}
    }
    const listener=(event:MessageEvent)=>{void receive(event);};
    window.addEventListener("message",listener);
    return ()=>{active=false;window.removeEventListener("message",listener);};
  },[projectId,identity.boardKey,pageId,scope,readOnly,frame,onReady,onPlaced,post,reportError,revision]);
  return <>
    <iframe ref={frame} title={t("projectCanvas.board")} tabIndex={readOnly?-1:0} aria-hidden={readOnly || undefined}
      onFocus={readOnly?()=>frame.current?.blur():undefined}
      src={"/dim0/project.html?"+new URLSearchParams({workId:identity.boardKey,pageId,readonly:readOnly?"1":"0"})}
      onLoad={()=>post({channel,type:"ping",id:crypto.randomUUID()})} />
    <BoardMaterialReaders frame={frame} ready={ready} projectId={projectId} post={post}/>
    {readOnly && <ReadOnlyPan frame={frame} ready={ready} label={t("projectCanvas.readOnly")}/>}
  </>;
}

function isEmptyArchive(document:unknown):boolean {
  const rows=(document as {collections?:[string,unknown[]][]}|null)?.collections;
  if(!Array.isArray(rows))return true;
  // Imported or drawn content is represented by a snapshot or a node operation.
  return !rows.some(([name,records])=>{
    if(name!=="snapshots" && name!=="oplog")return false;
    return records.some(entry=> {
      const row=(entry as [unknown,{nodes?:unknown[];document?:{nodes?:unknown[]};batch?:{ops?:{type:string}[]}}])[1];
      return (row?.nodes?.length??row?.document?.nodes?.length??0)>0 || row?.batch?.ops?.some(op=>op.type==="node.add");
    });
  });
}

function ReadOnlyPan({frame,label,ready}:{frame:RefObject<HTMLIFrameElement>;label:string;ready:boolean}) {
  const drag=useRef<Point|null>(null);
  const actionPress=useRef<{target:HTMLElement;point:Point}|null>(null);
  const {t}=useTranslation("session");
  const [actions,setActions]=useState<HTMLElement[]>([]);
  const selector="[data-kx-reader] .kx-original-tools [data-project-original-action]";
  useEffect(()=>{
    const doc=frame.current?.contentDocument;
    if(!ready || !doc?.body)return;
    function sync(){
      const next=Array.from(doc!.querySelectorAll<HTMLElement>(selector));
      setActions(current=>current.length===next.length && current.every((el,i)=>el===next[i])?current:next);
    }
    const observer=new MutationObserver(sync);
    observer.observe(doc.body,{childList:true,subtree:true});sync();
    return ()=>observer.disconnect();
  },[frame,ready]);
  function originalAt(point:{clientX:number;clientY:number}) {
    const canvas=frame.current, bounds=canvas?.getBoundingClientRect();
    if(!canvas || !bounds?.width || !bounds.height)return;
    return canvas.contentDocument?.elementFromPoint(
      (point.clientX-bounds.left)*canvas.clientWidth/bounds.width,
      (point.clientY-bounds.top)*canvas.clientHeight/bounds.height
    )?.closest<HTMLElement>(selector);
  }
  const pan=(dx:number,dy:number,zoom?:number)=>{
    const win=frame.current?.contentWindow as (Window & {kosmoxProjectPan?:(dx:number,dy:number,zoom?:number)=>void})|null;
    win?.kosmoxProjectPan?.(dx,dy,zoom);
  };
  return <><div className={css.cover} role="region" aria-label={label} tabIndex={0}
    onWheel={event=>{
      if(event.ctrlKey||event.metaKey){
        const rect=event.currentTarget.getBoundingClientRect();pan(event.clientX-rect.left,event.clientY-rect.top,Math.exp(-event.deltaY/250));
      }else pan(event.deltaX,event.deltaY);
    }}
    onPointerDown={event=>{
      actionPress.current=null;
      if(event.button!==0)return;
      const target=originalAt(event);
      if(target){actionPress.current={target,point:{x:event.clientX,y:event.clientY}};return;}
      event.currentTarget.setPointerCapture(event.pointerId);drag.current={x:event.clientX,y:event.clientY};
    }}
    onPointerCancel={()=>{actionPress.current=null;}}
    onClick={event=>{
      const press=actionPress.current;
      actionPress.current=null;
      if(press && Math.hypot(event.clientX-press.point.x,event.clientY-press.point.y)<6 && originalAt(event)===press.target)press.target.click();
    }}
    onPointerMove={event=>{if(drag.current){pan(drag.current.x-event.clientX,drag.current.y-event.clientY);drag.current={x:event.clientX,y:event.clientY};}}}
    onLostPointerCapture={()=>{drag.current=null;}} onKeyDown={event=>{
      const vector:Record<string,number[]> = {ArrowLeft:[-70,0],ArrowRight:[70,0],ArrowUp:[0,-70],ArrowDown:[0,70]};
      const move=vector[event.key];if(move){event.preventDefault();pan(move[0],move[1]);}
    }}/>
    {actions.length>0 && <div className={css.originalKeys} role="group" aria-label={t("projectCanvas.originals")}>
      {actions.map((action,i)=><button key={i} onClick={()=>action.click()}>{action.textContent} · {action.dataset.originalName}</button>)}
    </div>}
  </>;
}

export function ProjectDim0Board({projectId,projectName,overviewRequest=0,sessions,activeSession,onOpenSession,readOnly=false,hidden=false,onDiscuss,onOpenResearch,works,onOpenWork}:Props) {
  const {t}=useTranslation("session");
  const frame=useRef<HTMLIFrameElement>(null), input=useRef<HTMLInputElement>(null), revision=useRef(0);
  const [identity,setIdentity]=useState<Identity>(),[pages,setPages]=useState<string[]>([]);
  const [mode,chooseMode]=useState<"overview"|"free"|undefined>(()=>(window.history.state?.usr?.canvasProject===projectId &&
    window.history.state.usr.canvasPageMode==="free")?"free":undefined);
  const setMode=useCallback((next:"overview"|"free")=>{
    chooseMode(next);
    try {const state=window.history.state;window.history.replaceState({...state,usr:{...state?.usr,canvasProject:projectId,canvasPageMode:next}},"");}
    catch { /* History may be unavailable in a preview. */ }
  },[projectId]);
  const hasOverview=Boolean(works?.length || sessions?.length);
  const overview=hasOverview && mode!=="free";
  const request=useRef(0);
  useLayoutEffect(()=>{
    if(overviewRequest!==request.current){request.current=overviewRequest;setMode("overview");}
  },[overviewRequest,setMode]);
  const scene=useMemo(()=>projectOverviewScene(works??[],key=>t("projectCanvas."+key,{defaultValue:key}),projectName,sessions,activeSession),[works,t,projectName,sessions,activeSession]);
  const openOverviewItem=(item:ResearchSceneItem)=>{
    if(item.openWork)onOpenWork?.(item.openWork);
    if(item.openChange)onOpenResearch?.({workId:item.openChange.workId,kind:"change",id:item.openChange.changeId,revision:item.openChange.changeId});
    if(item.session)onOpenSession?.(item.session);
    if(item.materialRef)onOpenResearch?.({workId:item.materialRef.workId,kind:"change.evidence."+item.materialRef.index,id:item.materialRef.changeId,revision:item.materialRef.changeId});
  };
  const [pageId,setPageId]=useState("page-1"), [generation,reload]=useState(0);
  const [ready,setReady]=useState(false),[placed,setPlaced]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState("");
  const [files,setFiles]=useState<string[]|null>(null);
  const [addOpen,setAddOpen]=useState(false);
  const addGroup=useRef<HTMLDivElement>(null);
  const addToggle=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    if(!addOpen)return;
    const dismiss=(e:PointerEvent)=>{if(!addGroup.current?.contains(e.target as Node))setAddOpen(false);};
    const escape=(e:KeyboardEvent)=>{if(e.key==="Escape"){setAddOpen(false);addToggle.current?.focus();}};
    window.addEventListener("pointerdown",dismiss);window.addEventListener("keydown",escape);
    return ()=>{window.removeEventListener("pointerdown",dismiss);window.removeEventListener("keydown",escape);};
  },[addOpen]);
  const [selectedResearch,setSelectedResearch]=useState<ProjectResearchRef|null>(null);
  const lock=useRef(false), mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
  useEffect(()=>{
    setSelectedResearch(null);
    if(!identity)return;
    function select(event:MessageEvent) {
      const m=event.data;
      if(event.origin!==window.location.origin || event.source!==frame.current?.contentWindow ||
          m?.channel!=="kosmox.project-board" || m.type!=="selected-source" || m.pageId!==pageId || m.workId!==identity!.boardKey)return;
      const ref=m.ref;
      if(!ref || ref.schema!=="kosmox.domain-ref/1" || ref.projectId!==identity!.projectId || ref.copyId!==identity!.copyId ||
          ![ref.kind,ref.id,ref.workId].every(v=>typeof v==="string" && v.length>0 && v.length<512) ||
          typeof ref.revision!=="string" && !Number.isSafeInteger(ref.revision)){
        setSelectedResearch(null);
        return;
      }
      setSelectedResearch({workId:ref.workId,kind:ref.kind,id:ref.id,revision:ref.revision});
    }
    window.addEventListener("message",select);
    return ()=>window.removeEventListener("message",select);
  },[identity,pageId]);
  useEffect(()=>{
    const locate=(name:string,sourceRevision:string,move:boolean)=>{
      const win=frame.current?.contentWindow as NativeProjectSurface|null;
      const found=win?.kosmoxProjectPlacement?.(name,sourceRevision,move) ?? false;
      if(found && move)setMode("free");
      return found;
    };
    placements.set(projectId,locate);
    return ()=>{if(placements.get(projectId)===locate)placements.delete(projectId);};
  },[projectId,setMode]);
  const boardState=useRef({identity,pageId,ready,readOnly});
  useLayoutEffect(()=>{boardState.current={identity,pageId,ready,readOnly};},[identity,pageId,ready,readOnly]);
  useLayoutEffect(()=>{
    let active=true;
    const binding=(identity:Identity,item:ProjectResearchRef):BoundResearch=>({schema:"kosmox.domain-ref/1",projectId:identity.projectId,copyId:identity.copyId,
      workId:item.workId,kind:item.kind,id:item.id,revision:item.revision});
    function currentSurface(){
      const state=boardState.current, canvas=frame.current;
      if(!state.identity || !state.ready || !canvas)return;
      const win=canvas.contentWindow as NativeProjectSurface|null;
      win?.kosmoxProjectBind?.();
      if(win?.kosmoxProjectAddResearch)return {win,canvas,identity:state.identity,pageId:state.pageId};
    }
    const api={
      locate:(item:ProjectResearchRef,move:boolean)=>{
        const current=currentSurface();
        const found=current?.win.kosmoxProjectResearch?.(binding(current.identity,item),move)??false;
        if(found && move)setMode("free");
        return found;
      },
      async place(item:ProjectResearchNote){
        if(boardState.current.readOnly || lock.current)return false;
        lock.current=true;setBusy(true);
        try {
          // A Work deep link can request placement before its project page finishes loading.
          const deadline=Date.now()+15000;
          let current=currentSurface();
          while(!current && active && !boardState.current.readOnly && Date.now()<deadline){
            await new Promise(resolve=>window.setTimeout(resolve,75));
            current=currentSurface();
          }
          if(!active || boardState.current.readOnly || !current)return false;
          current.win.kosmoxProjectAddResearch!(binding(current.identity,item),wrapSceneText(item.title,18),wrapSceneText(item.text,18));
          await callFrame(current.canvas,current.identity.boardKey,current.pageId,"flush");
          if(active)setMode("free");
          return true;
        }catch(e){if(active)setError(String(e));return false;}
        finally{lock.current=false;if(mounted.current)setBusy(false);}
      },
    };
    researchSurfaces.set(projectId,api);
    return ()=>{active=false;if(researchSurfaces.get(projectId)===api)researchSurfaces.delete(projectId);};
  },[projectId,setMode]);
  useEffect(()=>{
    let active=true;setIdentity(undefined);setReady(false);setFiles(null);setError("");
    Promise.all([projectBoardCall<Identity>("canvas_project_identity",{projectId}),
      projectBoardCall<string[]>("canvas_project_page_list",{projectId})]).then(([id,ids])=>{
      if(!active)return;
      const p=[...new Set(["page-1",...ids])].sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}));
      let last="";
      try{last=localStorage.getItem("kosmox.project.page."+id.boardKey)||"";}catch{/* Local preference is optional. */}
      setPages(p);setPageId(p.includes(last)?last:p[0]);setIdentity(id);
    }).catch(e=>{if(active)setError(String(e));});
    return ()=>{active=false;};
  },[projectId,generation]);
  const scope={projectId};
  async function run(action:()=>Promise<void>) {
    if(lock.current)return;
    lock.current=true;setBusy(true);setError("");
    try{await action();}catch(e){if(mounted.current)setError(String(e));}
    finally {lock.current=false;if(mounted.current)setBusy(false);}
  }
  type MaterialReceipt = {path:string;revision:string;bytes:number};
  async function place(path:string, receipt?:MaterialReceipt, pt?:Point, original?:ArrayBuffer) {
    const current=frame.current;
    if(!current || !identity || !ready || readOnly)return;
    if (!receipt) {
      const file=await projectBoardCall<{revision:{value:string};bytes:number}>("canvas_project_material_register",{...scope,path});
      receipt={path,revision:file.revision.value,bytes:file.bytes};
    }
    const material=projectMaterialReference(path,receipt.revision,receipt.bytes) ??
      await projectMaterial(path,original ?? await projectBoardCall<ArrayBuffer>("canvas_project_material_revision_read",
        {...scope,path,revision:receipt.revision}),receipt.revision);
    if(!mounted.current || current!==frame.current)return;
    const position=pt ?? (current.contentWindow as NativeProjectSurface|null)?.kosmoxProjectFreeSpot?.();
    await callFrame(current,identity.boardKey,pageId,"put",{material,...position});
    await callFrame(current,identity.boardKey,pageId,"flush");
    setFiles(null);setPlaced(true);
  }
  async function importFiles(items: File[], pt?:Point) {
    if(readOnly || !ready || items.length===0)return;
    await run(async()=>{
      for(const [index,item] of items.entries()){
        if(item.size>projectMaterialLimit) throw Error(t("projectCanvas.tooLarge",{name:item.name}));
        const bytes=await item.arrayBuffer();
        const stored=await projectBoardCall<MaterialReceipt>("canvas_project_material_import",{...scope,name:item.name,bytes});
        await place(stored.path,stored,pt && {x:pt.x+index*36,y:pt.y+index*36},bytes);
      }
    });
  }
  const events=useRef({importFiles,dropPaths:async (_items:string[],_pt?:Point)=>{}});
  events.current={importFiles,dropPaths:async(items,pt)=>{
    if(readOnly || !ready)return;
    await run(async()=>{for(const [index,sourcePath] of items.entries()){
      const stored=await projectBoardCall<MaterialReceipt>("canvas_project_material_import_dropped",{...scope,sourcePath});
      await place(stored.path,stored,pt && {x:pt.x+index*36,y:pt.y+index*36});
    }});
  }};
  useEffect(()=>{
    if(!ready || hidden || overview || readOnly)return;
    const iframe=frame.current, doc=iframe?.contentDocument;
    if(!iframe || !doc)return;
    const over=(e:DragEvent)=>{if(e.dataTransfer?.types.includes("Files")){e.preventDefault();e.stopImmediatePropagation();}};
    const drop=(e:DragEvent)=>{
      const items=Array.from(e.dataTransfer?.files||[]); if(!items.length)return;
      e.preventDefault();e.stopImmediatePropagation();
      const rect=iframe.getBoundingClientRect(), scale=rect.width/(iframe.clientWidth||rect.width);
      const pt=projectDropPosition(iframe,{x:rect.left+e.clientX*scale,y:rect.top+e.clientY*scale});
      void events.current.importFiles(items,pt);
    };
    doc.addEventListener("dragover",over,true); doc.addEventListener("drop",drop,true);
    let dispose: (()=>void)|undefined, active=true;
    if(isTauri)void import("@tauri-apps/api/webview").then(async({getCurrentWebview})=>{
      const stop=await getCurrentWebview().onDragDropEvent(event=>{
        const data=event.payload;
        if(!active || data.type!=="drop" || !data.paths.length)return;
        const ratio=window.devicePixelRatio||1;
        const pt=projectDropPosition(iframe,{x:data.position.x/ratio,y:data.position.y/ratio});
        if(pt)void events.current.dropPaths(data.paths,pt);
      });
      if(active)dispose=stop;else stop();
    }).catch(()=>{/* File chooser remains available. */});
    return ()=>{active=false;dispose?.();doc.removeEventListener("dragover",over,true);doc.removeEventListener("drop",drop,true);};
  },[ready,hidden,overview,readOnly,pageId,identity]);
  async function switchPage(next:string){
    if(!identity || !frame.current || next===pageId)return;
    await callFrame(frame.current,identity.boardKey,pageId,"flush");
    setReady(false);setFiles(null);setPlaced(false);
    setPages(all=>all.includes(next)?all:[...all,next]);setPageId(next);
    try{localStorage.setItem("kosmox.project.page."+identity.boardKey,next);}catch{/* Optional view preference. */}
  }
  async function discuss() {
    if(!identity || !frame.current || !onDiscuss)return;
    await callFrame(frame.current,identity.boardKey,pageId,"flush");
    const selected=await callFrame(frame.current,identity.boardKey,pageId,"capture");
    if(!Array.isArray(selected.refs) || !Array.isArray(selected.edges) || !selected.refs.length && !selected.edges.length)
      throw Error(t("workCanvas.selectFirst"));
    if(selected.refs.length>100 || selected.edges.length>100)throw Error(t("workCanvas.tooMany"));
    const pageRevision=revision.current;
    const lines:string[]=[], sources:string[]=[];
    const projectWindow=frame.current.contentWindow as NativeProjectSurface|null;
    const nativeRefs=projectWindow?.kosmoxProjectDomainRefs?.(selected.refs.map((ref:ProjectSelection)=>ref.nodeId));
    for(const [i,ref] of (selected.refs as ProjectSelection[]).entries()){
      const text=await selectionExcerpt(ref,material=>projectBoardCall<ArrayBuffer>("canvas_project_material_revision_read",{...scope,...material}));
      const title=ref.material?.path || ref.label || ref.nodeId;
      lines.push(title+(text.trim() && text.trim()!==title?"\n"+text.trim():""));
      const research=nativeRefs?.[i];
      if(ref.material) sources.push(ref.material.path+" @ "+ref.material.revision+
        (ref.selector?" · "+JSON.stringify(Object.fromEntries(Object.entries(ref.selector).filter(([key])=>key!=="text"))):""));
      else if(research) sources.push(research.workId+" / "+research.kind+" / "+research.id+" @ "+research.revision);
      else sources.push(pageId+" / "+ref.nodeId);
    }
    for(const edge of selected.edges)if(edge.label)lines.push(String(edge.label));
    const body=lines.join("\n\n")+"\n\n"+t("projectCanvas.source")+" · "+pageId+" @ "+pageRevision+
      "\n"+sources.join("\n");
    if(body.length>90000) throw Error(t("workCanvas.tooMany"));
    onDiscuss({text:t("projectCanvas.selection")+"\n"+body});
  }
  return <section className={css.board} data-testid="project-dim0-board" data-ready={ready} data-page={pageId} aria-hidden={hidden || undefined}>
    <div className={css.stage}>
    <div className={css.freePage} aria-hidden={overview || undefined}>
    {identity && <Page key={identity.boardKey+pageId+generation} projectId={projectId} pageId={pageId} identity={identity}
      readOnly={readOnly} frame={frame} revision={revision} onReady={setReady} reportError={setError} onPlaced={setPlaced}/>}
    {error && <div role="alert" className={css.message}>{error} <button onClick={()=>reload(n=>n+1)}>{t("projectCanvas.reload")}</button></div>}
    {!error && !ready && <span role="status" className={css.hint}>{t("projectCanvas.loading")}</span>}
    {!error && ready && !placed && <span className={css.hint}>{t(readOnly?"projectCanvas.emptyReadOnly":"projectCanvas.empty")}</span>}
    </div>
    {overview && <div className={css.overview}>
      <ResearchSceneCanvas scene={scene} overview target="" onOpen={openOverviewItem}/>
      <select className={css.overviewOpen} data-testid="project-overview-open" aria-label={t("projectCanvas.openRecord")} value="" onChange={e=>{
        const item=scene.items.find(row=>row.id===e.target.value);
        if(item)openOverviewItem(item);
      }}>
        <option value="" disabled>{t("projectCanvas.openRecord")}</option>
        {scene.items.filter(row=>!row.projectRoot).map(row=><option key={row.id} value={row.id}>{row.title}{row.openChange?" · "+row.text.slice(0,110):""}</option>)}
      </select>
    </div>}
    </div>
    <input ref={input} hidden multiple type="file" accept={projectUploadAccept} aria-label={t("projectCanvas.import")} onChange={event=>{
      const items=Array.from(event.target.files||[]);event.target.value="";void importFiles(items);
    }}/>
    {files && <div className={css.picker} role="dialog" aria-label={t("workCanvas.files")}>
      {files.length===0 && <p>{t("workCanvas.noFiles")}</p>}
      {files.map(file=><button key={file} disabled={busy} onClick={()=>void run(()=>place(file))}>{file}</button>)}
      <button onClick={()=>setFiles(null)}>{t("workCanvas.close")}</button>
    </div>}
    {identity && <div className={css.tools} data-testid="project-canvas-pages">
      <label><Layers3 size={15} aria-hidden/>
      <select disabled={!ready||busy} value={overview?"overview":pageId} aria-label={t("workCanvas.page")} onChange={e=>{
        if(e.target.value==="overview")setMode("overview");
        else{setMode("free");void run(()=>switchPage(e.target.value));}
      }}>
        {hasOverview && <option value="overview">{t("projectCanvas.overview")}</option>}
        {pages.map(p=><option key={p} value={p}>{t("projectCanvas.freePage",{number:p.replace(/^page-/,"")})}</option>)}
      </select>
      </label>
      {!readOnly && <>
      <div className={css.addGroup} ref={addGroup}>
        <button type="button" ref={addToggle} data-testid="project-add-material" aria-expanded={addOpen} disabled={!ready||busy}
          onClick={()=>setAddOpen(v=>!v)}><Plus size={15}/>{t("projectCanvas.add")}</button>
        {addOpen && <div className={css.addMenu}>
        <button disabled={!ready||busy} onClick={()=>{setAddOpen(false);setMode("free");input.current?.click();}}><FilePlus2 size={14}/> {t("projectCanvas.import")}</button>
        <button disabled={!ready||busy} onClick={()=>{setAddOpen(false);setMode("free");void run(async()=>setFiles(await projectBoardCall<string[]>("canvas_project_material_list",scope)));}}>
          <Files size={14}/> {t("workCanvas.files")}</button>
        <button aria-label={t("workCanvas.newPage")} title={t("workCanvas.newPage")} disabled={!ready||busy}
          onClick={()=>{
            const nextNumber=Math.max(1,...pages.map(p=>Number(p.slice(5))||0))+1;
            setAddOpen(false);setMode("free");
            void run(()=>switchPage("page-"+nextNumber));
          }}><Layers3 size={14}/>{t("projectCanvas.newFreePage")}</button>
        </div>}
      </div>
      </>}
      {!overview && onOpenResearch && selectedResearch && <button type="button" data-testid="project-open-research-source" onClick={()=>onOpenResearch(selectedResearch)}>
        <ArrowUpRight size={14}/> {t("projectCanvas.researchSource")}
      </button>}
      {onDiscuss && !readOnly && !overview && <button disabled={!ready||busy} onClick={()=>void run(discuss)}><MessageSquare size={14}/> {t("projectCanvas.ask")}</button>}
    </div>}
  </section>;
}
