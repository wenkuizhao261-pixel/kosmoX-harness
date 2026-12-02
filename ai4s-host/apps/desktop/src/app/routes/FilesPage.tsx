import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronRight,
  PanelLeft,
  RefreshCw,
  Dna,
  FileText,
  Film,
  FlaskConical,
  Folder,
  FolderSymlink,
  Image as ImageIcon,
  Highlighter,
  Loader2,
  NotebookPen,
  Sheet,
  X,
} from "lucide-react";
import { extOf, extToKind, previewKindForName, type PreviewKind } from "@/lib/artifacts";
import { ProjectFileTree } from "@/components/files/ProjectFileTree";
import { listDir, type DirEntry, type FileRoot } from "@/lib/artifactFile";
import { isTauri, unlinkProjectFolder, workspaceBase } from "@/lib/tauri";
import { isGatewayWeb } from "@/lib/webMode";
import { useIsMobile } from "@/lib/useIsMobile";
import { useRuntimeStore } from "@/lib/runtime";
import { useLayoutStore } from "@/lib/layout";
import { isWithin, pathKey, samePath } from "@/lib/workspacePath";
import { toast } from "@/lib/toast";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { useNavigate } from "react-router-dom";
import { baseName } from "@/components/thread/WorkspaceChip";
import { NotebookEditor } from "@/components/notebook/NotebookEditor";
import { FilePreviewInspector } from "@/components/inspector/FilePreviewInspector";
import { FileContextMenu } from "@/components/files/FileContextMenu";
import { PANE_HEADER, PANE_ICON_BUTTON } from "@/components/inspector/RightPane";
import { cn } from "@/lib/cn";
import { useOverlayTitlebar } from "@/lib/store";
import { GLOBAL_FILES_LOCATION, rememberDirectory, rememberedDirectory } from "@/lib/filesLocation";

const EXT_LANG: Record<string, string> = {
  py: "python", r: "r", jl: "julia", sh: "bash", tex: "latex", md: "markdown",
};


function iconFor(entry: DirEntry) {
  if (entry.link) return <FolderSymlink size={15} className="text-accent" />;
  if (entry.isDir) return <Folder size={15} className="text-accent" />;
  const kind = previewKindForName(entry.name);
  const cls = "text-muted";
  if (entry.name.endsWith(".ipynb")) return <NotebookPen size={15} className={cls} />;
  if (kind === "image" || kind === "fits" || kind === "anomaly" || kind === "phase") return <ImageIcon size={15} className={cls} />;
  if (kind === "video") return <Film size={15} className={cls} />;
  if (kind === "table") return <Sheet size={15} className={cls} />;
  if (kind === "molecule" || kind === "dos" || kind === "bands") return <FlaskConical size={15} className={cls} />;
  if (kind === "genome") return <Dna size={15} className={cls} />;
  if (kind === "qcode") return <Highlighter size={15} className={cls} />;
  return <FileText size={15} className={cls} />;
}

/**
 * Unlinking a project's linked folder from its row: the link the move put in
 * the project folder (see `LinkedFolder`). Asks first; only the link and its
 * index entry go — the folder it points at is never touched. A link the app did
 * not make has no owner and offers nothing.
 */
function useUnlinkFolder(onDone: () => void) {
  const { t } = useTranslation("pages");
  const projects = useRuntimeStore((s) => s.projects);
  const refreshProjects = useRuntimeStore((s) => s.refreshProjects);
  const [pending, setPending] = useState<{ projectId: string; path: string } | null>(null);
  const ownerOf = (entry: DirEntry) => {
    if (!entry.link || !isTauri) return null;
    for (const p of projects) {
      const l = p.linked?.find((x) => samePath(x.path, entry.link) && x.link.split(/[\\/]/).pop() === entry.name);
      if (l) return { projectId: p.id, path: l.path };
    }
    return null;
  };
  const dialog = pending && (
    <ConfirmDialog
      title={t("files.linked.unlinkTitle")}
      body={t("files.linked.unlinkBody")}
      confirmLabel={t("files.linked.unlink")}
      // eslint-disable-next-line i18next/no-literal-string -- dialog tone, not UI copy
      tone="default"
      onConfirm={() => {
        const { projectId, path } = pending;
        setPending(null);
        void unlinkProjectFolder(projectId, path)
          .then(refreshProjects)
          .then(onDone)
          .catch((e) => toast.error(e instanceof Error ? e.message : String(e)));
      }}
      onCancel={() => setPending(null)}
    />
  );
  return { ownerOf, request: setPending, dialog };
}

/** A row's name, and — for a linked folder — a quiet tag saying so, with where
 *  it really is on hover. */
function EntryName({ entry }: { entry: DirEntry }) {
  const { t } = useTranslation("pages");
  return (
    <>
      <span className="flex-1 truncate">{entry.name}</span>
      {entry.link && (
        <span className="shrink-0 rounded px-1 text-[11px] text-muted" title={entry.link}>
          {t("files.linked.tag")}
        </span>
      )}
    </>
  );
}

function humanSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * GLOBAL file explorer: browses from the base folder (Settings → Workspace),
 * which contains the structured `projects/` and `sessions/` collections — not
 * the active session only.
 * Directories are navigable via a breadcrumb; files open in the same viewers
 * used elsewhere (figures, tables, PDF, molecule, genome tracks, notebooks),
 * so all past work is reachable in one place.
 */
export function FilesPage({
  onOpenFile,
  onClose,
}: {
  onOpenFile?: (entry: DirEntry) => void;
  /** In a pane: the ✕ goes at the end of the breadcrumb row, since this page
   *  has no title bar of its own and the pane adds none. */
  onClose?: () => void;
} = {}) {
  const { t } = useTranslation(["pages", "common"]);
  const isMobile = useIsMobile();
  const overlayTitlebar = useOverlayTitlebar();
  // Base-relative; "" = the base folder. Persisted client-side so returning to
  // Files continues from the directory the user was browsing.
  const [dir, setDirState] = useState(() => rememberedDirectory(GLOBAL_FILES_LOCATION));
  const [entries, setEntries] = useState<DirEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<DirEntry | null>(null);
  // The base folder's path, for the root crumb (name + full path on hover).
  const [basePath, setBasePath] = useState<string | null>(null);
  useEffect(() => {
    void workspaceBase().then(setBasePath).catch(() => {});
  }, []);

  const setDir = (next: string) => {
    rememberDirectory(GLOBAL_FILES_LOCATION, next);
    setDirState(next);
  };

  const load = useCallback(async (rel: string) => {
    setEntries(null);
    setError(null);
    try {
      setEntries(await listDir(rel, "base"));
    } catch (e) {
      if (rel) {
        rememberDirectory(GLOBAL_FILES_LOCATION, "");
        setDirState("");
        return;
      }
      setError(e instanceof Error ? e.message : String(e));
      setEntries([]);
    }
  }, []);

  useEffect(() => {
    void load(dir);
  }, [dir, load]);
  const unlink = useUnlinkFolder(() => void load(dir));

  const open = (entry: DirEntry) => {
    if (entry.isDir) {
      setSelected(null);
      setDir(entry.path);
      return;
    }
    // In a pane the caller opens the file beside the tree; as a route there is
    // nowhere to put it but here, so the page takes itself over.
    if (onOpenFile) onOpenFile(entry);
    else setSelected(entry);
  };

  const crumbs = dir ? dir.split("/") : [];
  // In a pane the file opens BESIDE this one, so there is nothing to preview
  // here: the tree takes the whole pane, the way a file tree does in VS Code or
  // in Orca's sidebar. Keeping the preview column gave every Files pane a dead
  // half reading "Select a file to preview it here" that could never fill.
  const isTree = Boolean(onOpenFile);

  // Phone-width: the fixed 288px list + preview can't share the screen, so the
  // page becomes single-pane — the list fills the width, opening a file swaps
  // to a full-width preview, and its Close button returns to the list.
  return (
    <div className="flex h-full min-h-0">
      <div
        className={cn(
          "flex flex-col",
          isTree
            ? "w-full"
            : cn("border-r border-border", isMobile ? cn("w-full", selected && "hidden") : "w-72 shrink-0"),
        )}
      >
        {/* PANE_HEADER's 32px, so its line meets the preview header's; the
            window drags from it since the page has no titlebar strip above. */}
        <div
          data-tauri-drag-region={overlayTitlebar || undefined}
          className={cn(PANE_HEADER, "gap-0.5 overflow-x-auto whitespace-nowrap px-3 text-[13px]")}
        >
          <button
            className={cn("rounded px-1 hover:bg-surface-2", dir ? "text-link" : "font-medium text-text")}
            onClick={() => setDir("")}
            title={basePath ?? undefined}
          >
            {baseName(basePath)}
          </button>
          {crumbs.map((part, i) => {
            const to = crumbs.slice(0, i + 1).join("/");
            const isLast = i === crumbs.length - 1;
            return (
              <span key={to} className="flex items-center gap-0.5">
                <ChevronRight size={13} className="text-muted" />
                <button
                  className={cn("rounded px-1 hover:bg-surface-2", isLast ? "font-medium text-text" : "text-link")}
                  onClick={() => setDir(to)}
                >
                  {part}
                </button>
              </span>
            );
          })}
          {onClose && (
            <>
              <div className="flex-1" />
              <button
                onClick={onClose}
                aria-label={t("files.pane.closeAria")}
                className="rounded p-1 text-muted hover:bg-border hover:text-error"
              >
                <X size={13} strokeWidth={1.5} />
              </button>
            </>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {entries === null && (
            <div className="flex items-center gap-2 p-2 text-sm text-muted">
              <Loader2 size={14} className="animate-spin" /> {t("files.loading")}
            </div>
          )}
          {error && <div className="p-2 text-sm text-error">{error}</div>}
          {entries && entries.length === 0 && !error && (
            <div className="p-2 text-sm text-muted">
              {isTauri || isGatewayWeb ? t("files.folderEmpty") : t("files.explorerUnavailableWeb")}
            </div>
          )}
          {entries?.map((entry) => (
            <FileContextMenu
              key={entry.path}
              entry={entry}
              root="base"
              onUnlink={unlink.ownerOf(entry) ? () => unlink.request(unlink.ownerOf(entry)) : undefined}
            >
              <button
                onClick={() => open(entry)}
                className={cn(
                  "flex w-full items-center gap-2 rounded-input px-2 py-1.5 text-left text-[13px] hover:bg-surface-2",
                  selected?.path === entry.path ? "bg-surface-2 text-text" : "text-text/90",
                )}
              >
                {iconFor(entry)}
                <EntryName entry={entry} />
                {!entry.isDir && <span className="shrink-0 text-[11px] text-muted">{humanSize(entry.size)}</span>}
                {entry.isDir && <ChevronRight size={14} className="shrink-0 text-muted" />}
              </button>
            </FileContextMenu>
          ))}
        </div>
      </div>

      {unlink.dialog}
      {!isTree && (
        <div className={cn("min-h-0 flex-1", isMobile && !selected && "hidden")}>
          {selected ? (
            <FilePreview key={selected.path} entry={selected} root="base" onClose={() => setSelected(null)} />
          ) : (
            <div className="flex h-full items-center justify-center p-8 text-center text-sm text-muted">
              {t("files.selectFilePrompt")}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function FilePreview({
  entry,
  root,
  directory,
  onClose,
  controls,
}: {
  entry: DirEntry;
  root: FileRoot;
  directory?: string;
  onClose: () => void;
  controls?: React.ReactNode;
}) {
  const ext = extOf(entry.name);
  if (ext === "ipynb")
    return <NotebookEditor path={entry.path} root={root} onClose={onClose} controls={controls} />;
  const kind: PreviewKind = previewKindForName(entry.name);
  return (
    <FilePreviewInspector
      workspaceDirectory={directory}
      data={{
        variant: "file",
        path: entry.path,
        filename: entry.name,
        artifact: extToKind(ext),
        language: EXT_LANG[ext] ?? (kind === "text" ? ext : undefined),
        root,
      }}
      onClose={onClose}
      controls={controls}
    />
  );
}

/** Foldable explorer scoped to the owning project (or to a standalone session). */
export function SessionFilesPane(props: {
  sessionId: string;
  sessionDir?: string;
  projectId?: string;
  onOpenFile?: (entry: DirEntry) => void;
  onClose: () => void;
  controls?: React.ReactNode;
}) {
  const scopeKey = props.projectId ? `project:${props.projectId}` : `session:${props.sessionId}:${props.sessionDir ?? ""}`;
  return <ScopedFilesPane key={scopeKey} {...props} scopeKey={scopeKey} />;
}

function ScopedFilesPane({ sessionDir, projectId, scopeKey, controls, onClose, onOpenFile }: Parameters<typeof SessionFilesPane>[0] & { scopeKey: string }) {
  const { t } = useTranslation(["pages", "common"]);
  const workspace = useRuntimeStore(s => s.workspace);
  const project = useRuntimeStore(s => s.projects.find(p => p.id === projectId));
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const root: FileRoot = projectId ? `project:${projectId}` : "workspace";
  const [base, setBase] = useState<string | null>(null);
  const [selected, setSelected] = useState<DirEntry | null>(null);
  const [version, setVersion] = useState(0);
  const [treeHidden, setTreeHidden] = useState(false);
  const refresh = () => setVersion(v => v + 1);
  const unlink = useUnlinkFolder(refresh);
  useEffect(() => { void workspaceBase().then(setBase).catch(() => {}); }, []);
  const label = project?.name ?? baseName(sessionDir ?? workspace);
  const openLinked = (entry: DirEntry) => {
    const target = entry.link!;
    if (!entry.isDir || !base || !isWithin(target, base) || samePath(target, base)) {
      toast.error(t("files.linked.outsideBase", { path: target })); return;
    }
    rememberDirectory(GLOBAL_FILES_LOCATION, pathKey(target).slice(pathKey(base).length + 1));
    if (isMobile) navigate("/files"); else useLayoutStore.getState().openContentPane({ kind: "files" });
  };
  const waiting = !projectId && isTauri && sessionDir && !samePath(sessionDir, workspace);
  const treeVisible = !treeHidden && !(isMobile && selected);
  const toggleTree = () => {
    if (isMobile && selected) {
      setSelected(null);
      setTreeHidden(false);
    } else {
      setTreeHidden(v => !v);
    }
  };
  return <div className="flex h-full min-h-0 min-w-0 flex-col">
    {unlink.dialog}
    <div className={PANE_HEADER}>
      <button type="button" className={PANE_ICON_BUTTON} title={t("files.toggleTree")} aria-label={t("files.toggleTree")}
        aria-expanded={treeVisible} onClick={toggleTree}><PanelLeft size={14} /></button>
      <Folder size={14} className="shrink-0 text-accent" />
      <span className="min-w-0 flex-1 truncate text-[13px] font-medium" title={project?.path ?? sessionDir}>{label}</span>
      <button type="button" aria-label={t("files.refreshTree")} title={t("files.refreshTree")} className={PANE_ICON_BUTTON} onClick={refresh}><RefreshCw size={13} /></button>
      {controls}
      <button type="button" className={PANE_ICON_BUTTON} aria-label={t("files.pane.closeAria")} onClick={onClose}><X size={14} /></button>
    </div>
    {waiting ? <div role="status" className="p-3 text-sm text-muted">{t("files.treeInactive")}</div> :
      <div className="flex min-h-0 flex-1">
        {treeVisible && <aside className={cn("min-w-0 overflow-auto", selected ? "w-[32%] max-w-64 shrink-0 border-r border-border" : "flex-1")}>
          <ProjectFileTree key={version} scopeKey={scopeKey} root={root} dir={projectId ? undefined : sessionDir} label={label}
            selected={selected?.path} onFile={onOpenFile ?? setSelected} onLinked={openLinked} rowIcon={iconFor} rowName={entry => <EntryName entry={entry} />}
            onUnlink={entry => { const owner = unlink.ownerOf(entry); return owner ? () => unlink.request(owner) : undefined; }} />
        </aside>}
        {selected && <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
          <FilePreview key={selected.path} entry={selected} root={root} directory={projectId ? undefined : sessionDir}
            onClose={() => { setSelected(null); setTreeHidden(false); }} />
        </div>}
        {!selected && treeHidden && <button className="m-auto rounded-input p-2 text-sm text-link" onClick={() => setTreeHidden(false)}>{t("files.showTree")}</button>}
      </div>}
  </div>;
}
