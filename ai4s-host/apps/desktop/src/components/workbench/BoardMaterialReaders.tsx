import sheetStyles from "./board-reader.css?inline";
import { useEffect, useState, useRef, type RefObject } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { materialSheets, type BoardSheet } from "@/lib/boardTable";

type Range = Record<string, unknown>;
type Choose = (range: Range | null) => void;
type Cell = [number, number];
export type TraceRow = {
  kind: string;
  text: string;
  messageId?: string;
  turn: number;
  truncated?: boolean;
};
type Binding = {
  path?: string;
  revision?: string;
  objectId?: string;
  sessionId?: string;
  runtime?: string;
  rows?: TraceRow[];
  totalRows?: number;
};
type ReaderElement = HTMLElement & { kxText?: string };
const ROW = 25,
  COL = 112;
function letters(i: number) {
  let label = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26))
    label = String.fromCharCode(65 + ((n - 1) % 26)) + label;
  return label;
}
function Grid({ sheets, choose }: { sheets: BoardSheet[]; choose: Choose }) {
  const { t } = useTranslation("session");
  const [sheetIndex, setSheet] = useState(0),
    sheet = sheets[sheetIndex];
  const scroll = useRef<HTMLDivElement>(null),
    drag = useRef<Cell | null>(null),
    anchor = useRef<Cell | null>(null);
  const [offset, setOffset] = useState<Cell>([0, 0]),
    [range, setRange] = useState<number[]>();
  const [jump, setJump] = useState("");
  if (!sheet)
    return (
      <span role="status">
        {t("workCanvas.emptySheet", { defaultValue: "Empty worksheet" })}
      </span>
    );
  const update = (a: Cell, b: Cell) => {
    const r0 = Math.min(a[0], b[0]),
      c0 = Math.min(a[1], b[1]),
      r1 = Math.max(a[0], b[0]),
      c1 = Math.max(a[1], b[1]);
    setRange([r0, c0, r1, c1]);
    choose(
      sheet.name
        ? {
            kind: "xlsx-range",
            sheet: sheet.name,
            firstRow: r0 + 1,
            lastRow: r1 + 1,
            firstColumn: c0 + 1,
            lastColumn: c1 + 1,
          }
        : r0 === r1 && c0 === c1
          ? { kind: "table-cell", row: r0, column: c0 + 1 }
          : {
              kind: "table-range",
              firstRow: r0,
              lastRow: r1,
              firstColumn: c0 + 1,
              lastColumn: c1 + 1,
            },
    );
  };
  const nr = Math.min(
    Math.ceil((scroll.current?.clientHeight || 320) / ROW) + 3,
    sheet.rows - offset[0],
  );
  const nc = Math.min(
    Math.ceil((scroll.current?.clientWidth || 520) / COL) + 3,
    sheet.columns - offset[1],
  );
  const cols = Array.from({ length: Math.max(0, nc) }, (_, j) => offset[1] + j);
  return (
    <>
      <div className="kx-reader-tools">
        {sheet.name && (
          <select
            aria-label={t("workCanvas.worksheet", {
              defaultValue: "Worksheet",
            })}
            value={sheetIndex}
            onChange={(e) => {
              setSheet(Number(e.target.value));
              setRange(undefined);
              drag.current = null;
              anchor.current = null;
              choose(null);
              scroll.current?.scrollTo(0, 0);
            }}
          >
            {sheets.map((s, i) => (
              <option key={s.name} value={i}>
                {s.name}
              </option>
            ))}
          </select>
        )}
        <span>
          {sheet.rows} × {sheet.columns}
        </span>
        <input
          type="number"
          min={1}
          max={sheet.rows}
          placeholder={t("workCanvas.jumpRow", { defaultValue: "Go to row" })}
          value={jump}
          onChange={(e) => setJump(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && Number.isInteger(+jump) && +jump > 0)
              scroll.current?.scrollTo({
                top: (Math.min(+jump, sheet.rows) - 1) * ROW,
              });
          }}
        />
      </div>
      <div
        className="kx-scroll"
        ref={scroll}
        onScroll={(e) => {
          const el = e.currentTarget;
          setOffset([
            Math.min(sheet.rows - 1, Math.floor(el.scrollTop / ROW)),
            Math.min(sheet.columns - 1, Math.floor(el.scrollLeft / COL)),
          ]);
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
      >
        <div
          style={{
            height: (sheet.rows + 1) * ROW,
            width: sheet.columns * COL,
            position: "relative",
          }}
        >
          <div className="kx-column-head" style={{ height: ROW }}>
            {cols.map((c) => (
              <span key={c} style={{ left: c * COL, width: COL }}>
                {letters(c)}
              </span>
            ))}
          </div>
          {Array.from({ length: Math.max(0, nr) }, (_, i) => offset[0] + i).map(
            (r) => (
              <div
                key={r}
                style={{
                  position: "absolute",
                  top: (r + 1) * ROW,
                  height: ROW,
                }}
              >
                {cols.map((c) => (
                  <div
                    role="gridcell"
                    key={c}
                    data-row={r + 1}
                    data-column={c + 1}
                    aria-label={letters(c) + (r + 1)}
                    className="kx-grid-cell"
                    aria-selected={
                      !!range &&
                      r >= range[0] &&
                      r <= range[2] &&
                      c >= range[1] &&
                      c <= range[3]
                    }
                    style={{ left: c * COL, width: COL, height: ROW }}
                    title={sheet.cell(r, c)}
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      e.preventDefault();
                      const at: Cell = [r, c];
                      drag.current =
                        e.shiftKey && anchor.current ? anchor.current : at;
                      anchor.current = drag.current;
                      update(drag.current, at);
                    }}
                    onPointerEnter={(e) => {
                      if (drag.current && e.buttons & 1)
                        update(drag.current, [r, c]);
                    }}
                  >
                    {sheet.cell(r, c)}
                  </div>
                ))}
              </div>
            ),
          )}
        </div>
      </div>
    </>
  );
}
function Trace({ rows, choose }: { rows: TraceRow[]; choose: Choose }) {
  const first = useRef(0);
  const [selection, setSelection] = useState<number[]>([]);
  return (
    <div className="kx-scroll">
      {rows.map((r, i) => (
        <button
          type="button"
          key={i}
          className="kx-trace-row"
          aria-pressed={i >= selection[0] && i <= selection[1]}
          onClick={(e) => {
            if (!e.shiftKey) first.current = i;
            const start = Math.min(i, first.current),
              end = Math.max(i, first.current);
            setSelection([start, end]);
            choose({ kind: "trace-range", start, end });
          }}
        >
          <small>
            {r.turn} · {r.kind}
          </small>
          <span>
            {r.text}
            {r.truncated ? " …" : ""}
          </span>
        </button>
      ))}
    </div>
  );
}
function Reader({
  el,
  b,
  projectId,
  workId,
  choose,
  hold,
  open,
}: {
  el: ReaderElement;
  b: Binding;
  projectId: string;
  workId: string;
  choose: Choose;
  hold: () => void;
  open?: () => void;
}) {
  const { t } = useTranslation("session");
  const [data, setData] = useState<{
    sheets?: BoardSheet[];
    text?: string;
    error?: string;
  }>({});
  const [picked, setPicked] = useState(false);
  const [folded, setFolded] = useState(false);
  const currentRange = useRef<Range | null>(null);
  const chooseRange = (r: Range | null) => {
    currentRange.current = r;
    setPicked(!!r);
    choose(r);
  };
  const path = b.path,
    rev = b.revision,
    nodeText = el.kxText;
  useEffect(() => {
    let live = true;
    setData({});
    setPicked(false);
    if (!b.sessionId && path && rev) {
      if (nodeText !== undefined) setData({ text: nodeText });
      else
        void invoke<ArrayBuffer>("canvas_material_revision_read", {
          projectId,
          workId,
          path,
          revision: rev,
        })
          .then(async (bytes) =>
            /\.(csv|tsv|xlsx)$/i.test(path)
              ? { sheets: await materialSheets(bytes, path) }
              : {
                  text: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
                },
          )
          .then((result) => {
            if (live) setData(result);
          })
          .catch((e) => {
            if (live) setData({ error: String(e) });
          });
    }
    return () => {
      live = false;
    };
  }, [projectId, workId, path, rev, nodeText, b.sessionId]);
  useEffect(() => {
    // Native board listens on its canvas host. Keep a wheel inside the material, including at its edge.
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) e.stopPropagation();
    };
    el.addEventListener("wheel", wheel, { passive: true });
    return () => el.removeEventListener("wheel", wheel);
  }, [el]);
  return (
    <div
      className="kx-reader"
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <style>{sheetStyles}</style>
      {open && (
        <button type="button" className="kx-reader-tools" onClick={open}>
          {t("workCanvas.openDetails", { defaultValue: "Open details" })} ↗
        </button>
      )}
      {b.sessionId && (
        <button
          type="button"
          className="kx-reader-tools"
          onClick={() => setFolded((v) => !v)}
        >
          {folded ? "▸" : "▾"} {b.runtime} ·{" "}
          {t("workCanvas.traceSnapshot", { defaultValue: "Snapshot" })} ·{" "}
          {b.rows?.length}/{b.totalRows ?? b.rows?.length}
        </button>
      )}
      {data.error ? (
        <p role="alert">{data.error}</p>
      ) : b.rows ? (
        folded ? null : (
          <Trace rows={b.rows} choose={chooseRange} />
        )
      ) : data.sheets ? (
        <Grid sheets={data.sheets} choose={chooseRange} />
      ) : data.text !== undefined ? (
        <textarea
          aria-label={path}
          readOnly
          wrap="off"
          value={data.text}
          onFocus={() => chooseRange(null)}
          onSelect={(e) => {
            const a = e.currentTarget;
            const { selectionStart: start, selectionEnd: end } = a;
            if (end !== start)
              chooseRange({
                kind: "code-range",
                start,
                end,
                text: a.value.slice(start, end),
              });
          }}
        />
      ) : (
        <span>…</span>
      )}
      {picked && (
        <button
          type="button"
          className="kx-reader-tools"
          onClick={() => {
            choose(currentRange.current);
            hold();
          }}
        >
          {t("workCanvas.holdSelection")}
        </button>
      )}
    </div>
  );
}
export function BoardMaterialReaders({
  frame,
  ready,
  projectId,
  workId,
  post,
  hold,
  open,
}: {
  frame: RefObject<HTMLIFrameElement>;
  ready: boolean;
  projectId: string;
  workId: string;
  post: (m: Record<string, unknown>) => void;
  hold: () => void;
  open?: (binding: Binding) => void;
}) {
  const [mounts, setMounts] = useState<ReaderElement[]>([]);
  useEffect(() => {
    const win = frame.current?.contentWindow,
      doc = frame.current?.contentDocument;
    if (!ready || !win || !doc) {
      setMounts([]);
      return;
    }
    let raf = 0;
    const refresh = () => {
      win.cancelAnimationFrame(raf);
      raf = win.requestAnimationFrame(() =>
        setMounts(
          Array.from(
            doc.querySelectorAll<ReaderElement>(
              "[data-kx-reader][data-kx-binding]",
            ),
          ),
        ),
      );
    };
    refresh();
    win.addEventListener("kx-reader-mounts", refresh);
    return () => {
      win.cancelAnimationFrame(raf);
      win.removeEventListener("kx-reader-mounts", refresh);
    };
  }, [frame, ready, projectId, workId]);
  return (
    <>
      {mounts.map((el) => {
        let binding: Binding;
        try {
          binding = JSON.parse(el.dataset.kxBinding!);
        } catch {
          return null;
        }
        const id = el.dataset.kxReader!;
        const focus = (value: Range | null) =>
          post({
            channel: "kosmox.dim0/v1",
            type: "focus-reader",
            id: crypto.randomUUID(),
            focus: { nodeId: id, value },
          });
        return createPortal(
          <Reader
            key={binding.revision || id}
            el={el}
            b={binding}
            projectId={projectId}
            workId={workId}
            choose={focus}
            hold={hold}
            open={open ? () => open(binding) : undefined}
          />,
          el,
          id,
        );
      })}
    </>
  );
}
