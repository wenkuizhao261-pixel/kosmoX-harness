import { render, within, fireEvent, waitFor, act } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useState } from "react";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { webcrypto } from "node:crypto";
import { invoke } from "@tauri-apps/api/core";
import { Composer } from "@/components/thread/Composer";
import { WorkRoutingPanel } from "@/components/workbench/WorkRoutingPanel";
import { submitRoutedMessage, type RoutingBinding, type RoutingProjection, type RoutingMessage,
  type RouteAddress } from "@/lib/workRouting";

vi.mock("@tauri-apps/api/core",()=>({invoke:vi.fn()}));
const executable = process.env.KOSMOX_TEST_PYTHON || resolve("../../runtime/kosmox/.venv-0.1.9",
  process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
it.skipIf(!existsSync(executable))("two mounted windows send to distinct receivers against the installed Core and retain stale drafts after a late return",async()=>{
  vi.stubGlobal("crypto",webcrypto);
  const folder=mkdtempSync(join(tmpdir(),"kosmox-two-windows-"));
  const run=(args:string[],input?:string)=>{
    const p=spawnSync(executable,["-I","-B",...args],{input,encoding:"utf-8",windowsHide:true,timeout:15000});
    if(p.status!==0)throw new Error(p.stderr || String(p.error));
    return p.stdout.trim();
  };
  try {
    const work=run(["-c","from kosmox import core; from pathlib import Path; import sys; p=Path(sys.argv[1]); core.init_project(p); print(core.create_work(p,'Scoped review')['work_id'])",folder]);
    const db=(op:string,args:Record<string,unknown>={},actor="local-user")=>{
      const out=JSON.parse(run(["-m","kosmox","api",folder,"--actor",actor],
        JSON.stringify({api:1,id:1,op,args:{...args,work_id:work}})+"\n"));
      if(!out.ok)throw Error(out.error?.message || op);
      return out.data;
    };
    const bind=(runtime:string,nativeId:string,conversationId?:string):RoutingBinding=>{
      const source=db("session.bind",{runtime,native_id:nativeId});
      return db("routing.bind",{runtime,adapter_id:runtime,account_id:"default",native_id:nativeId,source_session_id:source.session_id,
        ...(conversationId?{conversation_id:conversationId}:{}),request_id:"bind:"+nativeId},"service:routing");
    };
    const a=bind("opencode","window-A");
    const b=bind("cli-codex","window-B",a.conversation_id);
    const c=bind("cli-claude-code","window-C",a.conversation_id);
    const start=db("routing.send",{conversation_id:a.conversation_id,recipient_binding_id:a.binding_id,
      expected_routing_revision:1,text:"Original request",request_id:"first"});
    const task=db("step.begin",{title:"Verify fixed control",agreement:{objective:"Compare the original control"},request_id:"step"});
    const assignment=db("routing.assign",{conversation_id:a.conversation_id,message_id:start.message_id,
      target_binding_id:b.binding_id,step_id:task.step_id,agreement_revision:1,request_id:"delegate"});
    const attempt=db("routing.attempt",{assignment_id:assignment.assignment_id,work_revision:0,evidence:[],request_id:"attempt"});
    db("routing.claim",{attempt_id:attempt.attempt_id,request_id:"claim"},"service:routing");
    vi.mocked(invoke).mockImplementation(async(command,raw)=>{
      const args=raw as Record<string,unknown>;
      if(command==="project_work_routing")return db(String(args.operation),args.input as Record<string,unknown>);
      if(command==="project_work_routing_claim_message")return db("routing.send_claim",{message_id:args.messageId,request_id:args.requestId},"service:routing");
      if(command==="routing_review_status")return {enabled:true,available:true,account_id:"default"};
      throw Error(String(command));
    });
    const inbox:Record<string,string[]>={};
    const deliver=async(binding:RoutingBinding,message:RoutingMessage)=>{
      (inbox[binding.native_id] ??= []).push(message.text);
      return true;
    };
    const scope={projectId:"test-desktop-scope",workId:work};
    const read=():RoutingProjection=>db("routing.get");
    function Window({kind}:{kind:"primary"|"detail"}){
      const [projection,setProjection]=useState(read);
      const conversation=projection.conversations[0];
      const binding=projection.bindings.find(i=>i.binding_id===conversation.active_recipient_binding_id)!;
      const route:RouteAddress={binding,conversation};
      const refresh=vi.fn(async()=>{setProjection(read());});
      return kind==="primary"?<><p>Recipient {binding.native_id}</p><Composer onSend={()=>{}} onCommit={(text)=>submitRoutedMessage(scope,route,text,undefined,deliver)}/>
        <button onClick={()=>void refresh()}>Refresh window</button></>:<WorkRoutingPanel scope={scope} projection={projection}
          refresh={async()=>{}} onHandoff={()=>{}} onDetailSend={(assignment,binding,conversation,text)=>
            submitRoutedMessage(scope,{binding,conversation},text,undefined,deliver,assignment.assignment_id)}/>;
    }
    const primary=render(<Window kind="primary"/>);
    const detail=render(<Window kind="detail"/>);
    const left=within(primary.container),right=within(detail.container);
    const panel=right.getByTestId("work-routing-panel") as HTMLDetailsElement;
    panel.open=true;fireEvent(panel,new Event("toggle"));
    await right.findByRole("button",{name:"Disable reviewer"});
    const input=left.getByLabelText("Ask anything");
    const sendMain=(text:string)=>{fireEvent.change(input,{target:{value:text}});fireEvent.keyDown(input,{key:"Enter"});};
    sendMain("For A");
    await waitFor(()=>expect(inbox[a.native_id]).toEqual(["For A"]));
    const reply=right.getByRole("textbox",{name:/Detail message to/});
    fireEvent.change(reply,{target:{value:"For B"}});
    fireEvent.click(right.getByRole("button",{name:"Send to reviewer session"}));
    await waitFor(()=>expect(inbox[b.native_id]).toEqual(["For B"]));
    db("routing.handoff",{conversation_id:a.conversation_id,expected_routing_revision:1,recipient_binding_id:c.binding_id,request_id:"switch"});
    sendMain("Draft for C");
    await act(()=>Promise.resolve());
    expect(input).toHaveValue("Draft for C");
    expect(inbox[c.native_id]).toBeUndefined();
    const returned=db("routing.result",{attempt_id:attempt.attempt_id,producer_id:[b.runtime,b.adapter_id,b.account_id,b.native_id].join(":"),
      execution_id:"run",output_id:"late",text:"Late result",evidence:[],receipt_ref:"verified",request_id:"late"},"service:routing");
    db("routing.deliver",{result_id:returned.result_id,request_id:"receipt"},"service:routing");
    fireEvent.click(left.getByRole("button",{name:"Refresh window"}));
    expect(left.getByText("Recipient window-C")).toBeVisible();
    sendMain("Draft for C");
    await waitFor(()=>expect(inbox[c.native_id]).toEqual(["Draft for C"]));
    const projection=read();
    expect(projection.messages.slice(1).map(m=>[m.text,m.recipient_binding_id])).toEqual([
      ["For A",a.binding_id],["For B",b.binding_id],["Draft for C",c.binding_id]]);
    expect(projection.deliveries[0].recipient_binding_id).toBe(a.binding_id);
    expect(projection.conversations[0].active_recipient_binding_id).toBe(c.binding_id);
  } finally {
    if(resolve(folder).startsWith(resolve(tmpdir(),"kosmox-two-windows-")))rmSync(folder,{recursive:true,force:true});
    vi.unstubAllGlobals();
  }
},60000);
