import { ArrowUpRight, BookOpen, FileText, Folder, GitCommitHorizontal, MessagesSquare, StickyNote } from "lucide-react";
import type { ResearchSceneItem } from "@/lib/projectResearchScene";
import css from "./ProjectResearchFocus.module.css";

export function ResearchMapNode({item,onOpen}:{item:ResearchSceneItem;onOpen:()=>void}) {
  const role=item.projectRoot?"project":item.openWork?"work":item.session?"session":item.materialRef?"material":
    item.openChange||item.change?"judgment":item.openStep?"step":"record";
  const Icon={project:Folder,work:BookOpen,session:MessagesSquare,material:FileText,judgment:GitCommitHorizontal,step:StickyNote,record:FileText}[role];
  const title=item.title;
  const compact=role==="judgment" || role==="record" || role==="step";
  const primary=compact ? item.text : title;
  const secondary=compact ? "" : item.text;
  const content=<>
    <span className={css.nodeType}><Icon size={14} strokeWidth={1.6}/>{item.kindLabel || title}
      {item.change && <time dateTime={item.change.source_at}>{item.change.source_at.slice(0,10)}</time>}
    </span>
    <strong className={css.nodeTitle}>{primary}</strong>
    {secondary && <span className={css.nodeSummary}>{secondary}</span>}
    {!item.projectRoot && <ArrowUpRight className={css.nodeArrow} size={14}/>}
  </>;
  if(item.projectRoot)return <div data-map-role={role} className={css.mapNode}>{content}</div>;
  return <button type="button" data-scene-item={item.id} data-map-role={role} data-canvas-work={item.openWork?true:undefined} data-work-id={item.openWork}
    data-canvas-session={item.session?true:undefined} data-runtime={item.session?.runtime} data-native-id={item.session?.nativeId}
    data-related={item.related || undefined} aria-pressed={item.session?!!item.related:undefined} className={css.mapNode}
    title={[title,item.text].filter(Boolean).join("\n")} onPointerDown={e=>e.stopPropagation()} onPointerUp={e=>e.stopPropagation()}
    onClick={e=>{e.stopPropagation();onOpen();}}>{content}</button>;
}
