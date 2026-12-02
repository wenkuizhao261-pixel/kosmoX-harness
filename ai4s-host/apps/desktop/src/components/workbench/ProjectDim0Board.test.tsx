import {act,fireEvent,render,screen,waitFor} from "@testing-library/react";
import {beforeEach,expect,it,vi} from "vitest";
import {ProjectDim0Board,placeProjectResearch} from "./ProjectDim0Board";
import {projectBoardCall} from "@/lib/projectBoardApi";
import {selectionExcerpt} from "@/lib/projectBoardMaterial";

vi.mock("@/lib/projectBoardApi",()=>({projectBoardCall:vi.fn()}));
vi.mock("./ResearchSceneCanvas",()=>({ResearchSceneCanvas:()=><div data-testid="project-overview-native"/>}));
const boardKey="project-"+"a".repeat(32);
beforeEach(()=>{
  localStorage.clear();
  vi.mocked(projectBoardCall).mockReset().mockImplementation(async(cmd)=>{
    if(cmd==="canvas_project_identity")return {projectId:"core",copyId:"a".repeat(32),boardKey};
    if(cmd==="canvas_project_page_list")return [];
    if(cmd==="canvas_project_page_load")return {revision:0,document:null};
    if(cmd==="canvas_project_page_save")return 1;
    throw Error("Unexpected "+cmd);
  });
});
const channel="kosmox.dim0/v1";
async function message(frame:HTMLIFrameElement, fields:Record<string,unknown>, origin=window.location.origin){
  await act(async()=>{window.dispatchEvent(new MessageEvent("message",{source:frame.contentWindow,origin,data:{workId:boardKey,pageId:"page-1",...fields}}));});
}
it("opens real Work and judgment sources and retains the same free page when changing between project views",async()=>{
  const onOpenWork=vi.fn(),onOpenResearch=vi.fn();
  const works=[{id:"work1",status:"active" as const,title:"Measure dispersion",updatedAt:"now",events:[],focus:"",
    headline:{change_id:"first",question:"Is it stable?",statement:"Stable at 10 Hz.",standing:"observed" as const,
      actor:"test",source_at:"2026",recorded_at:"2026",evidence:[]}}];
  const {unmount}=render(<ProjectDim0Board projectId="a" works={works} onOpenWork={onOpenWork} onOpenResearch={onOpenResearch}/>);
  const frame=await screen.findByTitle("Project canvas") as HTMLIFrameElement;
  await message(frame,{channel,type:"ready"});
  const picker=screen.getByTestId("project-overview-open");
  fireEvent.change(picker,{target:{value:"work.work1"}});
  expect(onOpenWork).toHaveBeenCalledWith("work1");
  fireEvent.change(picker,{target:{value:JSON.stringify(["work1","first"])}});
  expect(onOpenResearch).toHaveBeenCalledWith({workId:"work1",kind:"change",id:"first",revision:"first"});
  fireEvent.change(screen.getByRole("combobox",{name:"Canvas page"}),{target:{value:"page-1"}});
  expect(screen.queryByTestId("project-overview-native")).toBeNull();
  expect(frame).toBe(screen.getByTitle("Project canvas"));
  unmount();
  render(<ProjectDim0Board projectId="a" works={works}/>);
  await screen.findByTitle("Project canvas");
  expect(screen.queryByTestId("project-overview-native")).toBeNull();
  expect(vi.mocked(projectBoardCall).mock.calls.filter(([cmd])=>cmd.endsWith("_save"))).toHaveLength(0);
});
it("opens and saves the project page without a Work or session, and ignores a different copy or origin",async()=>{
  render(<ProjectDim0Board projectId="p"/>);
  const frame=await screen.findByTitle("Project canvas") as HTMLIFrameElement;
  expect(frame.src).toContain(encodeURIComponent(boardKey));
  const save={type:"kosmox.dim0.save",expectedRevision:0,requestId:"s",document:{collections:[]}};
  await message(frame,{...save,workId:"project-other"});await message(frame,save,"https://outside.test");
  expect(vi.mocked(projectBoardCall).mock.calls.filter(([cmd])=>cmd==="canvas_project_page_save")).toHaveLength(0);
  await message(frame,{type:"kosmox.dim0.load",requestId:"load"});await message(frame,{channel,type:"ready"});await message(frame,save);
  expect(projectBoardCall).toHaveBeenCalledWith("canvas_project_page_save",{projectId:"p",pageId:"page-1",expectedRevision:0,requestId:"s",document:save.document});
  expect(screen.getByText("Drop an image, table or document here.")).toBeVisible();
});
it("a read-only page acknowledges renderer initialization locally, without enablement of uploads or storage writes",async()=>{
  render(<ProjectDim0Board projectId="p" readOnly/>);
  const frame=await screen.findByTitle("Project canvas") as HTMLIFrameElement;
  await message(frame,{type:"kosmox.dim0.load",requestId:"load"});await message(frame,{channel,type:"ready"});
  await message(frame,{type:"kosmox.dim0.save",expectedRevision:0,requestId:"local",document:{collections:[]}});
  expect(screen.queryByRole("button",{name:"Upload material"})).toBeNull();
  expect(vi.mocked(projectBoardCall).mock.calls.filter(([cmd])=>cmd.includes("save") || cmd.includes("import"))).toHaveLength(0);
});
it("offers read-only keyboard access to originals without exposing native edit controls",async()=>{
  render(<ProjectDim0Board projectId="p" readOnly/>);
  const frame=await screen.findByTitle("Project canvas") as HTMLIFrameElement;
  const doc=frame.contentDocument!;
  if(!doc.body){doc.open();doc.write("<html><body></body></html>");doc.close();}
  doc.body.innerHTML='<div data-kx-reader><div class="kx-original-tools"><button data-project-original-action data-original-name="sample.png">Read original</button></div></div><button data-project-original-action>Fake action</button>';
  const click=vi.fn();
  doc.querySelector("button")!.addEventListener("click",click);
  await message(frame,{channel,type:"ready"});
  fireEvent.click(await screen.findByRole("button",{name:"Read original · sample.png"}));
  expect(click).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button",{name:"Fake action"})).toBeNull();
  expect(vi.mocked(projectBoardCall).mock.calls.filter(([cmd])=>cmd.includes("save"))).toHaveLength(0);
});
it("places a research note only on explicit request and waits for persistence before returning",async()=>{
  render(<ProjectDim0Board projectId="p"/>);
  const frame=await screen.findByTitle("Project canvas") as HTMLIFrameElement;
  const win=frame.contentWindow!;
  const add=vi.fn();
  Object.assign(win,{kosmoxProjectAddResearch:add});
  const send=vi.spyOn(win,"postMessage");
  await message(frame,{channel,type:"ready"});
  expect(add).not.toHaveBeenCalled();
  const note={workId:"original-work",kind:"change",id:"original-judgment",revision:"original-judgment",title:"Translation",text:"A bounded result."};
  let task: Promise<boolean> | undefined;
  await act(async()=>{task=placeProjectResearch("p",note);});
  expect(add).toHaveBeenCalledWith(expect.objectContaining({projectId:"core",copyId:"a".repeat(32),...{workId:note.workId,id:note.id,revision:note.revision}}),note.title,note.text);
  const flush=send.mock.lastCall?.[0] as {requestId:string;type:string};
  expect(flush.type).toBe("kosmox.dim0.flush");
  await message(frame,{type:"kosmox.dim0.flushed",requestId:flush.requestId});
  expect(await task).toBe(true);
});
it("opens the pinned research source only from the selection's own scope",async()=>{
  const open=vi.fn();
  render(<ProjectDim0Board projectId="p" onOpenResearch={open}/>);
  const frame=await screen.findByTitle("Project canvas") as HTMLIFrameElement;
  const source={schema:"kosmox.domain-ref/1",projectId:"core",copyId:"a".repeat(32),workId:"W",kind:"change",id:"change",revision:1};
  await message(frame,{channel:"kosmox.project-board",type:"selected-source",ref:{...source,copyId:"other"}});
  expect(screen.queryByTestId("project-open-research-source")).toBeNull();
  await message(frame,{channel:"kosmox.project-board",type:"selected-source",ref:source});
  fireEvent.click(screen.getByTestId("project-open-research-source"));
  await waitFor(()=>expect(open).toHaveBeenCalledWith({workId:"W",kind:"change",id:"change",revision:1}));
});
it("honors the first placement requested from a Work before its project board has hydrated",async()=>{
  render(<ProjectDim0Board projectId="cold-project" hidden/>);
  const add=vi.fn();
  let result:Promise<boolean>|undefined;
  const text="同一次计算只支持限定条件下的候选判断，仍需要在其他样本中独立复核。";
  await act(async()=>{result=placeProjectResearch("cold-project",{workId:"goldstone",kind:"change",id:"r",revision:3,title:"判断",text});});
  const frame=await screen.findByTitle("Project canvas") as HTMLIFrameElement;
  const win=frame.contentWindow!;
  const bind=vi.fn(()=>Object.assign(win,{kosmoxProjectAddResearch:add}));
  Object.assign(win,{kosmoxProjectBind:bind});
  const send=vi.spyOn(win,"postMessage");
  await message(frame,{channel:"kosmox.project-board",type:"request-ready"});
  expect(send).toHaveBeenCalledWith(expect.objectContaining({channel,type:"ping"}),window.location.origin);
  expect(add).not.toHaveBeenCalled();
  await message(frame,{channel,type:"ready"});
  await waitFor(()=>expect(add).toHaveBeenCalledTimes(1));
  expect(bind).toHaveBeenCalled();
  const displayText=add.mock.calls[0][2] as string;
  expect(displayText).toContain("\n");
  expect(displayText.replace(/\n/g,"")).toBe(text);
  const flush=send.mock.lastCall![0] as {requestId:string;type:string};
  expect(flush.type).toBe("kosmox.dim0.flush");
  await message(frame,{type:"kosmox.dim0.flushed",requestId:flush.requestId});
  expect(await result).toBe(true);
});
it("resolves selected cell values using the pinned original file revision",async()=>{
  const fixed={path:"comparison.csv",revision:"a".repeat(64)};
  const read=vi.fn(async()=>new TextEncoder().encode("nm,val\n20,0.88\n").buffer);
  const excerpt=await selectionExcerpt({nodeId:"sheet",material:fixed,selector:{kind:"table-cell",row:1,column:2}},read);
  expect(excerpt).toBe("0.88"); expect(read).toHaveBeenCalledWith(fixed);
});
