import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import type { ProjectInfo } from "@/lib/tauri";
import type { ResearchWork } from "@/lib/kosmoxResearch";
import { HomeLaunchpad } from "./HomeLaunchpad";

const project = {id: "lab", name: "Calibration lab", path: "/lab"} as ProjectInfo;
const work = {id:"fit", title:"Calibration fit", status:"active", updatedAt:"2026-11-30", focus:"Check deviations"} as ResearchWork;
const defaults = {projects:[project], works:[{project,work}], readOnly:false, loading:false, partial:"",
  onResume:vi.fn(), onDraft:vi.fn(async()=>true), onNewProject:vi.fn(), onHistory:vi.fn(), onEnter:vi.fn(), onEvidence:vi.fn(), onRefresh:vi.fn()};

it("keeps a question and its project across a settings visit and clears it after a successful draft handoff", async()=>{
  const user=userEvent.setup();
  const open=vi.fn(async()=>true);
  const view=()=>render(<HomeLaunchpad {...defaults} onDraft={open}/>);
  let page=view();
  await user.type(screen.getByRole("textbox"), "Compare the two sampling windows");
  await user.selectOptions(screen.getByRole("combobox"),project.id);
  page.unmount();
  page=view();
  expect(screen.getByRole("textbox")).toHaveValue("Compare the two sampling windows");
  expect(screen.getByRole("combobox")).toHaveValue(project.id);
  expect(open).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button",{name:"Open in a research draft"}));
  await waitFor(()=>expect(open).toHaveBeenCalledWith("Compare the two sampling windows",project));
  page.unmount();
  page=view();
  expect(screen.getByRole("textbox")).toHaveValue("");
  expect(screen.getByRole("combobox")).toHaveValue("");
});

it("opens the named conversation independently of recent research", async()=>{
  const user=userEvent.setup(), resume=vi.fn(), enter=vi.fn();
  const entry={project,work};
  render(<HomeLaunchpad {...defaults} lead={entry} lastChat={{id:"s17",title:"Review the outliers"}} onResume={resume} onEnter={enter}/>);
  await user.click(screen.getByRole("button",{name:/Continue conversation.*Review the outliers/}));
  expect(resume).toHaveBeenCalledWith("s17");
  expect(enter).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button",{name:/Calibration fit/}));
  expect(enter).toHaveBeenCalledWith(entry);
});

it("opens the recorded Work and keeps existing records reachable in read-only mode",async()=>{
  const user=userEvent.setup();
  const enter=vi.fn();
  render(<HomeLaunchpad {...defaults} readOnly onEnter={enter}/>);
  expect(screen.queryByRole("textbox")).toBeNull();
  await user.click(screen.getByRole("button",{name:/Calibration fit/}));
  expect(enter).toHaveBeenCalledWith({project,work});
});
