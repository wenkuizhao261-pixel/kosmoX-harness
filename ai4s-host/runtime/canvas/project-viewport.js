// The underlying board provides its own gestures, selection and scene layout.
// Store only the viewer's personal camera/selection, outside the shared page.
import { getProjectCanvasStore } from "./assets/board-B7ZWykeA.js";

const query = new URLSearchParams(location.search);
const boardKey = query.get("workId"), pageId = query.get("pageId");
const viewKey = "kosmox.project.viewport.v1." + JSON.stringify([boardKey, pageId]);

function installOverlayGuides() {
  const frame=window.frameElement;
  if(!frame?.parentElement)return;
  // The iframe cannot inherit shell CSS. Observe the actual unobscured rectangle
  // in its parent and expose CSS pixels to Dim0 without resizing its renderer.
  const guide=frame.ownerDocument.createElement("i");
  guide.setAttribute("aria-hidden","true");
  guide.style.cssText="position:absolute;visibility:hidden;pointer-events:none;inset:var(--kx-overlay-top,0px) var(--kx-overlay-right,0px) 0 var(--kx-overlay-left,0px)";
  frame.parentElement.appendChild(guide);
  const style=document.createElement("style");
  style.textContent=`
    [data-coachmark=toolbar] {
      left:calc((100% + var(--left) - var(--right)) / 2)!important;
      top:var(--toolbar-top)!important; max-width:calc(100% - var(--left) - var(--right) - 12px);
    }
    html[data-compact-tools] [data-coachmark=toolbar] { overflow-x:auto; overflow-y:hidden; scrollbar-width:thin; }
    .absolute:has(> div > button[aria-label="Reset zoom to 100%"]) {
      left:calc(var(--left) + 12px)!important; bottom:40px!important;
    }
    div[style*="bottom: 16px"][style*="right: 16px"]:has(>canvas) {
      right:calc(var(--right) + 12px)!important; bottom:40px!important;
    }`;
  document.head.appendChild(style);
  function measure(){
    const left=guide.offsetLeft, top=guide.offsetTop;
    const right=Math.max(0,frame.clientWidth-left-guide.offsetWidth);
    const root=document.documentElement;
    root.style.setProperty("--left",left+"px");
    root.style.setProperty("--right",right+"px");
    root.style.setProperty("--toolbar-top",top+92+"px");
    root.toggleAttribute("data-compact-tools",guide.offsetWidth<600);
  }
  const observer=new ResizeObserver(measure);
  observer.observe(guide);observer.observe(frame);measure();
  const cleanup=()=>{observer.disconnect();guide.remove();};
  addEventListener("pagehide",cleanup,{once:true});
  return guide;
}
const guide=window.parent!==window && boardKey?.startsWith("project-") && pageId ? installOverlayGuides() : null;

function bind() {
  if (window.kosmoxProjectAddResearch) return;
  const store = getProjectCanvasStore();
  if (!store) return;
  // The original board's placement grid starts at the physical window edge.
  // The project host can instead request a free spot in the visible workspace.
  window.kosmoxProjectFreeSpot = () => {
    if(!guide)return undefined;
    const camera=store.getCamera();
    const left=camera.x+(guide.offsetLeft+18)/camera.z;
    const right=left+Math.max(1,(guide.offsetWidth-36)/camera.z);
    const top=camera.y+(guide.offsetTop+152)/camera.z;
    const nodes=store.getAllNodes().sort((a,b)=>a.y-b.y || a.x-b.x);
    let x=left,y=top;
    for(let i=0;i<=nodes.length;i++){
      const hits=nodes.filter(n=>x<n.x+n.w+20 && x+480>n.x-20 && y<n.y+n.h+20 && y+365>n.y-20);
      if(!hits.length)break;
      const next=Math.max(...hits.map(n=>n.x+n.w+24));
      if(next+480<=right)x=next;
      else { x=left;y=Math.max(...hits.map(n=>n.y+n.h+24)); }
    }
    return {x,y};
  };
  function center(node) {
    store.setSelection([node.id]);
    let tries=0;
    const measure=()=>{
      const host=document.querySelector("[data-canvas-host]");
      if (!host?.clientWidth || !host.clientHeight) {
        if (++tries<25) requestAnimationFrame(measure);
        return;
      }
      const z=store.getCamera().z;
      const middleX=guide?guide.offsetLeft+guide.offsetWidth/2:host.clientWidth/2;
      const middleY=guide?(guide.offsetTop+140+host.clientHeight-54)/2:host.clientHeight/2;
      store.setCamera({x:node.x+node.w/2-middleX/z,y:node.y+node.h/2-middleY/z,z});
    };
    measure();
  }
  const matchesResearch=(n,ref)=>{
    const r=n.data?.properties?.kosmoxDomain;
    return !!r && ["projectId","copyId","workId","kind","id","revision"].every(key=>r[key]===ref[key]);
  };
  window.kosmoxProjectResearch = (ref,move) => {
    const nodes=store.getAllNodes().filter(n=>matchesResearch(n,ref));
    if(nodes.length!==1)return false;
    if(move)center(nodes[0]);
    return true;
  };
  window.kosmoxProjectAddResearch = (ref,title,text) => {
    if(query.get("readonly")==="1" || ref.copyId!==boardKey.slice("project-".length) || ref.schema!=="kosmox.domain-ref/1" ||
        ![ref.workId,ref.id,ref.kind,title,text].every(v=>typeof v==="string" && v.length>0) ||
        title.length+text.length>20000)throw Error("Invalid research reference.");
    const existing=store.getAllNodes().filter(n=>matchesResearch(n,ref));
    if(existing.length){center(existing[0]);return;}
    const camera=store.getCamera();
    const content=title+(text===title?"":"\n"+text);
    const w=390,h=Math.max(116,44+content.split("\n").length*28);
    const spot=window.kosmoxProjectFreeSpot();
    const x=spot?.x??camera.x+48/camera.z;
    let y=spot?.y??camera.y+88/camera.z;
    const nodes=store.getAllNodes().sort((a,b)=>a.y-b.y);
    for(const n of nodes)if(x<n.x+n.w+16 && x+w+16>n.x && y<n.y+n.h+16 && y+h+16>n.y)y=n.y+n.h+24;
    const id=crypto.randomUUID();
    store.addNode({id,type:"rect",x,y,w,h,angle:0,groups:[],
      content,style:{},
      data:{noteType:"note",styleType:"rectangle",version:1,graphUid:id,label:{markdown:title},properties:{kosmoxDomain:ref}}});
    const n=store.getNode(id);if(n)center(n);
  };
  window.kosmoxProjectDomainRefs = ids=>ids.map(id=>store.getNode(id)?.data?.properties?.kosmoxDomain ?? null);
  const notifySelection = () => {
    const ids = store.getSelection();
    const ref = ids.length===1 ? store.getNode(ids[0])?.data?.properties?.kosmoxDomain : null;
    parent.postMessage({channel:"kosmox.project-board",type:"selected-source",workId:boardKey,pageId,ref:ref ?? null},location.origin);
  };
  store.subscribe("selection",notifySelection);
  notifySelection();
  window.kosmoxProjectPan = (dx,dy,zoom) => {
    const camera=store.getCamera();
    if(!Number.isFinite(dx) || !Number.isFinite(dy))return;
    if(Number.isFinite(zoom) && zoom>0){
      const z=Math.max(.1,Math.min(8,camera.z*zoom));
      store.setCamera({z,x:camera.x+dx*(1/camera.z-1/z),y:camera.y+dy*(1/camera.z-1/z)});
    }else store.setCamera({x:camera.x+dx/camera.z,y:camera.y+dy/camera.z});
  };
  // A source may be placed repeatedly. Only identify a destination when the
  // fixed version and name select exactly one visible project placement.
  window.kosmoxProjectPlacement = (name, revision, move) => {
    if (typeof name !== "string" || !/^[a-f0-9]{64}$/.test(revision)) return false;
    const candidates = store.getAllNodes().filter(node => {
      const source = node.data?.properties?.kosmoxSource;
      return source?.revision === revision &&
        (source.path === name || source.path?.split("/").pop() === name);
    });
    if (candidates.length !== 1) return false;
    if (move) center(candidates[0]);
    return true;
  };
  try {
    const saved = JSON.parse(localStorage.getItem(viewKey) || "null");
    const camera = saved?.camera;
    if (camera && Number.isFinite(camera.x) && Number.isFinite(camera.y) &&
        Number.isFinite(camera.z) && camera.z > 0 && camera.z <= 32) store.setCamera(camera);
    if (Array.isArray(saved?.selection))
      store.setSelection(saved.selection.filter(id => typeof id === "string" && (store.getNode(id) || store.getEdge(id))).slice(0,100));
  } catch { /* Storage may be unavailable in a private profile. */ }
  let timer;
  function save() {
    clearTimeout(timer);
    try { localStorage.setItem(viewKey, JSON.stringify({camera:store.getCamera(),selection:store.getSelection().slice(0,100)})); } catch {}
  }
  const schedule = () => { clearTimeout(timer); timer = setTimeout(save,160); };
  const stopCamera = store.subscribe("camera",schedule), stopSelection = store.subscribe("selection",schedule);
  addEventListener("pagehide", () => {save();stopCamera();stopSelection();}, {once:true});
}
if (window.parent !== window && boardKey?.startsWith("project-") && pageId) {
  // The host binds only after Dim0 has hydrated the saved page.
  window.kosmoxProjectBind = bind;
  parent.postMessage({channel:"kosmox.project-board",type:"request-ready",workId:boardKey,pageId},location.origin);
}
