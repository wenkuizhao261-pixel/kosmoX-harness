import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { TableChart } from "@/components/inspector/TableChart";
import { CodeViewer } from "@/components/code-viewer/CodeViewer";
import { FileEditor } from "@/components/code-editor/FileEditor";
import { WorkSelectionProvider } from "./WorkSelectionContext";
import { ImageSelection } from "./ImageSelection";

vi.mock("@/components/code-editor/monacoSetup", () => import("@/test/monacoStub"));

function addButton() {
  return screen.getByRole("button", { name: "Add selection to chat draft" });
}

it("uses X data units and the visible curves, requiring a user action for each handoff", () => {
  const add = vi.fn();
  render(<WorkSelectionProvider onAdd={add}><TableChart table={{
    columns: ["Wavelength (nm)", "Signal", "Baseline"],
    rows: [["570", "1", "3"], ["580", "2", "3"], ["590", "2.5", "3"], ["600", "8", "3"]],
    truncated: false,
  }} /></WorkSelectionProvider>);
  expect(addButton()).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Baseline" }));
  fireEvent.change(screen.getByRole("spinbutton", { name: "From" }), { target: { value: "580" } });
  fireEvent.change(screen.getByRole("spinbutton", { name: "To" }), { target: { value: "590" } });
  expect(add).not.toHaveBeenCalled();
  fireEvent.click(addButton());
  expect(add).toHaveBeenCalledWith({kind: "chart-range", xAxis: "Wavelength (nm)", series: ["Signal"], min: 580, max: 590});
  fireEvent.click(screen.getByRole("button", { name: "bar" }));
  expect(addButton()).toBeDisabled();
});

it("maps a scaled, reverse-dragged ROI to the displayed image's intrinsic pixels", () => {
  const add = vi.fn();
  render(<WorkSelectionProvider onAdd={add}><ImageSelection src="/sample.png" filename="sample.png" /></WorkSelectionProvider>);
  const img = screen.getByRole("img") as HTMLImageElement;
  Object.defineProperties(img, {
    naturalWidth: { value: 800 }, naturalHeight: { value: 400 },
    getBoundingClientRect: { value: () => ({left: 10, top: 20, width: 200, height: 100}) },
    setPointerCapture: { value: () => {} },
  });
  fireEvent.click(screen.getByRole("button", { name: "Select image region" }));
  const imageActions = () => screen.queryByRole("button", { name: "Add selection to chat draft" });
  expect(imageActions()).toBeNull();
  // jsdom does not implement PointerEvent in all supported environments.
  const point = (name: string, x: number, y: number) => {
    const event = new MouseEvent(name, { button: 0, clientX: x, clientY: y, bubbles: true });
    Object.defineProperty(event, "pointerId", { value: 3 });
    fireEvent(img, event);
  };
  point("pointerdown", 160, 95);
  point("pointermove", 100, 66);
  expect(imageActions()).toBeNull();
  point("pointerup", 60, 45);
  expect(add).not.toHaveBeenCalled();
  fireEvent.click(addButton());
  expect(add).toHaveBeenCalledWith({kind:"image-roi", x:200, y:100, width:400, height:200, imageWidth:800, imageHeight:400});
  expect(screen.getByText("400 × 200 px")).toBeVisible();
  fireEvent.keyDown(addButton(), { key: "Escape" });
  expect(imageActions()).toBeNull();
  expect(screen.getByRole("button", { name: "Select image region" })).toHaveFocus();
});

it("quotes only the selected code at its original lines, excluding the gutter", () => {
  const add = vi.fn();
  const {container} = render(<WorkSelectionProvider onAdd={add}><CodeViewer code={"one\ntwo\nthree"} startLine={21} language="plaintext" /></WorkSelectionProvider>);
  const code = container.querySelector("code")!;
  const range = document.createRange();
  range.setStart(code.firstChild!, 4);
  range.setEnd(code.firstChild!, 7);
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  fireEvent.pointerUp(code);
  expect(add).not.toHaveBeenCalled();
  fireEvent.click(addButton());
  expect(add).toHaveBeenCalledWith({kind:"code-range", startLine:22, startColumn:1, endLine:22, endColumn:4, text:"two", edited:false});
});

it("marks the selected editor buffer as unsaved when it differs from the source", async () => {
  const add = vi.fn();
  render(<WorkSelectionProvider onAdd={add}><FileEditor value={"def active():\n    new()"} ariaLabel="Current code" dirty /></WorkSelectionProvider>);
  const editor = await screen.findByRole<HTMLTextAreaElement>("textbox", {name:"Current code"});
  editor.setSelectionRange(18, 23);
  fireEvent.select(editor);
  expect(add).not.toHaveBeenCalled();
  fireEvent.click(addButton());
  expect(add).toHaveBeenCalledWith({kind:"code-range", startLine:2, startColumn:5, endLine:2, endColumn:10, text:"new()", edited:true});
});
