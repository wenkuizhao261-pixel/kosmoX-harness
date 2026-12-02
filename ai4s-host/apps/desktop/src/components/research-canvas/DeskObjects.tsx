import type { ReactNode } from "react";
import {
  ArrowRight,
  ArrowUpRight,
  GripHorizontal,
  type LucideIcon,
} from "lucide-react";
import styles from "./AtlasCanvas.module.css";

export type Glyph = LucideIcon;
type Tone = "violet" | "leaf" | "sand" | "blue";
export function DeskGroup({
  title,
  icon: Icon,
  tone,
  count,
  children,
  action,
}: {
  title: string;
  icon: Glyph;
  tone: Tone;
  count?: number;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <section className={styles.panel + " " + styles[tone]}>
      <header className={styles.panelHead}>
        <span className={styles.symbol}>
          <Icon />
        </span>
        <h2>{title}</h2>
        {count !== undefined && <span className={styles.count}>{count}</span>}
        <span className={styles.grip}>
          <GripHorizontal />
        </span>
      </header>
      <div className={styles.rows} data-board-scroll="true">
        {children}
      </div>
      {action && <footer className={styles.foot}>{action}</footer>}
    </section>
  );
}
export function DeskRow({
  title,
  detail,
  icon: Icon,
  onOpen,
  projectId,
  workId,
  sessionId,
}: {
  title: string;
  detail?: string;
  icon?: Glyph;
  onOpen?: () => void;
  projectId?: string;
  workId?: string;
  sessionId?: string;
}) {
  const body = (
    <>
      {Icon && <Icon />}
      <span className={styles.rowWords}>
        <strong>{title}</strong>
        {detail && <small>{detail}</small>}
      </span>
      {onOpen && <ArrowUpRight className={styles.go} />}
    </>
  );
  return onOpen ? (
    <button
      type="button"
      className={styles.row}
      onClick={onOpen}
      data-project-id={projectId}
      data-work-id={workId}
      data-session-id={sessionId}
    >
      {body}
    </button>
  ) : (
    <div className={styles.row}>{body}</div>
  );
}
export function Action({
  children,
  onClick,
}: {
  children: ReactNode;
  onClick: () => void;
}) {
  return (
    <button type="button" onClick={onClick}>
      {children}
      <ArrowRight />
    </button>
  );
}
export function Empty({ children }: { children: ReactNode }) {
  return <p className={styles.blank}>{children}</p>;
}
export function Hero({
  icon: Icon,
  label,
  title,
  detail,
  children,
}: {
  icon: Glyph;
  label: string;
  title: string;
  detail?: string;
  children?: ReactNode;
}) {
  return (
    <section className={styles.panel + " " + styles.hero}>
      <header className={styles.panelHead}>
        <span className={styles.symbol}>
          <Icon />
        </span>
        <h2>{label}</h2>
        <span className={styles.grip}>
          <GripHorizontal />
        </span>
      </header>
      <div className={styles.heroBody}>
        <strong>{title}</strong>
        {detail && <p>{detail}</p>}
      </div>
      {children && <footer className={styles.foot}>{children}</footer>}
    </section>
  );
}

export function ResearchObject({
  kind,
  typeLabel,
  name,
  summary,
  meta,
  onOpen,
  projectId,
  workId,
}: {
  kind: "project" | "work";
  typeLabel: string;
  name: string;
  summary: string;
  meta: string;
  onOpen: () => void;
  projectId?: string;
  workId?: string;
}) {
  return (
    <section
      className={
        styles.document +
        " " +
        (kind === "project" ? styles.projectDoc : styles.workDoc)
      }
    >
      <header>
        <span>{typeLabel}</span>
        <GripHorizontal size={15} />
      </header>
      <button
        type="button"
        onClick={onOpen}
        data-project-id={projectId}
        data-work-id={workId}
        aria-label={name}
      >
        <p className={styles.documentProse}>{summary}</p>
        <footer>
          <span>{meta}</span>
          <ArrowUpRight size={15} />
        </footer>
      </button>
      <span className={styles.objectLabel} aria-hidden>
        {name}
      </span>
    </section>
  );
}
