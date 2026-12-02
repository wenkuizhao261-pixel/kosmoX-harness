import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { ResearchSteps } from "./ResearchSteps";
import { listSteps, readStep, writeStep, type StepDetail } from "@/lib/researchSteps";

vi.mock("@/lib/researchSteps", async original => ({
  ...await original<typeof import("@/lib/researchSteps")>(),
  listSteps:vi.fn(), readStep:vi.fn(), writeStep:vi.fn(),
}));

const id = "f".repeat(32);
const work = { id:"work", title:"Fit", focus:"", status:"active" as const, updatedAt:"", events:[] };
const oldAgreement = { objective:"Compare windows", completion_standard:"Report shift below 5%" };
const newAgreement = { objective:"Compare windows", completion_standard:"Report shift below 1%" };
const time = "2026-11-29T12:00:00Z";
function detail(): StepDetail {
  return {
    step_id:id, title:"Peak fit", status:"active", revision:2, current_revision:2, updated_at:time,
    agreement:newAgreement, before:{id:"start"}, after:null, revisions:[
      {revision:1,agreement:oldAgreement,actor:"local-user",at:time},
      {revision:2,agreement:newAgreement,actor:"local-user",at:time,reason:"Narrower interval"},
    ],
    checks:[{check_id:"one",agreement_revision:1,observed:"3% shift",verdict:"passed",actor:"local-user",at:time}],
  };
}

it("opens an earlier check with the agreement it used and keeps the read-only page read-only", async()=>{
  vi.mocked(listSteps).mockResolvedValue({steps:[detail()],next_cursor:null,truncated:false});
  vi.mocked(readStep).mockImplementation(async(_scope,_id,revision)=>revision===1
    ? {...detail(), revision:1, agreement:oldAgreement} : detail());
  const user=userEvent.setup();
  render(<ResearchSteps projectId="project" work={work} readOnly onChanged={()=>{}}/>);
  await user.click(await screen.findByRole("button",{name:/Peak fit/}));
  expect(await screen.findByText("Report shift below 1%")).toBeVisible();
  await user.click(screen.getByRole("button",{name:"Version 1"}));
  expect(await screen.findByText("Report shift below 5%")).toBeVisible();
  expect(screen.getByText("3% shift")).toBeVisible();
  expect(screen.queryByRole("button",{name:"New research step"})).toBeNull();
  expect(screen.queryByRole("button",{name:"Record a check"})).toBeNull();
});

it("opens a revision outside the recent list and pages through older checks", async()=>{
  const current: StepDetail = {...detail(), revision:75, current_revision:75,
    revisions:[{revision:75,agreement:newAgreement,at:time,actor:"local-user"}],
    truncated:{checks:true,revisions:true},next_checks_before:51,
  };
  vi.mocked(listSteps).mockResolvedValue({steps:[current], next_cursor:null, truncated:false});
  vi.mocked(readStep).mockImplementation(async (_scope,_id,version,before)=>{
    if (before===51) return {...current,checks:[{...current.checks[0],check_id:"older",observed:"Older measurement"}],next_checks_before:null};
    if (version===17) return {...current,revision:17,agreement:{objective:"Calibration revision 17"}};
    return current;
  });
  const user=userEvent.setup();
  render(<ResearchSteps projectId="project" work={work} readOnly onChanged={()=>{}}/>);
  await user.click(await screen.findByRole("button",{name:/Peak fit/}));
  await user.click(await screen.findByRole("button",{name:"Load earlier checks"}));
  expect(await screen.findByText("Older measurement")).toBeVisible();
  expect(screen.getByText("3% shift")).toBeVisible();
  expect(screen.queryByRole("button",{name:"Load earlier checks"})).toBeNull();
  await user.type(screen.getByRole("spinbutton",{name:"Version number"}),"17");
  await user.click(screen.getByRole("button",{name:"Open version"}));
  expect(await screen.findByText("Calibration revision 17")).toBeVisible();
});

it("retries an unconfirmed begin with the same request identity",async()=>{
  vi.mocked(listSteps).mockResolvedValue({steps:[],next_cursor:null,truncated:false});
  vi.mocked(writeStep).mockRejectedValueOnce(new Error("reply lost")).mockResolvedValueOnce({step_id:id});
  vi.mocked(readStep).mockResolvedValue(detail());
  const user=userEvent.setup();
  const onChanged=vi.fn();
  render(<ResearchSteps projectId="project" work={work} readOnly={false} onChanged={onChanged}/>);
  await user.click(screen.getByRole("button",{name:"New research step"}));
  const form=within(screen.getByRole("group",{name:"Start research step"}));
  await user.type(form.getByLabelText("Step name"),"Peak fit");
  await user.type(form.getByLabelText("Objective and requirements"),"Compare windows");
  await user.click(form.getByRole("button",{name:"Save"}));
  expect(await screen.findByRole("alert")).toBeVisible();
  await user.click(form.getByRole("button",{name:"Save"}));
  expect(onChanged).toHaveBeenCalledTimes(1);
  const [first, retry]=vi.mocked(writeStep).mock.calls;
  expect(first).toEqual(retry);
  expect(first[0]).toEqual({projectId:"project",workId:"work"});
  expect(first[2]).toEqual({action:"begin",title:"Peak fit",agreement:{objective:"Compare windows"}});
  expect(first[3]).toMatch(/^[a-f0-9]{32}$/);
});
