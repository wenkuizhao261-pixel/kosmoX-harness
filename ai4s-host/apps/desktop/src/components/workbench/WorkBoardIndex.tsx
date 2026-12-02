import { useEffect, useState, type PointerEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { ArrowUpRight, Box, FolderOpen, GitFork, GripHorizontal, Layers3, ListChecks, Route, X } from "lucide-react";
import type { ResearchWork } from "@/lib/kosmoxResearch";
import type { WorkView } from "./workViewState";

interface Props {
  frame: RefObject<HTMLIFrameElement>;
  ready: boolean;
  projectId: string;
  work: ResearchWork;
  sessionId?: string;
  sessionTitle?: string;
  pageId: string;
  open: (view: WorkView) => void;
  openResources: () => void;
  onTrace: () => void;
  onPlace: () => void;
}

// This is a read-only projection of Work records into the camera's world layer.
// The board archive remains the user's material, links, and annotations.
const indexStyle = `
  .kx-work-index{pointer-events:auto;position:absolute;width:230px;color:var(--card-foreground,#29332f);font-family:inherit;font-size:13px;line-height:1.35}
  .kx-work-index *{box-sizing:border-box}
  .kx-work-index>section{border:1px solid color-mix(in srgb,currentColor 18%,transparent);border-radius:13px;background:var(--card,#fcfcf9);box-shadow:0 3px 10px #16291d0d;overflow:hidden}
  .kx-work-index button{appearance:none;color:inherit;text-align:left;cursor:pointer;margin:0;border:0;font:inherit}
  .kx-work-index header{display:flex;align-items:center;gap:8px;padding:6px 9px;background:color-mix(in srgb,currentColor 4%,transparent)}
  .kx-work-index .kx-grip{flex:1;display:flex;gap:7px;align-items:center;padding:3px 0;cursor:grab;touch-action:none;color:var(--muted-foreground,#647268);font-size:11px}
  .kx-work-index .kx-row{display:grid;grid-template-columns:20px 1fr 13px;align-items:center;gap:7px;width:100%;background:transparent;padding:8px 10px}
  .kx-work-index .kx-row:hover,.kx-work-index .kx-row:focus-visible{background:color-mix(in srgb,currentColor 6%,transparent)}
  .kx-work-index .kx-row+.kx-row{border-top:1px solid color-mix(in srgb,currentColor 10%,transparent)}
  .kx-work-index .kx-row strong,.kx-work-index .kx-row small{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .kx-work-index .kx-row strong{font-size:12px;font-weight:600}
  .kx-work-index .kx-row small{font-size:11px;color:var(--muted-foreground,#647268)}
  .kx-work-index footer{display:flex;border-top:1px solid color-mix(in srgb,currentColor 10%,transparent);gap:2px;padding:3px;}
  .kx-work-index footer button{flex:1;display:flex;align-items:center;gap:5px;padding:6px;border-radius:6px;background:transparent;font-size:11px;white-space:nowrap}
  .kx-work-index footer button:hover,.kx-work-index footer button:focus-visible{background:color-mix(in srgb,currentColor 6%,transparent)}
  .kx-work-index .kx-peek{border:1px solid color-mix(in srgb,currentColor 16%,transparent);display:inline-flex;align-items:center;gap:6px;border-radius:99px;padding:4px 9px;background:var(--card,#fcfcf9);font-size:11px}
`;

export function WorkBoardIndex({ frame, ready, projectId, work, sessionId, sessionTitle, pageId, open, openResources, onTrace, onPlace }: Props) {
  const { t } = useTranslation("session");
  const [mount, setMount] = useState<HTMLElement>();
  const [closed, setClosed] = useState(false);
  const [position, setPosition] = useState({ x: 24, y: 64 });
  const storageKey = "kosmox.work.index.v1." + projectId + "." + work.id + "." + pageId;
  useEffect(()=>{
    const focus=()=>{
      if(!ready || !frame.current?.getBoundingClientRect().width || !mount?.parentElement)return;
      const world=mount.parentElement;
      const box=world.getBoundingClientRect(),scale=world.offsetWidth ? box.width/world.offsetWidth : 1;
      const next={x:(24-box.left)/(scale||1),y:(64-box.top)/(scale||1)};
      setClosed(false);setPosition(next);save(next.x,next.y,false);
    };
    window.addEventListener("kosmox:focus-work-index",focus);
    return ()=>window.removeEventListener("kosmox:focus-work-index",focus);
  },[ready,mount,storageKey,frame]);
  useEffect(() => {
    if (!ready) { setMount(undefined); return; }
    const doc = frame.current?.contentDocument;
    // canvas-harness 0.2.1 uses this transformed overlay for its native DOM nodes.
    const world = doc?.querySelector<HTMLElement>("[data-canvas-host] > canvas + div");
    if (!world) return;
    const el = doc!.createElement("div");
    world.appendChild(el);
    let initial = { x: 24, y: 64 };
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || "null");
      if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) initial = saved;
      setClosed(saved?.closed === true);
    } catch { setClosed(false); }
    setPosition(initial);
    setMount(el);
    return () => { setMount(undefined); el.remove(); };
  }, [ready, frame, storageKey]);

  function save(x: number, y: number, collapsed: boolean) {
    try { localStorage.setItem(storageKey, JSON.stringify({x, y, closed: collapsed})); } catch { /* personal layout is optional */ }
  }
  function toggle() { setClosed(!closed); save(position.x, position.y, !closed); }
  function startDrag(event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) return;
    event.stopPropagation();
    const handle = event.currentTarget;
    const scale = handle.getBoundingClientRect().width / handle.offsetWidth || 1;
    const start = { x: event.clientX, y: event.clientY };
    const origin = position;
    let last = origin;
    handle.setPointerCapture(event.pointerId);
    const move = (e: globalThis.PointerEvent) => {
      last = { x: origin.x + (e.clientX - start.x) / scale, y: origin.y + (e.clientY - start.y) / scale };
      setPosition(last);
    };
    const end = () => {
      save(last.x, last.y, false);
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("lostpointercapture", end);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("lostpointercapture", end);
  }
  if (!mount) return null;
  const observation = work.headline?.statement || work.focus;
  return createPortal(
    <div className="kx-work-index" style={{left:position.x,top:position.y}} data-testid="work-board-index"
      onPointerDown={e=>e.stopPropagation()} onPointerUp={e=>e.stopPropagation()}
      onClick={e=>e.stopPropagation()} onDoubleClick={e=>e.stopPropagation()} onKeyDown={e=>e.stopPropagation()}>
      <style>{indexStyle}</style>
      {closed ? <button className="kx-peek" onClick={toggle}><Layers3 size={13}/>{t("workbench.workIndex")}</button>
        : <section>
          <header>
            <button type="button" className="kx-grip" aria-label={t("workbench.moveIndex")} title={t("workbench.moveIndex")} onPointerDown={startDrag}
              onKeyDown={e=>{
                const dx=e.key==="ArrowLeft"?-12:e.key==="ArrowRight"?12:0;
                const dy=e.key==="ArrowUp"?-12:e.key==="ArrowDown"?12:0;
                if (!dx && !dy) return;
                e.preventDefault(); setPosition({x:position.x+dx,y:position.y+dy});save(position.x+dx,position.y+dy,false);
              }}><GripHorizontal size={14}/>{t("workbench.workIndex")}</button>
            <button onClick={toggle} aria-label={t("workbench.foldIndex")}><X size={12}/></button>
          </header>
          <button className="kx-row" onClick={()=>open({kind:"overview"})}><ListChecks size={16}/>
            <span><strong>{t("workState.title")}</strong></span><ArrowUpRight size={12}/></button>
          <button className="kx-row" onClick={()=>open({kind:"graph"})}><GitFork size={16}/>
            <span><strong>{t("viewWorkspace.graph")}</strong>{observation && <small title={observation}>{observation}</small>}</span><ArrowUpRight size={12}/></button>
          <button className="kx-row" onClick={()=>open({kind:"steps"})}><Route size={16}/>
            <span><strong>{t("researchSteps.title")}</strong></span><ArrowUpRight size={12}/></button>
          <button className="kx-row" onClick={onPlace}><Layers3 size={16}/><span><strong>{t("domainCanvas.place")}</strong></span><ArrowUpRight size={12}/></button>
          <button className="kx-row" onClick={()=>window.dispatchEvent(new CustomEvent("kosmox:open-operation",{detail:{projectId,workId:work.id}}))}><Box size={16}/>
            <span><strong>{t("workOperation.open",{defaultValue:"Operations"})}</strong></span><ArrowUpRight size={12}/></button>
          {sessionId && <button className="kx-row" onClick={onTrace}><Route size={16}/>
            <span><strong>{t("workbench.trajectory")}</strong><small>{sessionTitle || sessionId}</small></span><ArrowUpRight size={12}/></button>}
          <footer>
            <button onClick={()=>open({kind:"materials"})}><FolderOpen size={13}/>{t("workbench.files")}</button>
            <button onClick={openResources}><Box size={13}/>{t("workbench.resources")}</button>
          </footer>
        </section>}
    </div>, mount);
}
