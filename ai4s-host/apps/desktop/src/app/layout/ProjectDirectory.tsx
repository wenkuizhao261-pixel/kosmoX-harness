import { ArrowLeft, Folder, Layers3, MessagesSquare } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link, useLocation } from "react-router-dom";
import { useProjectBriefs } from "@/components/workbench/useProjectBriefs";
import { projectSessionPath, useProjectSessions } from "@/lib/projectSessions";
import { useRuntimeStore } from "@/lib/runtime";
import css from "./HomeChrome.module.css";

export function projectWorkPath(projectId: string, search: string, work?: string) {
  const params = new URLSearchParams(search);
  for (const key of ["change","sourceKind","sourceId","sourceRevision","view"]) params.delete(key);
  if (work) params.set("work", work);
  else {
    params.delete("work");
    params.set("view","overview");
  }
  return "/projects/" + encodeURIComponent(projectId) + (params.size ? "?" + params : "");
}

export function ProjectDirectory({projectId}: {projectId: string}) {
  const {t} = useTranslation(["pages","nav"]);
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const project = useRuntimeStore(s => s.projects.find(p => p.id === projectId));
  const briefs = useProjectBriefs(project ? [project.id] : []);
  const summary = project ? briefs.data[project.id] : undefined;
  const works = summary?.works ?? [];
  const requested = {runtime:params.get("runtime") ?? "", nativeId:params.get("session") ?? ""};
  const sessions = useProjectSessions(projectId, works, requested);
  const activeWork = params.get("work");
  return <nav className={css.projectDrawer} data-testid="project-directory" aria-label={project?.name ?? t("research.project")}>
    <Link to="/" className={css.conversations}><ArrowLeft size={15}/>{t("nav:home.myProjects")}</Link>
    {project && <>
      <h2 className={css.directoryTitle}>{project.name}</h2>
      <Link to={projectWorkPath(projectId,location.search)} state={location.state}
        aria-current={!activeWork ? "page":undefined} className={css.scopeRow}><Folder size={15}/>{t("research.project")}</Link>
      <section>
        <h3>{t("atlas.works")}</h3>
        {summary?.availability==="unavailable" ? <button className={css.scopeRow} onClick={briefs.refresh}>{t("research.refreshRecords")}</button> :
          works.map(work => <Link key={work.id} className={css.scopeRow}
            data-work-id={work.id} to={projectWorkPath(projectId,location.search,work.id)} state={location.state}
            aria-current={activeWork===work.id ? "page":undefined}><Layers3 size={14}/><span>{work.title}</span></Link>)}
      </section>
      <section>
        <h3>{t("nav:home.conversations")}</h3>
        {sessions.map(session => <Link key={JSON.stringify([session.runtime,session.nativeId])} className={css.scopeRow}
          data-session-id={session.nativeId} data-runtime={session.runtime} aria-current={requested.runtime===session.runtime && requested.nativeId===session.nativeId ? "page":undefined}
          state={location.state} to={projectSessionPath(projectId,location.search,session)}><MessagesSquare size={14}/><span>{session.title}</span></Link>)}
        {!sessions.length && !briefs.loading && <p className={css.empty}>{t("atlas.noProjectSessions")}</p>}
      </section>
    </>}
  </nav>;
}
