import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { addCanvasBlock, type CanvasBlock } from "@/lib/canvasContext";
import { Composer } from "./Composer";

const block:CanvasBlock={schema:"kosmox.context-block/1",projectId:"p",hostProjectId:"h",copyId:"c",workId:"w",pageId:"page-1",
  pageRevision:4,blockId:"fixture-id",refs:[{nodeId:"n",nodeType:"text",text:"Explain the highlighted peak."}],edges:[]};

it("attaches a frozen block to the originating composer and preserves the typed question",()=>{
  const send=vi.fn();
  render(<Composer canvasSlot="session-test" onSend={send}/>);
  fireEvent.change(screen.getByLabelText("Ask anything"),{target:{value:"Existing question"}});
  act(()=>addCanvasBlock("session-test",block));
  const chip=screen.getByTestId("canvas-context-chip");
  fireEvent.click(chip.querySelector("summary")!);
  expect(screen.getByText("Explain the highlighted peak.")).toBeInTheDocument();
  expect(screen.getByLabelText("Ask anything")).toHaveValue("Existing question");
  fireEvent.click(screen.getByRole("button",{name:"Remove reference"}));
  expect(screen.queryByTestId("canvas-context-chip")).toBeNull();
  expect(send).not.toHaveBeenCalled();
  act(()=>addCanvasBlock("session-test",block));
  fireEvent.click(screen.getByLabelText("Send"));
  const prompt=send.mock.calls[0][0] as string;
  expect(prompt.split("\n\n")[0]).toBe("Existing question");
  expect(JSON.parse(prompt.split("\n\n")[1])).toEqual(block);
});

it("keeps multiple collected pages in the originating draft until explicit send",()=>{
  const send=vi.fn();
  const {rerender}=render(<Composer canvasSlot="other-conversation" onSend={send}/>);
  const second:CanvasBlock={...block,blockId:"second-page-block",pageId:"page-2",pageRevision:8};
  act(()=>{
    addCanvasBlock("cross-page-draft",block);
    addCanvasBlock("cross-page-draft",second);
    addCanvasBlock("cross-page-draft",{...second,blockId:"retry-for-the-same-frozen-selection"});
  });
  expect(screen.queryAllByTestId("canvas-context-chip")).toHaveLength(0);
  rerender(<Composer canvasSlot="cross-page-draft" onSend={send}/>);
  expect(screen.getAllByTestId("canvas-context-chip")).toHaveLength(2);
  expect(send).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Ask anything"),{target:{value:"Compare both excerpts."}});
  fireEvent.click(screen.getByLabelText("Send"));
  const parts=send.mock.calls[0][0].split("\n\n");
  expect(parts.slice(1).map((part:string)=>JSON.parse(part))).toEqual([block,second]);
});
