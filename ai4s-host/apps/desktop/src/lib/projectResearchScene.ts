import type { ResearchChange, ResearchEvidence, ResearchRun, ResearchWork } from "./kosmoxResearch";
import type { ItemLink, WorkState } from "./workState";
import { workKinds } from "./workState";
import { agreementFields, type StepDetail, type StepSummary } from "./researchSteps";

export interface ResearchSceneItem {
  id: string;
  title: string;
  text: string;
  type: "text" | "rect";
  column?: 0 | 1;
  openWork?: string;
  projectRoot?: boolean;
  session?: ProjectCanvasSession;
  related?: boolean;
  kindLabel?: string;
  materialRef?: {workId:string;changeId:string;index:number};
  openChange?: {workId:string; changeId:string};
  openStep?: {id:string; revision:number};
  stepInfo?: string;
  trace?: {revision:string; artifact:string};
  placement?: {kind:string; id:string; revision:string | number};
  change?: ResearchChange;
  source?: { change: ResearchChange; index: number; ref: ResearchEvidence };
  stateSource?: { revision: number; item: ItemLink; index: number; ref: ResearchEvidence };
}
export interface ResearchScene {
  items: ResearchSceneItem[];
  links: { from: string; to: string; label: string }[];
}
export type SceneLabel = (key: string) => string;
export interface ProjectCanvasSession {runtime:string;nativeId:string;title:string;workIds:string[]}
export interface CanvasSessionActions {
  sessions?:ProjectCanvasSession[];
  activeSession?:Pick<ProjectCanvasSession,"runtime"|"nativeId">;
  onOpenSession?:(session:ProjectCanvasSession)=>void;
}
export function sessionNodeId(s:Pick<ProjectCanvasSession,"runtime"|"nativeId">) {
  return JSON.stringify(["session",s.runtime,s.nativeId]);
}

export function withWorkEvolution(scene:ResearchScene,changes:ResearchChange[],label:SceneLabel):ResearchScene {
  const items=[...scene.items], links=[...scene.links];
  const dates=(a:ResearchChange,b:ResearchChange)=>b.source_at.localeCompare(a.source_at) || b.recorded_at.localeCompare(a.recorded_at);
  const shown=new Set(items.filter(i=>i.change).map(i=>i.change!.change_id));
  for(const change of [...changes].sort(dates)){
    if(shown.has(change.change_id))continue;
    shown.add(change.change_id);
    items.push({id:"change."+change.change_id,change,title:label(change.standing),text:change.statement,type:"rect",
      placement:{kind:"change",id:change.change_id,revision:change.change_id}});
  }
  for(const change of changes){
    if(!change.previous_change_id || !shown.has(change.previous_change_id))continue;
    const from="change."+change.previous_change_id,to="change."+change.change_id;
    if(!links.some(link=>link.from===from && link.to===to))links.push({from,to,label:label("revises")});
  }
  return {items,links};
}

export function projectOverviewScene(works:ResearchWork[], label:SceneLabel, projectName?:string, sessions:ProjectCanvasSession[]=[], active?:CanvasSessionActions["activeSession"]):ResearchScene {
  const items: ResearchSceneItem[]=[];
  const links: ResearchScene["links"]=[];
  if(projectName)items.push({id:"project",title:projectName,text:"",type:"text",projectRoot:true,kindLabel:label("project")});
  const bySession=new Map<string,ProjectCanvasSession>();
  for(const session of sessions){
    if(!session.runtime || !session.nativeId)continue;
    const key=sessionNodeId(session),other=bySession.get(key);
    bySession.set(key,{...session,workIds:[...new Set([...(other?.workIds??[]),...session.workIds])]});
  }
  const focused=active && bySession.get(sessionNodeId(active));
  for (const work of works) {
    const workNode="work."+work.id;
    items.push({id:workNode,type:"rect",title:work.title, text:work.focus===work.title?"":work.focus,openWork:work.id,
      kindLabel:label("work"),related:focused?.workIds.includes(work.id)});
    if(projectName)links.push({from:"project",to:workNode,label:""});
    const activity=work.latestActivity;
    const recentId=activity?.kind==="change" && activity.workId===work.id ? activity.id : work.changes?.[0]?.change_id;
    const changeId=recentId || work.headline?.change_id;
    if (!changeId) continue;
    const row=work.changes?.find(change=>change.change_id===changeId) || (work.headline?.change_id===changeId?work.headline:undefined);
    const title=label(recentId?"latestJudgment":"currentJudgment");
    const id=JSON.stringify([work.id,changeId]);
    items.push({id,type:"text",column:1,title,text:row?.statement || work.updatedAt.slice(0,10),
      openChange:{workId:work.id,changeId}});
    links.push({from:workNode,to:id,label:title});
    const index=row?.evidence.findIndex(ref=>ref.kind==="material") ?? -1;
    const material=index>=0 ? row?.evidence[index] : undefined;
    if(material?.kind==="material"){
      const source=id+".material";
      items.push({id:source,title:material.name,text:material.locator||"",type:"text",column:1,kindLabel:label("material"),
        materialRef:{workId:work.id,changeId,index}});
      links.push({from:source,to:id,label:label("material")});
    }
  }
  const members=new Set(works.map(w=>w.id));
  for(const [id,session] of bySession){
    items.push({id,title:session.title||label("session"),text:session.runtime,type:"rect",session,column:1,
      kindLabel:label("session"),related:!!active && sessionNodeId(active)===id});
    const linked=session.workIds.filter(w=>members.has(w));
    for(const work of linked)links.push({from:"work."+work,to:id,label:""});
    if(projectName && !linked.length)links.push({from:"project",to:id,label:""});
  }
  return {items,links};
}

export function withWorkSteps(scene:ResearchScene, steps:StepSummary[], selected:StepSummary|undefined, detail:StepDetail|undefined, label:SceneLabel):ResearchScene {
  const added:ResearchSceneItem[]=[];
  const links=[...scene.links];
  for(const row of steps){
    const id="task."+row.step_id;
    added.push({id,type:"rect",column:1,title:label("step"),text:row.title,openStep:{id:row.step_id,revision:row.revision}});
    if(selected?.step_id!==row.step_id || detail?.step_id!==row.step_id || detail.revision!==row.revision)continue;
    const child=(key:string,title:string,text:string)=>{
      added.push({id:id+"."+key,type:"text",column:1,title,text,stepInfo:row.step_id});
      links.push({from:id,to:id+"."+key,label:title});
    };
    const agreement=agreementFields.filter(field=>detail.agreement[field]).map(field=>label(field)+" · "+detail.agreement[field]).join("\n");
    if(agreement)child("agreement",label("agreement"),agreement);
    if(detail.end?.outcome)child("outcome",label("outcome"),detail.end.outcome);
    for(const check of detail.checks){
      if(check.agreement_revision!==detail.revision)continue;
      child(check.check_id,label("records"),[label(check.verdict),check.observed,check.limitations].filter(Boolean).join("\n"));
    }
  }
  return {items:[...scene.items,...added],links};
}

export interface ResearchPin { workId:string; kind:string; id:string; revision:string|number }
export interface PinContent { change?:ResearchChange; state?:WorkState; run?:ResearchRun }

/** Readers are bound to the project route. A pin can only resolve to its
 * original Work and revision, independently of the recent judgments list. */
export async function resolveResearchPin(work:ResearchWork, ref:ResearchPin, read:{
  change:(id:string)=>Promise<ResearchChange>;
  state:(revision:number)=>Promise<WorkState>;
}):Promise<PinContent | null> {
  if (work.id!==ref.workId || !ref.id) return null;
  const version=String(ref.revision);
  if (ref.kind==="run" || ["change","change.question","change.open-question","change.origin"].includes(ref.kind) || /^change\.evidence\.\d+$/.test(ref.kind)) {
    if (!/^[a-f0-9]{32}$/.test(ref.id) || ref.id!==version) return null;
    if (ref.kind==="run") {
      const run=work.runs?.find(record=>record.id===ref.id);
      return run ? {run} : null;
    }
    const change=await read.change(ref.id);
    return change.change_id===ref.id ? {change} : null;
  }
  const revision=Number(version);
  if (!workKinds.some(kind=>kind===ref.kind) || !/^[1-9]\d*$/.test(version) || !Number.isSafeInteger(revision)) return null;
  const state=await read.state(revision);
  return state.work_id===work.id && state.revision===revision && state.items.some(item=>item.kind===ref.kind && item.id===ref.id)
    ? {state} : null;
}

export function pinnedNode(scene:ResearchScene,ref:ResearchPin) {
  if(/^change\.evidence\.\d+$/.test(ref.kind) && ref.id===String(ref.revision)) {
    const index=Number(ref.kind.slice("change.evidence.".length));
    return scene.items.find(item=>item.source?.change.change_id===ref.id && item.source.index===index);
  }
  return scene.items.find(({placement})=>placement?.kind===ref.kind && placement.id===ref.id && String(placement.revision)===String(ref.revision));
}

/** The drawing engine wraps on spaces. Insert display-only line breaks for
 * unspaced text so a Chinese sentence or identifier fits the actual node. */
export function wrapSceneText(text: string, columns: number): string {
  const width = (word: string) =>
    Array.from(word).reduce((sum, glyph) => sum + (glyph.charCodeAt(0) > 255 ? 1 : .62), 0);
  return text.split("\n").flatMap(paragraph => {
    const lines: string[] = [];
    let line = "", used = 0;
    const runs = paragraph.match(/[A-Za-z0-9_.+/%-]+|\s+|[^\s]/gu) || [];
    for (const run of runs) {
      for (const part of width(run) > columns ? Array.from(run) : [run]) {
        const size = width(part);
        if (line && size + used > columns) {
          lines.push(line.trimEnd());
          line = "";
          used = 0;
        }
        if (!line && !part.trim()) continue;
        line += part;
        used += size;
      }
    }
    lines.push(line.trimEnd());
    return lines;
  }).join("\n");
}

/** The current Work and its fixed references are the only inputs to this view.
 * Node ids include the revision; two different versions may share a display name. */
export function projectResearchScene(
  work: ResearchWork,
  state: WorkState | undefined,
  selected: ResearchChange | undefined,
  prior: ResearchChange | undefined,
  label: SceneLabel,
  standaloneRun?: ResearchRun,
): ResearchScene {
  const scene: ResearchScene = {items: [], links: []};
  const add = (item: ResearchSceneItem) => {
    scene.items.push(item);
    return item.id;
  };
  const runs = new Map((work.runs || []).map(run => [run.id,run]));
  function addRunTrace(id:string, run:ResearchRun | undefined) {
    if (!run) return;
    function endpoint(side: "input" | "output", artifact?: string, revision?: string) {
      if (!artifact || !revision) return;
      const material = work.materials?.find(m => m.revision === revision);
      const source=add({id:JSON.stringify([id, side]),title:label(side),type:"text",
        text:[material?.name || label("pinned"),revision.slice(0,12)].join(" · "),trace:{artifact,revision}});
      const from=side === "input" ? source : id, to=side === "input" ? id : source;
      scene.links.push({from,to,label:label(side==="input"?"used":"produced")});
    }
    endpoint("input",run.inputId,run.inputRevision);
    endpoint("output",run.outputId,run.outputRevision);
  }
  const evidenceTitle = (ref: ResearchEvidence) => {
    if(ref.kind === "material")return ref.name;
    if(ref.kind === "step")return ref.title;
    const run=runs.get(ref.run_id);
    return run ? [run.method || label("run"), label(run.status),run.at.slice(0,10)].join("\n") : ref.run_id;
  };
  if (standaloneRun) {
    const run=standaloneRun;
    const id=add({id:"run."+run.id,title:label("run"),type:"rect",
      text:[run.method,run.methodRevision,label(run.status),run.at,run.error].filter(Boolean).join("\n"),
      placement:{kind:"run",id:run.id,revision:run.id}});
    addRunTrace(id,run);
    return scene;
  }
  if (!selected) {
    const focus = state?.work_id === work.id ? state.items.find(item => item.kind === "focus") : undefined;
    const headline = focus?.text || work.focus || work.title;
    add({id: "question", title: label("question"), text: headline, type:"text",
      ...(focus && state && focus.text === headline ? {placement:{kind:"focus",id:focus.id,revision:state.revision}} : {})});
    if (state?.work_id === work.id) {
      for (const result of state.items) {
        if (result === focus) continue;
        const id=add({id: JSON.stringify([result.kind, result.id, state.revision]), title: label(result.status),
          text: [result.text, result.scope, result.blocked_by, result.reason].filter(Boolean).join("\n"), type:"rect",
          placement:{kind:result.kind,id:result.id,revision:state.revision}});
        for (const [index,ref] of (result.evidence || []).entries()){
          if (ref.kind === "change") continue;
          const source=add({id:JSON.stringify([id,index]), title:label(ref.kind), type:"text",
            text:evidenceTitle(ref),
            stateSource:{revision:state.revision,item:{kind:result.kind,id:result.id},index,ref},
            ...(ref.kind==="run" ? {placement:{kind:"run",id:ref.run_id,revision:ref.run_id}} : {})});
          scene.links.push({from:source,to:id,label:label("evidence")});
          if(ref.kind === "run")addRunTrace(source,runs.get(ref.run_id));
        }
      }
    }
    if (scene.items.length === 1) {
      const step = [...work.events].reverse().find(event => event.kind === "step");
      if (step) add({id:step.id, title:label("step"), text:[step.title,step.outcome || step.detail].filter(Boolean).join("\n"), type:"rect"});
    }
    return scene;
  }
  add({id:"question", title:label("question"), text:selected.question, type:"text",
    placement:{kind:"change.question",id:selected.change_id,revision:selected.change_id}});
  const changeId = add({id:"change."+selected.change_id, title:label(selected.standing),
    text:[selected.statement,selected.scope].filter(Boolean).join("\n"), type:"rect", change:selected,
    placement:{kind:"change",id:selected.change_id,revision:selected.change_id}});
  scene.links.push({from:"question", to:changeId, label:label("interpretation")});
  if (selected.open_question) {
    const id = add({id:"open",title:label("open"),text:selected.open_question,type:"text",
      placement:{kind:"change.open-question",id:selected.change_id,revision:selected.change_id}});
    scene.links.push({from:changeId,to:id,label:label("open")});
  }
  if (prior && prior.change_id === selected.previous_change_id) {
    const id = add({id:"change."+prior.change_id,title:label("previous"),text:prior.statement,type:"rect",change:prior,
      placement:{kind:"change",id:prior.change_id,revision:prior.change_id}});
    scene.links.push({from:id,to:changeId,label:label("revises")});
  }
  if (selected.session_ref?.runtime && selected.session_ref.native_id) {
    const id=add({id:"source."+selected.change_id,title:label("recordedIn"),type:"text",
      text:[selected.session_ref.runtime,selected.source_at.slice(0,10),selected.session_ref.native_id,selected.turn_ref].filter(Boolean).join("\n"),
      placement:{kind:"change.origin",id:selected.change_id,revision:selected.change_id}});
    scene.links.push({from:id,to:changeId,label:label("recordedIn")});
  }
  selected.evidence.forEach((ref,index)=>{
    const id = add({id:JSON.stringify([selected.change_id,index]),title:label(ref.kind), type:"text",
      text:evidenceTitle(ref),
      source:{change:selected,index,ref},
      ...(ref.kind==="run" ? {placement:{kind:"run",id:ref.run_id,revision:ref.run_id}} : {})});
    scene.links.push({from:id,to:changeId,label:label("evidence")});
    if(ref.kind === "run")addRunTrace(id,runs.get(ref.run_id));
  });
  return scene;
}

/** A recorded locator sometimes lists several JSON pointers. Follow only exact
 * keys in the pinned material. Leave any unsupported locator to the full preview. */
export function pointerReadings(text: string | undefined, locator: string | undefined) {
  if (!text || !locator || !/^JSON pointers?:\s*\//i.test(locator)) return [];
  const pointers = locator.replace(/^JSON pointers?:\s*/i, "").split(/\s*,\s*/);
  if (pointers.length > 32 || pointers.some(p => !p.startsWith("/") || /\s|~(?![01])/.test(p))) return [];
  try {
    const doc: unknown = JSON.parse(text);
    return pointers.flatMap(pointer => {
      let v = doc;
      for (const part of pointer.slice(1).split("/")) {
        const key = part.replace(/~1/g, "/").replace(/~0/g, "~");
        if (v == null || typeof v !== "object" || !Object.prototype.hasOwnProperty.call(v,key)) return [];
        v = (v as Record<string,unknown>)[key];
      }
      if (typeof v !== "number" && typeof v !== "string" && typeof v !== "boolean") return [];
      return [{pointer,value:String(v)}];
    });
  } catch { return []; }
}
