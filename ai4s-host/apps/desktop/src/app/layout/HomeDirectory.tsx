import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, NavLink } from "react-router-dom";
import { Folders, Folder, FolderInput, MessagesSquare, Pin, PanelsTopLeft, Search, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ProjectInfo } from "@/lib/tauri";
import css from "./HomeChrome.module.css";

export function HomeDirectory({ projects, recencyOf, searchRequest, create }: {
  projects: ProjectInfo[];
  recencyOf: (project: ProjectInfo) => number;
  searchRequest?: number;
  create?: ReactNode;
}) {
  const {t, i18n} = useTranslation("nav");
  const [pinned, setPinned] = useState(false);
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (searchRequest !== undefined) input.current?.focus();
  }, [searchRequest]);
  const formatter = useMemo(() => new Intl.DateTimeFormat(i18n.language, {
    year: "numeric", month: "short", day: "numeric",
  }), [i18n.language]);
  const needle = query.trim().toLocaleLowerCase();
  const rows = projects.filter(p => (!pinned || p.pinned) && p.name.toLocaleLowerCase().includes(needle))
    .map(p => ({p, at: recencyOf(p)}))
    .sort((a,b) => b.at - a.at || a.p.name.localeCompare(b.p.name));
  const now = new Date();
  const year = now.getFullYear();
  const recent = new Date(year, now.getMonth(), now.getDate() - 6).getTime();
  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const date = new Date(row.at);
    const group = row.at >= recent ? t("home.recent") : date.getFullYear() === year ? t("home.thisYear") : String(date.getFullYear());
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push(row);
  }
  return <div className={css.directoryBody}>
    <div className={css.segments} role="group" aria-label={t("projects.heading")}>
      <button type="button" aria-pressed={!pinned} onClick={()=>setPinned(false)}><Folders size={14}/>{t("home.myProjects")}</button>
      <button type="button" aria-pressed={pinned} onClick={()=>setPinned(true)}><Pin size={14}/>{t("home.pinned")}</button>
    </div>
    <NavLink to="/history" data-testid="home-conversations" className={css.conversations}><MessagesSquare size={15}/>{t("home.conversations")}</NavLink>
    <label className={css.search}>
      <Search size={15}/>
      <input type="search" ref={input} aria-label={t("projects.pageSearch")} placeholder={t("projects.pageSearch")}
        value={query} onChange={e=>setQuery(e.target.value)} />
      {query && <button type="button" aria-label={t("sidebar.searchClear")} onClick={()=>{setQuery("");input.current?.focus();}}><X size={13}/></button>}
    </label>
    <div className={css.projectList} data-testid="home-project-list">
      {[...groups].map(([group, entries]) => <section key={group}>
        <h2>{group}</h2>
        {entries.map(({p,at}) => <Link key={p.id} to={"/projects/"+encodeURIComponent(p.id)} data-project-id={p.id}
          className={css.projectRow} title={p.name}>
          <span aria-hidden="true" className={css.projectMark}>{p.imported ? <FolderInput size={18}/> : <PanelsTopLeft size={18}/>}</span>
          <span className={css.rowContent}><strong>{p.name}</strong>
            <small><Folder size={11}/><time dateTime={new Date(at).toISOString()}>{formatter.format(at)}</time>{p.pinned && <Pin size={10} aria-label={t("home.pinned")}/>}</small>
          </span>
        </Link>)}
      </section>)}
      {!rows.length && <p className={css.empty}>{query ? t("projects.noResults") : pinned ? t("home.noPins") : t("home.noProjects")}</p>}
    </div>
    <footer className={css.directoryFoot}><Link to="/projects"><Folders size={15}/>{t("projects.seeAll")}</Link>{create}</footer>
  </div>;
}
