import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { createCanvasStore, type CameraState } from "@canvas-harness/core";
import { Canvas, CanvasProvider, useCamera } from "@canvas-harness/react";
import { BookOpen, Boxes, Files, FlaskConical, FolderOpen, GripHorizontal, Maximize, MessagesSquare, Minus, Plus, Settings } from "lucide-react";
import css from "./ResourceCanvas.module.css";

const resources = {
  files: { label: "items.files", Icon: Files },
  history: { label: "history.pageHeading", Icon: MessagesSquare },
  notebooks: { label: "items.notebooks", Icon: BookOpen },
  projects: { label: "items.projects", Icon: FolderOpen },
  runs: { label: "items.runs", Icon: FlaskConical },
  skills: { label: "items.skills", Icon: Boxes },
  settings: { label: "sidebar.settings", Icon: Settings },
} as const;

type Resource = keyof typeof resources;
type Store = ReturnType<typeof createCanvasStore>;
const initialCamera = { x: 0, y: 0, z: 1 };
const storageKey = (kind:Resource) => "kosmox.resources.camera.v1." + kind;

function createResourceStore(kind: Resource) {
  const store = createCanvasStore({});
  try {
    const camera = JSON.parse(localStorage.getItem(storageKey(kind)) || "null") as CameraState | null;
    if (camera && Number.isFinite(camera.x) && Number.isFinite(camera.y) && camera.z >= 0.25 && camera.z <= 2) {
      store.setCamera(camera);
    }
  } catch { /* A missing saved view opens centered. */ }
  return store;
}

export function ResourceCanvas({ kind, children }: { kind: Resource; children: ReactNode }) {
  const [store] = useState(() => createResourceStore(kind));
  useEffect(() => store.subscribe("camera", camera => {
    try {localStorage.setItem(storageKey(kind), JSON.stringify(camera));} catch { /* View preferences are optional. */ }
  }), [store, kind]);
  return <CanvasProvider store={store}><ResourceSurface kind={kind} store={store}>{children}</ResourceSurface></CanvasProvider>;
}

function ResourceSurface({kind, store, children}: {kind:Resource;store:Store;children:ReactNode}) {
  const {t} = useTranslation("nav");
  const camera = useCamera();
  const readPaper = () => getComputedStyle(document.documentElement).getPropertyValue("--kx-canvas-paper").trim() || "#eeeff1";
  const [paper,setPaper] = useState(readPaper);
  useEffect(()=>{
    const observer = new MutationObserver(()=>setPaper(readPaper()));
    observer.observe(document.documentElement,{attributes:true,attributeFilter:["data-theme","data-variant"]});
    return ()=>observer.disconnect();
  },[]);
  const canvas = useRef<HTMLDivElement>(null);
  const drag = useRef<{id:number; x:number; y:number; camera:CameraState} | null>(null);
  const {label, Icon} = resources[kind];
  const name = t(label);
  function zoom(factor:number) {
    const next = Math.min(2,Math.max(0.25,camera.z*factor));
    const cx = (canvas.current?.clientWidth ?? 0)/2, cy = (canvas.current?.clientHeight ?? 0)/2;
    store.setCamera({x:camera.x+cx/camera.z-cx/next,y:camera.y+cy/camera.z-cy/next,z:next});
  }
  function begin(event:PointerEvent<HTMLDivElement>) {
    if(event.button!==0)return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current={id:event.pointerId,x:event.clientX,y:event.clientY,camera:{...camera}};
  }
  function move(event:PointerEvent<HTMLDivElement>) {
    const start=drag.current;
    if(start?.id!==event.pointerId)return;
    store.setCamera({x:start.camera.x-(event.clientX-start.x)/start.camera.z,y:start.camera.y-(event.clientY-start.y)/start.camera.z});
  }
  return <div ref={canvas} className={css.board} data-testid="resource-canvas" data-resource={kind}>
    <Canvas tool="pan" background={{color:paper,pattern:"dots",gap:24}} />
    <div className={css.world} style={{transform:`translate(${-camera.x*camera.z}px, ${-camera.y*camera.z}px) scale(${camera.z})`}}>
      <section aria-label={name} className={css.sheet}>
        <div className={css.handle} onPointerDown={begin} onPointerMove={move}
          onLostPointerCapture={()=>{drag.current=null;}} title={t("canvasResources.drag")}>
          <Icon size={16}/><span>{name}</span><GripHorizontal size={17} className={css.grip}/>
        </div>
        <div className={css.content}>{children}</div>
      </section>
    </div>
    <div role="group" aria-label={t("canvasResources.view")} className={css.camera}>
      <button aria-label={t("canvasResources.out")} onClick={()=>zoom(1/1.2)} disabled={camera.z<=0.25}><Minus size={15}/></button>
      <span>{Math.round(camera.z*100)}%</span>
      <button aria-label={t("canvasResources.in")} onClick={()=>zoom(1.2)} disabled={camera.z>=2}><Plus size={15}/></button>
      <button aria-label={t("canvasResources.fit")} title={t("canvasResources.fit")} onClick={()=>store.setCamera(initialCamera)}><Maximize size={14}/></button>
    </div>
  </div>;
}
