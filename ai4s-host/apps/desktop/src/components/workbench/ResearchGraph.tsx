import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
} from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowUpRight,
  BookOpen,
  Box,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  File,
  GitBranch,
  ListTree,
  MessageSquare,
  Minus,
  Plus,
  RotateCcw,
  Waypoints,
  X,
} from "lucide-react";
import { loadWorkFileBytes, workFileDigest } from "@/lib/workFileBytes";
import type { ResearchWork } from "@/lib/kosmoxResearch";
import {
  buildResearchMap,
  CARD_HEIGHT,
  CARD_WIDTH,
  labels,
  layoutMap,
  visibleMap,
  type GraphNode,
  type GraphOpenTarget,
  type Point,
  type ResearchMap,
} from "./researchGraphModel";
import css from "./ResearchGraph.module.css";

export type { GraphOpenTarget } from "./researchGraphModel";

interface GraphProps {
  projectId: string;
  work: ResearchWork;
  onOpen: (target: GraphOpenTarget) => void;
  onDiscuss?: (text: string) => void;
  truncated?: boolean;
}

const ICONS = {
  question: Waypoints,
  step: GitBranch,
  run: Box,
  artifact: File,
  decision: CheckCheck,
  note: BookOpen,
};
const TEXT = {
  en: {
    graph: "Research graph",
    details: "Record details",
    open: "Open view",
    draft: "Add to chat draft",
    more: "Show evidence",
    less: "Group evidence",
    fold: "Fold branch",
    unfold: "Expand branch",
    zoomIn: "Zoom in",
    zoomOut: "Zoom out",
    arrange: "Auto-arrange",
    partial: "Some records could not be shown.",
    missing: "This record is unavailable in the current Work.",
    at: "Recorded",
    close: "Close details",
    related: "Related records",
    session: "Open linked session trace",
    digest: "Revision",
    work: "Work",
    record: "Record",
    info: "Record and links",
    menu: "Node actions",
    issues: "This Work has no recorded research steps yet.",
    refs: "Referenced records",
    untitled: "Research",
  },
  zh: {
    graph: "研究图谱",
    details: "记录详情",
    open: "打开视图",
    draft: "加入对话草稿",
    more: "展开依据",
    less: "收拢依据",
    fold: "折叠分支",
    unfold: "展开分支",
    zoomIn: "放大",
    zoomOut: "缩小",
    arrange: "自动布局",
    partial: "部分研究记录暂不可见。",
    missing: "当前 Work 中的这条记录暂不可用。",
    at: "记录时间",
    close: "关闭详情",
    related: "关联记录",
    session: "打开关联会话轨迹",
    digest: "修订",
    work: "研究工作",
    record: "记录",
    info: "记录与关系",
    menu: "节点操作",
    issues: "这项工作还没有记录研究步骤。",
    refs: "引用记录",
    untitled: "研究",
  },
};
type Copy = typeof TEXT.en;
type Layout = {
  positions: Record<string, Point>;
  folded: string[];
  expanded: string[];
  zoom: number;
};
const emptyLayout = (): Layout => ({
  positions: {},
  folded: [],
  expanded: [],
  zoom: 1,
});
function readLayout(key: string): Layout {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || "null");
    if (!raw || typeof raw !== "object") return emptyLayout();
    const positions: Record<string, Point> = {};
    for (const [id, value] of Object.entries(raw.positions ?? {})) {
      const p = value as Point;
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y))
        positions[id] = {
          x: Math.max(0, Math.min(16000, p.x)),
          y: Math.max(0, Math.min(16000, p.y)),
        };
    }
    return {
      positions,
      folded: Array.isArray(raw.folded)
        ? raw.folded.filter((v: unknown) => typeof v === "string")
        : [],
      expanded: Array.isArray(raw.expanded)
        ? raw.expanded.filter((v: unknown) => typeof v === "string")
        : [],
      zoom: Number.isFinite(raw.zoom)
        ? Math.max(0.4, Math.min(2, raw.zoom))
        : 1,
    };
  } catch {
    return emptyLayout();
  }
}

function Thumbnail({
  projectId,
  node,
}: {
  projectId: string;
  node: GraphNode;
}) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    let url: string | undefined;
    setSrc(null);
    const ext = node.title.split(".").pop()?.toLowerCase();
    const mime: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
    if (node.preview && node.revision && ext && mime[ext]) {
      const revision = node.revision;
      void loadWorkFileBytes(node.preview, `project:${projectId}`, undefined, abort.signal)
        .then(async ({ bytes }) => {
          if (await workFileDigest(bytes) !== revision || abort.signal.aborted) return;
          url = URL.createObjectURL(new Blob([bytes], { type: mime[ext] }));
          setSrc(url);
        }).catch(() => {});
    }
    return () => { abort.abort(); if (url) URL.revokeObjectURL(url); };
  }, [node.preview, node.revision, node.title, projectId]);
  return src ? (
    <img className={css.thumbnail} src={src} alt="" draggable={false} />
  ) : null;
}

function reference(
  projectId: string,
  work: ResearchWork,
  node: GraphNode,
  t: Copy,
) {
  return [
    `${t.work} · ${work.title}`,
    `Project ID · ${projectId}`,
    `Work ID · ${work.id}`,
    `${node.label} · ${node.title}`,
    `${t.record} · ${node.id}`,
    node.at,
    node.revision ? `${t.digest} · ${node.revision}` : "",
    node.detail,
    ...node.fields.map(([label, value]) => label + " · " + value),
  ]
    .filter(Boolean)
    .join("\n");
}

function Details({
  projectId,
  work,
  model,
  node,
  zh,
  onDiscuss,
  onOpen,
  onSelect,
  onClose,
  inline = false,
}: GraphProps & {
  model: ResearchMap;
  node: GraphNode;
  zh: boolean;
  onSelect: (id: string) => void;
  onClose?: () => void;
  inline?: boolean;
}) {
  const t = zh ? TEXT.zh : TEXT.en;
  const terms = labels(zh);
  const neighbors = model.edges.filter(
    (e) => e.from === node.id || e.to === node.id,
  );
  const Icon = ICONS[node.kind];
  return (
    <section
      className={inline ? css.details : css.record}
      aria-label={t.details}
    >
      <div className={css.detailHeading}>
        <span>
          <Icon size={14} />
          {node.label}
        </span>
        {onClose && (
          <button aria-label={t.close} onClick={onClose}>
            <X size={15} />
          </button>
        )}
      </div>
      <h3>{node.title}</h3>
      {node.detail && node.detail !== node.title && <p>{node.detail}</p>}
      {node.preview && <Thumbnail projectId={projectId} node={node} />}
      <dl>
        {node.at && (
          <>
            <dt>{t.at}</dt>
            <dd>{new Date(node.at).toLocaleString(zh ? "zh-CN" : "en")}</dd>
          </>
        )}
        {node.revision && (
          <>
            <dt>{t.digest}</dt>
            <dd className={css.mono}>{node.revision}</dd>
          </>
        )}
        {node.fields
          .filter(([, value]) => value !== node.detail)
          .map(([label, value], i) => (
            <div className={css.field} key={i}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
      </dl>
      <div className={css.actions}>
        {(inline || node.target.kind !== "record") && (
          <button onClick={() => onOpen(node.target)}>
            <ArrowUpRight size={14} />
            {t.open}
          </button>
        )}
        {onDiscuss && (
          <button
            onClick={() => onDiscuss(reference(projectId, work, node, t))}
          >
            <MessageSquare size={14} />
            {t.draft}
          </button>
        )}
        {node.trace && (
          <button onClick={() => node.trace && onOpen(node.trace)}>
            {t.session}
          </button>
        )}
      </div>
      {neighbors.length > 0 && (
        <>
          <h4>{t.related}</h4>
          <div className={css.connections}>
            {neighbors.map((e) => {
              const outgoing = e.from === node.id;
              const other = model.nodes.find(
                (n) => n.id === (outgoing ? e.to : e.from),
              );
              return (
                other && (
                  <button
                    key={[e.from, e.to, e.relation].join("/")}
                    onClick={() => onSelect(other.id)}
                  >
                    <span>
                      {outgoing ? "→ " : "← "}
                      {terms[e.relation]}
                    </span>{" "}
                    {other.title}
                  </button>
                )
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}

export function ResearchGraphRecord(props: GraphProps & { nodeId: string }) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh"),
    t = zh ? TEXT.zh : TEXT.en;
  const model = useMemo(
    () => buildResearchMap(props.work, zh),
    [props.work, zh],
  );
  const node = model.nodes.find((n) => n.id === props.nodeId);
  if (!node)
    return (
      <div className={css.record} role="status">
        {t.missing}
      </div>
    );
  return (
    <Details
      {...props}
      model={model}
      node={node}
      zh={zh}
      onSelect={(id) => {
        const other = model.nodes.find((n) => n.id === id);
        if (other)
          props.onOpen({ kind: "record", nodeId: id, title: other.title });
      }}
    />
  );
}

export function ResearchGraph(props: GraphProps) {
  return <GraphView key={props.projectId + ":" + props.work.id} {...props} />;
}

function GraphView(props: GraphProps) {
  const { projectId, work, onOpen, truncated } = props;
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh"),
    t = zh ? TEXT.zh : TEXT.en;
  const terms = labels(zh);
  const cacheKey = "kosmox.researchGraph.1:" + projectId + ":" + work.id;
  const [layout, setLayout] = useState(() => readLayout(cacheKey));
  const [selected, select] = useState<string | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  const [draftPosition, setDraftPosition] = useState<{
    id: string;
    point: Point;
  } | null>(null);
  const gesture = useRef<{
    id: string;
    start: Point;
    point: Point;
    moved: boolean;
  } | null>(null);
  const ignoreClick = useRef(false);
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    x: number;
    y: number;
    left: number;
    top: number;
  } | null>(null);
  const arrowId = useId().replace(/:/g, "");
  useEffect(() => {
    try {
      localStorage.setItem(cacheKey, JSON.stringify(layout));
    } catch {
      /* Transient view still works. */
    }
  }, [cacheKey, layout]);
  const model = useMemo(() => buildResearchMap(work, zh), [work, zh]);
  const view = useMemo(
    () => visibleMap(model, new Set(layout.expanded), new Set(layout.folded)),
    [model, layout.expanded, layout.folded],
  );
  const auto = useMemo(() => layoutMap(view.nodes, view.edges), [view]);
  const point = (id: string) =>
    draftPosition?.id === id
      ? draftPosition.point
      : layout.positions[id] || auto[id] || { x: 0, y: 0 };
  const width = Math.max(
    340,
    ...view.nodes.map((n) => point(n.id).x + CARD_WIDTH + 30),
  );
  const height = Math.max(
    220,
    ...view.nodes.map((n) => point(n.id).y + CARD_HEIGHT + 40),
  );
  const active = model.nodes.find((n) => n.id === selected);
  function toggle(key: "folded" | "expanded", id: string) {
    setLayout((old) => ({
      ...old,
      [key]: old[key].includes(id)
        ? old[key].filter((x) => x !== id)
        : [...old[key], id],
    }));
  }
  function changeZoom(delta: number) {
    setLayout((l) => ({
      ...l,
      zoom: Math.round(Math.max(0.4, Math.min(2, l.zoom + delta)) * 100) / 100,
    }));
  }
  function nodeDown(event: PointerEvent<HTMLButtonElement>, node: GraphNode) {
    if (event.button !== 0 || event.pointerType === "touch") return;
    gesture.current = {
      id: node.id,
      start: { x: event.clientX, y: event.clientY },
      point: point(node.id),
      moved: false,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }
  function nodeMove(event: PointerEvent<HTMLButtonElement>) {
    const g = gesture.current;
    if (!g) return;
    const dx = event.clientX - g.start.x,
      dy = event.clientY - g.start.y;
    if (!g.moved && Math.abs(dx) + Math.abs(dy) < 5) return;
    g.moved = true;
    setDraftPosition({
      id: g.id,
      point: {
        x: Math.max(0, g.point.x + dx / layout.zoom),
        y: Math.max(0, g.point.y + dy / layout.zoom),
      },
    });
  }
  function nodeUp() {
    const g = gesture.current;
    if (g?.moved && draftPosition) {
      const location = draftPosition.point;
      setLayout((l) => ({
        ...l,
        positions: { ...l.positions, [g.id]: location },
      }));
      ignoreClick.current = true;
    }
    setDraftPosition(null);
    gesture.current = null;
  }
  function show(id: string) {
    select(id);
    setSelectedEdge(null);
  }
  const edgeKey = (from: string, to: string) => from + " / " + to;
  const edge = view.edges.find((e) => edgeKey(e.from, e.to) === selectedEdge);
  return (
    <section className={css.graph} aria-label={t.graph}>
      <div className={css.toolbar}>
        <strong>
          <Waypoints size={15} />
          {t.graph}
        </strong>
        <button
          aria-label={t.zoomOut}
          title={t.zoomOut}
          disabled={layout.zoom <= 0.4}
          onClick={() => changeZoom(-0.15)}
        >
          <Minus size={14} />
        </button>
        <span>{Math.round(layout.zoom * 100)}%</span>
        <button
          aria-label={t.zoomIn}
          title={t.zoomIn}
          disabled={layout.zoom >= 2}
          onClick={() => changeZoom(0.15)}
        >
          <Plus size={14} />
        </button>
        <button
          title={t.arrange}
          aria-label={t.arrange}
          onClick={() => setLayout((l) => ({ ...l, positions: {}, zoom: 1 }))}
        >
          <RotateCcw size={14} />
        </button>
      </div>
      {truncated && (
        <div role="status" className={css.hint}>
          {t.partial}
        </div>
      )}
      <div
        className={css.scroll}
        ref={viewport}
        onPointerDown={(e) => {
          if (
            e.button !== 0 ||
            e.pointerType === "touch" ||
            (e.target as Element).closest("button,path")
          )
            return;
          const el = viewport.current;
          if (!el) return;
          drag.current = {
            x: e.clientX,
            y: e.clientY,
            left: el.scrollLeft,
            top: el.scrollTop,
          };
          e.currentTarget.setPointerCapture?.(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (drag.current && viewport.current) {
            viewport.current.scrollLeft =
              drag.current.left - e.clientX + drag.current.x;
            viewport.current.scrollTop =
              drag.current.top - e.clientY + drag.current.y;
          }
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
      >
        <div
          style={{ width: width * layout.zoom, height: height * layout.zoom }}
        >
          <div
            className={css.board}
            style={{ width, height, transform: "scale(" + layout.zoom + ")" }}
          >
            <svg
              className={css.edges}
              width={width}
              height={height}
              aria-label={t.related}
            >
              <defs>
                <marker
                  id={arrowId}
                  markerWidth="7"
                  markerHeight="7"
                  refX="6"
                  refY="3.5"
                  orient="auto"
                >
                  <path d="M0 0 L7 3.5 L0 7" fill="var(--muted)" />
                </marker>
              </defs>
              {view.edges.map((e) => {
                const a = point(e.from),
                  b = point(e.to),
                  x = a.x + CARD_WIDTH,
                  y = a.y + CARD_HEIGHT / 2,
                  endY = b.y + CARD_HEIGHT / 2;
                const bend = Math.max(26, Math.abs(b.x - x) / 2);
                const d = `M${x},${y} C${x + bend},${y} ${b.x - bend},${endY} ${b.x},${endY}`;
                const key = edgeKey(e.from, e.to);
                const hi =
                  e.from === selected ||
                  e.to === selected ||
                  selectedEdge === key;
                return (
                  <g key={key + e.relation} className={hi ? css.hotEdge : ""}>
                    <path
                      d={d}
                      className={css.line}
                      strokeDasharray={
                        e.relation === "revises" ? "6 4" : undefined
                      }
                      markerEnd={"url(#" + arrowId + ")"}
                    />
                    <path
                      d={d}
                      className={css.hit}
                      role="button"
                      tabIndex={0}
                      aria-label={
                        terms[e.relation] +
                        " · " +
                        model.nodes.find((n) => n.id === e.to)?.title
                      }
                      onClick={() => {
                        select(null);
                        setSelectedEdge(key);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          select(null);
                          setSelectedEdge(key);
                        }
                      }}
                    >
                      <title>{terms[e.relation]}</title>
                    </path>
                  </g>
                );
              })}
            </svg>
            {view.nodes.map((n) => {
              const pos = point(n.id),
                Icon = ICONS[n.kind];
              const nearby =
                selected &&
                view.edges.some(
                  (e) =>
                    (e.from === selected && e.to === n.id) ||
                    (e.to === selected && e.from === n.id),
                );
              return (
                <div
                  key={n.id}
                  className={css.item}
                  style={{
                    left: pos.x,
                    top: pos.y,
                    width: CARD_WIDTH,
                    height: CARD_HEIGHT,
                  }}
                >
                  <button
                    aria-pressed={selected === n.id}
                    aria-label={n.label + " · " + n.title}
                    data-related={!!nearby || undefined}
                    className={css.card}
                    onPointerDown={(e) => nodeDown(e, n)}
                    onPointerMove={nodeMove}
                    onPointerUp={nodeUp}
                    onPointerCancel={() => {
                      gesture.current = null;
                      setDraftPosition(null);
                    }}
                    onClick={() => {
                      if (ignoreClick.current) {
                        ignoreClick.current = false;
                        return;
                      }
                      show(n.id);
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      show(n.id);
                    }}
                    onDoubleClick={() => onOpen(n.target)}
                  >
                    <span className={css.type}>
                      <Icon size={13} />
                      {n.label}
                    </span>
                    <strong>{n.title}</strong>
                    {n.preview ? (
                      <Thumbnail projectId={projectId} node={n} />
                    ) : (
                      <span className={css.blurb}>{n.detail}</span>
                    )}
                  </button>
                  {(model.groups.has(n.id) ||
                    view.edges.some((e) => e.from === n.id) ||
                    layout.folded.includes(n.id)) && (
                    <div className={css.disclosures}>
                      {model.groups.has(n.id) && (
                        <button
                          aria-label={
                            (layout.expanded.includes(n.id) ? t.less : t.more) +
                            " · " +
                            n.title
                          }
                          aria-expanded={layout.expanded.includes(n.id)}
                          onClick={() => toggle("expanded", n.id)}
                        >
                          <ListTree size={13} />
                          {model.groups.get(n.id)?.length}
                        </button>
                      )}
                      {(view.edges.some((e) => e.from === n.id) ||
                        layout.folded.includes(n.id)) && (
                        <button
                          aria-expanded={!layout.folded.includes(n.id)}
                          aria-label={
                            (layout.folded.includes(n.id) ? t.unfold : t.fold) +
                            " · " +
                            n.title
                          }
                          onClick={() => toggle("folded", n.id)}
                        >
                          {layout.folded.includes(n.id) ? (
                            <ChevronRight size={13} />
                          ) : (
                            <ChevronDown size={13} />
                          )}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
        {model.nodes.length === 1 && <p className={css.hint}>{t.issues}</p>}
      </div>
      {active && (
        <Details
          {...props}
          model={model}
          zh={zh}
          node={active}
          inline
          onSelect={show}
          onClose={() => select(null)}
        />
      )}
      {edge && (
        <div className={css.edgeInfo}>
          <span>
            {model.nodes.find((n) => n.id === edge.from)?.title} →{" "}
            <b>{terms[edge.relation]}</b> →{" "}
            {model.nodes.find((n) => n.id === edge.to)?.title}
          </span>
          <button aria-label={t.close} onClick={() => setSelectedEdge(null)}>
            <X size={15} />
          </button>
        </div>
      )}
    </section>
  );
}
