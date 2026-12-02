import {invoke} from "@tauri-apps/api/core";
import {useSyncExternalStore} from "react";

export interface CanvasRef {
  nodeId:string;
  nodeType:string;
  label?:string|null;
  text?:string;
  anchors?:Array<Record<string,unknown>>;
  ink?:unknown;
  material?:{path:string;revision:string;mime:string;bytes:number};
}
export interface CanvasBlock {
  schema:"kosmox.context-block/1";
  hostProjectId:string;
  projectId:string;
  copyId:string;
  workId:string;
  pageId:string;
  pageRevision:number;
  blockId:string;
  refs:CanvasRef[];
  edges:Array<{id:string;source:unknown;target:unknown;label?:string|null}>;
}
export interface Captured {
  refs:Array<{nodeId:string;selector?:Record<string,unknown>;material?:{revision:string};text?:string;label?:string|null;ink?:unknown}>;
  edges:Array<{id:string;source?:unknown;target?:unknown;label?:string|null}>;
}
export function mergeCaptured(previous:Captured, next:Captured):Captured {
  const refs=new Map<string,Captured["refs"][number]>();
  for(const ref of [...previous.refs,...next.refs]){
    const entries=Object.entries(ref.selector??{}).filter(([key])=>key!=="text" || ref.selector?.kind==="text-selection").sort(([a],[b])=>a.localeCompare(b));
    refs.set(JSON.stringify([ref.nodeId,ref.material?.revision??null,entries]),ref);
  }
  const edges=new Map([...previous.edges,...next.edges].map(edge=>[edge.id,edge]));
  return {refs:[...refs.values()],edges:[...edges.values()]};
}
export function combineCanvasSelections(sets:Captured[]) {
  const nodes=new Set<string>(), edges=new Set<string>();
  const anchors=new Map<string,{nodeId:string;selector:Record<string,unknown>;revision?:string}>();
  for(const set of sets) {
    for(const n of set.refs) {
      nodes.add(n.nodeId);
      if(n.selector) {
        const anchor={nodeId:n.nodeId,selector:n.selector,revision:n.material?.revision};
        anchors.set(JSON.stringify(anchor),anchor);
      }
    }
    for(const e of set.edges) edges.add(e.id);
  }
  return {nodes:[...nodes].sort(),edges:[...edges].sort(),anchors:[...anchors.values()]};
}
export const getCanvasBlock=(block:CanvasBlock)=>invoke<CanvasBlock>("canvas_context_read",{projectId:block.hostProjectId,workId:block.workId,blockId:block.blockId});
export function promptWithCanvas(text:string,blocks:CanvasBlock[]) {
  return [text,...blocks.map(b=>JSON.stringify(b))].filter(Boolean).join("\n\n");
}

type Collected = {selection:Captured;block:CanvasBlock};
export const collectedCount = (items:Collected[]) => items.reduce(
  (count,item)=>count+item.selection.refs.length+item.selection.edges.length,0,
);
const baskets=new Map<string,Collected[]>();
const noCollected:Collected[]=[];
export function canvasCollection(slot:string) {
  return baskets.get(slot) ?? noCollected;
}
export function useCanvasCollection(slot:string) {
  return useSyncExternalStore(subscribe,()=>canvasCollection(slot));
}
export function clearCanvasCollection(slot:string) {
  baskets.delete(slot);
  listeners.forEach(fn=>fn());
}

// Collects made on the same committed page can share one block. A new page
// revision always owns its own snapshot, even when all the node IDs match.
export async function freezeSelection(
  scope:{projectId:string;workId:string;pageId:string;pageRevision:number},
  selected:Captured,
  requestId:string,
  prior:Collected[],
  messages:{tooMany:string;changed:string},
) {
  const samePage=(item:Collected)=>item.block.pageId===scope.pageId &&
    item.block.pageRevision===scope.pageRevision && item.block.hostProjectId===scope.projectId &&
    item.block.workId===scope.workId;
  const previous=prior.find(samePage);
  const selection=mergeCaptured(previous?.selection ?? {refs:[],edges:[]},selected);
  const size=selection.refs.length+selection.edges.length;
  if(collectedCount(prior.filter(item=>!samePage(item)))+size>100)throw Error(messages.tooMany);
  if(previous && collectedCount([previous])===size)return prior;
  const block=await invoke<CanvasBlock>("canvas_context_create",{
    ...scope,requestId,selection:combineCanvasSelections([selection]),
  });
  // The editor may receive a publication while its current save is flushing.
  // A frozen reference must still describe the material, annotation and links
  // that the person saw. Never silently attach a replacement version.
  for(const ref of selected.refs) {
    const frozen=block.refs.find(item=>item.nodeId===ref.nodeId);
    if(!frozen || (ref.material && frozen.material?.revision!==ref.material.revision) ||
      ((ref.label??null)!==(frozen.label??null)) ||
      (ref.ink!==undefined && !sameEnd(ref.ink,frozen.ink)) ||
      (!ref.material && !ref.selector && typeof ref.text==="string" &&
        (frozen.text??"")!==Array.from(ref.text).slice(0,4000).join("")))throw Error(messages.changed);
  }
  for(const edge of selected.edges) {
    const frozen=block.edges.find(item=>item.id===edge.id);
    if(!frozen || (edge.label??null)!==(frozen.label??null) ||
      !sameEnd(edge.source,frozen.source) || !sameEnd(edge.target,frozen.target))throw Error(messages.changed);
  }
  const item={selection,block};
  return previous ? prior.map(old=>old===previous?item:old) : [...prior,item];
}
function sameEnd(a:unknown,b:unknown):boolean {
  if(a===b)return true;
  if(a===null || b===null || typeof a!=="object" || typeof b!=="object")return false;
  const x=a as Record<string,unknown>,y=b as Record<string,unknown>;
  return Object.keys(x).length===Object.keys(y).length &&
    Object.entries(x).every(([key,value])=>Object.prototype.hasOwnProperty.call(y,key) && sameEnd(value,y[key]));
}
// Compare-and-set prevents an in-flight freeze from restoring a cleared
// basket, or replacing a collection made concurrently in another panel.
export function updateCanvasCollection(slot:string,previous:Collected[],items:Collected[]) {
  if(canvasCollection(slot)!==previous)return false;
  baskets.set(slot,items);
  listeners.forEach(fn=>fn());
  return true;
}

// Keep pending attachments with the originating pane and native conversation.
// Switching screens does not publish a block or send it to another composer.
const drafts=new Map<string,CanvasBlock[]>();
const listeners=new Set<()=>void>();
const empty:CanvasBlock[]=[];
export function useCanvasDraft(slot?:string){
  return useSyncExternalStore(subscribe,()=>slot?drafts.get(slot)??empty:empty);
}
function subscribe(fn:()=>void){listeners.add(fn);return ()=>{listeners.delete(fn);};}
export function addCanvasBlock(slot:string,block:CanvasBlock){
  const blocks=drafts.get(slot)??[];
  // Re-attaching an identical frozen selection can produce another request
  // receipt. Keep one attachment; new versions or anchors remain distinct.
  if(blocks.some(b=>b.blockId===block.blockId ||
    (b.hostProjectId===block.hostProjectId && b.projectId===block.projectId && b.copyId===block.copyId &&
     b.workId===block.workId && b.pageId===block.pageId && b.pageRevision===block.pageRevision &&
     sameEnd(b.refs,block.refs) && sameEnd(b.edges,block.edges))))return;
  drafts.set(slot,[...blocks,block]);listeners.forEach(fn=>fn());
}
export function removeCanvasBlocks(slot:string,ids:Set<string>){
  const next=(drafts.get(slot)??[]).filter(b=>!ids.has(b.blockId));
  if(next.length)drafts.set(slot,next);else drafts.delete(slot);
  listeners.forEach(fn=>fn());
}
