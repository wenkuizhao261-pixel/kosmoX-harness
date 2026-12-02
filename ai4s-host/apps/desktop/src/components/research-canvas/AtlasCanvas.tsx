import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  asNodeId,
  createCanvasStore,
  defineNode,
  zoomAtScreenPoint,
  type CameraState,
} from "@canvas-harness/core";
import { Canvas, CanvasProvider } from "@canvas-harness/react";
import { Focus, Hand, Minus, MousePointer2, Plus, Scan } from "lucide-react";
import { useTranslation } from "react-i18next";
import styles from "./AtlasCanvas.module.css";

export type AtlasItem = {
  id: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
  body: ReactNode;
};
type Geometry = { x: number; y: number; w: number; h: number };
type ViewState = { camera?: CameraState; objects?: Record<string, Geometry> };
type Props = {
  boardKey: string;
  title: string;
  items: AtlasItem[];
  testId?: string;
  trail?: ReactNode;
  tools?: ReactNode;
};
const type = "kosmox-navigation";
const pattern = "dots" as const;
const definition = defineNode({
  type,
  view: () => null,
  lod: { minZoomForReact: 0.06, minZoomForPlaceholder: 0.01 },
});
const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const prefix = "kosmox.atlas.view.1.";

function readView(key: string): ViewState {
  try {
    return JSON.parse(localStorage.getItem(prefix + key) || "{}") || {};
  } catch {
    return {};
  }
}

// Dim0's native wrapper listens before React bubbling. Inputs within an object
// own their gestures; the header, background and geometry belong to the canvas.
function InteractiveBody({ item }: { item: AtlasItem }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const block = (ev: Event) => {
      if (ev instanceof WheelEvent && (ev.ctrlKey || ev.metaKey)) return;
      if (
        (ev.target as Element)?.closest?.(
          "button,a,input,textarea,select,summary,[data-board-scroll],[data-atlas-scroll]",
        )
      ) {
        // React click handling is delegated to the outer root. Keep that event intact.
        if (ev.type !== "click") ev.stopPropagation();
      }
    };
    const events = [
      "pointerdown",
      "pointermove",
      "pointerup",
      "pointercancel",
      "dblclick",
      "wheel",
    ];
    for (const event of events) el.addEventListener(event, block);
    return () => {
      for (const event of events) el.removeEventListener(event, block);
    };
  }, []);
  return (
    <div
      ref={ref}
      data-atlas-object={item.id}
      className={styles.object}
      aria-label={item.label}
    >
      {item.body}
    </div>
  );
}

export function AtlasCanvas(props: Props) {
  return <Surface key={props.boardKey} {...props} />;
}

function Surface({ boardKey, title, items, testId, trail, tools }: Props) {
  const { t } = useTranslation("pages");
  const stage = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const readPalette = () => {
    const css = getComputedStyle(document.documentElement);
    return {
      background: css.getPropertyValue("--kx-canvas-paper").trim() || "#eeeff1",
      selection: css.getPropertyValue("--kx-control-ring").trim() || "#8873cf",
    };
  };
  const [palette, setPalette] = useState(readPalette);
  const narrow = width > 0 && width < 760;
  const key = boardKey + (narrow ? ".compact" : ".wide");
  // Separate scene stores preserve desktop and compact geometry independently.
  const store = useMemo(
    () => createCanvasStore({ nodeTypes: [definition] }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key],
  );
  const restored = useMemo(() => readView(key), [key]);
  // Defaults can change while project data loads. Keep personally moved objects
  // where they are, and reflow the rest when cards are inserted or removed.
  const defaults = useMemo(() => new Map<string, Geometry>(), [key]);
  const [tool, setTool] = useState<"select" | "pan">("select");
  const [zoom, setZoom] = useState(1);
  const lookup = new Map(items.map((item) => [item.id, item]));
  const geometry = items.map(({ id, x, y, w, h }) => [id, x, y, w, h]);
  const geometryKey = JSON.stringify(geometry);

  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    const theme = new MutationObserver(() => setPalette(readPalette()));
    theme.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-variant"],
    });
    return () => {
      observer.disconnect();
      theme.disconnect();
    };
  }, []);

  useLayoutEffect(() => {
    if (!width) return;
    let row = 100;
    const wanted = new Set(items.map((item) => item.id));
    store.batch(() => {
      for (const node of store.getAllNodes())
        if (!wanted.has(node.id)) store.removeNode(node.id);
      for (const item of items) {
        const id = asNodeId(item.id);
        const defaultWidth = narrow ? Math.min(item.w, width - 40) : item.w;
        const saved = restored.objects?.[item.id];
        const x = narrow ? 20 : item.x;
        const y = narrow ? row : item.y;
        const existing = store.getNode(id);
        const prev = defaults.get(item.id);
        const followsLayout = prev && existing && existing.x === prev.x && existing.y === prev.y;
        if (!existing)
          store.addNode({
            id,
            type,
            x: saved && finite(saved.x) ? saved.x : x,
            y: saved && finite(saved.y) ? saved.y : y,
            w: defaultWidth,
            h: item.h,
            angle: 0,
            groups: [],
            style: { autoFit: false },
          });
        else if (existing.w !== defaultWidth || existing.h !== item.h || (followsLayout && (existing.x !== x || existing.y !== y)))
          store.updateNode(id, { w: defaultWidth, h: item.h, ...(followsLayout ? {x,y} : {}) });
        defaults.set(item.id,{x,y,w:defaultWidth,h:item.h});
        if (narrow) row += item.h + 26;
      }
    });
    // Changes to row content do not affect the user's own arrangement.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, key, width, geometryKey]);
  useLayoutEffect(() => {
    const c = restored.camera;
    if (c && finite(c.x) && finite(c.y) && finite(c.z) && c.z > 0)
      store.setCamera(c);
    else if (stage.current && !narrow)
      store.setCamera({
        z: Math.max(
          0.72,
          Math.min(1.14, (stage.current.clientWidth - 20) / 1240),
        ),
      });
    setZoom(store.getCamera().z);
    const save = () => {
      const nodes=store.getAllNodes();
      if (!nodes.length) return;
      const objects = Object.fromEntries(nodes.filter(({id,x,y})=>{
        const origin=defaults.get(id);return origin && (origin.x!==x || origin.y!==y);
      }).map(({id,x,y,w,h})=>[id,{x,y,w,h}]));
      try {
        localStorage.setItem(
          prefix + key,
          JSON.stringify({ objects, camera: store.getCamera() }),
        );
      } catch {
        /* personal view */
      }
    };
    let timer: number | undefined;
    const schedule = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(save, 160);
    };
    const camera = store.subscribe("camera", (next) => {
      setZoom(next.z);
      schedule();
    });
    const changes = store.subscribe("change", schedule);
    const flush = () => save();
    window.addEventListener("pagehide", flush);
    return () => {
      camera();
      changes();
      clearTimeout(timer);
      save();
      window.removeEventListener("pagehide", flush);
    };
  }, [key, store, restored, narrow]);
  function fit() {
    const nodes = store.getAllNodes(),
      el = stage.current;
    if (!nodes.length || !el) return;
    const x = Math.min(...nodes.map((n) => n.x)),
      y = Math.min(...nodes.map((n) => n.y));
    const w = Math.max(...nodes.map((n) => n.x + n.w)) - x,
      h = Math.max(...nodes.map((n) => n.y + n.h)) - y;
    const z = Math.max(
      0.1,
      Math.min(
        1.25,
        (el.clientWidth - 64) / Math.max(1, w),
        (el.clientHeight - 160) / Math.max(1, h),
      ),
    );
    store.setCamera({ x: x - 32 / z, y: y - 97 / z, z });
  }
  function changeZoom(factor: number) {
    const el = stage.current;
    if (!el) return;
    const c = store.getCamera();
    store.setCamera(
      zoomAtScreenPoint(c, Math.max(0.1, Math.min(4, c.z * factor)), {
        x: el.clientWidth / 2,
        y: el.clientHeight / 2,
      }),
    );
  }
  return (
    <main
      className={styles.stage}
      ref={stage}
      data-testid={testId}
      data-canvas-scope={boardKey}
    >
      <CanvasProvider store={store} key={key}>
        <Canvas
          tool={tool}
          maxDpr={2}
          background={{
            color: palette.background,
            pattern,
            gap: 24,
          }}
          selectionColor={palette.selection}
          renderCustomNodeView={(id) => {
            const item = lookup.get(id);
            return item ? <InteractiveBody item={item} /> : null;
          }}
        />
      </CanvasProvider>
      <header className={styles.heading}>
        {trail && <nav>{trail}</nav>}
        <h1>{title}</h1>
      </header>
      {tools && <div className={styles.tools}>{tools}</div>}
      <div className={styles.camera} aria-label={t("atlas.view")}>
        <button
          aria-pressed={tool === "select"}
          aria-label={t("atlas.select")}
          onClick={() => setTool("select")}
        >
          <MousePointer2 />
        </button>
        <button
          aria-pressed={tool === "pan"}
          aria-label={t("atlas.pan")}
          onClick={() => setTool("pan")}
        >
          <Hand />
        </button>
        <i />
        <button aria-label={t("atlas.out")} onClick={() => changeZoom(1 / 1.2)}>
          <Minus />
        </button>
        <output>{Math.round(zoom * 100)}%</output>
        <button aria-label={t("atlas.in")} onClick={() => changeZoom(1.2)}>
          <Plus />
        </button>
        <i />
        <button aria-label={t("atlas.fit")} onClick={fit}>
          <Scan />
        </button>
        <button
          aria-label={t("atlas.reset")}
          onClick={() => store.setCamera({ x: 0, y: 0, z: 1 })}
        >
          <Focus />
        </button>
      </div>
    </main>
  );
}
