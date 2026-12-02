import { workFileDigest } from "./workFileBytes";

const automaticPreviewLimit = 8 * 1024 * 1024;
export const projectMaterialLimit = 64 * 1024 * 1024;
const referenceMime = "application/vnd.kosmox.project-file-reference; size=";
const images: Record<string,string> = {png:"image/png",jpg:"image/jpeg",jpeg:"image/jpeg",gif:"image/gif",webp:"image/webp",svg:"image/svg+xml"};
const sheets: Record<string,string> = {csv:"text/csv",tsv:"text/tab-separated-values",xlsx:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"};
type Point = {x:number;y:number};
export const projectUploadAccept = ".png,.jpg,.jpeg,.gif,.webp,.svg,.csv,.tsv,.xlsx,.py,.js,.ts,.tsx,.jsx,.rs,.c,.cpp,.r,.jl,.m,.json,.md,.txt,.yaml,.yml,.toml,.css,.tex,.sh,.ipynb,.pdf,.pptx";

/** Convert viewport coordinates to the actual Dim0 world's transform at drop time. */
export function projectDropPosition(frame: HTMLIFrameElement, client: Point): Point | undefined {
  const host = frame.contentDocument?.querySelector<HTMLElement>("[data-canvas-host]");
  const world = host?.querySelector<HTMLElement>(":scope > canvas + div");
  if (!host || !world || !frame.contentWindow) return;
  const bounds = frame.getBoundingClientRect();
  if (!bounds.width || client.x < bounds.left || client.x > bounds.right || client.y < bounds.top || client.y > bounds.bottom) return;
  const scale = frame.clientWidth / bounds.width;
  const rect = host.getBoundingClientRect();
  const css = frame.contentWindow.getComputedStyle(world).transform;
  const matrix = css === "none" ? new DOMMatrix() : new DOMMatrix(css);
  const point = matrix.inverse().transformPoint({x:(client.x-bounds.left)*scale-rect.left, y:(client.y-bounds.top)*scale-rect.top});
  return Number.isFinite(point.x) && Number.isFinite(point.y) ? {x:point.x,y:point.y} : undefined;
}

export function projectFileMime(path:string) {
  const ext = path.slice(path.lastIndexOf(".")+1).toLowerCase();
  return images[ext] || sheets[ext] || (ext==="pdf" ? "application/pdf" : ext==="pptx" ?
    "application/vnd.openxmlformats-officedocument.presentationml.presentation" : "text/plain");
}

/** The native board persists its material MIME; this representation references the pinned original. */
export function projectMaterialReference(path:string, revision:string, size:number) {
  if(!Number.isSafeInteger(size) || size<0 || size>projectMaterialLimit)throw Error("Invalid project material size.");
  if(size<=automaticPreviewLimit)return;
  if(!/^[a-f0-9]{64}$/.test(revision))throw Error("Invalid project material revision.");
  return {path,revision,mime:referenceMime+size,content:" "};
}

export function projectReferenceSize(mime?:string) {
  if(!mime?.startsWith(referenceMime))return;
  const size=Number(mime.slice(referenceMime.length));
  if(Number.isSafeInteger(size) && size>automaticPreviewLimit && size<=projectMaterialLimit)return size;
}

export async function projectMaterial(path:string, bytes:ArrayBuffer, expected?:string) {
  const revision = await workFileDigest(bytes);
  if (expected && revision !== expected) throw Error("The material changed before it was placed.");
  const reference=projectMaterialReference(path,revision,bytes.byteLength);
  if(reference)return reference;
  const ext = path.slice(path.lastIndexOf(".")+1).toLowerCase();
  const mime = projectFileMime(path);
  if (images[ext]) {
    const url = await new Promise<string>((resolve,reject)=>{
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(Error("Image unavailable."));
      reader.readAsDataURL(new Blob([bytes],{type:mime}));
    });
    return {path,revision,mime,url};
  }
  // The native node carries the immutable source binding. Its reader opens
  // the pinned bytes in place, including full worksheets and PDF documents.
  return {path,revision,mime,content:" "};
}

export interface ProjectSelection {
  nodeId:string;
  label?:string;
  text?:string;
  material?:{path:string;revision:string};
  selector?:Record<string,unknown>;
}

export async function selectionExcerpt(ref:ProjectSelection, read:(file:{path:string;revision:string})=>Promise<ArrayBuffer>) {
  if(!ref.material || !ref.selector)return ref.text || ref.label || "";
  const selection=ref.selector;
  if(typeof selection.text==="string")return selection.text;
  if(!["table-cell","table-range","xlsx-range"].includes(String(selection.kind)))return JSON.stringify(selection);
  const {materialSheets}=await import("./boardTable");
  const sheets=await materialSheets(await read(ref.material),ref.material.path);
  const sheet=selection.sheet?sheets.find(s=>s.name===selection.sheet):sheets[0];
  if(!sheet)throw Error("Worksheet unavailable in this material version.");
  const offset=selection.kind==="xlsx-range"?1:0;
  const firstRow=Number(selection.row??selection.firstRow)-offset,lastRow=Number(selection.row??selection.lastRow)-offset;
  const firstColumn=Number(selection.column??selection.firstColumn)-1,lastColumn=Number(selection.column??selection.lastColumn)-1;
  if(![firstRow,lastRow,firstColumn,lastColumn].every(Number.isSafeInteger) || firstRow<0 || firstColumn<0 ||
    lastRow<firstRow || lastColumn<firstColumn || lastRow>=sheet.rows || lastColumn>=sheet.columns)throw Error("Selection unavailable in this material version.");
  if((lastRow-firstRow+1)*(lastColumn-firstColumn+1)>144)throw Error("Select a smaller range to include its values.");
  const rows:string[]=[];
  for(let row=firstRow;row<=lastRow;row++){
    const values:string[]=[];
    for(let column=firstColumn;column<=lastColumn;column++)values.push(sheet.cell(row,column));
    rows.push(values.join("\t"));
  }
  return rows.join("\n");
}
