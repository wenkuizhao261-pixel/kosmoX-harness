import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { ResearchWork } from "@/lib/kosmoxResearch";
import { ProjectResearchFocus } from "./ProjectResearchFocus";

const work:ResearchWork={id:"spectrum",title:"Look for a stable band",focus:"",events:[],status:"active",updatedAt:"2026-12-02"};
vi.mock("./ResearchSceneCanvas",()=>({ResearchSceneCanvas:()=>null}));
vi.mock("./ProjectDim0Board",()=>({locateProjectResearch:vi.fn()}));
vi.mock("./ResearchThread",()=>({EvidencePreview:()=>null}));
vi.mock("@/lib/kosmoxResearch",()=>({loadProjectResearch: async()=>({projectId:"p",availability:"available",works:[work]})}));
vi.mock("@/lib/workState",async orig=>({...await orig<object>(),
  readWorkState:async()=>({project_id:"p",work_id:"spectrum",revision:0,items:[]})}));
vi.mock("@/lib/researchSteps",async orig=>({...await orig<object>(),
  listSteps:async()=>({steps:[],next_cursor:null,truncated:false})}));

it("opens the owning Work Agent from a title-only Work without creating a speculative step",async()=>{
  const start=vi.fn();
  render(<ProjectResearchFocus projectId="p" work={work} onExit={vi.fn()} onStart={start}/>);
  fireEvent.click(await screen.findByTestId("work-start-agent"));
  expect(start).toHaveBeenCalledOnce();
  expect(screen.queryByTestId("work-step-expander")).toBeNull();
  expect(screen.getByText(work.title,{selector:"strong"})).toBeVisible();
});
