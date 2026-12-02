import { useEffect, useRef, useState } from "react";
import { ArrowRight, ArrowUp, ChevronDown, ChevronLeft, ChevronRight, Clock3, Folder, FolderPlus, MessageSquare, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ResearchWork } from "@/lib/kosmoxResearch";
import type { ProjectInfo } from "@/lib/tauri";
import { dateLabel, statusLabel } from "@/components/workbench/researchBrief";
import css from "./HomeLaunchpad.module.css";

type Entry = {project: ProjectInfo; work: ResearchWork};
const parkedHomeDraft = {text: "", projectId: ""};
type Props = {
  projects: ProjectInfo[];
  works: Entry[];
  lead?: Entry;
  lastChat?: {id:string;title:string};
  onResume: (id:string) => void;
  suggestion?: {question: string; source: string} | null;
  readOnly: boolean;
  loading: boolean;
  partial: string;
  onDraft: (text: string, project?: ProjectInfo) => Promise<boolean>;
  onNewProject: () => void;
  onHistory: () => void;
  onEnter: (entry: Entry) => void;
  onEvidence: (entry: Entry) => void;
  onRefresh: () => void;
};

export function HomeLaunchpad({
  projects, works, lead, lastChat, onResume, suggestion, readOnly, loading, partial, onDraft, onNewProject, onHistory, onEnter, onEvidence, onRefresh,
}: Props) {
  const { t, i18n } = useTranslation(["pages", "nav", "session"]);
  const [query, setQuery] = useState(parkedHomeDraft.text);
  const [projectId, setProjectId] = useState(parkedHomeDraft.projectId);
  const [opening, setOpening] = useState(false);
  const [position, setPosition] = useState({previous:false, next:false});
  const shelf = useRef<HTMLDivElement>(null);
  const scope = projects.find(p => p.id === projectId);
  useEffect(() => {
    const el = shelf.current;
    if (!el) return;
    function measure() {
      if (!el) return;
      setPosition({previous: el.scrollLeft > 2, next: el.clientWidth + el.scrollLeft < el.scrollWidth - 2});
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    el.addEventListener("scroll", measure, {passive: true});
    return () => {observer.disconnect(); el.removeEventListener("scroll", measure);};
  }, [works.length]);

  async function compose() {
    if (readOnly || opening || !query.trim()) return;
    setOpening(true);
    try {
      if (await onDraft(query.trim(), scope)) {
        parkedHomeDraft.text = "";
        parkedHomeDraft.projectId = "";
      }
    }
    finally { setOpening(false); }
  }
  function scrollShelf(direction: -1 | 1) {
    if (shelf.current) shelf.current.scrollBy({
      left: direction * shelf.current.clientWidth * .85,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
  }
  return <main className={css.home} data-testid="research-home-canvas" data-layout="structured" data-canvas-scope="home">
    <div className={css.hero}>
      <div className={css.launch}>
        <div className={css.intro}>
        {lastChat && <button type="button" className={css.resume} data-testid="home-resume-conversation"
          onClick={() => onResume(lastChat.id)}>
          <Clock3 size={14} aria-hidden/><span>{t("pages:home.resume")}</span><strong>{lastChat.title}</strong><ArrowRight size={15} aria-hidden/>
        </button>}
        <div className={css.titleRow}>
          <h1>{t("pages:home.welcome")}</h1>
          <div className={css.actions}>
            <button type="button" onClick={onHistory}><MessageSquare size={14}/>{t("pages:atlas.history")}</button>
            {!readOnly && <button type="button" onClick={onNewProject}><FolderPlus size={15}/>{t("nav:projects.new")}</button>}
          </div>
        </div>
        </div>
        {!readOnly ? <form className={css.composer} onSubmit={event => {event.preventDefault(); void compose();}}>
          <textarea aria-label={t("pages:home.question")} placeholder={t("pages:home.question")} disabled={opening}
            value={query} onChange={event => {parkedHomeDraft.text = event.target.value; setQuery(event.target.value);}}
            onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
              event.preventDefault(); void compose();
            }}} />
          <div className={css.composerTools}>
            <label className={css.scope}>
              <Folder size={15} aria-hidden/>
              <span>{scope?.name || t("pages:research.freeExploration")}</span><ChevronDown size={13} aria-hidden/>
              <select aria-label={t("pages:home.scope")} value={scope?.id || ""} disabled={opening} onChange={event=>{
                parkedHomeDraft.projectId = event.target.value; setProjectId(event.target.value);
              }}>
                <option value="">{t("pages:research.freeExploration")}</option>
                {projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
            <button type="submit" className={css.submit} title={t("pages:home.draft")} aria-label={t("pages:home.draft")}
              disabled={!query.trim() || opening}><ArrowUp size={19}/></button>
          </div>
        </form> : <p className={css.readOnly}>{t("pages:atlas.readOnly")}</p>}
      </div>
    </div>
    <section className={css.recent} data-overview-section="works" aria-labelledby="home-recent-works">
      <header className={css.recentTitle}>
        <h2 id="home-recent-works">{t("pages:research.recentWorks")}</h2>
        <button type="button" title={t("pages:research.refreshRecords")} aria-label={t("pages:research.refreshRecords")} onClick={onRefresh}><RefreshCw size={15}/></button>
        {works.length > 1 && <div className={css.arrows}>
          <button type="button" aria-label={t("pages:home.previous")} disabled={!position.previous} onClick={()=>scrollShelf(-1)}><ChevronLeft size={18}/></button>
          <button type="button" aria-label={t("pages:home.next")} disabled={!position.next} onClick={()=>scrollShelf(1)}><ChevronRight size={18}/></button>
        </div>}
      </header>
      {works.length > 0 ? <div className={css.rail} ref={shelf}>
        {works.map(({project,work})=><article key={project.id+work.id} className={css.work}>
          <button type="button" className={css.openWork} data-work-id={work.id} onClick={()=>onEnter({project,work})}>
            <span className={css.workProject}><Folder size={13}/>{project.name}</span>
            <strong>{work.title}</strong>
            {(work.headline?.statement || work.focus) && <span className={css.workProgress}>{work.headline?.statement || work.focus}</span>}
            <small>{statusLabel(work,t)} {work.updatedAt && " · "+dateLabel(work.updatedAt,i18n.language)}</small>
          </button>
          {work.headline && <button type="button" className={css.evidence} onClick={()=>onEvidence({project,work})}>
            {t("session:evolution.viewSources")}<ArrowRight size={12}/>
          </button>}
        </article>)}
      </div> : <p className={css.empty}>{t(loading ? "pages:research.readingRecords" : "pages:research.noWork")}</p>}
      {partial && <p role="status" className={css.empty}>{partial}</p>}
      {suggestion && lead && <details className={css.questions}>
        <summary>{t("pages:research.questions")}</summary>
        <p>{suggestion.question}</p><small>{suggestion.source}</small>
        <button type="button" className={css.evidence} onClick={()=>onEnter(lead)}>{t("pages:research.sourceWork")} <ArrowRight size={12}/></button>
      </details>}
    </section>
  </main>;
}
