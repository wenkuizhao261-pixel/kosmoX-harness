import { beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import { Dim0WorkCanvas } from "./Dim0WorkCanvas";
import type { CanvasBlock, Captured } from "@/lib/canvasContext";

vi.mock("@tauri-apps/api/core",()=>({invoke:vi.fn()}));
vi.mock("./useCanvasPublications",()=>({useCanvasPublications:()=>{}}));
vi.mock("./BoardMaterialReaders",()=>({BoardMaterialReaders:()=>null}));
vi.mock("./WorkBoardIndex",()=>({WorkBoardIndex:()=>null}));
vi.mock("@/lib/runtime",()=>({useRuntimeStore:(fn:(s:unknown)=>unknown)=>fn({threads:{},acpSessions:{},projects:[],status:"idle"})}));

const versions:Record<string,number>={};
const snapshots=new Map<string,{refs:CanvasBlock["refs"];edges:CanvasBlock["edges"]}>();
const writes:{pageId:string;pageRevision:number}[]=[];
const input=(page:string)=>document.querySelector<HTMLIFrameElement>('iframe[src*="pageId='+page+'"]')!.contentWindow!;
beforeEach(()=>{
  localStorage.clear();
  versions["page-1"]=3;versions["page-2"]=7;
  snapshots.clear();writes.length=0;
  vi.mocked(invoke).mockImplementation(async(cmd,raw)=>{
    const args=raw as Record<string,any>;
    switch(cmd){
      case "canvas_page_list":return Object.keys(versions);
      case "canvas_page_load":return {document:{},revision:versions[args.pageId]};
      case "canvas_page_save":return ++versions[args.pageId];
      case "canvas_context_create":{
        writes.push({pageId:args.pageId,pageRevision:args.pageRevision});
        const snapshot=snapshots.get(args.pageId+"@"+args.pageRevision);
        if(!snapshot)throw Error("missing snapshot");
        return {schema:"kosmox.context-block/1",hostProjectId:"p",projectId:"science",copyId:"c",workId:"w",pageId:args.pageId,pageRevision:args.pageRevision,blockId:args.requestId,...snapshot};
      }
      default:throw Error(String(cmd));
    }
  });
});

const channel="kosmox.dim0/v1";
async function native(page:string,data:Record<string,unknown>){
  await act(async()=>{window.dispatchEvent(new MessageEvent("message",{
    data:{workId:"w",pageId:page,...data},origin:window.location.origin,source:input(page),
  }));});
}
async function bind(page:string,selection:Captured){
  const spy=vi.spyOn(input(page),"postMessage");
  await native(page,{type:"kosmox.dim0.load",requestId:"load"});
  await native(page,{channel,type:"ready"});
  function last(){
    return spy.mock.calls[spy.mock.calls.length-1][0] as {type:string;id:string;requestId:string};
  }
  async function flush(){
    const {requestId,type}=last();
    expect(type).toBe("kosmox.dim0.flush");
    await native(page,{type:"kosmox.dim0.flushed",requestId});
  }
  async function select(changes?:()=>Promise<void>){
    fireEvent.click(screen.getByRole("button",{name:"Collect selection"}));
    await flush();
    const packet=last();
    expect(packet.type).toBe("capture");
    await native(page,{channel,type:"selection",id:packet.id,...selection});
    const freeze=last();
    if(changes)await changes();
    await native(page,{type:"kosmox.dim0.flushed",requestId:freeze.requestId});
  }
  return {spy,flush,select};
}

it("freezes annotated material during collection, keeps pages separate, and attaches only those snapshots",async()=>{
  const deliver=vi.fn();
  render(<MemoryRouter><Dim0WorkCanvas projectId="p" workId="w" paneKey="multi-page" onBlock={deliver} openView={()=>{}}/></MemoryRouter>);
  await waitFor(()=>expect(input("page-1")).toBeTruthy());
  const csv={path:"results.csv",revision:"a".repeat(64),mime:"text/csv",bytes:24};
  const note={nodeId:"n",nodeType:"text",text:"Compare at 587 nm"};
  const edge={id:"e",source:{nodeId:"n"},target:{nodeId:"csv"},label:"peak in this region"};
  snapshots.set("page-1@3",{refs:[note,{nodeId:"csv",nodeType:"sheet",material:csv}],edges:[edge]});
  const one=await bind("page-1",{refs:[note],edges:[edge]});
  await one.select();await one.select();
  expect(writes).toEqual([{pageId:"page-1",pageRevision:3}]);
  expect(deliver).not.toHaveBeenCalled();
  await native("page-1",{type:"kosmox.dim0.save",requestId:"remove-nodes",expectedRevision:3,document:{}});
  snapshots.set("page-1@4",{refs:[],edges:[]});
  fireEvent.change(screen.getByRole("combobox"),{target:{value:"page-2"}});
  await one.flush();
  await waitFor(()=>expect(input("page-2")).toBeTruthy());
  const two=await bind("page-2",{refs:[{nodeId:"chart",material:csv}],edges:[]});
  snapshots.set("page-2@7",{refs:[{nodeId:"chart",nodeType:"image",material:csv}],edges:[]});
  await two.select();
  expect(deliver).not.toHaveBeenCalled();
  const calls=two.spy.mock.calls.length;
  fireEvent.click(screen.getByRole("button",{name:"Add selection to chat"}));
  expect(two.spy.mock.calls.length).toBe(calls);
  const blocks=deliver.mock.calls.map(([block])=>block as CanvasBlock);
  expect(blocks.map(b=>[b.pageId,b.pageRevision])).toEqual([["page-1",3],["page-2",7]]);
  expect(blocks[0].edges).toEqual([edge]);
  expect(blocks[0].refs[0].text).toBe("Compare at 587 nm");
  expect(blocks[0].refs[1].material?.revision).toBe(csv.revision);
  expect(screen.queryByRole("button",{name:"Clear collection"})).toBeNull();
});

it("rejects a concurrent page update between selecting a line and resolving its endpoints",async()=>{
  const deliver=vi.fn();
  render(<MemoryRouter><Dim0WorkCanvas projectId="p" workId="w" paneKey="race" onBlock={deliver} openView={()=>{}}/></MemoryRouter>);
  await waitFor(()=>expect(input("page-1")).toBeTruthy());
  const board=await bind("page-1",{refs:[],edges:[{id:"edge"}]});
  await board.select(()=>native("page-1",{type:"kosmox.dim0.save",requestId:"retarget",expectedRevision:3,document:{}}));
  expect(screen.getByRole("alert")).toBeVisible();
  expect(writes).toEqual([]);
  expect(deliver).not.toHaveBeenCalled();
  expect(screen.queryByRole("button",{name:"Clear collection"})).toBeNull();
});

it("merges same-page captures at the same revision and keeps a later edit as a separate source",async()=>{
  const deliver=vi.fn();
  render(<MemoryRouter><Dim0WorkCanvas projectId="p" workId="w" paneKey="versions" onBlock={deliver} openView={()=>{}}/></MemoryRouter>);
  await waitFor(()=>expect(input("page-1")).toBeTruthy());
  const first={nodeId:"one",nodeType:"text",text:"original"};
  const second={nodeId:"two",nodeType:"text",text:"comparison"};
  const newer={...first,text:"revised"};
  const selection:Captured={refs:[first],edges:[]};
  snapshots.set("page-1@3",{refs:[first],edges:[]});
  const board=await bind("page-1",selection);
  await board.select();
  const edge={id:"compares",source:{nodeId:"one"},target:{nodeId:"two"},label:"compare"};
  snapshots.set("page-1@3",{refs:[first,second],edges:[edge]});
  selection.refs=[second];
  await board.select();
  await native("page-1",{type:"kosmox.dim0.save",requestId:"edit",expectedRevision:3,document:{}});
  snapshots.set("page-1@4",{refs:[newer],edges:[]});
  selection.refs=[newer];
  await board.select();
  fireEvent.click(screen.getByRole("button",{name:"Add selection to chat"}));
  const blocks=deliver.mock.calls.map(([block])=>block as CanvasBlock);
  expect(blocks.map(b=>b.pageRevision)).toEqual([3,4]);
  expect(blocks[0].edges).toEqual([edge]);
  expect(blocks[0].refs.map(ref=>ref.text)).toEqual(["original","comparison"]);
  expect(blocks[1].refs[0].text).toBe("revised");
});
