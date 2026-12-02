import { useMemo, useRef, useState, type ReactNode } from "react";
import { SelectionAction, useAddWorkSelection, type CodeRange } from "@/components/workbench/WorkSelectionContext";
import hljs from "highlight.js/lib/common";
import { HSCROLL_ATTR } from "@/lib/wheelChain";
import { cn } from "@/lib/cn";
// Token colors are theme-scoped in index.css (.hljs-* on --hl-* variables) —
// a stylesheet import here would hardcode one theme for all three.

interface Props {
  code: string;
  language?: string;
  startLine?: number;
  className?: string;
}

/** Read-only code with a line-number gutter. Scrolls horizontally; no wrapping. */
export function CodeViewer({ code, language, startLine = 1, className }: Props) {
  const html = useMemo(() => {
    try {
      if (language && hljs.getLanguage(language)) {
        return hljs.highlight(code, { language }).value;
      }
      return hljs.highlightAuto(code).value;
    } catch {
      return escapeHtml(code);
    }
  }, [code, language]);

  const lineCount = code.replace(/\n$/, "").split("\n").length;

  const selectable = useAddWorkSelection();
  const source = useRef<HTMLElement>(null);
  const body = (
    <div
      {...{ [HSCROLL_ATTR]: "" }}
      className={cn(
        "flex overflow-x-auto overflow-y-hidden rounded-input bg-surface font-mono text-[12.5px] leading-[1.55]",
        className,
      )}
    >
      <div
        aria-hidden
        className="select-none border-r border-border bg-surface-2 px-3 py-3 text-right text-muted"
      >
        {Array.from({ length: lineCount }, (_, i) => (
          <div key={i}>{startLine + i}</div>
        ))}
      </div>
      <pre className="flex-1 overflow-visible px-4 py-3">
        <code ref={source} className="hljs bg-transparent" dangerouslySetInnerHTML={{ __html: html }} />
      </pre>
    </div>
  );
  if (!selectable) return body;
  return <SelectableSource key={code} body={body} source={source} startLine={startLine} />;
}

function SelectableSource({ body, source, startLine }: {
  body: ReactNode;
  source: { current: HTMLElement | null };
  startLine: number;
}) {
  const [quote, setQuote] = useState<CodeRange | null>(null);
  const capture = () => {
    const root = source.current;
    const selection = root?.ownerDocument.getSelection();
    if (!root || !selection?.rangeCount || selection.isCollapsed) return setQuote(null);
    const range = selection.getRangeAt(0);
    if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return setQuote(null);
    const before = root.ownerDocument.createRange();
    before.selectNodeContents(root);
    before.setEnd(range.startContainer, range.startOffset);
    const prior = before.toString().split("\n");
    const text = range.toString();
    const lines = text.split("\n");
    const first = startLine + prior.length - 1;
    const column = prior[prior.length - 1].length + 1;
    setQuote({ kind: "code-range", startLine: first, startColumn: column,
      endLine: first + lines.length - 1,
      endColumn: lines.length === 1 ? column + text.length : lines[lines.length - 1].length + 1,
      text, edited: false });
  };
  return <div className="flex min-h-0 flex-1 flex-col">
    <div onPointerUp={capture} onKeyUp={capture} className="flex min-h-0 flex-1 flex-col">{body}</div>
    <SelectionAction selection={quote} />
  </div>;
}

function escapeHtml(s: string) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
