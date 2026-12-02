import type { TFunction } from "i18next";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router-dom";
import {
  ArrowLeft,
  ArrowUpRight,
  ChevronRight,
  MessageSquare,
  RefreshCw,
} from "lucide-react";
import type {
  ProjectResearch,
  ResearchEvent,
  ResearchWork,
} from "@/lib/kosmoxResearch";
import { useProjectBriefs } from "./useProjectBriefs";
import {
  dateLabel,
  discussion,
  eventLabel,
  newestEvent,
  observed,
  statusLabel,
} from "./researchBrief";
import css from "./Research.module.css";
import { WorkStateSection } from "./WorkStateSection";

export interface ResearchOverviewProps {
  project?: { id: string; name: string; path: string } | null;
  sessionId?: string | null;
  workSelection?: { id: string; change: (id: string) => void };
  onDiscuss?: (text: string) => void;
}

export function unavailableText(
  availability: ProjectResearch["availability"],
  t: TFunction<"pages">,
) {
  if (availability === "unmanaged") return t("research.unmanaged");
  return t("research.unavailable");
}

function EventRow({ event }: { event: ResearchEvent }) {
  const { t, i18n } = useTranslation("pages");
  return (
    <li className={css.event}>
      <div className={css.meta}>
        {eventLabel(event, t)} <span>·</span>{" "}
        <time dateTime={event.at}>{dateLabel(event.at, i18n.language)}</time>
      </div>
      <strong>{event.title || eventLabel(event, t)}</strong>
      {event.previousFocus &&
        event.focus &&
        event.previousFocus !== event.focus && (
          <p>
            {event.previousFocus} → {event.focus}
          </p>
        )}
      {observed(event) !== event.title && <p>{observed(event)}</p>}
      {event.reason && (
        <p>
          {t("research.reason")} · {event.reason}
        </p>
      )}
      {event.verdict && (
        <p>
          {t("research.check")} · {event.verdict}
        </p>
      )}
      {event.limitations && (
        <p>
          {t("research.limitations")} · {event.limitations}
        </p>
      )}
      {event.runId && (
        <small>
          {t("research.run")} · {event.runId}
        </small>
      )}
    </li>
  );
}

export function ResearchOverview({
  project,
  sessionId,
  workSelection,
  onDiscuss,
}: ResearchOverviewProps) {
  const { t, i18n } = useTranslation("pages");
  const loc = useLocation();
  const entry = loc.state as {
    researchProjectId?: string;
    researchWorkId?: string;
  } | null;
  const wanted =
    entry?.researchProjectId === project?.id
      ? entry?.researchWorkId
      : undefined;
  const memoryKey =
    "kosmox.viewedWork:" +
    (project?.id || "") +
    ":" +
    (sessionId || "overview");
  const readSelection = () => {
    try {
      return wanted || sessionStorage.getItem(memoryKey) || undefined;
    } catch {
      return wanted;
    }
  };
  const [selected, setSelected] = useState<string | undefined>(readSelection);
  useEffect(() => {
    let previous: string | undefined;
    try {
      previous = sessionStorage.getItem(memoryKey) || undefined;
    } catch {
      /* private window */
    }
    setSelected(wanted || previous);
  }, [memoryKey, wanted]);
  const select = (id: string | undefined) => {
    if (workSelection) {
      workSelection.change(id || "");
      return;
    }
    setSelected(id);
    try {
      if (id) sessionStorage.setItem(memoryKey, id);
      else sessionStorage.removeItem(memoryKey);
    } catch {
      /* The in-memory selection remains usable. */
    }
  };
  const { data, refresh, loading } = useProjectBriefs(
    project ? [project.id] : [],
  );
  const summary = project ? data[project.id] : undefined;
  const works = (summary?.works || [])
    .slice()
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const work = works.find((w) => w.id === (workSelection?.id ?? selected));
  const recent = works
    .flatMap((w) => w.events.map((event) => ({ work: w, event })))
    .sort((a, b) => b.event.at.localeCompare(a.event.at))
    .slice(0, 5);
  const suggestion = work && discussion(work, t);
  const discuss = (w: ResearchWork, question: string, source?: string) => {
    const scope = [project?.name, w.title].filter(Boolean).join(" / ");
    onDiscuss?.(
      [scope, t("research.workId", { id: w.id }), source, question]
        .filter(Boolean)
        .join("\n"),
    );
  };
  return (
    <article className={css.scroll} aria-label={t("research.progress")}>
      <div className={css.detail}>
        <div className={css.eyebrow}>
          {work ? t("research.work") : t("research.project")}
          {project && (
            <button
              type="button"
              className={css.icon}
              onClick={refresh}
              title={t("research.refreshRecords")}
              aria-label={t("research.refreshRecords")}
            >
              <RefreshCw size={14} />
            </button>
          )}
        </div>
        {work && (
          <button className={css.back} onClick={() => select(undefined)}>
            <ArrowLeft size={14} /> {project?.name}
          </button>
        )}
        <h1>{work?.title || project?.name || t("research.freeExploration")}</h1>
        {!project && <p>{t("research.freeHint")}</p>}
        {project && !summary && (
          <p role="status">{t("research.readingRecords")}</p>
        )}
        {summary && summary.availability !== "available" && (
          <p role="status">{unavailableText(summary.availability, t)}</p>
        )}
        {summary?.truncated && (
          <p className={css.notice}>{t("research.partial")}</p>
        )}
        {summary?.availability === "available" && !work && (
          <>
            {wanted && !works.some((w) => w.id === wanted) && (
              <p>{t("research.missingWork")}</p>
            )}
            {works.length > 0 ? (
              <>
                <p className={css.lede}>
                  {t("research.projectCount", {
                    total: works.length,
                    active: works.filter((w) => w.status === "active").length,
                  })}
                </p>
                <h2>{t("research.workList")}</h2>
                {works.map((w) => (
                  <button
                    className={css.record}
                    key={w.id}
                    onClick={() => select(w.id)}
                  >
                    <div>
                      <span className={css.meta}>{statusLabel(w, t)}</span>
                      <strong>{w.title}</strong>
                      {(w.focus || newestEvent(w)) && (
                        <span>{w.focus || observed(newestEvent(w)!)}</span>
                      )}
                    </div>
                    <ChevronRight size={16} />
                  </button>
                ))}
                {recent.length > 0 && (
                  <>
                    <h2>{t("research.recentChanges")}</h2>
                    {recent.map(({ event, work: w }) => (
                      <button
                        key={w.id + event.id}
                        className={css.record}
                        onClick={() => select(w.id)}
                      >
                        <div>
                          <span className={css.meta}>
                            {w.title} · {dateLabel(event.at, i18n.language)}
                          </span>
                          <strong>{event.title || observed(event)}</strong>
                        </div>
                        <ArrowUpRight size={15} />
                      </button>
                    ))}
                  </>
                )}
              </>
            ) : (
              <p className={css.lede}>
                {summary.truncated
                  ? t("research.incomplete")
                  : t("research.emptyProject")}
              </p>
            )}
          </>
        )}
        {work && (
          <>
            <div className={css.meta}>
              {statusLabel(work, t)} ·{" "}
              {dateLabel(work.updatedAt, i18n.language)}
            </div>
            {project && <WorkStateSection key={project.id + ":" + work.id} projectId={project.id} work={work}/>}
            {work.focus && (
              <>
                <h2>{t("research.focus")}</h2>
                <p className={css.lede}>{work.focus}</p>
              </>
            )}
            <h2>{t("research.evolution")}</h2>
            {work.events.length ? (
              <ol className={css.timeline}>
                {work.events
                  .slice()
                  .sort((a, b) => b.at.localeCompare(a.at))
                  .map((e) => (
                    <EventRow key={e.kind + e.id} event={e} />
                  ))}
              </ol>
            ) : (
              <p>{t("research.noEvents")}</p>
            )}
            {suggestion && (
              <div className={css.question}>
                <div className={css.meta}>{t("research.question")}</div>
                <strong>{suggestion.question}</strong>
                <p>
                  {suggestion.label} · {suggestion.source}
                </p>
                {onDiscuss && (
                  <button
                    className={css.action}
                    onClick={() =>
                      discuss(work, suggestion.question, suggestion.source)
                    }
                  >
                    <MessageSquare size={14} />
                    {t("research.addToDraft")}
                  </button>
                )}
              </div>
            )}
          </>
        )}
        {loading && summary && (
          <small className={css.meta}>{t("research.updating")}</small>
        )}
      </div>
    </article>
  );
}
