import {useEffect,useState,type RefObject} from "react";
import {useTranslation} from "react-i18next";
import {invoke} from "@tauri-apps/api/core";
import type {ResearchWork} from "@/lib/kosmoxResearch";
import {readWorkState,type WorkState} from "@/lib/workState";
import {listSteps} from "@/lib/researchSteps";
import {domainObjects,appendDomainPlacements,type DomainObject,type PageArchive} from "@/lib/domainCanvas";
import css from "./Dim0WorkCanvas.module.css";

function settle(frame:HTMLIFrameElement,workId:string,pageId:string) {
  const requestId=crypto.randomUUID();
  return new Promise<void>((resolve,reject)=>{
    const origin=window.location.origin, boardWindow=frame.contentWindow;
    const receive=(e:MessageEvent)=>{
      if(e.source!==boardWindow || e.origin!==origin || e.data?.workId!==workId || e.data?.pageId!==pageId ||
        e.data?.type!=="kosmox.dim0.flushed" || e.data.requestId!==requestId)return;
      cleanup();if(e.data.error)reject(Error(String(e.data.error)));else resolve();
    };
    const cleanup=()=>{clearTimeout(timer);window.removeEventListener("message",receive);};
    const timer=window.setTimeout(()=>{cleanup();reject(Error("Board did not save the pending edits"));},20000);
    window.addEventListener("message",receive);
    boardWindow?.postMessage({type:"kosmox.dim0.flush",workId,pageId,requestId},origin);
  });
}

export function DomainPlacementPicker({frame,projectId,work,pageId,close,placed}:
  {frame:RefObject<HTMLIFrameElement>;projectId:string;work:ResearchWork;pageId:string;close:()=>void;placed:()=>void}) {
  const {t}=useTranslation("session");
  const [catalog,setCatalog]=useState<{state:WorkState;objects:DomainObject[];partial:boolean}>();
  const [checked,select]=useState<number[]>([]);
  const [busy,setBusy]=useState(false), [error,setError]=useState(false);
  const scope={projectId,workId:work.id};
  useEffect(()=>{
    let current=true;
    Promise.all([readWorkState(scope),listSteps(scope).catch(()=>null)]).then(([state,steps])=>{
      if(current)setCatalog({state,objects:domainObjects(state,work,steps?.steps||[]),partial:!steps || !!steps.next_cursor || !!work.changesTruncated});
    }).catch(()=>{if(current)setError(true);});
    return()=>{current=false;};
  },[projectId,work.id]);
  const label=(key:string)=>t("domainCanvas.labels."+key,{defaultValue:t("workState.kind."+key,{defaultValue:t("workState.status."+key,{defaultValue:key})})});
  async function place(){
    const iframe=frame.current;
    if(!iframe || !catalog || busy || !checked.length)return;
    setError(false);setBusy(true);
    try{
      await settle(iframe,work.id,pageId);
      const before=await invoke<{revision:number;document:PageArchive}>("canvas_page_load",{...scope,pageId});
      if(!iframe.isConnected || frame.current!==iframe)throw Error("Board changed");
      const world=iframe.contentDocument?.querySelector<HTMLElement>("[data-canvas-host] > canvas + div");
      const box=world?.getBoundingClientRect(), scale=box && world?.offsetWidth ? box.width/world.offsetWidth : 1;
      const position={x:(72-(box?.left||0))/(scale||1),y:(64-(box?.top||0))/(scale||1)};
      const document=appendDomainPlacements(before.document,{...scope,projectId:catalog.state.project_id,copyId:catalog.state.copy_id,pageId},
        checked.map(index=>catalog.objects[index]),label,position);
      await invoke("canvas_page_save",{...scope,pageId,document,expectedRevision:before.revision,requestId:crypto.randomUUID()});
      if(iframe.isConnected && frame.current===iframe)placed();
    }catch{setError(true);setBusy(false);}
  }
  return <div className={css.list} role="dialog" aria-label={t("domainCanvas.place")}>
    <strong>{t("domainCanvas.place")}</strong>
    {catalog?.objects.map((obj,index)=><label key={JSON.stringify([obj.kind,obj.id,obj.revision])}>
      <input type="checkbox" disabled={busy || (!checked.includes(index)&&checked.length>=48)} checked={checked.includes(index)}
        onChange={()=>select(prev=>prev.includes(index)?prev.filter(i=>i!==index):[...prev,index])}/>
      {label(obj.kind)} · {obj.title}</label>)}
    {catalog && !catalog.objects.length && <span>{t("workState.empty")}</span>}
    {catalog?.partial && <span>{t("evolution.partial")}</span>}
    {!catalog && !error && <span>{t("contentRefs.reading")}</span>}
    {error && <p role="alert">{t("domainCanvas.unavailable")}</p>}
    <button type="button" disabled={busy || !checked.length} onClick={()=>void place()}>{t("domainCanvas.add",{n:checked.length})}</button>
    <button type="button" disabled={busy} onClick={close}>{t("workCanvas.close")}</button>
  </div>;
}
