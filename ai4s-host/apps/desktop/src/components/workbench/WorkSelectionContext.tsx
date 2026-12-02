import { createContext, useContext, type ReactNode } from "react";
import { MessageSquarePlus } from "lucide-react";
import { useTranslation } from "react-i18next";

export type WorkSelection =
  | { kind: "image-roi"; x: number; y: number; width: number; height: number; imageWidth: number; imageHeight: number }
  | { kind: "chart-range"; xAxis: string; series: string[]; min: number; max: number; edited?: boolean }
  | { kind: "code-range"; startLine: number; startColumn: number; endLine: number; endColumn: number; text: string; edited: boolean };

export type CodeRange = Extract<WorkSelection, { kind: "code-range" }>;
type AddSelection = (selection: WorkSelection, displayedRevision?: string) => void;
const SelectionContext = createContext<AddSelection | undefined>(undefined);

export function WorkSelectionProvider({ children, onAdd }: { children: ReactNode; onAdd?: AddSelection }) {
  return <SelectionContext.Provider value={onAdd}>{children}</SelectionContext.Provider>;
}

export function useAddWorkSelection() {
  return useContext(SelectionContext);
}

/** Portable coordinates. Pixel bounds and code end positions are exclusive. */
export function describeWorkSelection(selection: WorkSelection): string {
  if (selection.kind === "image-roi") {
    const { x, y, width, height, imageWidth, imageHeight } = selection;
    return `ROI · x=[${x}, ${x + width}) y=[${y}, ${y + height}) px · ${imageWidth} × ${imageHeight} px · origin=top-left`;
  }
  if (selection.kind === "chart-range") {
    return `${selection.xAxis} ∈ [${selection.min}, ${selection.max}] · ${selection.series.join(", ")}${selection.edited ? " · unsaved preview" : ""}`;
  }
  return `L${selection.startLine}:${selection.startColumn}–L${selection.endLine}:${selection.endColumn} (end exclusive)${selection.edited ? " · unsaved editor text" : ""}\n${selection.text}`;
}


export function SelectionAction({ selection }: { selection: WorkSelection | null }) {
  const add = useAddWorkSelection();
  const { t } = useTranslation("inspector");
  if (!add) return null;
  const summary = selection?.kind === "code-range" ? t("workSelection.lineRange", { first: selection.startLine, last: selection.endLine }) : selection && describeWorkSelection(selection);
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-border bg-surface px-3 py-1.5 text-xs text-muted">
      {summary && <span className="min-w-0 flex-1 truncate" title={summary}>{summary}</span>}
      <button
        type="button"
        disabled={!selection}
        className="ml-auto inline-flex items-center gap-1.5 rounded-input border border-border px-2 py-1 text-text enabled:hover:bg-surface-2 disabled:opacity-50"
        onPointerDown={event => event.preventDefault()}
        onClick={() => { if (selection) add(selection); }}
      >
        <MessageSquarePlus size={13} aria-hidden />{t("workSelection.add")}
      </button>

    </div>
  );
}
