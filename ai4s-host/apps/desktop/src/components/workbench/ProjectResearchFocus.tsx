import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, FileText, X } from "lucide-react";
import { ResearchSceneCanvas } from "./ResearchSceneCanvas";

import { loadProjectResearch, type ResearchChange, type ResearchWork } from "@/lib/kosmoxResearch";
import { readWorkState, readWorkEvidence, type WorkState } from "@/lib/workState";
import { readChangeSource } from "@/lib/changeSource";
import { pinnedNode, pointerReadings, projectResearchScene, resolveResearchPin, type PinContent, type ResearchSceneItem } from "@/lib/projectResearchScene";
import { EvidencePreview, type EvidenceBody } from "./ResearchThread";
import { locateProjectMaterial, locateProjectResearch, placeProjectResearch, type ProjectResearchRef } from "./ProjectDim0Board";
import { useRuntimeStore } from "@/lib/runtime";
import { sessionNodeId, withWorkEvolution, withWorkSteps, type CanvasSessionActions } from "@/lib/projectResearchScene";
import { useWorkCanvasSteps } from "./useWorkCanvasSteps";
import css from "./ProjectResearchFocus.module.css";

interface Props extends CanvasSessionActions {
  projectId: string;
  work: ResearchWork;
  onExit: () => void;
  onStart?: () => void;
  onReturnToPage?: () => void;
  changeId?: string;
  sourceRef?: ProjectResearchRef;
}

type EvidenceSource = NonNullable<ResearchSceneItem["source"] | ResearchSceneItem["stateSource"]>;
function FixedEvidence({projectId,workId,source,onLocate}:{projectId:string;workId:string;source:EvidenceSource;onLocate:()=>void}) {
  const {t}=useTranslation("session");
  const [body,setBody]=useState<EvidenceBody | null>();
  const [unplaced,setUnplaced]=useState(false);
  useEffect(()=>{
    let live=true;
    const request = "change" in source ? readChangeSource<EvidenceBody>({projectId,workId,changeId:source.change.change_id},source.index)
      : readWorkEvidence({projectId,workId},source.revision,source.item,source.index);
    request
      .then(value=>{if(live)setBody(value);}).catch(()=>{if(live)setBody(null);});
    return ()=>{live=false;};
  },[projectId,workId,source]);
  if(body===undefined) return <p role="status">{t("contentRefs.reading")}</p>;
  if(body===null) return <p role="alert">{t("evolution.unavailable")}</p>;
  const ref=source.ref;
  if(ref.kind==="step"){
    const agreement=body.agreement as {objective?:string;completion_standard?:string;reference_basis?:string;check_method?:string}|undefined;
    const checks=Array.isArray(body.checks)?body.checks.filter(c=>c.agreement_revision===ref.revision &&
      (!ref.check_id || c.check_id===ref.check_id)):[];
    return <>
      <small>{t("researchSteps.version",{n:ref.revision})}</small>
      {agreement?.objective && <p>{agreement.objective}</p>}
      {agreement?.completion_standard && <p>{t("researchSteps.completion_standard")} · {agreement.completion_standard}</p>}
      {checks.map(c=><div key={c.check_id}><strong>{t("researchSteps."+c.verdict,{defaultValue:c.verdict})}</strong><p>{c.observed}</p>{c.limitations && <p>{c.limitations}</p>}</div>)}
      {checks.length===0 && <p>{t("researchFocus.noCheckInView")}</p>}
    </>;
  }
  const readings=pointerReadings(body.text,ref.locator);
  return <>
    {ref.kind==="material" && <small title={ref.revision}>{t("researchFocus.pinnedRevision",{revision:ref.revision.slice(0,12)})}</small>}
    {readings.length ? <>
      <dl>{readings.map(r=><div key={r.pointer}><dt>{r.pointer}</dt><dd>{r.value}</dd></div>)}</dl>
      <details><summary>{t("evolution.full")}</summary><pre>{body.text}</pre></details>
    </> : <EvidencePreview body={body} reference={ref}/>}
    {ref.kind==="material" && locateProjectMaterial(projectId,ref.name,ref.revision,false) && <button type="button" onClick={()=>{
      if(locateProjectMaterial(projectId,ref.name,ref.revision))onLocate();
      else setUnplaced(true);
    }}>{t("researchFocus.locate")}</button>}
    {unplaced && <p role="status">{t("researchFocus.unplaced")}</p>}
  </>;
}

export function ProjectResearchFocus(props:Props) {
  const {projectId,work,sourceRef,changeId}=props;
  const key=JSON.stringify([projectId,work.id,changeId,sourceRef?.workId,sourceRef?.kind,sourceRef?.id,sourceRef?.revision]);
  return <ResearchFocus key={key} {...props}/>;
}

function ResearchFocus({projectId,work,onExit,onStart,onReturnToPage=onExit,changeId,sourceRef,sessions,activeSession,onOpenSession}:Props) {
  const {t}=useTranslation("session");
  const [detail,setDetail]=useState(work);
  const [loadError,setLoadError]=useState(false);
  const [generation,refresh]=useState(0);
  const [state,setState]=useState<WorkState>();
  const [pin,setPin]=useState<PinContent | null>();
  const openedPin=useRef(false);
  const [choice,choose]=useState(changeId);
  const [older,setOlder]=useState<ResearchChange>();
  const [open,setOpen]=useState<string>();
  const [target,setTarget]=useState("question");
  const [placing,setPlacing]=useState(false);
  const [placeError,setPlaceError]=useState(false);
  const readOnly=useRuntimeStore(s=>s.webReadOnly);
  const steps=useWorkCanvasSteps(projectId,work.id,Boolean(sourceRef),work.updatedAt);
  const panel=useRef<HTMLDialogElement>(null);
  const opener=useRef<HTMLElement | null>(null);
  const back=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    let live=true;
    async function read() {
      const data=await loadProjectResearch(projectId,work.id);
      if(!live)return;
      const found=data.projectId===projectId && data.availability==="available" && data.works.find(w=>w.id===work.id);
      if(found)setDetail(found);
      setLoadError(!found);
      if(sourceRef) {
        const content=await resolveResearchPin(found || {...work,runs:[]},sourceRef,{
          change:id=>readChangeSource<ResearchChange>({projectId,workId:work.id,changeId:id}),
          state:revision=>readWorkState({projectId,workId:work.id},revision),
        });
        if(live)setPin(content);
      }
    }
    void read().catch(()=>{if(live){setLoadError(true);if(sourceRef)setPin(null);}});
    if(!sourceRef)readWorkState({projectId,workId:work.id}).then(data=>{if(live && data.work_id===work.id)setState(data);}).catch(()=>{});
    return ()=>{live=false;};
  },[projectId,work,generation,sourceRef]);
  const changes=useMemo(()=>{
    const rows=new Map((detail.changes||[]).map(c=>[c.change_id,c]));
    if (detail.headline && !rows.has(detail.headline.change_id))rows.set(detail.headline.change_id,detail.headline);
    return [...rows.values()].sort((a,b)=>b.source_at.localeCompare(a.source_at)||b.recorded_at.localeCompare(a.recorded_at));
  },[detail]);
  const selected=sourceRef ? pin?.change : choice ? changes.find(c=>c.change_id===choice) : changes[0];
  const priorId=selected?.previous_change_id;
  const prior=changes.find(c=>c.change_id===priorId) || (older?.change_id===priorId?older:undefined);
  useEffect(()=>{
    if(!priorId || changes.some(c=>c.change_id===priorId))return;
    let live=true;
    readChangeSource<ResearchChange>({projectId,workId:work.id,changeId:priorId})
      .then(value=>{if(live && value.change_id===priorId)setOlder(value);}).catch(()=>{});
    return ()=>{live=false;};
  },[priorId,changes,work.id,projectId]);
  const baseScene=useMemo(()=>projectResearchScene(detail,sourceRef?pin?.state:state,selected,prior,key=>t("researchFocus."+key,{defaultValue:
    !selected && ["proposed","adopted"].includes(key) ? t("workState.status."+key,{defaultValue:key}) :
    t("evolution."+key,{defaultValue:t("domainCanvas.labels."+key,{defaultValue:t("workState.status."+key,{defaultValue:key})})})}),pin?.run),[detail,state,selected,prior,t,sourceRef,pin]);
  const scene=useMemo(()=>{
    if(sourceRef)return baseScene;
    const evolution=withWorkEvolution(baseScene,changes,key=>t("evolution."+key,{defaultValue:key}));
    const result=withWorkSteps(evolution,steps.rows,steps.selected,steps.detail,key=>key==="step"?t("researchFocus.step"):t("researchSteps."+key,{defaultValue:key}));
    const linked=(sessions??[]).filter(s=>s.workIds.includes(work.id));
    const origins=new Map(linked.map(s=>[sessionNodeId(s),s]));
    // The source of a judgment may also be a linked Work session. Display it once.
    const currentOrigin=selected?.session_ref && origins.get(sessionNodeId({runtime:selected.session_ref.runtime,nativeId:selected.session_ref.native_id}));
    if(currentOrigin){
      const original=result.items.findIndex(i=>i.id==="source."+selected!.change_id);
      if(original!==-1){
        const ref=result.items[original];
        result.items[original]={...ref,title:currentOrigin.title,text:currentOrigin.runtime,session:currentOrigin,kindLabel:t("researchFocus.recordedIn"),
          related:!!activeSession && sessionNodeId(activeSession)===sessionNodeId(currentOrigin)};
        origins.delete(sessionNodeId(currentOrigin));
      }
    }
    for (const [id,session] of origins)result.items.push({id,title:session.title,text:session.runtime,type:"rect",column:1,session,
      kindLabel:t("projectCanvas.session"),related:!!activeSession && sessionNodeId(activeSession)===id});
    return result;
  },[baseScene,sourceRef,changes,steps.rows,steps.selected,steps.detail,t,sessions,work.id,selected,activeSession]);
  const pinned=sourceRef && pin ? pinnedNode(scene,sourceRef) : undefined;
  const available=!sourceRef || !!pinned;
  useEffect(()=>{
    if (!pinned || openedPin.current) return;
    openedPin.current=true;
    opener.current=back.current;
    setTarget(pinned.id);
    setOpen(pinned.id);
  },[pinned]);
  const row=scene.items.find(i=>i.id===open);
  const binding=row?.placement && {workId:work.id,...row.placement,title:row.title,text:row.text};
  const isPlaced=!!binding && locateProjectResearch(projectId,binding,false);
  async function placeOrLocate() {
    if(!binding || placing) return;
    if(locateProjectResearch(projectId,binding)) {onReturnToPage();return;}
    if(readOnly)return;
    setPlacing(true);
    try {
      if(await placeProjectResearch(projectId,binding)) onReturnToPage();
      else setPlaceError(true);
    } catch {setPlaceError(true);}
    finally {setPlacing(false);}
  }
  const present=(item:ResearchSceneItem)=>{
    if(item.session && onOpenSession){onOpenSession(item.session);return;}
    if(item.openStep){
      const step=steps.rows.find(s=>s.step_id===item.openStep!.id);
      if(step){steps.toggle(step);setTarget(item.id);setOpen(undefined);}
      return;
    }
    if(!sourceRef && item.change && item.change.change_id!==selected?.change_id)choose(item.change.change_id);
    if(!panel.current?.open && document.activeElement instanceof HTMLElement)opener.current=document.activeElement;
    setPlaceError(false);setTarget(item.id);setOpen(item.id);
  };
  useEffect(()=>{
    if(row && !panel.current?.open)panel.current?.showModal();
  },[row]);
  const close=()=>{setOpen(undefined);opener.current?.focus({preventScroll:true});};
  return <section className={css.surface} aria-label={work.title} data-testid="project-research-focus" data-work={work.id}>
    <header className={css.bar}>
      <button type="button" ref={back} onClick={onExit}><ArrowLeft size={15}/>{t("researchFocus.return")}</button>
      <strong>{work.title}</strong>
      {!sourceRef && changes.length>1 && <select aria-label={t("viewWorkspace.graph")} value={selected?.change_id||""} onChange={e=>{
        choose(e.target.value);setOpen(undefined);setTarget("question");}}>
        {changes.map(c=><option key={c.change_id} value={c.change_id}>{t(`evolution.${c.standing}`)} · {c.question}</option>)}
      </select>}
    </header>
    {loadError && available && <p className={css.notice} role="status">{t("researchFocus.incomplete")} <button onClick={()=>refresh(n=>n+1)}>{t("researchSteps.refresh")}</button></p>}
    {sourceRef && !available && <p className={css.notice} role="status">{t(pin===undefined?"contentRefs.reading":"evolution.unavailable")}</p>}
    {!sourceRef && choice && !selected && <p className={css.notice} role="status">{t("evolution.unavailable")}</p>}
    {available && <ResearchSceneCanvas scene={scene} target={target} onOpen={present}/>}
    {available && <div className={css.actions}>
      {!readOnly && onStart && !sourceRef && steps.ready && !steps.rows.length && baseScene.items.length===1 &&
        <button type="button" data-testid="work-start-agent" onClick={onStart}>{t("researchFocus.startAgent")}</button>}
      {!sourceRef && steps.rows.length>0 && <select data-testid="work-step-expander" aria-label={t("researchFocus.steps")} value={steps.selected?.step_id||""}
        onChange={e=>{
          const step=steps.rows.find(s=>s.step_id===e.target.value) || steps.selected;
          if(step){steps.toggle(step);setTarget("task."+step.step_id);}
        }}>
        <option value="">{t("researchFocus.steps")}</option>
        {steps.rows.map(step=><option key={step.step_id} value={step.step_id}>{step.title}</option>)}
      </select>}
      {!sourceRef && steps.hasMore && <button type="button" disabled={steps.busy} onClick={steps.loadMore}>{t("researchFocus.moreSteps")}</button>}
      {steps.error && <button type="button" onClick={steps.retry}>{t("researchSteps.refresh")}</button>}
      <select aria-label={t("researchFocus.read")} value="" onChange={e=>{
        const item=scene.items.find(i=>i.id===e.target.value); if(item)present(item);
      }}>
        <option value="" disabled>{t("researchFocus.read")}</option>
        {scene.items.map(item=><option key={item.id} value={item.id}>{item.title} · {item.text.slice(0,80)}</option>)}
      </select>
      {scene.items.some(i=>i.source || i.stateSource) ? <button type="button" onClick={()=>{
        const item=scene.items.find(i=>(i.source || i.stateSource)?.ref.kind==="material") || scene.items.find(i=>i.source || i.stateSource);
        if(item)present(item);
      }}><FileText size={14}/>{t("evolution.viewSources")}</button>:null}
    </div>}
    {row && <dialog ref={panel} className={css.dialog} onClose={close} aria-label={row.title}>
      <header><h2>{row.title}</h2><button type="button" onClick={()=>panel.current?.close()} aria-label={t("workCanvas.close")}><X size={15}/></button></header>
      {(row.source || row.stateSource) ? <><h3>{row.text}</h3><FixedEvidence key={row.id} projectId={projectId} workId={work.id} source={(row.source || row.stateSource)!} onLocate={onReturnToPage}/></>
        : <p>{row.text}</p>}
      {row.trace && <dl><div><dt>{t("researchFocus.artifact")}</dt><dd>{row.trace.artifact}</dd></div>
        <div><dt>{t("spectrum.revision")}</dt><dd>{row.trace.revision}</dd></div></dl>}
      {row.change && <><small>{row.change.source_author || row.change.actor} · {row.change.source_at.slice(0,10)}</small>
        <p><small>{row.change.session_ref?.native_id ? t("researchFocus.recordedIn") + " · " + row.change.session_ref.runtime : t("researchFocus.noSession")}</small></p>
        {row.change.open_question && <p>{t("evolution.open")} · {row.change.open_question}</p>}
        {scene.items.filter(i=>i.source?.change.change_id===row.change?.change_id).map(i=><button type="button" key={i.id} onClick={()=>present(i)}>{i.title} · {i.text}</button>)}
      </>}
      {binding && (isPlaced || !readOnly) && <button type="button" disabled={placing} onClick={()=>void placeOrLocate()}>
        {t(isPlaced?"researchFocus.locate":"researchFocus.place")}
      </button>}
      {placeError && <p role="alert">{t("domainCanvas.unavailable")}</p>}
    </dialog>}
  </section>;
}
