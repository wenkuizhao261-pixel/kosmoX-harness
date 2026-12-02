import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { ResearchOverview } from "./ResearchOverview";
import { loadProjectResearch, type ResearchWork } from "@/lib/kosmoxResearch";
vi.mock("@/lib/kosmoxResearch", () => ({loadProjectResearch:vi.fn()}));
const project = {id:"fixture",name:"Optics",path:"/fixture"};
const work: ResearchWork = {id:"a",title:"Refine calibration",status:"active",focus:"Check the reference",updatedAt:"2026-09-02T12:00:00Z",
  events:[{id:"v1",kind:"validation",at:"2026-09-02T12:00:00Z",title:"Compare against the reference",detail:"A control was measured", limitations:"Second channel is below detection",verdict:"undetermined"}]};
beforeEach(()=>{sessionStorage.clear();vi.clearAllMocks();});
it("opens the requested Work and places its evidence-bound question in the draft only on demand",async()=>{
  vi.mocked(loadProjectResearch).mockResolvedValue({projectId:"fixture",availability:"available",truncated:false,works:[work]});
  const onDiscuss=vi.fn();
  render(<MemoryRouter initialEntries={[{pathname:"/live",state:{researchProjectId:"fixture",researchWorkId:"a"}}]}>
    <ResearchOverview project={project} onDiscuss={onDiscuss}/>
  </MemoryRouter>);
  expect(await screen.findByRole("heading",{name:"Refine calibration"})).toBeInTheDocument();
  expect(onDiscuss).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button",{name:"Add to chat draft"}));
  expect(onDiscuss).toHaveBeenCalledOnce();
  expect(onDiscuss.mock.calls[0][0]).toContain("Second channel is below detection");
  expect(onDiscuss.mock.calls[0][0]).toContain("Work ID · a");
});
it("does not present a partial or damaged project as empty",async()=>{
  vi.mocked(loadProjectResearch).mockResolvedValue({projectId:"fixture",availability:"available",truncated:true,works:[]});
  render(<MemoryRouter><ResearchOverview project={project}/></MemoryRouter>);
  expect(await screen.findByText("The available records are incomplete.")).toBeInTheDocument();
  expect(screen.queryByText(/Your project is open/)).not.toBeInTheDocument();
});
