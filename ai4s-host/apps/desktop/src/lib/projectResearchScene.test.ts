import { expect, it, vi } from "vitest";
import type { ResearchChange, ResearchWork } from "./kosmoxResearch";
import { pinnedNode, pointerReadings, projectOverviewScene, projectResearchScene, resolveResearchPin, withWorkEvolution, withWorkSteps, wrapSceneText } from "./projectResearchScene";
import type { StepDetail, StepSummary } from "./researchSteps";
import type { WorkState } from "./workState";

const work: ResearchWork={id:"one",title:"Boundary calibration",status:"active",updatedAt:"2026-11-30",events:[],focus:""};
const label=(key:string)=>key;
const change: ResearchChange={
  change_id:"new", question:"Does the calibration hold?", statement:"It holds in the lower interval.",
  scope:"20–30 °C", open_question:"What happens past 30 °C?", standing:"needs_review",
  actor:"harness:codex", source_at:"2026-11-30", recorded_at:"2026-11-30",
  previous_change_id:"old",
  evidence:[{kind:"step",step_id:"check-step",revision:2,title:"Check drift"},
    {kind:"material",material_id:"fit",revision:"a".repeat(64),name:"data.json",locator:"$.drift"}],
};

it("opens each project Work and attributes its most recent judgment to that Work only",()=>{
  const scene=projectOverviewScene([work,{...work,id:"two",title:"Second investigation",headline:change}],label);
  expect(scene.items.filter(x=>x.openWork).map(x=>x.openWork)).toEqual(["one","two"]);
  expect(scene.items.find(x=>x.openChange)?.openChange).toEqual({workId:"two",changeId:"new"});
  expect(scene.links.filter(x=>x.from.startsWith("work.")).map(x=>x.from)).toEqual(["work.two"]);
  expect(scene.items.find(x=>x.materialRef)?.materialRef).toEqual({workId:"two",changeId:"new",index:1});
  const proposed=projectOverviewScene([{...work,headline:change,latestActivity:{kind:"change",workId:work.id,id:"newer"}}],label);
  expect(proposed.items[1]).toMatchObject({title:"latestJudgment",openChange:{workId:work.id,changeId:"newer"}});
  expect(proposed.items[1].text).not.toContain(change.statement);
});
it("shares one session across its recorded Works while retaining sessions independent of any Work",()=>{
  const session={runtime:"codex",nativeId:"12",title:"Check baseline",workIds:[work.id]};
  const unattached={...session,runtime:"opencode",workIds:[]};
  const scene=projectOverviewScene([work,{...work,id:"two"},{...work,id:"three"}],label,"Project A",
    [session,{...session,workIds:["two"]},unattached],session);
  const sessions=scene.items.filter(n=>n.session);
  expect(sessions).toHaveLength(2);
  expect(scene.links.filter(e=>e.to===sessions[0].id).map(e=>e.from)).toEqual(["work.one","work.two"]);
  expect(scene.links.filter(e=>e.to===sessions[1].id).map(e=>e.from)).toEqual(["project"]);
  expect(scene.items.filter(n=>n.openWork&&n.related).map(n=>n.openWork)).toEqual(["one","two"]);
});
it("retains independent dated judgments without inventing a chain of revisions between them",()=>{
  const independent={...change,change_id:"separate",previous_change_id:undefined};
  const earlier={...change,change_id:"old",previous_change_id:undefined};
  const base=projectResearchScene(work,undefined,change,earlier,label);
  const view=withWorkEvolution(base,[change,independent,earlier],label);
  expect(view.items.filter(x=>x.change).map(x=>x.change!.change_id)).toEqual(["new","old","separate"]);
  expect(view.links.filter(x=>x.label==="revises")).toEqual([{from:"change.old",to:"change.new",label:"revises"}]);
});

it("expands an actual task into the agreement, result and checks recorded for that revision",()=>{
  const step:StepSummary={step_id:"fit",title:"Fit the observed baseline",status:"completed",revision:2,updated_at:"2026-12-01"};
  const current={check_id:"valid",agreement_revision:2,observed:"Residual is 0.012",verdict:"passed" as const,actor:"researcher",at:step.updated_at};
  const detail:StepDetail={...step,current_revision:2,agreement:{objective:"Measure drift",reference_basis:"Calibration A"},before:null,after:null,
    end:{outcome:"Settled within 30 s"},revisions:[],checks:[current,{...current,check_id:"old",agreement_revision:1,observed:"Obsolete"}]};
  const base=projectResearchScene(work,undefined,undefined,undefined,label);
  expect(withWorkSteps(base,[step],undefined,undefined,label).items.map(x=>x.id)).toEqual(["question","task.fit"]);
  const shown=withWorkSteps(base,[step],step,detail,label);
  expect(shown.items.map(i=>i.id)).toEqual(["question","task.fit","task.fit.agreement","task.fit.outcome","task.fit.valid"]);
  expect(shown.items.find(i=>i.id==="task.fit.valid")?.text).toContain("0.012");
  expect(withWorkSteps(base,[step],step,{...detail,revision:1},label).items).toHaveLength(2);
});

it("shows the question, restricted interpretation and evidence at their actual revisions",()=>{
  const scene=projectResearchScene(work,undefined,change,{...change,change_id:"old",statement:"Original"},label);
  expect(scene.items.find(i=>i.id==="change.new")).toMatchObject({title:"needs_review",text:"It holds in the lower interval.\n20–30 °C"});
  const material=scene.items.find(i=>i.source?.ref.kind==="material")!;
  expect(material.source).toMatchObject({change:{change_id:"new"},index:1,ref:{revision:"a".repeat(64)}});
  expect(scene.links).toContainEqual({from:material.id,to:"change.new",label:"evidence"});
  expect(scene.links).toContainEqual({from:"change.old",to:"change.new",label:"revises"});
});
it("never connects a different earlier record and shows no synthetic run or session",()=>{
  const scene=projectResearchScene(work,undefined,change,{...change,change_id:"other"},label);
  expect(scene.items.some(i=>i.id==="change.other" || i.title==="run")).toBe(false);
  expect(projectResearchScene(work,undefined,undefined,undefined,label).items).toHaveLength(1);
});
it("retains a Work State result's exact evidence index and state revision",()=>{
  const scene=projectResearchScene(work,{project_id:"p",copy_id:"c",work_id:work.id,revision:5,items:[{
    kind:"result",id:"r",status:"proposed",text:"A candidate result",evidence:[change.evidence[1]],
  }]},undefined,undefined,label);
  expect(scene.items.find(i=>i.stateSource)?.stateSource).toMatchObject({revision:5,item:{kind:"result",id:"r"},index:0});
});
it("extracts only declared JSON Pointer scalars, including escaped field names",()=>{
  const text='{"a/b":{"~c":[2,4]},"other":7}';
  expect(pointerReadings(text,"JSON pointers: /a~1b/~0c/1, /absent")).toEqual([{pointer:"/a~1b/~0c/1",value:"4"}]);
  expect(pointerReadings(text,"JSON pointers: /a~2b")).toEqual([]);
  expect(pointerReadings(text,"data between rows 1 and 8")).toEqual([]);
  expect(pointerReadings(text,"JSON pointers: /__proto__/constructor")).toEqual([]);
});
it("wraps unspaced Chinese text and long revision labels without corrupting the content",()=>{
  expect(wrapSceneText("已通过正式核验",4)).toBe("已通过正\n式核验");
  const digest="a0b4".repeat(16);
  const wrapped=wrapSceneText(digest,12);
  expect(wrapped.split("\n").every(line=>line.length<21)).toBe(true);
  expect(wrapped.replace(/\n/g,"")).toBe(digest);
});
it("projects only the run cited by this judgment, using its stored input and output revisions",()=>{
  const run={id:"cited",status:"succeeded",method:"analysis-v2",at:"2026-11-30",inputId:"source",inputRevision:"a".repeat(64),
    outputId:"output",outputRevision:"b".repeat(64)};
  const scoped={...work,runs:[{...run,id:"other",method:"unrelated"},run]};
  const scene=projectResearchScene(scoped,undefined,{...change,evidence:[{kind:"run",run_id:"cited"}]},undefined,label);
  expect(scene.items.filter(i=>i.trace).map(i=>i.trace?.revision)).toEqual([run.inputRevision,run.outputRevision]);
  expect(scene.items.find(i=>i.source?.ref.kind==="run")?.text).toContain("analysis-v2");
  expect(scene.links.map(l=>l.label)).toContain("produced");
  expect(scene.items.some(i=>i.text.includes("unrelated"))).toBe(false);
});
it("reopens a pinned question outside the recent list and rejects forged or missing sources",async()=>{
  const id="c".repeat(32);
  const ref={workId:work.id,kind:"change.open-question",id,revision:id};
  const readers={change:vi.fn(async()=>({...change,change_id:id})),state:vi.fn()};
  const pin=await resolveResearchPin(work,ref,readers);
  expect(readers.change).toHaveBeenCalledWith(id);
  expect(pinnedNode(projectResearchScene(work,undefined,pin?.change,undefined,label),ref)?.text).toBe(change.open_question);
  expect(pinnedNode(projectResearchScene(work,undefined,{...change,change_id:id,open_question:undefined},undefined,label),ref)).toBeUndefined();
  for (const invalid of [{...ref,workId:"other"},{...ref,revision:"d".repeat(32)},{...ref,kind:"other"}]) {
    expect(await resolveResearchPin(work,invalid,readers)).toBeNull();
  }
  expect(readers.change).toHaveBeenCalledTimes(1);
});
it("binds a historic focus or action to the requested revision and never substitutes the current state",async()=>{
  const state:WorkState={project_id:"p",copy_id:"c",work_id:work.id,revision:3,
    items:[{kind:"focus",id:"then",text:"Historical focus",status:"current"},
      {kind:"action",id:"act",text:"Repeat calibration",status:"blocked",blocked_by:"Old calibration"}]};
  const readers={change:vi.fn(),state:vi.fn(async()=>state)};
  const current={...work,focus:"Different current question"};
  for(const item of state.items){
    const ref={workId:work.id,kind:item.kind,id:item.id,revision:"3"};
    const pin=await resolveResearchPin(current,ref,readers);
    const scene=projectResearchScene(current,pin?.state,undefined,undefined,label);
    expect(pinnedNode(scene,ref)?.text).toContain(item.text);
    expect(scene.items.some(node=>node.text===current.focus)).toBe(false);
    expect(await resolveResearchPin(current,{...ref,revision:"4"},readers)).toBeNull();
    expect(await resolveResearchPin(current,{...ref,id:"unknown"},readers)).toBeNull();
  }
  expect(readers.state).toHaveBeenCalledWith(3);
});
it("opens only the requested scoped run and its true inputs and outputs",async()=>{
  const id="a".repeat(32), revision="f".repeat(64), ref={workId:work.id,kind:"run",id,revision:id};
  const scoped={...work,runs:[{id,status:"succeeded",method:"Fourier fit",at:"2026-11-30",outputId:"spectrum",outputRevision:revision}]};
  const readers={change:vi.fn(),state:vi.fn()};
  const pin=await resolveResearchPin(scoped,ref,readers);
  const scene=projectResearchScene(scoped,undefined,undefined,undefined,label,pin?.run);
  expect(pinnedNode(scene,ref)?.text).toContain("Fourier fit");
  expect(scene.items.find(node=>node.trace)?.trace).toEqual({artifact:"spectrum",revision});
  expect(await resolveResearchPin(work,ref,readers)).toBeNull();
});
