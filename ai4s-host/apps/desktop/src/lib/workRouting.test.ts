import { beforeEach, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { invoke } from "@tauri-apps/api/core";
import { paneAddresses, submitRoutedMessage, type RoutingBinding, type RoutingProjection } from "./workRouting";
vi.mock("@tauri-apps/api/core",()=>({invoke:vi.fn()}));
const call=vi.mocked(invoke);
const scope={projectId:"project",workId:"work"};
const binding:RoutingBinding={binding_id:"a",runtime:"cli-codex~first",account_id:"first",adapter_id:"cli-codex",
  native_id:"shared",source_session_id:"trusted-source",conversation_id:"conversation"};
const conversation={conversation_id:"conversation",routing_revision:1,active_recipient_binding_id:"a"};
const route={binding,conversation};
const message={message_id:"durable",recipient_binding_id:"a",conversation_id:"conversation",text:"review"};
beforeEach(()=>{vi.clearAllMocks();sessionStorage.clear();vi.stubGlobal("crypto",webcrypto);});

it("distinguishes equal native IDs on different accounts and excludes private worker sessions",()=>{
  const projection={conversations:[conversation],bindings:[binding,
    {...binding,binding_id:"other",runtime:"cli-codex~second"},
    {...binding,binding_id:"private",source_session_id:undefined}]} as RoutingProjection;
  expect(paneAddresses(projection,{nativeId:"shared",runtime:binding.runtime})).toEqual([route]);
});

it("reuses the frozen message and refuses a second transmission after an uncertain receipt",async()=>{
  const keys:string[]=[];
  let grants=0;
  call.mockImplementation(async(command,args)=>{
    if(command==="project_work_routing") {
      const {input}=args as {input:Record<string,string>};
      keys.push(input.request_id);
      expect(input.recipient_binding_id).toBe("a");
      return message;
    }
    expect((args as {messageId:string}).messageId).toBe("durable");
    return {...message,claimed:++grants===1};
  });
  const native=vi.fn(async()=>false);
  await expect(submitRoutedMessage(scope,route,"review",undefined,native)).rejects.toThrow("unconfirmed");
  await expect(submitRoutedMessage(scope,route,"review",undefined,native)).rejects.toThrow("unconfirmed");
  expect(native).toHaveBeenCalledTimes(1);
  expect(keys[0]).toBe(keys[1]);
});

it("does not claim or send when the exact viewed revision is rejected",async()=>{
  call.mockRejectedValueOnce(new Error("stale revision"));
  const native=vi.fn();
  await expect(submitRoutedMessage(scope,route,"review",undefined,native)).rejects.toThrow("stale revision");
  expect(call).toHaveBeenCalledTimes(1);
  expect(native).not.toHaveBeenCalled();
});
