import { invoke } from "@tauri-apps/api/core";
import type { ExecResult } from "./kernel";
import { formatExecResult } from "./kernel";

interface Input {projectId:string;workId:string;path:string;revision:string;position:number;bytes:ArrayBuffer}
export type Part = {title:string;objectId:string;mime:string;url?:string;content?:string;language?:string};

async function pngUrl(data:ArrayBuffer) {
  return await new Promise<string>((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(String(reader.result));
    reader.onerror=()=>reject(reader.error);
    reader.readAsDataURL(new Blob([data],{type:"image/png"}));
  });
}

export async function projectSlide(bytes:ArrayBuffer,position:number) {
  const [{init},{toPng},{normalizePptxForPreview}]=await Promise.all([import("pptx-preview"),import("html-to-image"),import("./pptx")]);
  const parent=document.createElement("div");
  parent.style.cssText="position:fixed;inset:auto auto 0 -20000px;width:960px;pointer-events:none";
  document.body.appendChild(parent);
  const deck=init(parent,{width:960,mode:"list"});
  try {
    await deck.preview(await normalizePptxForPreview(bytes));
    if(position>deck.slideCount)throw Error("Slide number exceeds the deck length.");
    const slide=deck.wrapper.children.item(position-1);
    if(!(slide instanceof HTMLElement))throw Error("Slide could not be displayed.");
    await Promise.all([...slide.querySelectorAll("img")].map(im=>im.decode().catch(()=>undefined)));
    return {count:deck.slideCount,url:await toPng(slide,{pixelRatio:1,skipFonts:true,backgroundColor:"white",style:{margin:"0",boxShadow:"none"}})};
  }finally{deck.destroy();parent.remove();}
}

export async function documentPart(input:Input,run=false):Promise<Part>{
  const {projectId,workId,path,revision,position,bytes}=input;
  if(!Number.isSafeInteger(position)||position<1)throw Error("Choose a positive page or cell number.");
  const file=path.split("/").pop()!;
  const locator=crypto.randomUUID();
  if(path.toLowerCase().endsWith(".pdf")){
    const rendered=await invoke<ArrayBuffer>("canvas_pdf_render",{projectId,workId,path,revision,page:position});
    return {title:file+" · "+position,objectId:`kx-part:pdf:${position}:${locator}`,mime:"image/png",url:await pngUrl(rendered)};
  }
  if(path.toLowerCase().endsWith(".pptx")){
    return {title:file+" · "+position,objectId:`kx-part:pptx:${position}:${locator}`,mime:"image/png",url:(await projectSlide(bytes,position)).url};
  }
  const doc=JSON.parse(new TextDecoder().decode(bytes));
  const cell=doc.cells?.[position-1];
  if(!cell || !["code","markdown","raw"].includes(cell.cell_type))throw Error("Notebook cell unavailable.");
  const code=Array.isArray(cell.source)?cell.source.join(""):cell.source;
  if(typeof code!=="string")throw Error("Cell has no source.");
  const label=file+" · "+position+(cell.id?" · "+cell.id:"");
  const language=cell.cell_type==="code"?(doc.metadata?.kernelspec?.language||doc.metadata?.language_info?.name||"python"):"markdown";
  if(!run)return {title:label,objectId:`kx-part:ipynb:${position}:${locator}`,mime:"text/plain",content:code,language};
  const execution=await invoke<{runId:string;result:ExecResult}>("canvas_notebook_run",{projectId,workId,path,revision,position,cellId:cell.id??null});
  const output=formatExecResult(execution.result);
  return {title:label+" · "+(execution.result.ok?"✓":"×"),objectId:`kx-part:output:${position}:${execution.runId}`,
    mime:"text/plain",content:output||"(no output)",language:"text"};
}
