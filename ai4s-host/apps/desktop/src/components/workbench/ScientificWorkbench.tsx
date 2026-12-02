import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Bot, PanelRightClose } from "lucide-react";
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
  return 390;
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
  const clamp = (next: number) => Math.max(300, Math.min(next, 680, (frame.current?.clientWidth || 960) * .55));
  const { dragValue, handleProps } = useDragDivider({
    value: width,
    compute: ({ x }) => clamp((frame.current?.getBoundingClientRect().right ?? x + width) - x),
    onCommit: commitWidth,
  });

  // A prepared message or a pending permission must be reachable in a
  // collapsed desktop dock. A phone can still switch back to its workspace.
  useEffect(() => {
    if (surface === "agent" || agentNeedsInput) setAgentCollapsed(false);
  }, [surface, agentRequest, agentNeedsInput]);

  const agentOpen = narrow ? surface === "agent" : !agentCollapsed;
  return (
    <div className={css.frame} data-agent-open={agentOpen} style={{ "--agent-width": (dragValue ?? width) + "px" } as CSSProperties} ref={frame} data-testid="scientific-workbench">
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
          aria-label={t("workbench.resizeAgent")} aria-valuemin={300} aria-valuemax={680} aria-valuenow={Math.round(dragValue ?? width)}
          onKeyDown={(e) => {
            if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
            e.preventDefault(); commitWidth(clamp(width + (e.key === "ArrowLeft" ? 24 : -24)));
          }}/>}
        <header className={css.banner}>
          <span className={css.agentIcon}><Bot size={16} strokeWidth={1.6}/></span>
          <strong>{t("workbench.agent")}</strong>
          {agentNeedsInput && <span className={css.attention}/>}
          <button className={css.restore} data-testid="work-agent-hide" onClick={() => {
            setAgentCollapsed(true); setSurface("workspace");
          }} aria-label={t("workbench.hideAgent")} title={t("workbench.hideAgent")}><PanelRightClose size={15}/></button>
        </header>
          {children}
      </aside>
    </div>
  );
}
