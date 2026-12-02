import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Bot, PanelLeftClose } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useCompactWidth } from "@/lib/useCompactWidth";
import { useDragDivider } from "@/lib/useDragDivider";
import css from "./ScientificWorkbench.module.css";

export type WorkbenchSurface = "workspace" | "agent";

interface Props {
  projectName?: string;
  surface: WorkbenchSurface;
  agentRequest: number;
  setSurface: (surface: WorkbenchSurface) => void;
  content: ReactNode;
  children: ReactNode;
  laidOut: boolean;
  agentNeedsInput: boolean;
}

function loadAgentWidth(): number {
  try {
    const saved = Number(localStorage.getItem("kosmox.workbench.agentWidth"));
    if (saved >= 300 && saved <= 680) return saved;
  } catch { /* The default also works in a private web context. */ }
  return 372;
}

/** The research view and the native conversation keep independent scroll and
 * focus, including on a narrow screen where one surface is shown at a time. */
export function ScientificWorkbench({
  surface, agentRequest, setSurface,
  content, children, laidOut, agentNeedsInput,
}: Props) {
  const { t } = useTranslation("session");
  const frame = useRef<HTMLDivElement>(null);
  const narrow = useCompactWidth(frame, 780, laidOut);
  const [width, setWidth] = useState(loadAgentWidth);
  const [agentCollapsed, setAgentCollapsed] = useState(false);
  const commitWidth = (next: number) => {
    setWidth(next);
    try { localStorage.setItem("kosmox.workbench.agentWidth", String(next)); } catch { /* optional */ }
  };
  const widthLimit = () => Math.min(680, (frame.current?.clientWidth || 1360) / 2);
  const clamp = (next: number) => Math.max(300, Math.min(next, widthLimit()));
  const { dragValue, handleProps } = useDragDivider({
    value: width,
    compute: ({ x }) => {
      const el = frame.current;
      if (!el) return width;
      const bounds = el.getBoundingClientRect();
      // Account for application zoom. The divider sits at the outer edge of
      // the floating sheet, 16 CSS pixels from the workspace origin.
      const scale = bounds.width / (el.clientWidth || bounds.width);
      const rtl = getComputedStyle(el).direction === "rtl";
      const distance = rtl ? bounds.right - x : x - bounds.left;
      return clamp(distance / (scale || 1) - 16);
    },
    onCommit: commitWidth,
  });

  // A prepared message or a pending permission must be reachable in a
  // collapsed desktop dock. A phone can still switch back to its workspace.
  useEffect(() => {
    if (surface === "agent" || agentNeedsInput) setAgentCollapsed(false);
  }, [surface, agentRequest, agentNeedsInput]);

  const agentOpen = narrow ? surface === "agent" : !agentCollapsed;
  return (
    <div className={css.frame} data-agent-open={agentOpen} data-compact={narrow} style={{ "--agent-width": (dragValue ?? width) + "px" } as CSSProperties} ref={frame} data-testid="scientific-workbench">
      <section className={css.workspace} aria-label={t("workbench.workspace")}>
        {content}
      </section>
      {!agentOpen && <button className={css.wake} data-testid="work-agent-open"
        aria-label={t("workbench.openAgent")} onClick={() => {
          setAgentCollapsed(false); setSurface("agent");
        }}>
        <Bot size={17}/>{t("workbench.agent")}{agentNeedsInput && <span className={css.attention}/>}
      </button>}
      <aside className={css.agent} data-testid="work-agent-panel" hidden={!agentOpen}
        aria-label={t("workbench.agent")}>
        {!narrow && <div {...handleProps} className={css.divider} tabIndex={0} role="separator" aria-orientation="vertical"
          aria-label={t("workbench.resizeAgent")} aria-valuemin={300} aria-valuemax={widthLimit()} aria-valuenow={Math.round(clamp(dragValue ?? width))}
          onKeyDown={(e) => {
            if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
            e.preventDefault();
            const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
            commitWidth(clamp(clamp(width) + ((e.key === "ArrowRight") !== rtl ? 24 : -24)));
          }}/>}
        <header className={css.banner}>
          <span className={css.agentIcon}><Bot size={16} strokeWidth={1.6}/></span>
          <strong>{t("workbench.agent")}</strong>
          {agentNeedsInput && <span className={css.attention}/>}
          <button className={css.restore} data-testid="work-agent-hide" onClick={() => {
            setAgentCollapsed(true); setSurface("workspace");
          }} aria-label={t("workbench.hideAgent")} title={t("workbench.hideAgent")}><PanelLeftClose size={16}/></button>
        </header>
          {children}
      </aside>
    </div>
  );
}
