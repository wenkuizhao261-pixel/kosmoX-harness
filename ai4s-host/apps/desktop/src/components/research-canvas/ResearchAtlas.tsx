import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import type { SessionMeta } from "@ai4s/sdk";
import {
  Activity,
  ArrowRight,
  FlaskConical,
  Folder,
  History,
  MessageSquare,
  Plus,
  RefreshCw,
  X,
} from "lucide-react";
import { draftKeyFor, getClient, openDraftScreen, useRuntimeStore } from "@/lib/runtime";
import { useIsMobile } from "@/lib/useIsMobile";
import { useLayoutStore } from "@/lib/layout";
import type { ProjectInfo } from "@/lib/tauri";
import { type ResearchWork, type ProjectResearch } from "@/lib/kosmoxResearch";
import { projectIdForPath } from "@/lib/projectScope";
import { useProjectBriefs } from "@/components/workbench/useProjectBriefs";
import { ResearchOverview } from "@/components/workbench/ResearchOverview";
import {
  dateLabel,
  discussion,
  statusLabel,
} from "@/components/workbench/researchBrief";
import { isGatewayWeb } from "@/lib/webMode";
import { resumeOptions, verifyOlderWorkSessions } from "./resumeResearchWork";
import { OverviewSheet, OverviewList, OverviewRow } from "./OverviewSheet";
import { ResearchThread } from "@/components/workbench/ResearchThread";
import thread from "@/components/workbench/ResearchThread.module.css";
import { DeskRow } from "./DeskObjects";
import sheet from "./OverviewSheet.module.css";
import css from "./AtlasCanvas.module.css";

const targets = {
  materials: "materials",
  graph: "graph",
  steps: "steps",
  trace: "trace",
} as const;
const openProjects = () => createEntry("project");

type Surface = "materials" | "graph" | "steps" | "trace" | "overview";
type WorkTarget = { project: ProjectInfo; work: ResearchWork };
type Binding = { runtime: string; nativeId: string };
type Choice = { target: WorkTarget; surface?: Surface; ids: Binding[] };
function sessionProject(session: SessionMeta, projects: ProjectInfo[]) {
  return (
    projects.find((p) =>
      p.linked?.some((link) => link.sessionId === session.id),
    )?.id || projectIdForPath(session.directory, projects)
  );
}
function createEntry(action: "new" | "project" | "directory") {
  window.dispatchEvent(
    new CustomEvent("kosmox:workspace-directory", { detail: { action } }),
  );
}

export function ResearchAtlas({ projectId }: { projectId?: string }) {
  const { t, i18n } = useTranslation(["pages", "nav", "settings","session"]);
  const navigate = useNavigate(),
    mobile = useIsMobile();
  const projects = useRuntimeStore((s) => s.projects),
    sessions = useRuntimeStore((s) => s.sessions);
  const ready = useRuntimeStore((s) => s.projectsLoaded),
    readOnly = useRuntimeStore((s) => s.webReadOnly);
  const acp = useRuntimeStore((s) => s.acpSessions),
    project = projects.find((p) => p.id === projectId);
  const ids = useMemo(
    () => (projectId ? [projectId] : projects.map((p) => p.id).sort()),
    [projectId, projects],
  );
  const { data, loading, refresh } = useProjectBriefs(ids);
  const [pick, setPick] = useState<Choice | null>(null),
    [notice, setNotice] = useState("");
  const [readonlyWork, setReadonlyWork] = useState<WorkTarget | null>(null);
  const [evidence,setEvidence] = useState<(WorkTarget & {index?:number}) | null>(null);
  const detail = useProjectBriefs(evidence ? [evidence.project.id] : [], evidence?.work.id);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(()=>{if(evidence && dialog.current && !dialog.current.open) dialog.current.showModal();},[evidence]);
  const opening = useRef(0);
  useEffect(() => () => { opening.current++; }, [projectId]);
  const relevant = projectId ? (project ? [project] : []) : projects;
  const works = relevant
    .flatMap((p) =>
      (data[p.id]?.works || []).map((work) => ({ project: p, work })),
    )
    .sort(
      (a, b) =>
        b.work.updatedAt.localeCompare(a.work.updatedAt) ||
        a.work.id.localeCompare(b.work.id),
    );
  const recentSessions = sessions
    .filter(
      (s) =>
        !s.parentId &&
        !s.archived &&
        (!projectId || sessionProject(s, projects) === projectId),
    )
    .sort((a, b) => (b.updated || 0) - (a.updated || 0));
  const eligible = works.filter(({work})=>work.headline && work.status!=="archived")
    .sort((a,b)=>b.work.headline!.source_at.localeCompare(a.work.headline!.source_at));
  const lead = eligible[0] || works.find(({work})=>work.status==="active") || works[0];
  const materialIndex=lead?.work.headline?.evidence.findIndex(ref=>ref.kind==="material") ?? -1;
  const representative=lead?.work.headline?.evidence[materialIndex];
  const current = useCallback(
    (id: string) => acp[id]?.agentId || "opencode",
    [acp],
  );
  const launch = (
    sid: string,
    pid: string,
    workId?: string,
    surface?: Surface,
  ) => {
    if (!mobile && !isGatewayWeb)
      useLayoutStore.getState().openSessionEphemeral(sid, pid);
    navigate("/live/" + encodeURIComponent(sid), {
      state: {
        researchProjectId: pid,
        researchWorkId: workId,
        researchSurface: surface,
      },
    });
    setPick(null);
  };
  async function draft(p: ProjectInfo, work?: ResearchWork, surface?: Surface) {
    if (readOnly) {
      setNotice(t("pages:atlas.readOnly"));
      return;
    }
    try {
      const leaf = mobile ? null : openDraftScreen(p.id, p.path);
      await useRuntimeStore
        .getState()
        .startDraftInWorkspace(p.path, leaf ? draftKeyFor(leaf) : undefined);
      navigate("/live", {
        state: {
          researchProjectId: p.id,
          researchWorkId: work?.id,
          researchSurface: surface,
        },
      });
      setPick(null);
    } catch {
      setNotice(t("pages:atlas.openFailed"));
    }
  }
  function enter(target: WorkTarget, surface?: Surface) {
    const ticket = ++opening.current;
    const running = useRuntimeStore.getState().runningSessions;
    const { active, options } = resumeOptions(
      target.work,
      sessions,
      current,
      (id) => !!running[id],
    );
    if (active)
      launch(active.nativeId, target.project.id, target.work.id, surface);
    else if (options.length) setPick({ target, ids: options, surface });
    else {
      const client = getClient();
      void verifyOlderWorkSessions(target.work, sessions, async (id) => {
        if (!client) throw new Error("Session service is offline");
        return client.sessionMeta(id);
      }).then(({ found, unavailable }) => {
        if (ticket !== opening.current) return;
        if (found.length === 1)
          launch(found[0].nativeId, target.project.id, target.work.id, surface);
        else if (found.length) setPick({ target, ids: found, surface });
        else if (unavailable) setNotice(t("pages:atlas.sessionsUnavailable"));
        else if (readOnly) setReadonlyWork(target);
        else void draft(target.project, target.work, surface);
      });
    }
  }
  function openSession(session: SessionMeta, surface?: Surface) {
    opening.current++;
    const pid = sessionProject(session, projects);
    const matched = works.filter((w) =>
      (w.work.sessionRefs || []).some(
        (r) => r.nativeId === session.id && r.runtime === current(session.id),
      ),
    );
    launch(
      session.id,
      pid,
      matched.length === 1 ? matched[0].work.id : undefined,
      surface,
    );
  }
  function goProject(p: ProjectInfo) {
    navigate("/projects/" + encodeURIComponent(p.id));
  }
  function updated(w: ResearchWork) {
    return w.headline?.statement || w.focus || t("session:evolution.empty");
  }
  function time(value: string | number) {
    return dateLabel(value, i18n.language);
  }
  function refreshRecords() {
    void useRuntimeStore.getState().refreshProjects();
    refresh();
  }
  const progress = t("pages:research.progress"),
    workLabel = t("pages:research.recentWorks"),
    sessionsLabel = t("pages:research.resumeSession");
  const sessionsTitle = t("pages:atlas.conversations");
  const empty = loading
    ? t("pages:research.readingRecords")
    : t("pages:research.noWork");
  const partial = (s?: ProjectResearch) =>
    s?.truncated
      ? t("pages:research.partialShort")
      : s?.availability === "unavailable"
        ? t("pages:research.unavailable")
        : "";
  const partialNotice = project
    ? partial(data[project.id])
    : relevant.some((p) => partial(data[p.id]))
      ? t("pages:research.partialShort")
      : "";
  const sortedProjects = [...projects].sort(
    (a, b) =>
      Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) ||
      (data[b.id]?.works[0]?.updatedAt || "").localeCompare(
        data[a.id]?.works[0]?.updatedAt || "",
      ) ||
      a.name.localeCompare(b.name),
  );
  const suggestion = lead && discussion(lead.work, t);
  const scope = projectId ? projectId : "home";
  const sessionRows = recentSessions.map((s) => (
    <OverviewRow
      key={s.id}
      name={s.title || t("nav:history.draft")}
      sessionId={s.id}
      detail={
        projectId
          ? undefined
          : projects.find((p) => p.id === sessionProject(s, projects))?.name
      }
      meta={s.updated ? time(s.updated) : undefined}
      onOpen={() => openSession(s, projectId ? targets.trace : undefined)}
    />
  ));
  const workRows = works.map((w) => (
    <OverviewRow
      key={w.project.id + w.work.id}
      workId={w.work.id}
      name={w.work.title}
      detail={
        works.length===1 && lead?.work.headline ? undefined : projectId ? updated(w.work) : w.project.name + " · " + updated(w.work)
      }
      meta={statusLabel(w.work, t)}
      onOpen={() => enter(w)}
    />
  ));
  const projectRows = sortedProjects.map((p) => (
    <OverviewRow
      key={p.id}
      projectId={p.id}
      name={p.name}
      onOpen={() => goProject(p)}
      detail={
        data[p.id]?.works[0]?.title ||
        p.description ||
        partial(data[p.id]) ||
        undefined
      }
      meta={
        data[p.id]?.availability === "available"
          ? t("pages:atlas.workCount", { count: data[p.id].works.length })
          : undefined
      }
    />
  ));
  return (
    <>
      <OverviewSheet
        key={scope}
        projectId={projectId}
        title={
          projectId
            ? project?.name || t("pages:research.project")
            : t("pages:research.home")
        }
        action={
          <button
            className={sheet.secondary}
            type="button"
            onClick={refreshRecords}
          >
            <RefreshCw size={14} />
            {t("pages:research.refreshRecords")}
          </button>
        }
      >
        {projectId && !project ? (
          <p className={sheet.empty}>
            {ready
              ? t("pages:research.missingProject")
              : t("pages:research.loadingProject")}
          </p>
        ) : (
          <>
            <section className={sheet.lead} data-overview-section="progress">
              <div className={sheet.leadCopy}>
                <span className={sheet.context}>
                  <Activity size={15} />
                  {progress}
                  {lead && (
                    <>
                      {" "}
                      · {lead.project.name} · {lead.work.headline?.source_at.slice(0,10) || time(lead.work.updatedAt)}
                    </>
                  )}
                </span>
                <h2>
                  {lead
                    ? lead.work.headline?.question || lead.work.title
                    : project || projects.length
                      ? empty
                      : ready
                        ? t("pages:research.homeEmptyProjects")
                        : t("pages:research.loadingProjects")}
                </h2>
                {lead && <p>{updated(lead.work)}</p>}
                {lead?.work.headline && <>
                  <p className={sheet.footnote}>{t(`session:evolution.${lead.work.headline.standing}` as const)}
                    {lead.work.headline.scope && " · "+lead.work.headline.scope}</p>
                  {lead.work.headline.open_question && <p>{t("session:evolution.open")} · {lead.work.headline.open_question}</p>}
                  <div className={thread.controls}>
                    {representative?.kind==="material" && <button type="button" className={thread.button} onClick={()=>setEvidence({...lead,index:materialIndex})}>
                      {representative.name}{representative.locator && " · "+representative.locator}
                    </button>}
                    <button type="button" className={sheet.textAction} onClick={()=>setEvidence(lead)}>{t("session:evolution.viewSources")}</button>
                  </div>
                </>}
              </div>
              {lead ? (
                <button
                  className={sheet.primary}
                  type="button"
                  onClick={() => enter(lead)}
                >
                  {t("pages:research.continueWork")}
                  <ArrowRight size={15} />
                </button>
              ) : (
                !readOnly && (
                  <button
                    type="button"
                    className={sheet.primary}
                    onClick={project ? () => void draft(project) : openProjects}
                  >
                    <Plus size={14} />
                    {project
                      ? t("pages:research.openWorkbench")
                      : t("nav:projects.new")}
                  </button>
                )
              )}
            </section>
            <div className={sheet.columns}>
              <div className={sheet.column}>
                <OverviewList
                  id={projectId ? "works" : "projects"}
                  title={
                    projectId ? t("pages:atlas.works") : t("nav:items.projects")
                  }
                  icon={
                    projectId ? (
                      <FlaskConical size={16} />
                    ) : (
                      <Folder size={16} />
                    )
                  }
                  empty={
                    projectId ? empty : t("pages:research.homeEmptyProjects")
                  }
                  action={
                    !projectId &&
                    !readOnly && (
                      <button type="button" onClick={openProjects}>
                        {t("nav:projects.new")}
                      </button>
                    )
                  }
                >
                  {projectId ? workRows : projectRows}
                </OverviewList>
                {!projectId && sessionRows.length > 0 && (
                  <OverviewList
                    id="sessions"
                    title={sessionsTitle}
                    icon={<MessageSquare size={16} />}
                    empty={t("pages:atlas.noSessions")}
                    action={
                      <button
                        type="button"
                        onClick={() => navigate("/history")}
                      >
                        {t("pages:atlas.history")}
                      </button>
                    }
                  >
                    {sessionRows}
                  </OverviewList>
                )}
              </div>
              <div className={sheet.column}>
                {projectId ? (
                  <>
                    <OverviewList
                      id="sessions"
                      title={t("pages:atlas.trace")}
                      icon={<History size={16} />}
                      empty={t("pages:atlas.noProjectSessions")}
                      action={
                        !readOnly && (
                          <button
                            type="button"
                            onClick={() => void draft(project!)}
                          >
                            {t("nav:projects.newSession")}
                          </button>
                        )
                      }
                    >
                      {sessionRows}
                    </OverviewList>
                  </>
                ) : works.length>1 || projects.length>1 || !lead?.work.headline ? (
                  <OverviewList
                    id="works"
                    title={workLabel}
                    icon={<FlaskConical size={16} />}
                    empty={empty}
                  >
                    {workRows}
                  </OverviewList>
                ) : null}
              </div>
            </div>
            {partialNotice && (
              <p role="status" className={sheet.footnote}>
                {partialNotice}
              </p>
            )}
            {suggestion && lead && !projectId && (
              <details className={sheet.disclosure}>
                <summary>{t("pages:research.questions")}</summary>
                <p>{suggestion.question}</p>
                <p className={sheet.footnote}>{suggestion.source}</p>
                <button
                  type="button"
                  className={sheet.textAction}
                  onClick={() => enter(lead)}
                >
                  {t("pages:research.sourceWork")}
                </button>
              </details>
            )}

          </>
        )}
      </OverviewSheet>
      {evidence && <dialog ref={dialog} className={thread.modal} onClose={()=>setEvidence(null)} aria-label={evidence.work.title}>
        <header><strong>{evidence.work.title}</strong><button type="button" aria-label={t("pages:atlas.close")} onClick={()=>dialog.current?.close()}><X size={16}/></button></header>
        <ResearchThread key={evidence.project.id+evidence.work.id} projectId={evidence.project.id}
          work={detail.data[evidence.project.id]?.works.find(w=>w.id===evidence.work.id) || evidence.work}
          initialChange={evidence.work.headline?.change_id} initialEvidence={evidence.index} onChanged={()=>{detail.refresh();refresh();}}/>
      </dialog>}
      {pick && (
        <section
          className={css.picker}
          role="dialog"
          aria-label={sessionsLabel}
        >
          <header>
            <strong>{sessionsLabel}</strong>
            <button
              aria-label={t("pages:atlas.close")}
              onClick={() => setPick(null)}
            >
              <X />
            </button>
          </header>
          {pick.ids.map((ref) => (
            <DeskRow
              key={ref.runtime + ref.nativeId}
              title={
                sessions.find((s) => s.id === ref.nativeId)?.title ||
                ref.nativeId
              }
              icon={MessageSquare}
              onOpen={() =>
                launch(
                  ref.nativeId,
                  pick.target.project.id,
                  pick.target.work.id,
                  pick.surface,
                )
              }
            />
          ))}
          {!readOnly && (
            <DeskRow
              title={t("nav:projects.newSession")}
              icon={Plus}
              onOpen={() =>
                void draft(pick.target.project, pick.target.work, pick.surface)
              }
            />
          )}
        </section>
      )}
      {readonlyWork && (
        <section
          className={css.inspector}
          role="dialog"
          aria-label={readonlyWork.work.title}
        >
          <header>
            <strong>{readonlyWork.work.title}</strong>
            <button
              onClick={() => setReadonlyWork(null)}
              aria-label={t("pages:atlas.close")}
            >
              <X size={16} />
            </button>
          </header>
          <ResearchOverview
            project={readonlyWork.project}
            workSelection={{
              id: readonlyWork.work.id,
              change: (id) => {
                const work = data[readonlyWork.project.id]?.works.find(
                  (w) => w.id === id,
                );
                setReadonlyWork(
                  work ? { project: readonlyWork.project, work } : null,
                );
              },
            }}
          />
        </section>
      )}
      {notice && (
        <button className={css.notice} onClick={() => setNotice("")}>
          {notice} ×
        </button>
      )}
    </>
  );
}
