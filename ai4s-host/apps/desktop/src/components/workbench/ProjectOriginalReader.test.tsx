import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { projectBoardCall } from "@/lib/projectBoardApi";
import { projectMaterialLimit, projectMaterialReference, projectReferenceSize } from "@/lib/projectBoardMaterial";
import { ProjectOriginalReader } from "./ProjectOriginalReader";

vi.mock("@/lib/projectBoardApi",()=>({projectBoardCall:vi.fn()}));
const revision="c".repeat(64), size=9*1024*1024;
it("keeps a large image reference small and enforces the 64 MiB boundary",()=>{
  expect(projectMaterialReference("small.png",revision,8*1024*1024)).toBeUndefined();
  const pinned=projectMaterialReference("image.png",revision,projectMaterialLimit)!;
  expect(JSON.stringify(pinned).length).toBeLessThan(220);
  expect(projectReferenceSize(pinned.mime)).toBe(64*1024*1024);
  expect(()=>projectMaterialReference("too-large.png",revision,projectMaterialLimit+1)).toThrow();
});
it("opens only explicitly requested bytes, shows a limited text excerpt, and saves the full original",async()=>{
  const bytes=new Uint8Array(size).fill(65);
  vi.mocked(projectBoardCall).mockResolvedValue(bytes.buffer);
  const createObjectURL=vi.fn(()=> "blob:test-original");
  Object.defineProperties(URL,{
    createObjectURL:{value:createObjectURL,configurable:true},
    revokeObjectURL:{value:vi.fn(),configurable:true},
  });
  const {unmount}=render(<ProjectOriginalReader projectId="p" revision={revision} path="sample.txt" size={size} choose={vi.fn()}/>);
  expect(projectBoardCall).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId("project-read-original"));
  const download=await screen.findByTestId("project-download-original");
  expect(projectBoardCall).toHaveBeenCalledWith("canvas_project_material_revision_read",{projectId:"p",revision,path:"sample.txt"});
  expect(download).toHaveAttribute("download","sample.txt");
  expect(download).toHaveAttribute("href","blob:test-original");
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value.length).toBe(32768);
  expect(createObjectURL).toHaveBeenCalledWith(expect.objectContaining({size}));
  unmount();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:test-original");
});
