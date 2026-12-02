import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronDown, ChevronRight, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { isGatewayWeb } from "@/lib/webMode";
import { isTauri } from "@/lib/tauri";
import { listDir, type DirEntry, type FileRoot } from "@/lib/artifactFile";
import { FileContextMenu } from "@/components/files/FileContextMenu";
import { cn } from "@/lib/cn";

interface TreeProps {
  scopeKey: string;
  root: FileRoot;
  dir?: string;
  label: string;
  selected?: string;
  onFile: (entry: DirEntry) => void;
  onLinked: (entry: DirEntry) => void;
  onUnlink: (entry: DirEntry) => (() => void) | undefined;
  rowIcon: (entry: DirEntry) => ReactNode;
  rowName: (entry: DirEntry) => ReactNode;
}

const expandedKey = (scope: string) => "kosmox.files.expanded.v1:" + scope;
function loadExpanded(scope: string): Set<string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(expandedKey(scope)) ?? "[]");
    return new Set(Array.isArray(saved) ? saved.slice(0, 300).filter((p): p is string => typeof p === "string") : []);
  } catch { return new Set(); }
}

interface BranchProps extends TreeProps {
  expanded: Set<string>;
  toggle: (path: string) => void;
  path: string;
  level: number;
  focusPath: string | null;
  setFocusPath: (path: string) => void;
}

function Branch(props: BranchProps) {
  const { path, level, root, dir, toggle, expanded } = props;
  const { t } = useTranslation("pages");
  const [entries, setEntries] = useState<DirEntry[] | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setEntries(null);
    setError(false);
    void listDir(path, root, dir).then(items => { if (live) setEntries(items); })
      .catch(() => { if (live) setError(true); });
    return () => { live = false; };
  }, [path, root, dir, attempt]);
  if (error) return <button className="px-3 py-2 text-left text-xs text-muted hover:text-text" onClick={() => setAttempt(n => n + 1)}>
    <RefreshCw size={12} className="mr-1 inline" />{t("files.treeRetry")}
  </button>;
  if (!entries?.length) return <div role="status" className="px-3 py-2 text-xs text-muted" style={{ paddingInlineStart: level * 12 }}>
    {entries ? t(isTauri || isGatewayWeb ? "files.folderEmpty" : "files.explorerUnavailableWeb") : t("files.loading")}
  </div>;
  return <>{entries.map((entry, index) => {
    const folder = entry.isDir && !entry.link;
    const open = folder && expanded.has(entry.path);
    return <div key={entry.path} role="treeitem" aria-label={entry.name} aria-level={level}
      aria-expanded={folder ? open : undefined} aria-selected={!folder && props.selected === entry.path}>
      <FileContextMenu entry={entry} root={root} onUnlink={props.onUnlink(entry)}>
        <button type="button" data-path={entry.path} data-parent={path}
          tabIndex={props.focusPath === entry.path || (!props.focusPath && level === 1 && index === 0) ? 0 : -1}
          onFocus={() => props.setFocusPath(entry.path)} title={entry.name}
          onClick={() => { if (entry.link) props.onLinked(entry); else if (folder) toggle(entry.path); else props.onFile(entry); }}
          className={cn("flex w-full min-w-0 items-center gap-1.5 rounded-input py-1.5 pr-2 text-left text-[13px] outline-offset-[-2px] hover:bg-surface-2 focus-visible:outline focus-visible:outline-accent",
            props.selected === entry.path ? "bg-surface-2 text-link" : "text-text/90")}
          style={{ paddingInlineStart: 5 + (level - 1) * 13 }}>
          {folder ? (open ? <ChevronDown size={13} className="shrink-0 text-muted" /> : <ChevronRight size={13} className="shrink-0 text-muted" />)
            : <span className="w-[13px] shrink-0" />}
          {props.rowIcon(entry)}{props.rowName(entry)}
        </button>
      </FileContextMenu>
      {open && <div role="group"><Branch {...props} path={entry.path} level={level + 1} /></div>}
    </div>;
  })}</>;
}

/** Only mounted branches read disk. The enclosing keyed scope prevents a late
 * request in project A from filling a folder with the same name in B. */
export function ProjectFileTree(props: TreeProps) {
  const tree = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(() => loadExpanded(props.scopeKey));
  const [focusPath, setFocusPath] = useState<string | null>(null);
  const toggle = (path: string) => {
    setExpanded(old => {
      const next = new Set(old);
      if (next.has(path)) next.delete(path); else next.add(path);
      return next;
    });
  };
  useEffect(() => {
    try { localStorage.setItem(expandedKey(props.scopeKey), JSON.stringify([...expanded].slice(-300))); }
    catch { /* Storage may be disabled. */ }
  }, [props.scopeKey, expanded]);
  const move = (e: KeyboardEvent) => {
    const node = e.target as HTMLButtonElement;
    if (node.dataset.path === undefined) return;
    const rows = Array.from(tree.current!.querySelectorAll<HTMLButtonElement>("button[data-path]"));
    const index = rows.indexOf(node);
    const path = node.dataset.path;
    const item = node.closest("[role=treeitem]");
    switch (e.key) {
      case "ArrowDown": rows[Math.min(rows.length - 1, index + 1)]?.focus(); break;
      case "ArrowUp": rows[Math.max(0, index - 1)]?.focus(); break;
      case "Home": rows[0]?.focus(); break;
      case "End": rows[rows.length - 1]?.focus(); break;
      case "ArrowRight":
        if (item?.getAttribute("aria-expanded") === "false") toggle(path);
        else rows.find(x => x.dataset.parent === path)?.focus();
        break;
      case "ArrowLeft":
        if (expanded.has(path)) toggle(path);
        else rows.find(x => x.dataset.path === node.dataset.parent)?.focus();
        break;
      default: return;
    }
    e.preventDefault();
  };
  return <div role="tree" ref={tree} aria-label={props.label} onKeyDown={move} className="min-h-0 overflow-y-auto px-1.5 py-2">
    <Branch {...props} path="" level={1} expanded={expanded} toggle={toggle} focusPath={focusPath} setFocusPath={setFocusPath} />
  </div>;
}
