import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ResearchWork, ResearchChange } from "@/lib/kosmoxResearch";
import {
  acceptWorkItem,
  readWorkEvidence,
  readWorkState,
  workKinds,
  type ItemLink,
  type StateItem,
  type WorkState,
} from "@/lib/workState";
import { useRuntimeStore } from "@/lib/runtime";
import {
  EvidencePreview,
  ResearchThread,
  type EvidenceBody,
} from "./ResearchThread";
import css from "./ResearchThread.module.css";

type Scope = { projectId: string; work: ResearchWork };
type Selection = { item: StateItem; index: number };

function Source({
  projectId,
  work,
  revision,
  selection,
}: { revision: number; selection: Selection } & Scope) {
  const { t } = useTranslation("session");
  const { item, index } = selection;
  const reference = item.evidence![index];
  const [body, setBody] = useState<EvidenceBody | null>();
  useEffect(() => {
    let current = true;
    readWorkEvidence({ projectId, workId: work.id }, revision, item, index)
      .then((data) => {
        if (current) setBody(data);
      })
      .catch(() => {
        if (current) setBody(null);
      });
    return () => {
      current = false;
    };
  }, [projectId, work.id, revision, item, index]);
  if (!body)
    return (
      <p role="status">
        {t(body === null ? "evolution.unavailable" : "contentRefs.reading")}
      </p>
    );
  if (reference.kind === "change") {
    const change = body as unknown as ResearchChange;
    return (
      <ResearchThread
        projectId={projectId}
        work={{ ...work, changes: [change] }}
        initialChange={change.change_id}
        readOnly
        onChanged={() => {}}
      />
    );
  }
  return <EvidencePreview body={body} reference={reference} />;
}

export function WorkStateSection({
  projectId,
  work,
}: {
  projectId: string;
  work: ResearchWork;
}) {
  const { t } = useTranslation("session");
  const region = useRef<HTMLElement>(null);
  const prefix = useId();
  const [state, setState] = useState<WorkState | null>();
  const [generation, refresh] = useState(0);
  const [selection, select] = useState<Selection>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const readOnly = useRuntimeStore((s) => s.webReadOnly);
  const requests = useRef(new Map<string, string>());
  async function accept(item: StateItem) {
    if (!state || busy || readOnly) return;
    const key = JSON.stringify([state.revision, item.kind, item.id]);
    const request = requests.current.get(key) || crypto.randomUUID();
    requests.current.set(key, request);
    setBusy(true);
    setFailed(false);
    try {
      await acceptWorkItem(
        { projectId, workId: work.id },
        state.revision,
        item,
        request,
      );
      refresh((n) => n + 1);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    let current = true;
    setState(undefined);
    select(undefined);
    readWorkState({ projectId, workId: work.id })
      .then((next) => {
        if (current) setState(next);
      })
      .catch(() => {
        if (current) setState(null);
      });
    return () => {
      current = false;
    };
  }, [projectId, work.id, work.updatedAt, generation]);
  const itemId = (item: ItemLink) => prefix + "-" + item.kind + "-" + item.id;
  const groups = workKinds.map((kind) => ({
    kind,
    items: state?.items.filter((item) => item.kind === kind) || [],
  }));
  return (
    <section data-testid="work-state" ref={region}>
      <div className={css.controls}>
        <h2>{t("workState.title")}</h2>
        {state && (
          <small className={css.note}>
            {t("workState.revision", { n: state.revision })}
          </small>
        )}
        <button
          className={css.button}
          type="button"
          onClick={() => refresh((n) => n + 1)}
        >
          {t("workState.refresh")}
        </button>
      </div>
      {failed && <p role="status">{t("workState.conflict")}</p>}
      {!state ? (
        <p role="status">
          {t(state === null ? "workState.unavailable" : "contentRefs.reading")}
        </p>
      ) : state.items.length === 0 ? (
        <p>{t("workState.empty")}</p>
      ) : (
        groups
          .filter((group) => group.items.length)
          .map(({ kind, items }) => (
            <section key={kind} className={css.group}>
              <h3>{t(`workState.kind.${kind}` as const)}</h3>
              {items.map((item) => (
                <article
                  key={item.id}
                  id={itemId(item)}
                  tabIndex={-1}
                  className={css.row}
                >
                  <small className={css.note}>
                    {t("workState.status." + item.status, {
                      defaultValue: item.status,
                    })}
                  </small>
                  <p>{item.text}</p>
                  {!readOnly &&
                    ((item.status === "proposed" &&
                      (item.kind === "decision" || item.kind === "result")) ||
                      (item.kind === "action" &&
                        item.status === "suggested")) && (
                      <button
                        type="button"
                        className={css.button}
                        disabled={busy}
                        onClick={() => void accept(item)}
                      >
                        {t(
                          `workState.accept.${item.kind}` as "workState.accept.action",
                        )}
                      </button>
                    )}
                  {item.blocked_by && (
                    <p>
                      {t("workState.blocker")} · {item.blocked_by}
                    </p>
                  )}
                  {item.scope && (
                    <p>
                      {t("evolution.scope")} · {item.scope}
                    </p>
                  )}
                  {item.reason && (
                    <p>
                      {t("workState.reason")} · {item.reason}
                    </p>
                  )}
                  {!!item.links?.length && (
                    <div className={css.controls}>
                      {item.links.map((link) => {
                        const target = state.items.find(
                          (other) =>
                            other.kind === link.kind && other.id === link.id,
                        );
                        return (
                          target && (
                            <button
                              type="button"
                              className={css.button}
                              key={itemId(link)}
                              onClick={() => {
                                const el =
                                  region.current?.ownerDocument.getElementById(
                                    itemId(link),
                                  );
                                el?.focus();
                              }}
                            >
                              {t(`workState.kind.${link.kind}` as const)} ·{" "}
                              {target.text}
                            </button>
                          )
                        );
                      })}
                    </div>
                  )}
                  {!!item.evidence?.length && (
                    <div className={css.controls}>
                      {item.evidence.map((ref, index) => {
                        const label =
                          ref.kind === "material"
                            ? ref.name
                            : ref.kind === "step"
                              ? ref.title
                              : ref.kind === "change"
                                ? t("viewWorkspace.graph")
                                : t("contentRefs.run");
                        const location =
                          ref.kind === "change"
                            ? ref.change_id.slice(0, 8)
                            : ref.locator;
                        const isOpen =
                          selection?.item === item && selection.index === index;
                        return (
                          <button
                            type="button"
                            key={index}
                            aria-expanded={isOpen}
                            className={css.button}
                            onClick={() =>
                              select(isOpen ? undefined : { item, index })
                            }
                          >
                            {label}
                            {location && " · " + location}
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {selection?.item === item && (
                    <Source
                      key={selection.index}
                      projectId={projectId}
                      work={work}
                      revision={state.revision}
                      selection={selection}
                    />
                  )}
                </article>
              ))}
            </section>
          ))
      )}
    </section>
  );
}
