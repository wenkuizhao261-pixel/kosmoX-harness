import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { invoke } from "@tauri-apps/api/core";
import { WorkRoutingPanel } from "./WorkRoutingPanel";
import type { RoutingProjection } from "@/lib/workRouting";
vi.mock("@tauri-apps/api/core",()=>({invoke:vi.fn()}));
const invokeMock=vi.mocked(invoke);
const scope={projectId:"project",workId:"work"};
const conversation={conversation_id:"c",active_recipient_binding_id:"a",routing_revision:2};
const binding={conversation_id:"c",binding_id:"a",source_session_id:"s",runtime:"opencode",native_id:"A",
  adapter_id:"opencode",account_id:"default"};
const projection:RoutingProjection={conversations:[conversation],bindings:[binding],messages:[{message_id:"msg",conversation_id:"c",recipient_binding_id:"a",text:"Original question",claim_id:"claim",message_type:"primary"}],assignments:[{
  assignment_id:"assignment",conversation_id:"c",target_binding_id:null,target:{runtime:"cli-codex",
    adapter_id:"codex-acp",account_id:"default"},source_binding_id:"a",step_id:"task",agreement_revision:2,message_id:"m"
}],attempts:[{attempt_id:"attempt",target_binding_id:null,assignment_id:"assignment",state:"unknown",
  last_confirmed_state:"running",work_revision:3,evidence:[{kind:"material",material_id:"artifact",
    revision:"fixed",name:"Control curve"}]}],results:[],deliveries:[]};
beforeEach(()=>{vi.clearAllMocks();vi.stubGlobal("crypto",webcrypto);invokeMock.mockImplementation(async (op,args)=>{
  if((args as {operation?:string})?.operation==="plan.list")return {plans:[]};
  if(op==="routing_review_status")return {enabled:true,available:true,account_id:"default"};
  if(op==="project_work_routing_bind")return {...binding,binding_id:"next",native_id:"new"};
  if((args as {operation?:string})?.operation==="routing.handoff")throw new Error("Revision conflict");
  return {attempt_id:"attempt",state:"unknown"};
});});
async function panel(data=projection){
  const onHandoff=vi.fn();
  render(<WorkRoutingPanel scope={scope} projection={data} pane={{runtime:"opencode",nativeId:"new"}}
    refresh={vi.fn(async()=>{})} onHandoff={onHandoff} onDetailSend={vi.fn()}/>);
  const node=screen.getByTestId("work-routing-panel") as HTMLDetailsElement;
  node.open=true;
  fireEvent(node,new Event("toggle"));
  await screen.findByRole("button",{name:"Disable reviewer"});
  return {user:userEvent.setup(),onHandoff};
}
it("queries the original attempt and requires a separate explicit action before rerunning an unknown delivery",async()=>{
  const {user}=await panel();
  await user.click(screen.getByRole("button",{name:"Query original attempt"}));
  expect(invokeMock).toHaveBeenCalledWith("project_work_routing",{...scope,operation:"routing.query",input:{attempt_id:"attempt"}});
  await user.click(screen.getByRole("button",{name:"Start new attempt"}));
  expect(invokeMock.mock.calls.some(c=>(c[1] as {operation?:string})?.operation==="routing.attempt")).toBe(false);
  await user.click(screen.getByRole("button",{name:/Previous attempt may still run/}));
  await waitFor(()=>expect(invokeMock).toHaveBeenCalledWith("project_work_routing",{...scope,operation:"routing.attempt",input:{
    work_revision:3, assignment_id:"assignment",request_id:"retry:attempt",retry_of_attempt_id:"attempt",acknowledge_unknown:true,
    evidence:[{kind:"material",material_id:"artifact",revision:"fixed"}],
  }}));
});
it("keeps the old primary after a competing handoff changes its displayed revision",async()=>{
  const {user,onHandoff}=await panel();
  await user.click(screen.getByRole("button",{name:"Prepare handoff"}));
  await user.selectOptions(screen.getByLabelText("Original request"),"msg");
  await user.type(screen.getByLabelText("What blocked the work?"),"The control has changed.");
  await user.type(screen.getByLabelText("What should the receiving session do next?"),"Verify the fixed control.");
  await user.click(screen.getByRole("button",{name:"Make this pane the primary recipient"}));
  await screen.findByText("Revision conflict");
  expect(onHandoff).not.toHaveBeenCalled();
  expect(screen.getByText(/Primary · opencode \/ default \/ A/)).toBeVisible();
});

it("previews the receiving pane, transfers only the chosen revision, evidence and attributed review, then selects the confirmed recipient",async()=>{
  const plan={plan_id:"p",revision:3,source:{text:"Find the control"},objective:"Compare baselines",reason:"Updated control",
    completion_standard:"Verified control",members:[],status:"active"};
  const next={...binding,binding_id:"next",native_id:"new"};
  invokeMock.mockImplementation(async(op,args)=>{
    if(op==="routing_review_status")return {enabled:true,available:true,account_id:"default"};
    if(op==="project_work_routing_bind")return next;
    const request=args as {operation:string;input:Record<string,unknown>};
    if(request.operation==="plan.list")return {plans:[plan]};
    if(request.operation==="plan.get")return plan;
    if(request.operation==="routing.handoff")return {...conversation,active_recipient_binding_id:next.binding_id,routing_revision:3};
    throw Error("Unexpected call");
  });
  const result={assignment_id:"assignment",attempt_id:"attempt",execution_id:"exec",output_id:"review",
    producer_id:"A reviewer",evidence:[],text:"Use the fixed control",receipt_ref:"receipt",result_id:"published"};
  const {user,onHandoff}=await panel({...projection,results:[result]});
  await user.click(screen.getByRole("button",{name:"Compare baselines · r3"}));
  await user.click(screen.getByRole("button",{name:"Prepare handoff"}));
  expect(screen.getByText(/Recipient · opencode \/ new/)).toBeVisible();
  expect(screen.getByRole("checkbox",{name:/Include this plan revision/})).not.toBeChecked();
  await user.click(screen.getByRole("checkbox",{name:/Include this plan revision/}));
  await user.click(screen.getByRole("checkbox",{name:/Control curve/}));
  await user.click(screen.getByRole("checkbox",{name:/Latest returned review/}));
  await user.type(screen.getByLabelText("What blocked the work?"),"Previous control changed");
  await user.type(screen.getByLabelText("What should the receiving session do next?"),"Check original");
  await user.click(screen.getByRole("button",{name:"Make this pane the primary recipient"}));
  await waitFor(()=>expect(onHandoff).toHaveBeenCalledWith("c"));
  expect(invokeMock).toHaveBeenCalledWith("project_work_routing",{...scope,operation:"routing.handoff",input:expect.objectContaining({
    conversation_id:"c",expected_routing_revision:2,recipient_binding_id:"next",continuation:{
      plan_id:"p",plan_revision:3,evidence:[{kind:"material",material_id:"artifact",revision:"fixed"}],
      result_ids:["published"],blocker:"Previous control changed",next_action:"Check original"
    }})});
});
