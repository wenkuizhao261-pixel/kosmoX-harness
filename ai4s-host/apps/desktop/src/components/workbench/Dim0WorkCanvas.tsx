import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { workFileDigest } from "@/lib/workFileBytes";
import { useRuntimeStore } from "@/lib/runtime";
import {
  canvasCollection, clearCanvasCollection, collectedCount, freezeSelection,
  updateCanvasCollection, useCanvasCollection, type CanvasBlock, type Captured,
} from "@/lib/canvasContext";
import {BoardMaterialReaders,type TraceRow} from "./BoardMaterialReaders";
import {validHistoryRef} from "@/lib/nativeHistoryRef";
import {documentPart,type Part} from "@/lib/canvasRepresentation";
import {useCanvasPublications} from "./useCanvasPublications";
import {WorkBoardIndex} from "./WorkBoardIndex";
import {DomainPlacementPicker} from "./DomainPlacementPicker";
import type {WorkView} from "./workViewState";
import {sessionWorks,type ResearchWork} from "@/lib/kosmoxResearch";
import {Files, Layers3, Plus, Scan, Send} from "lucide-react";
import css from "./Dim0WorkCanvas.module.css";

interface Props {
  projectId:string;
  workId:string;
  paneKey:string;
  onBlock?:(reference:CanvasBlock)=>void;
  file?:{path:string; revision?:string; id:string};
  work?:ResearchWork;
  sessionId?:string;
  sessionTitle?:string;
  openView:(view:WorkView)=>void;
}
const channel="kosmox.dim0/v1";
const imageTypes:Record<string,string>={svg:"image/svg+xml",png:"image/png",jpg:"image/jpeg",jpeg:"image/jpeg",gif:"image/gif",webp:"image/webp"};
async function imageURL(bytes:ArrayBuffer,type:string):Promise<string>{
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(reader.error);
    reader.readAsDataURL(new Blob([bytes],{type}));
  });
}

export function Dim0WorkCanvas({projectId,workId,paneKey,onBlock,file,work,sessionId,sessionTitle,openView}:Props) {
  const {t}=useTranslation("session");
  const navigate=useNavigate();
  const frame=useRef<HTMLIFrameElement>(null);
  const [placingDomain,setPlacingDomain]=useState(false);
  const [boardGeneration,reloadBoard]=useState(0);
  const [pageId,setPageId]=useState("page-1");
  const [pageResolved,setPageResolved]=useState(false);
  const viewKey="kosmox.canvas.activePage.v1."+projectId+"."+workId;
  const [pages,setPages]=useState(["page-1"]);
  const [ready,setReady]=useState(false);
  const [files,setFiles]=useState<string[]|null>(null);
  const [piece,setPiece]=useState<{path:string;revision:string;bytes:ArrayBuffer}|null>(null);
  const [position,setPosition]=useState(1);
  const blocks=useRuntimeStore(state=>state.threads[paneKey]?.blocks);
  const recentOutputs=new Set(blocks?.flatMap(block=>block.kind==="artifact"?[block.path.split("\\").join("/")]:[]) ?? []);
  const fromAgent=files?.filter(path=>recentOutputs.has(path)) ?? [];
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const sent=useRef("");
  const requests=useRef(new Map<string,string>());
  const revision=useRef(0);
  const collectionSlot=JSON.stringify([projectId,workId,paneKey,sessionId??null]);
  const held=collectedCount(useCanvasCollection(collectionSlot));
  const [region,setRegion]=useState(false);
  const runtime=useRuntimeStore(state=>sessionId?state.acpSessions[sessionId]?.agentId??"opencode":"");
  const connected=useRuntimeStore(state=>state.status==="ready");
  const projectPath=useRuntimeStore(state=>state.projects.find(p=>p.id===projectId)?.path);
  const captures=useRef(new Map<string,{
    action:"hold"|"finish";
    pageRevision?:number;
    selection?:Captured;
    previous:ReturnType<typeof canvasCollection>;
  }>());
  const deliver=useRef(onBlock);
  deliver.current=onBlock;
  const post=useCallback((message:Record<string,unknown>)=>{
    frame.current?.contentWindow?.postMessage({...message,workId,pageId},window.location.origin);
  },[workId,pageId]);
  const scope={projectId,workId};
  useCanvasPublications({projectId,workId,pageId,ready,frame,post,setPages,setError});

  useEffect(()=>{
    let live=true;
    void invoke<string[]>("canvas_page_list",{projectId,workId}).then(ids=>{
      if(!live)return;
      const pages=Array.from(new Set(["page-1",...ids])).sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}));
      let lastPage:string|null=null;
      try{lastPage=localStorage.getItem(viewKey);}catch{/* Use the first page when local preferences are unavailable. */}
      setPages(pages);
      setPageId(lastPage && pages.includes(lastPage) ? lastPage : "page-1");
      setPageResolved(true);
    }).catch(e=>{if(live){setError(String(e));setPageResolved(true);}});
    return ()=>{live=false;};
  },[projectId,workId,viewKey]);
  useEffect(()=>{
    if(pageResolved) {
      try{localStorage.setItem(viewKey,pageId);}catch{/* Optional personal view preference. */}
    }
  },[viewKey,pageResolved,pageId]);
  useEffect(()=>{
    let live=true;
    setBusy(false);
    const handle=async(event:MessageEvent)=>{
      if(event.origin!==window.location.origin || event.source!==frame.current?.contentWindow) return;
      const m=event.data;
      if(!m || m.workId!==workId || m.pageId!==pageId) return;
      if(m.type==="kosmox.dim0.load"){
        try{
          const stored=await invoke<{revision:number;document:unknown}>("canvas_page_load",{projectId,workId,pageId});
          if(live){revision.current=stored.revision;post({type:"kosmox.dim0.loaded",requestId:m.requestId,revision:stored.revision,document:stored.document});}
        }catch(e){if(live){setError(String(e));post({type:"kosmox.dim0.loaded",requestId:m.requestId,error:String(e)});}}
      }else if(m.type==="kosmox.dim0.save" && typeof m.requestId==="string"){
        try{
          const saved=await invoke<number>("canvas_page_save",{projectId,workId,pageId,expectedRevision:m.expectedRevision,requestId:m.requestId,document:m.document});
          if(live){revision.current=saved;post({type:"kosmox.dim0.saved",requestId:m.requestId,revision:saved});}
        }catch(e){if(live){setError(String(e));post({type:"kosmox.dim0.saved",requestId:m.requestId,error:String(e)});}}
      }else if(m.type==="kosmox.dim0.flushed" && requests.current.has(m.requestId)){
        const next=requests.current.get(m.requestId)!;requests.current.delete(m.requestId);
        if(m.error){setError(String(m.error));setBusy(false);captures.current.delete(m.requestId);return;}
        const capture=captures.current.get(m.requestId);
        if(next==="prepare-capture" && capture) {
          capture.pageRevision=revision.current;
          requests.current.set(m.requestId,"capture");
          post({channel,type:"capture",id:m.requestId});
          return;
        }
        if(next==="freeze"){
          captures.current.delete(m.requestId);
          try {
            // Flush on both sides of capture so even unselected edge endpoints
            // resolve from the revision that was visible during selection.
            if(!capture?.selection || !capture.pageRevision || revision.current!==capture.pageRevision)
              throw Error(t("workCanvas.changed"));
            const items=await freezeSelection({projectId,workId,pageId,pageRevision:capture.pageRevision},
              capture.selection,m.requestId,capture.previous,{tooMany:t("workCanvas.tooMany"),changed:t("workCanvas.changed")});
            if(!live)return;
            if(capture.action==="hold") {
              if(!updateCanvasCollection(collectionSlot,capture.previous,items))throw Error(t("workCanvas.changed"));
            } else {
              if(canvasCollection(collectionSlot)!==capture.previous)throw Error(t("workCanvas.changed"));
              for(const item of items)deliver.current?.(item.block);
            }
          }catch(e){if(live)setError(String(e));}
          finally{if(live)setBusy(false);}
          return;
        }
        setRegion(false);revision.current=0;
        setReady(false);setBusy(false);setFiles(null);setPages(v=>v.includes(next)?v:[...v,next]);setPageId(next);
      }else if(m.channel===channel){
        if(m.type==="ready") setReady(true);
        if(!requests.current.has(m.id))return;
        if(m.type==="error"){requests.current.delete(m.id);captures.current.delete(m.id);setError(String(m.error));setBusy(false);}
        if(m.type==="placed"){requests.current.delete(m.id);setFiles(null);setPiece(null);setBusy(false);}
        if(m.type==="selection"){
          if(requests.current.get(m.id)!=="capture")return;
          const capture=captures.current.get(m.id);
          requests.current.delete(m.id);
          if(!capture || !Array.isArray(m.refs) || !Array.isArray(m.edges) || (!m.refs.length && !m.edges.length)){
            captures.current.delete(m.id);
            setError(t("workCanvas.selectFirst"));setBusy(false);return;
          }
          capture.selection={refs:m.refs,edges:m.edges};
          requests.current.set(m.id,"freeze");
          post({type:"kosmox.dim0.flush",requestId:m.id});
        }
      }
    };
    const receive=(event:MessageEvent)=>{void handle(event).catch(e=>{if(live)setError(String(e));});};
    window.addEventListener("message",receive);
    return ()=>{live=false;window.removeEventListener("message",receive);requests.current.clear();captures.current.clear();};
  },[projectId,workId,pageId,collectionSlot,post,t]);

  const place=useCallback(async(path:string,expected?:string)=>{
    setBusy(true);setError("");
    try{
      const bytes=await invoke<ArrayBuffer>("canvas_material_read",{projectId,workId,path});
      const revision=await workFileDigest(bytes);
      if(expected && expected.toLowerCase()!==revision)throw Error(t("workCanvas.changed"));
      const ext=path.split(".").pop()?.toLowerCase()||"";
      if(["pdf","pptx","ipynb"].includes(ext)){
        setPosition(1);setPiece({path,revision,bytes});setBusy(false);return;
      }
      const mime=imageTypes[ext] || (ext==="csv"?"text/csv":ext==="tsv"?"text/tab-separated-values":ext==="xlsx"?"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":"text/plain");
      // Sheet nodes retain the reference. The reader requests the exact pinned bytes when visible.
      const payload=imageTypes[ext]?{url:await imageURL(bytes,mime)}:["csv","tsv","xlsx"].includes(ext)?{content:" "}:{content:new TextDecoder("utf-8",{fatal:true}).decode(bytes)};
      const id=crypto.randomUUID();requests.current.set(id,"put");
      post({channel,type:"put",id,material:{path,revision,mime,...payload}});
    }catch(e){setError(String(e));setBusy(false);}
  },[projectId,workId,post,t]);
  async function placePart(run=false){
    if(!piece)return;
    setBusy(true);setError("");
    try {
      const part:Part=await documentPart({projectId,workId,...piece,position},run);
      const {objectId,...display}=part;
      const id=crypto.randomUUID();requests.current.set(id,"put");
      post({channel,type:"put",id,objectId,material:{path:piece.path,revision:piece.revision,...display}});
    }catch(e){setError(String(e));setBusy(false);}
  }
  useEffect(()=>{
    if(!ready || !file || sent.current===file.id)return;
    sent.current=file.id;void place(file.path,file.revision);
  },[ready,file,place]);
  function capture(mode:"hold"|"finish"){
    if(!onBlock || busy || captures.current.size)return;
    setError("");
    const previous=canvasCollection(collectionSlot);
    if(mode==="finish" && previous.length) {
      for(const item of previous)onBlock(item.block);
      clearCanvasCollection(collectionSlot);
      return;
    }
    setBusy(true);
    const id=crypto.randomUUID();
    captures.current.set(id,{action:mode,previous});
    requests.current.set(id,"prepare-capture");
    post({type:"kosmox.dim0.flush",requestId:id});
  }
  function switchPage(next:string){
    if(next===pageId)return;
    setBusy(true);const requestId=crypto.randomUUID();requests.current.set(requestId,next);post({type:"kosmox.dim0.flush",requestId});
  }
  return <section className={css.container} data-testid="dim0-work-canvas">
    <div className={css.actions}>
      <Layers3 size={14} aria-hidden="true" className={css.pageIcon}/>
      <select aria-label={t("workCanvas.page")} value={pageId} disabled={!ready || busy} onChange={e=>switchPage(e.target.value)}>
        {pages.map((p,i)=><option key={p} value={p}>{t("workCanvas.pageNumber",{number:i+1})}</option>)}
      </select>
      <button type="button" aria-label={t("workCanvas.newPage")} title={t("workCanvas.newPage")} disabled={!ready || busy} onClick={()=>switchPage("page-"+(1+Math.max(...pages.map(p=>Number(p.slice(5))||1))))}><Plus size={14}/></button>
      <button type="button" disabled={!ready || busy} onClick={()=>{
        if(files){setFiles(null);return;}setError("");
        void invoke<string[]>("canvas_material_list",scope).then(setFiles).catch(e=>setError(String(e)));
      }} aria-label={t("workCanvas.files")} title={t("workCanvas.files")}><Files size={14}/><span>{t("workCanvas.files")}</span></button>
      <button type="button" disabled={!ready} aria-pressed={region} onClick={()=>{
        setRegion(!region);post({channel,type:"region-mode",id:crypto.randomUUID(),enabled:!region});
      }}>{t("workCanvas.imageRegion",{defaultValue:"Image region"})}</button>
      <button type="button" aria-label={t("workCanvas.holdSelection")} title={t("workCanvas.holdSelection")} disabled={!ready || !onBlock || busy} onClick={()=>capture("hold")}><Scan size={14}/><span>{t("workCanvas.holdSelection")}</span>{held?" · "+held:""}</button>
      {held>0&&<button type="button" disabled={busy} onClick={()=>clearCanvasCollection(collectionSlot)}>{t("workCanvas.clearSelection")}</button>}
      <button type="button" aria-label={t("workCanvas.sendSelection")} title={t("workCanvas.sendSelection")} disabled={(!ready && !held) || !onBlock || busy} onClick={()=>capture("finish")}><Send size={14}/><span>{t("workCanvas.sendSelection")}</span></button>
    </div>
    {error&&<div role="alert" className={css.error}>{error}</div>}
    {piece&&<div className={css.list} role="dialog" aria-label={t("workCanvas.excerpt")}>
      <strong>{piece.path}</strong>
      <label>{piece.path.toLowerCase().endsWith(".ipynb")?t("workCanvas.cellNumber"):t("workCanvas.pageIndex")} <input data-testid="canvas-part-number" type="number" min={1} max={100000} value={position} onChange={e=>setPosition(Number(e.target.value))}/></label>
      <button type="button" disabled={busy} onClick={()=>void placePart()}>{t("workCanvas.placeExcerpt")}</button>
      {piece.path.toLowerCase().endsWith(".ipynb")&&<button type="button" disabled={busy} onClick={()=>void placePart(true)}>{t("workCanvas.executeCell")}</button>}
      <button type="button" disabled={busy} onClick={()=>setPiece(null)}>{t("workCanvas.close")}</button>
    </div>}
    {files&&!piece&&<div className={css.list} role="dialog" aria-label={t("workCanvas.files")}>
      {fromAgent.length>0&&<><small>{t("workCanvas.sessionOutputs")}</small>{fromAgent.map(path=><button key={path} type="button" disabled={busy} onClick={()=>void place(path)}>{path}</button>)}</>}
      {files.length?files.filter(path=>!recentOutputs.has(path)).map(path=><button key={path} type="button" disabled={busy} onClick={()=>void place(path)}>{path}</button>):<span>{t("workCanvas.noFiles")}</span>}
      <button type="button" onClick={()=>setFiles(null)}>{t("workCanvas.close")}</button>
    </div>}
    {placingDomain && work && <DomainPlacementPicker key={work.id+pageId} projectId={projectId} work={work} pageId={pageId} frame={frame}
      close={()=>setPlacingDomain(false)} placed={()=>{setPlacingDomain(false);setReady(false);reloadBoard(n=>n+1);}}/>}
    {pageResolved&&<iframe ref={frame} key={workId+pageId+":"+boardGeneration} title={t("workCanvas.title")} src={"/dim0/index.html?"+new URLSearchParams({workId,pageId})}
      onLoad={()=>post({channel,type:"ping",id:crypto.randomUUID()})}/>}
    {work && pageResolved && <WorkBoardIndex frame={frame} ready={ready} projectId={projectId} pageId={pageId}
      work={work} sessionId={sessionId} sessionTitle={sessionTitle} open={openView} onPlace={()=>setPlacingDomain(true)}
      onTrace={async()=>{
        if(!sessionId || !validHistoryRef(runtime,sessionId) || !connected){setError(t("contentRefs.recordUnavailable"));return;}
        setBusy(true);setError("");
        try{
          if(!(await sessionWorks(projectId,runtime,sessionId)).includes(workId))throw Error(t("contentRefs.recordUnavailable"));
          await useRuntimeStore.getState().loadHistory(sessionId);
          const current=useRuntimeStore.getState().threads[sessionId];
          if(!current?.loaded || current.historyError)throw Error(t("contentRefs.recordUnavailable"));
          let turn=0;
          const rows:TraceRow[]=[];
          for(const b of current.blocks){
            if(b.kind==="user" && !b.failed){turn++;rows.push({kind:"user",turn,text:b.text,messageId:b.messageID});}
            else if(b.kind==="agent")rows.push({kind:"assistant",turn,text:b.markdown,messageId:b.messageID});
            else if(b.kind==="tool-call")rows.push({kind:"tool",turn,text:[b.title,b.output??b.outputSummary].filter(Boolean).join("\n")});
          }
          if(!rows.length)throw Error(t("contentRefs.recordUnavailable"));
          const id=crypto.randomUUID();requests.current.set(id,"put");
          const snapshot=rows.slice(-2000).map(row=>({...row,text:row.text.slice(0,4000),truncated:row.text.length>4000}));
          post({channel,type:"trace",id,trace:{sessionId,runtime,title:sessionTitle||sessionId,totalRows:rows.length,rows:snapshot}});
        } catch(e){setError(String(e));setBusy(false);}
      }}
      openResources={()=>navigate("/skills",{state:{researchProjectId:projectId,researchWorkId:workId}})}/>}
    <BoardMaterialReaders frame={frame} ready={ready} projectId={projectId} workId={workId} post={post} hold={()=>{if(!busy && onBlock)capture("hold");}}
      open={binding=>{
        if(binding.sessionId)openView({kind:"trace",sessionId:binding.sessionId});
        else if(projectPath && binding.path)openView({kind:"file",directory:projectPath,projectScoped:true,path:binding.path,name:binding.path.split("/").pop()!,revision:binding.revision});
      }}/>
  </section>;
}
