import { render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectDirectory } from "@/app/layout/ProjectDirectory";
import type { ResearchWork } from "./kosmoxResearch";
import { sessionWorks } from "./kosmoxResearch";
import { projectSessions, useProjectSessions } from "./projectSessions";
import { useRuntimeStore } from "./runtime";
import { useOpenSession } from "./useOpenSession";

const look = vi.hoisted(() => vi.fn());
vi.mock("./runtime", async load => ({...await load<typeof import("./runtime")>(), getClient:()=>({sessionMeta:look})}));
vi.mock("./kosmoxResearch", async load => ({...await load<typeof import("./kosmoxResearch")>(),sessionWorks:vi.fn()}));
vi.mock("@/components/workbench/useProjectBriefs",()=>({useProjectBriefs:()=>({data:{p:{projectId:"p",works}},loading:false})}));

const projects = [
  {id:"p", name:"Optics", path:"/lab", createdAt:1, imported:false, pinned:false},
  {id:"q", name:"Other", path:"/lab/other", createdAt:2, imported:false, pinned:false},
];
const ref = (runtime:string,nativeId:string)=>({runtime,nativeId});
const works:ResearchWork[] = [
  {id:"a", title:"First question", focus:"",updatedAt:"",status:"active",events:[],
    sessionRefs:[ref("opencode","ses_shared"),ref("codex","acp-known"),ref("other","acp-known"),ref("opencode","ses_absent")]},
  {id:"b", title:"Next question", focus:"",updatedAt:"",status:"active",events:[],sessionRefs:[ref("opencode","ses_shared")]},
];
const rows=[{id:"ses_shared",title:"Shared conversation",directory:"/lab"},{id:"ses_free",title:"Unbound",directory:"/lab/sub"},
  {id:"ses_outside",title:"No project",directory:"/elsewhere"},{id:"ses_foreign",title:"Foreign",directory:"/lab/other"}];
beforeEach(()=>{
  look.mockReset().mockResolvedValue(null);
  vi.mocked(sessionWorks).mockReset().mockResolvedValue([]);
  useRuntimeStore.setState({projects, projectsLoaded:true, sessions:rows, acpSessions:{},status:"ready"});
});
describe("verified project conversations",()=>{
  it("keeps every recorded Work while excluding other scopes, unresolved identities, and runtime collisions",()=>{
    const sourceWorks=[...works, {...works[0],id:"c",sessionRefs:[ref("opencode","ses_foreign"),ref("codex","ses_collision")]}];
    const collision = {id:"ses_collision",title:"collision",directory:"/lab"};
    const sessions=projectSessions("p",projects,sourceWorks,[...rows,
      {id:"ses_child",parentId:"ses_shared",title:"nested",directory:"/lab"},
      {id:"ses_archived",archived:123,title:"archived",directory:"/lab"},
      collision, collision], {"acp-known":{agentId:"codex",title:"Codex conversation",directory:"/lab"},
      ses_collision:{agentId:"codex",title:"other runtime",directory:"/lab"}});
    expect(sessions.map(s=>s.nativeId).sort()).toEqual(["acp-known","ses_free","ses_shared"]);
    expect(sessions.find(s=>s.nativeId==="ses_shared")?.workIds).toEqual(["a","b"]);
    expect(sessions.find(s=>s.nativeId==="acp-known")).toMatchObject({runtime:"codex",workIds:["a"]});
    expect(sessions.find(s=>s.nativeId==="ses_free")?.workIds).toEqual([]);
  });
  it("resumes a requested session bound to a Work beyond the summary after matching both original records", async()=>{
    look.mockResolvedValue({id:"ses_legacy",title:"Original discussion",directory:"/unfiled"});
    vi.mocked(sessionWorks).mockImplementation(async (project,runtime,id)=>project==="p" && runtime==="opencode" && id==="ses_legacy" ? ["old-work"] : []);
    const {result}=renderHook(()=>useProjectSessions("p",[],ref("opencode","ses_legacy")));
    await waitFor(()=>expect(result.current).toContainEqual({runtime:"opencode",nativeId:"ses_legacy",title:"Original discussion",workIds:["old-work"]}));
  });
  it("loads only old OpenCode identities requested by a Work or link, and discards foreign results",async()=>{
    look.mockImplementation(async (id:string)=>({id,title:id,directory:id==="ses_old" ? "/lab":"/lab/other"}));
    const {result, rerender} = renderHook(({id})=>useProjectSessions("p",works,ref("opencode",id)),{initialProps:{id:"ses_old"}});
    await waitFor(()=>expect(result.current.map(s=>s.nativeId)).toContain("ses_old"));
    rerender({id:"ses_foreign_old"});
    await waitFor(()=>expect(look).toHaveBeenCalledWith("ses_foreign_old"));
    expect(result.current.map(s=>s.nativeId)).not.toContain("ses_foreign_old");
    expect(result.current.map(s=>s.nativeId)).not.toContain("ses_absent");
    expect(look).not.toHaveBeenCalledWith("acp-known");
  });
});

function Where(){const location=useLocation();return <output data-testid="where">{location.pathname+location.search}</output>;}
it("switches a project session and a Work independently while keeping the canvas page",async()=>{
  const user=userEvent.setup();
  render(<MemoryRouter initialEntries={["/projects/p?work=a&page=page-4&change=old"]}><Routes>
    <Route path="/projects/:id" element={<><ProjectDirectory projectId="p"/><Where/></>}/></Routes></MemoryRouter>);
  await user.click(screen.getByRole("link",{name:"Shared conversation"}));
  expect(screen.getByTestId("where").textContent).toBe("/projects/p?work=a&page=page-4&change=old&session=ses_shared&runtime=opencode");
  await user.click(screen.getByRole("link",{name:"Next question"}));
  expect(screen.getByTestId("where").textContent).toBe("/projects/p?work=b&page=page-4&session=ses_shared&runtime=opencode");
  await user.click(screen.getByRole("link",{name:"Project overview"}));
  expect(screen.getByTestId("where").textContent).toBe("/projects/p?page=page-4&session=ses_shared&runtime=opencode&view=overview");
});
it("opens a project-owned conversation on its canvas, a binding-only conversation in its unique project, and an independent one as a conversation",async()=>{
  const user = userEvent.setup();
  const origin = {id:"ses_old",title:"Old",directory:"/elsewhere/old"};
  vi.mocked(sessionWorks).mockImplementation(async (id,_runtime,sid)=>id==="p" && sid===origin.id?["a","b"]:[]);
  function Links(){
    const open=useOpenSession();
    return <><button onClick={()=>open("ses_shared")}>Known</button><button onClick={()=>open(origin.id,origin)}>Older</button>
      <button onClick={()=>open("ses_outside")}>Independent</button><Where/></>;
  }
  render(<MemoryRouter initialEntries={["/history"]}><Links/></MemoryRouter>);
  await user.click(screen.getByText("Known"));
  expect(screen.getByTestId("where")).toHaveTextContent("/projects/p?session=ses_shared&runtime=opencode");
  await user.click(screen.getByText("Older"));
  await waitFor(()=>expect(screen.getByTestId("where")).toHaveTextContent("/projects/p?session=ses_old&runtime=opencode"));
  await user.click(screen.getByText("Independent"));
  await waitFor(()=>expect(screen.getByTestId("where")).toHaveTextContent("/live/ses_outside"));
});
