import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { MessageSquarePlus, Scan, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { describeWorkSelection, useAddWorkSelection, type WorkSelection } from "./WorkSelectionContext";
import css from "./ImageSelection.module.css";

type Point = { x: number; y: number };
type Roi = Extract<WorkSelection, { kind: "image-roi" }>;

function imagePoint(e: PointerEvent<HTMLImageElement>): Point {
  const img = e.currentTarget;
  const box = img.getBoundingClientRect();
  const fraction = (position: number, start: number, size: number) =>
    Math.max(0, Math.min(1, (position - start) / Math.max(1, size)));
  return { x: fraction(e.clientX, box.left, box.width) * img.naturalWidth,
           y: fraction(e.clientY, box.top, box.height) * img.naturalHeight };
}

export function pixelRegion(a: Point, b: Point, imageWidth: number, imageHeight: number): Roi | null {
  if (!imageWidth || !imageHeight || a.x === b.x || a.y === b.y) return null;
  const x = Math.max(0, Math.floor(Math.min(a.x, b.x)));
  const y = Math.max(0, Math.floor(Math.min(a.y, b.y)));
  const width = Math.min(imageWidth, Math.ceil(Math.max(a.x, b.x))) - x;
  const height = Math.min(imageHeight, Math.ceil(Math.max(a.y, b.y))) - y;
  return width > 0 && height > 0 ? { kind: "image-roi", x, y, width, height, imageWidth, imageHeight } : null;
}

export function ImageSelection({ src, filename }: { src: string; filename: string }) {
  const { t } = useTranslation("inspector");
  const add = useAddWorkSelection();
  const [enabled, setEnabled] = useState(false);
  const [drag, setDrag] = useState<{ start: Point; id: number } | null>(null);
  const [roi, setRoi] = useState<Roi | null>(null);
  const modeButton = useRef<HTMLButtonElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const region = useRef<HTMLDivElement>(null);
  const actions = useRef<HTMLDivElement>(null);
  const showActions = Boolean(add && roi && !drag && enabled);

  useLayoutEffect(() => {
    const host = stage.current, box = region.current, bar = actions.current;
    if (!showActions || !host || !box || !bar) return;
    const place = () => {
      const bounds = host.getBoundingClientRect();
      const selection = box.getBoundingClientRect();
      const gap = 5;
      const below = selection.bottom - bounds.top + gap;
      const above = selection.top - bounds.top - bar.offsetHeight - gap;
      const left = Math.max(0, Math.min(selection.left - bounds.left, host.clientWidth - bar.offsetWidth));
      const top = Math.max(0, Math.min(below + bar.offsetHeight <= host.clientHeight ? below : above,
        host.clientHeight - bar.offsetHeight));
      bar.style.left = left + "px";
      bar.style.top = top + "px";
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(host);
    observer.observe(box);
    observer.observe(bar);
    return () => observer.disconnect();
  }, [showActions, roi]);

  function clearRegion() {
    setDrag(null);
    setRoi(null);
    modeButton.current?.focus({ preventScroll: true });
  }
  function update(e: PointerEvent<HTMLImageElement>) {
    if (!drag || e.pointerId !== drag.id) return;
    setRoi(pixelRegion(drag.start, imagePoint(e), e.currentTarget.naturalWidth, e.currentTarget.naturalHeight));
  }
  return (
    <div onKeyDown={e => {
      if (enabled && e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        clearRegion();
        setEnabled(false);
      }
    }}>
      {add && <div className="flex flex-wrap items-center gap-3 border-b border-border px-3 py-2 text-xs">
        <button ref={modeButton} type="button" aria-pressed={enabled} className="inline-flex items-center gap-1 rounded-input border border-border px-2 py-1"
          onClick={() => { setEnabled(!enabled); setDrag(null); setRoi(null); }}>
          <Scan size={14} aria-hidden />{t("workSelection.roi")}
        </button>
        {enabled && <span className="text-muted">{t("workSelection.roiHint")}</span>}
      </div>}
      <div ref={stage} className="relative flex justify-center p-4">
        <div className="relative w-fit max-w-full self-start">
          <img src={src} alt={filename} draggable={!enabled} className="block max-w-full rounded-sm bg-white shadow-card"
            style={enabled ? { touchAction: "none", cursor: "crosshair" } : undefined}
            onPointerDown={e => {
              if (!enabled || e.button !== 0 || !e.currentTarget.naturalWidth) return;
              e.preventDefault();
              modeButton.current?.focus({ preventScroll: true });
              e.currentTarget.setPointerCapture(e.pointerId);
              setDrag({ start: imagePoint(e), id: e.pointerId }); setRoi(null);
            }}
            onPointerMove={update}
            onPointerUp={e => { if (e.pointerId === drag?.id) { update(e); setDrag(null); } }}
            onPointerCancel={() => { setDrag(null); setRoi(null); }}
          />
          {roi && <div ref={region} aria-hidden className={css.region} style={{
            left: `${100 * roi.x / roi.imageWidth}%`, top: `${100 * roi.y / roi.imageHeight}%`,
            width: `${100 * roi.width / roi.imageWidth}%`, height: `${100 * roi.height / roi.imageHeight}%`,
          }} />}
        </div>
        {showActions && roi && add && <div ref={actions} className={css.actions} role="group" aria-label={t("workSelection.roi")}>
          <span title={describeWorkSelection(roi)} className={css.size}>
            {t("workSelection.roiSize", { width: roi.width, height: roi.height })}
          </span>
          <button type="button" className={css.add} onClick={() => add(roi)} aria-label={t("workSelection.add")}>
            <MessageSquarePlus size={14} aria-hidden />{t("workSelection.roiAdd")}
          </button>
          <button type="button" className={css.clear} onClick={clearRegion} title={t("workSelection.roiClear")}
            aria-label={t("workSelection.roiClear")}><X size={14} aria-hidden /></button>
        </div>}
      </div>
    </div>
  );
}
