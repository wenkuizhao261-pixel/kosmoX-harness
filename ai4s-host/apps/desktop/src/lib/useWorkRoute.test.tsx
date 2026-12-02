import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useWorkRoute } from "./useWorkRoute";
import { workRouting, type RoutingProjection } from "./workRouting";

vi.mock("./workRouting", async load=>({...await load<typeof import("./workRouting")>(),workRouting:vi.fn()}));
const project={id:"P",path:"/project"};
const viewed={projectId:"P",workId:"W",folder:"/project",runtime:"opencode",nativeId:"A"};
const source={binding_id:"a",conversation_id:"c",runtime:"opencode",adapter_id:"opencode",account_id:"default",native_id:"A",source_session_id:"s"};
const base:RoutingProjection={
  conversations:[{conversation_id:"c",active_recipient_binding_id:"a",routing_revision:1}],
  bindings:[source],messages:[],assignments:[],results:[],deliveries:[],
  attempts:[{assignment_id:"assignment",attempt_id:"old",target_binding_id:null,state:"running",last_confirmed_state:"accepted",work_revision:1,evidence:[]}],
};
afterEach(()=>{vi.useRealTimers();vi.restoreAllMocks();vi.clearAllMocks();});
it("reconciles the late result while visible, preserves the primary and holds the last confirmed view on a read failure",async()=>{
  vi.useFakeTimers();
  const api=vi.mocked(workRouting);
  const changed:RoutingProjection={...base,
    attempts:[{...base.attempts[0],state:"returned",last_confirmed_state:"returned"}],
    results:[{result_id:"late",producer_id:"reviewer",assignment_id:"assignment",attempt_id:"old",
      execution_id:"exec",output_id:"review",text:"Returned review",evidence:[]}],
    deliveries:[{result_id:"late",recipient_binding_id:"a"}]};
  api.mockResolvedValueOnce(base).mockRejectedValueOnce(Error("temporarily unavailable")).mockResolvedValue(changed);
  const {result,rerender}=renderHook(({visible})=>useWorkRoute(project,"A","opencode",true,viewed,visible),{initialProps:{visible:true}});
  await act(()=>Promise.resolve());
  expect(result.current.recipient?.binding_id).toBe("a");
  await act(()=>vi.advanceTimersByTimeAsync(2000));
  expect(result.current.error).toMatch(/unavailable/);
  expect(result.current.recipient?.binding_id).toBe("a");
  await act(()=>vi.advanceTimersByTimeAsync(2000));
  expect(result.current.projection?.results[0].text).toBe("Returned review");
  expect(result.current.choice?.conversation.routing_revision).toBe(1);
  rerender({visible:false});
  const count=api.mock.calls.length;
  await act(()=>vi.advanceTimersByTimeAsync(60000));
  expect(api.mock.calls).toHaveLength(count);
  rerender({visible:true});
  await act(async()=>{window.dispatchEvent(new Event("focus"));});
  expect(api.mock.calls.length).toBeGreaterThan(count);
});
