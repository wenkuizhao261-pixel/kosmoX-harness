import { Children, useEffect, useMemo, useState, type ReactNode } from "react";
import { Canvas, CanvasProvider } from "@canvas-harness/react";
import { createCanvasStore } from "@canvas-harness/core";
import { ArrowRight, ChevronDown, ChevronRight, Layers } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import styles from "./OverviewSheet.module.css";

const paperTool = "select" as const;
const paperPattern = "dots" as const;
const brand = "KosmoX";

/** Keep the same Dim0 paper underneath a stable, scrollable document.
 * Camera preferences belong to editable boards, not the overview. */
function OverviewPaper() {
  const store = useMemo(() => createCanvasStore({}), []);
  const readPaper = () =>
    getComputedStyle(document.documentElement)
      .getPropertyValue("--kx-canvas-paper")
      .trim() || "#eeeff1";
  const [paper, setPaper] = useState(readPaper);
  useEffect(() => {
    const observer = new MutationObserver(() => setPaper(readPaper()));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-variant"],
    });
    return () => observer.disconnect();
  }, []);
  return (
    <div className={styles.paper} aria-hidden="true">
      <CanvasProvider store={store}>
        <Canvas
          tool={paperTool}
          background={{ color: paper, pattern: paperPattern, gap: 24 }}
        />
      </CanvasProvider>
    </div>
  );
}

export function OverviewSheet({
  projectId,
  title,
  action,
  children,
}: {
  projectId?: string;
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation(["pages", "nav"]);
  return (
    <main
      className={styles.board}
      data-testid={
        projectId ? "research-project-canvas" : "research-home-canvas"
      }
      data-layout="structured"
      data-canvas-scope={projectId ? "project:" + projectId : "home"}
    >
      <OverviewPaper />
      <div className={styles.scroll} key={projectId || "home"}>
        <div className={styles.page}>
          <nav
            className={styles.trail}
            aria-label={t("pages:research.workspace")}
          >
            <Layers size={14} />
            <Link to="/">{brand}</Link>
            <ChevronRight size={12} />
            <span>
              {projectId
                ? t("nav:items.projects")
                : t("pages:research.workspace")}
            </span>
          </nav>
          <header className={styles.heading}>
            <h1>{title}</h1>
            {action}
          </header>
          {children}
        </div>
      </div>
    </main>
  );
}

export function OverviewList({
  id,
  title,
  icon,
  children,
  action,
  empty,
  initial = 5,
}: {
  id: string;
  title: string;
  icon: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  empty?: ReactNode;
  initial?: number;
}) {
  const { t } = useTranslation("pages");
  const [limit, setLimit] = useState(initial);
  const rows = Children.toArray(children);
  return (
    <section className={styles.section} data-overview-section={id}>
      <header className={styles.listHeader}>
        {icon}
        <h2>{title}</h2>
        <span>{rows.length}</span>
        {action}
      </header>
      {rows.length ? (
        <div className={styles.list}>{rows.slice(0, limit)}</div>
      ) : (
        <div className={styles.empty}>{empty}</div>
      )}
      {rows.length > limit && (
        <button
          className={styles.more}
          onClick={() => setLimit(limit + initial)}
        >
          {t("atlas.showMore", {
            count: Math.min(initial, rows.length - limit),
          })}
          <ChevronDown size={13} />
        </button>
      )}
      {limit > initial && (
        <button className={styles.more} onClick={() => setLimit(initial)}>
          {t("atlas.showLess")}
        </button>
      )}
    </section>
  );
}

export function OverviewRow({
  name,
  detail,
  meta,
  onOpen,
  workId,
  projectId,
  sessionId,
}: {
  name: string;
  detail?: string;
  meta?: string;
  onOpen: () => void;
  workId?: string;
  projectId?: string;
  sessionId?: string;
}) {
  return (
    <button
      className={styles.row}
      type="button"
      onClick={onOpen}
      data-project-id={projectId}
      data-work-id={workId}
      data-session-id={sessionId}
    >
      <span className={styles.rowBody}>
        <strong>{name}</strong>
        {detail && <small>{detail}</small>}
      </span>
      {meta && <span className={styles.meta}>{meta}</span>}
      <ArrowRight size={15} className={styles.rowArrow} />
    </button>
  );
}
