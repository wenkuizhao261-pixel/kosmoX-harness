import { render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { WorkViewContent } from "./ViewContent";
import { readArtifact } from "@/lib/artifactFile";

vi.mock("@/lib/tauri", async (original) => ({...await original<typeof import("@/lib/tauri")>(), isTauri:true}));
vi.mock("@/lib/artifactFile", async (original) => ({...await original<typeof import("@/lib/artifactFile")>(), readArtifact:vi.fn()}));

const project = {id:"sample-project",name:"Specimen",path:"/specimen"};
const content = "sample,signal\nA,1\n";
const revision = createHash("sha256").update(content).digest("hex");
async function mount(bytes:string) {
  vi.mocked(readArtifact).mockResolvedValue({encoding:"utf8",data:bytes,size:bytes.length,mime:"text/plain",path:"measurement.txt"});
  render(<WorkViewContent view={{kind:"file",directory:project.path,projectScoped:true,path:"measurement.txt",name:"measurement.txt",revision}}
    project={project} onClose={()=>{}} onOpen={()=>{}}/>);
  await waitFor(()=>expect(readArtifact).toHaveBeenCalledWith("measurement.txt","project:sample-project"));
}
it("opens recorded bytes through the native project scope",async()=>{
  await mount(content);
  await waitFor(()=>expect(document.querySelector("code.hljs")?.textContent).toBe(content));
});
it("refuses to display today's contents as yesterday's revision",async()=>{
  await mount("sample,signal\nA,9000\n");
  expect(await screen.findByText("This version could not be verified or previewed here.")).toBeVisible();
  expect(screen.queryByText(/9000/)).toBeNull();
});
