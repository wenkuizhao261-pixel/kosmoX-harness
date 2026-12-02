import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type {
  ResearchChange,
  ResearchEvidence,
  ResearchWork,
} from "@/lib/kosmoxResearch";
import {
  adoptChange,
  locateEvidence,
  readChangeSource,
} from "@/lib/changeSource";
import { useRuntimeStore } from "@/lib/runtime";
import { readStep, type StepDetail } from "@/lib/researchSteps";
import css from "./ResearchThread.module.css";

type Destination = { id: string; index?: number };
export type EvidenceBody = { text?: string; base64?: string; [key: string]: unknown };

function NextStep({
  projectId,
  workId,
  stepId,
}: {
  projectId: string;
  workId: string;
  stepId: string;
}) {
  const { t } = useTranslation("session");
  const [detail, setDetail] = useState<StepDetail | null>();
  useEffect(() => {
    let active = true;
    readStep({ projectId, workId }, stepId)
      .then((row) => {
        if (active) setDetail(row);
      })
      .catch(() => {
        if (active) setDetail(null);
      });
    return () => {
      active = false;
    };
  }, [projectId, workId, stepId]);
  return (
    <details>
      <summary>
        {t("evolution.next")}
        {detail && " · " + detail.title}
      </summary>
      <p>
        {detail?.agreement.objective ||
          t(detail === null ? "evolution.unavailable" : "contentRefs.reading")}
      </p>
    </details>
  );
}

function Source({
  projectId,
  workId,
  row,
  index,
}: {
  projectId: string;
  workId: string;
  row: ResearchChange;
  index: number;
}) {
  const { t } = useTranslation("session");
  const ref = row.evidence[index];
  const [body, setBody] = useState<EvidenceBody>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    readChangeSource<EvidenceBody>(
      { projectId, workId, changeId: row.change_id },
      index,
    )
      .then((result) => {
        if (active) setBody(result);
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [projectId, workId, row.change_id, index]);
  if (!body || error)
    return (
      <p role="status">
        {t(error ? "evolution.unavailable" : "contentRefs.reading")}
      </p>
    );
  return <EvidencePreview body={body} reference={ref} />;
}

export function EvidencePreview({body, reference: ref}: {body: EvidenceBody; reference: ResearchEvidence}) {
  const {t} = useTranslation("session");
  if (body.base64 && ref.kind === "material") {
    const type = ref.name.split(".").pop()?.toLowerCase();
    const mime = type === "jpg" ? "jpeg" : type;
    if (mime && ["jpeg", "png", "webp", "gif", "bmp"].includes(mime))
      return (
        <img
          className={css.img}
          alt={ref.name}
          src={"data:image/" + mime + ";base64," + body.base64}
        />
      );
    if (mime === "pdf")
      return (
        <iframe
          className={css.pdf}
          title={ref.name}
          sandbox=""
          src={"data:application/pdf;base64," + body.base64}
        />
      );
    return <p role="status">{t("evolution.noPreview")}</p>;
  }
  const full = body.text ?? JSON.stringify(body, null, 2);
  const extract = locateEvidence(full, ref.locator);
  return (
    <>
      <p className={css.note}>{ref.locator}</p>
      {extract != null ? (
        <>
          <pre className={css.preview}>{extract}</pre>
          <details>
            <summary>{t("evolution.full")}</summary>
            <pre className={css.preview}>{full}</pre>
          </details>
        </>
      ) : (
        <>
          {ref.locator && (
            <p className={css.note}>{t("evolution.locatorFallback")}</p>
          )}
          <pre className={css.preview}>{full}</pre>
        </>
      )}
    </>
  );
}

export function ResearchThread({
  projectId,
  work,
  initialChange,
  initialEvidence,
  sourceGraph,
  readOnly: evidenceOnly = false,
  onChanged,
}: {
  projectId: string;
  work: ResearchWork;
  initialChange?: string;
  initialEvidence?: number;
  sourceGraph?: ReactNode;
  readOnly?: boolean;
  onChanged: () => void;
}) {
  const { t, i18n } = useTranslation("session");
  const [trail, setTrail] = useState<Destination[]>(
    initialChange
      ? initialEvidence == null
        ? [{ id: initialChange }]
        : [{ id: initialChange }, { id: initialChange, index: initialEvidence }]
      : [],
  );
  const [fetched, setFetched] = useState<Record<string, ResearchChange>>({});
  const [error, setError] = useState<
    "" | "evolution.adoptError" | "evolution.unavailable"
  >("");
  const [busy, setBusy] = useState(false);
  const [showGraph, setShowGraph] = useState(false);
  const request = useRef(new Map<string, string>());
  const gatewayReadOnly = useRuntimeStore((s) => s.webReadOnly);
  const readOnly = evidenceOnly || gatewayReadOnly;
  const rows = work.changes ?? [];
  const byId = new Map(
    Object.values(fetched)
      .concat(rows, work.headline ? [work.headline] : [])
      .map((row) => [row.change_id, row]),
  );
  const last = trail[trail.length - 1];
  const selected = last && byId.get(last.id);
  const scroll = useRef<HTMLDivElement>(null);
  const positions = useRef<number[]>([]);
  const scrollTo = useRef<number | null>(null);
  function open(next: Destination) {
    positions.current.push(scroll.current?.scrollTop || 0);
    scrollTo.current = 0;
    setError("");
    setTrail((previous) => [...previous, next]);
  }
  function back() {
    scrollTo.current = positions.current.pop() || 0;
    setError("");
    setTrail((previous) => previous.slice(0, -1));
  }
  useEffect(() => {
    if (scroll.current && scrollTo.current != null) {
      scroll.current.scrollTop = scrollTo.current;
      scrollTo.current = null;
    }
  }, [trail]);
  useEffect(() => {
    if (!last || selected) return;
    let active = true;
    readChangeSource<ResearchChange>({
      projectId,
      workId: work.id,
      changeId: last.id,
    })
      .then((record) => {
        if (active)
          setFetched((old) => ({ ...old, [record.change_id]: record }));
      })
      .catch(() => {
        if (active) setError("evolution.unavailable");
      });
    return () => {
      active = false;
    };
  }, [projectId, work.id, last?.id, selected]);
  async function adopt(row: ResearchChange) {
    if (busy || readOnly) return;
    const key = request.current.get(row.change_id) || crypto.randomUUID();
    request.current.set(row.change_id, key);
    setBusy(true);
    setError("");
    try {
      const result = await adoptChange(
        { projectId, workId: work.id, changeId: row.change_id },
        key,
      );
      setFetched((old) => ({ ...old, [result.change_id]: result }));
      onChanged();
      open({ id: result.change_id });
    } catch {
      setError("evolution.adoptError");
    } finally {
      setBusy(false);
    }
  }
  function name(ref: ResearchEvidence) {
    return ref.kind === "material"
      ? ref.name
      : ref.kind === "step"
        ? ref.title
        : t("contentRefs.run") + " · " + ref.run_id.slice(0, 8);
  }
  const time = (at: string) =>
    /^\d{4}-\d{2}-\d{2}$/.test(at)
      ? at
      : new Date(at).toLocaleDateString(i18n.language);
  function content(row: ResearchChange, detail: boolean) {
    const adopted = [...byId.values()].some(
      (other) =>
        other.standing === "adopted" &&
        other.previous_change_id === row.change_id,
    );
    return (
      <article key={row.change_id} className={css.row}>
        <div className={css.meta}>
          <span className={css.standing} data-standing={row.standing}>{t(`evolution.${row.standing}` as const)}</span>
          <time dateTime={row.source_at}>{time(row.source_at)}</time>
          {detail && row.source_author && (
            <span>
              {t("evolution.sourceAuthor", { name: row.source_author })}
            </span>
          )}
          {detail && (
            <span title={row.actor}>
              {row.actor.startsWith("harness:")
                ? t("evolution.agentRecord", { name: row.actor.slice(8) })
                : row.actor.startsWith("account:")
                  ? t("evolution.accountRecord", { name: row.actor.slice(8) })
                  : t("evolution.localRecord")}
            </span>
          )}
        </div>
        <p className={css.statement}>{row.statement}</p>
        {row.scope && (
          <p className={css.note}>
            {t("evolution.scope")} · {row.scope}
          </p>
        )}
        {row.open_question && (
          <p>
            {t("evolution.open")} · {row.open_question}
          </p>
        )}
        {detail && row.next_step_id && (
          <NextStep
            projectId={projectId}
            workId={work.id}
            stepId={row.next_step_id}
          />
        )}
        {detail && row.adoption_quote && (
          <blockquote>{row.adoption_quote}</blockquote>
        )}
        {detail &&
          row.recorded_at &&
          row.source_at.split("T")[0] !== row.recorded_at.split("T")[0] && (
            <p className={css.note}>
              {t("evolution.recorded")} · {time(row.recorded_at)}
            </p>
          )}
        <div className={css.controls}>
          {detail ? (
            row.evidence.map((ref, index) => (
              <button
                className={css.button}
                key={index}
                onClick={() => open({ id: row.change_id, index })}
              >
                {name(ref)}
                {ref.locator && " · " + ref.locator}
              </button>
            ))
          ) : (
            <button
              className={css.button}
              onClick={() => open({ id: row.change_id })}
            >
              {t("evolution.sources", { count: row.evidence.length })}
            </button>
          )}
          {detail &&
            row.previous_change_id &&
            !trail.some((item) => item.id === row.previous_change_id) && (
              <button
                className={css.button}
                onClick={() => open({ id: row.previous_change_id! })}
              >
                {t("evolution.previous")}
              </button>
            )}
          {detail && row.standing === "proposed" && !adopted && !readOnly && (
            <button
              disabled={busy}
              className={css.button}
              onClick={() => void adopt(row)}
            >
              {t("evolution.adopt")}
            </button>
          )}
        </div>
      </article>
    );
  }
  const groups = new Map<string, ResearchChange[]>();
  for (const row of rows)
    groups.set(row.question, [...(groups.get(row.question) || []), row]);
  return (
    <div className={css.thread} ref={scroll} data-testid="work-research-thread">
      {last ? (
        <>
          <button className={css.button} onClick={back}>
            {t("evolution.back")}
          </button>
          {selected ? (
            <>
              <h2>
                {last.index == null
                  ? selected.question
                  : name(selected.evidence[last.index])}
              </h2>
              {last.index != null &&
                selected.evidence[last.index].kind === "material" && (
                  <p
                    className={css.note}
                    title={String(
                      (selected.evidence[last.index] as { revision: string })
                        .revision,
                    )}
                  >
                    SHA-256 ·{" "}
                    {String(
                      (selected.evidence[last.index] as { revision: string })
                        .revision,
                    ).slice(0, 12)}
                  </p>
                )}
              {last.index == null ? (
                content(selected, true)
              ) : (
                <Source
                  key={selected.change_id + "/" + last.index}
                  projectId={projectId}
                  workId={work.id}
                  row={selected}
                  index={last.index}
                />
              )}
            </>
          ) : (
            !error && <p role="status">{t("contentRefs.reading")}</p>
          )}
        </>
      ) : (
        <>
          <h2>{t("viewWorkspace.graph")}</h2>
          {groups.size === 0 && (
            <>
              <p>{work.focus || work.title}</p>
              <p className={css.note}>{t("evolution.empty")}</p>
            </>
          )}
          {[...groups].map(([question, entries]) => (
            <section key={question} className={css.group}>
              <h3>{question}</h3>
              {entries.map((row) => content(row, false))}
            </section>
          ))}
          {work.changesTruncated && (
            <p className={css.note}>{t("evolution.partial")}</p>
          )}
          {sourceGraph && (
            <details
              className={css.group}
              onToggle={(e) => setShowGraph(e.currentTarget.open)}
            >
              <summary>{t("evolution.provenance")}</summary>
              {showGraph && sourceGraph}
            </details>
          )}
        </>
      )}
      {error && <p role="status">{t(error)}</p>}
    </div>
  );
}
