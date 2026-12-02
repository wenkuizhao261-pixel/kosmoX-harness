import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { Link, Outlet, useLocation } from "react-router-dom";
import { Home, Menu, PanelLeftClose, PanelLeftOpen, Command as CommandIcon, Settings } from "lucide-react";
import { directoryEvent, type DirectoryAction } from "@/lib/workspaceDirectory";
import { compactNavigation, initialNavigationCollapsed } from "@/lib/workspaceNavigation";
import css from "./CanvasShell.module.css";
import { Sidebar } from "@/components/sidebar/Sidebar";
import { LinkMenu } from "@/components/ui/LinkMenu";
import { JumpPalette } from "@/components/jump-palette/JumpPalette";
import { CommandPalette } from "@/components/command-palette/CommandPalette";
import { PaneDragGhost } from "@/components/session/PaneDragGhost";
import { StatusBar } from "@/components/status-bar/StatusBar";
import { Toaster } from "@/components/ui/Toaster";
import { SshSignInDialog } from "@/components/ui/SshSignInDialog";
import { SettingsRequestDialog } from "@/components/ui/SettingsRequestDialog";
import { adoptSourceFolder, startSessionScreen, useRuntimeStore } from "@/lib/runtime";
import { useHoverTracking } from "@/lib/hoverTracking";
import { ensureSetupProgressListener } from "@/lib/setup";
import { useOverlayTitlebar, useUiStore } from "@/lib/store";
import { ensureJupyter, openExternal, watchFullscreen } from "@/lib/tauri";
import { useSshStore } from "@/lib/ssh";
import { isGatewayWeb, gatewayToken, setUnauthorizedHandler } from "@/lib/webMode";
import { WebTokenGate } from "@/components/web/WebTokenGate";
import { useIsMobile } from "@/lib/useIsMobile";
import { MANY_TABS, rollCall } from "@/lib/tabRollCall";
import { toast } from "@/lib/toast";
import i18n from "@/i18n";
import {
  findLeaf,
  leaves,
  projectGroups,
  selectActiveProjectId,
  useLayoutStore,
  type SplitDir,
} from "@/lib/layout";
import { useNativeContextMenuGuard } from "@/lib/nativeMenu";
import { projectIdForPath } from "@/lib/projectScope";
import { researchToolsEntry } from "@/lib/researchToolsRoute";
import { overlayTitlebarStyle } from "@/lib/titlebar";
import { SettingsOrigin, useWorkspaceBeforeSettings } from "@/lib/settingsOrigin";
import { ProjectDirectory } from "./ProjectDirectory";
import { HomeActions } from "./HomeActions";
import home from "./HomeChrome.module.css";

function subscribeToWidth(listener: () => void) {
  window.addEventListener("resize", listener);
  return () => window.removeEventListener("resize", listener);
}

const PRODUCT_NAME = "KosmoX";

export function AppShell() {
  const { t } = useTranslation("nav");
  // One tracker for every message row in the app (lib/hoverTracking).
  useHoverTracking();
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const persistSidebar = useUiStore((s) => s.setSidebarCollapsed);
  const setPaletteOpen = useUiStore((s) => s.setPaletteOpen);
  const [directoryAction, setDirectoryAction] = useState<{action: DirectoryAction; serial: number}>({action:"directory",serial:0});
  const serial = useRef(0);
  const directoryTrigger = useRef<HTMLButtonElement>(null);
  const directoryPanel = useRef<HTMLDivElement>(null);
  const compact = useSyncExternalStore(subscribeToWidth, compactNavigation, () => false);
  const previousCompact = useRef(compact);
  const isMobile = useIsMobile();
  // Gateway web client: hold the app behind a token gate until authenticated.
  const [webReady, setWebReady] = useState(!isGatewayWeb || !!gatewayToken());

  const location = useLocation();
  const settingsOrigin = useWorkspaceBeforeSettings();
  const boardProject = location.pathname.match(/^\/projects\/([^/]+)\/?$/)?.[1];
  const liveSurface = location.pathname === "/live" || location.pathname.startsWith("/live/");
  const workSurface = !!boardProject || (liveSurface && !!researchToolsEntry(location));
  const homeSurface = location.pathname === "/";
  const projectNavigation = !!boardProject || homeSurface || location.pathname === "/history" || (liveSurface && !workSurface);
  const settingsSurface = location.pathname === "/settings" || location.pathname.startsWith("/settings/");
  const slimChrome = projectNavigation || settingsSurface;
  const screenProject = useLayoutStore(selectActiveProjectId);
  const activeProject = useRuntimeStore(s => {
    if (!workSurface) return undefined;
    if (boardProject) return s.projects.find(p => encodeURIComponent(p.id) === boardProject);
    const sessionId = location.pathname.slice("/live/".length);
    const linkedProject = sessionId && s.projects.find(project => project.linked?.some(link => link.sessionId === sessionId));
    if (linkedProject) return linkedProject;
    const session = s.sessions.find(row => row.id === sessionId);
    const id = session?.directory ? projectIdForPath(session.directory, s.projects) : screenProject;
    return s.projects.find(p => p.id === id);
  });
  const temporaryDirectory = (workSurface && !boardProject) || settingsSurface;
  const closeAfterNavigation = compact || temporaryDirectory;
  const setSidebarCollapsed = useCallback((value: boolean) => {
    if (temporaryDirectory || compact) useUiStore.setState({sidebarCollapsed: value});
    else persistSidebar(value);
  }, [persistSidebar, temporaryDirectory, compact]);
  const previousWorkSurface = useRef(false);
  const previousLocation = useRef(location.key);
  useLayoutEffect(() => {
    if (compact !== previousCompact.current || temporaryDirectory !== previousWorkSurface.current) {
      previousCompact.current = compact;
      previousWorkSurface.current = temporaryDirectory;
      useUiStore.setState({sidebarCollapsed: temporaryDirectory || initialNavigationCollapsed()});
    }
  }, [compact, temporaryDirectory]);
  useEffect(() => {
    const receive = (ev: Event) => {
      const action: DirectoryAction = (ev as CustomEvent<{ action?: DirectoryAction }>).detail?.action ?? "directory";
      setDirectoryAction({action, serial: ++serial.current});
      setSidebarCollapsed(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "b") {
        event.preventDefault();
        setSidebarCollapsed(!useUiStore.getState().sidebarCollapsed);
      }
      if (event.key === "Escape" && !event.defaultPrevented && !useUiStore.getState().sidebarCollapsed) {
        // Give the open picker / portal dialog first refusal on Escape.
        if (document.querySelector('[role="dialog"]:not([data-directory-panel]),[role="menu"]')) return;
        if (!temporaryDirectory && !compactNavigation() && !(event.target instanceof Node && directoryPanel.current?.contains(event.target)) &&
            event.target !== directoryTrigger.current) return;
        setSidebarCollapsed(true);
        directoryTrigger.current?.focus();
      }
    };
    window.addEventListener(directoryEvent, receive);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener(directoryEvent, receive);
      window.removeEventListener("keydown", onKey);
    };
  }, [setSidebarCollapsed, temporaryDirectory]);

  useEffect(() => {
    if (!sidebarCollapsed && closeAfterNavigation && directoryAction.action === "directory") directoryPanel.current?.focus();
  }, [sidebarCollapsed, closeAfterNavigation, directoryAction]);

  // A right-click on app chrome must not open the WebView's page menu.
  useNativeContextMenuGuard();

  // Ghostty-style split-pane shortcuts, live only on the /live surface. Disabled
  // where tiling can't work (phone width) and in Settings. New
  // panes start as a DRAFT — no session/folder until the pane's first send (#2).
  const splitDisabled = isMobile;
  useEffect(() => {
    if (splitDisabled) return;
    const doSplit = (dir: SplitDir) => {
      const layout = useLayoutStore.getState();
      // Empty group → the new draft fills it; otherwise split the focused pane.
      if (!layout.tree) {
        layout.dockSession("", dir === "row" ? "right" : "bottom", null);
        return;
      }
      // The pane being split from, read BEFORE the split moves the focus.
      const source = layout.focusedLeafId ? findLeaf(layout.tree, layout.focusedLeafId) : null;
      // A split continues the work in front of you, so the new pane starts in
      // the same folder — the pane offers "new folder" as one click while it is
      // still empty. Nothing is created until its first message either way.
      adoptSourceFolder(
        layout.split(dir, null),
        source ? { leafId: source.id, sessionId: source.sessionId } : null,
      );
    };
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (!window.location.pathname.startsWith("/live")) return;
      const layout = useLayoutStore.getState();
      const key = e.key.toLowerCase();
      if (key === "d") {
        // Cmd+D splits side-by-side; Cmd+Shift+D stacks.
        e.preventDefault();
        void doSplit(e.shiftKey ? "col" : "row");
      } else if (key === "t") {
        // Cmd+T opens a new Screen holding a new conversation in this project.
        e.preventDefault();
        void startSessionScreen(selectActiveProjectId(layout));
      } else if (e.shiftKey && (key === "]" || key === "[")) {
        // Cmd+Shift+] / [ cycles the active project's Screens — the ones the
        // bar shows; another project's are a ⌘J away.
        e.preventDefault();
        const mine = projectGroups(layout.groups, selectActiveProjectId(layout));
        const i = mine.findIndex((g) => g.id === layout.activeGroupId);
        const n = mine.length;
        const j = key === "]" ? (i + 1) % n : (i - 1 + n) % n;
        layout.setActiveGroup(mine[j].id);
      } else if (e.shiftKey && key === "enter") {
        e.preventDefault();
        layout.toggleZoom();
      } else if (key === "w") {
        // Close the focused pane — but only while tiled; a lone pane lets
        // Cmd+W fall through to its usual window-close.
        if (layout.tree && leaves(layout.tree).length > 1) {
          e.preventDefault();
          layout.closeFocused();
        }
      } else if (e.altKey && (key === "arrowleft" || key === "arrowup")) {
        e.preventDefault();
        layout.focusAdjacent("prev");
      } else if (e.altKey && (key === "arrowright" || key === "arrowdown")) {
        e.preventDefault();
        layout.focusAdjacent("next");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [splitDisabled]);
  // In the packaged desktop app, auto-start the bundled OpenCode and connect,
  // and bring the Jupyter server back up if the user enabled it before.
  useEffect(() => {
    if (isGatewayWeb && !webReady) return; // wait for the token gate
    // Registered projects and their research records are available before the agent connects.
    void useRuntimeStore.getState().refreshProjects();
    void useRuntimeStore.getState().bootstrap();
    // Too many tabs of this browser on one address slow every one of them.
    if (isGatewayWeb) {
      void rollCall().then((tabs) => {
        if (tabs >= MANY_TABS) toast.error(i18n.t("nav:web.manyTabs", { count: tabs }));
      });
    }
    void ensureJupyter();
    // One app-lifetime listener for uv provisioning progress, so a running
    // download's live output survives navigating between pages.
    ensureSetupProgressListener();
    void useSshStore.getState().init();
  }, [webReady]);

  // Web client: if the gateway rejects the token (rotated/revoked), drop back
  // to the token gate instead of looping on a failed connection.
  useEffect(() => {
    if (!isGatewayWeb) return;
    setUnauthorizedHandler(() => setWebReady(false));
    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    if (previousLocation.current === location.key) return;
    previousLocation.current = location.key;
    if (closeAfterNavigation) setSidebarCollapsed(true);
    setDirectoryAction({action:"directory", serial: ++serial.current});
  }, [location.key, closeAfterNavigation, setSidebarCollapsed]);

  // Track native fullscreen: macOS hides the traffic lights there, so headers
  // must drop their traffic-light inset (see useOverlayTitlebar).
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void watchFullscreen((fs) => useUiStore.getState().setIsFullscreen(fs)).then((u) => {
      if (cancelled) u();
      else unlisten = u;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  // External links open in the system browser. Navigating the webview away
  // from the app would strand the user — there is no back button.
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const anchor = (e.target as HTMLElement).closest?.("a[href]");
      const href = anchor?.getAttribute("href") ?? "";
      if (/^https?:\/\//i.test(href)) {
        e.preventDefault();
        void openExternal(href);
      }
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

  const overlayTitlebar = useOverlayTitlebar();
  const settingsCurrent = location.pathname.startsWith("/settings") ? "page" : undefined;

  if (isGatewayWeb && !webReady) {
    return <WebTokenGate onConnect={() => setWebReady(true)} />;
  }

  return (
    <SettingsOrigin.Provider value={settingsOrigin}>
    <div className={css.shell} data-testid="canvas-shell" data-navigation={sidebarCollapsed ? "collapsed" : "expanded"}
      data-compact={compact} data-work-surface={workSurface || undefined} data-home-surface={homeSurface || undefined}
      data-project-navigation={projectNavigation || undefined} data-settings-surface={settingsSurface || undefined}
      data-overlay-titlebar={overlayTitlebar || undefined}>
      <main className={css.surface}>
        {overlayTitlebar && !workSurface && !slimChrome && <div data-tauri-drag-region className={css.nativeTitlebar} />}
        {slimChrome && (
          <header className={css.homeHeader} data-tauri-drag-region style={overlayTitlebar ? overlayTitlebarStyle(true) : undefined}>
            <div className={css.identity} data-tauri-drag-region>
            <Link className={home.brand} to="/" aria-label={t("items.research")} title={t("items.research")}>{PRODUCT_NAME}</Link>
            <button type="button" ref={directoryTrigger} className={css.homeToggle} data-testid="workspace-nav-toggle"
              aria-label={t(sidebarCollapsed ? "sidebar.expand" : "sidebar.collapse")} title={t(sidebarCollapsed ? "sidebar.expand" : "sidebar.collapse")}
              aria-controls="workspace-directory" aria-expanded={!sidebarCollapsed} onClick={() => {
                setDirectoryAction({action:"directory", serial:++serial.current});
                setSidebarCollapsed(!sidebarCollapsed);
              }}>{sidebarCollapsed ? <Menu size={16}/> : <PanelLeftClose size={16}/>}</button>
            {boardProject && activeProject && <Link className={css.projectTitle} data-testid="work-parent-project"
              to={"/projects/" + encodeURIComponent(activeProject.id)}>{activeProject.name}</Link>}
            </div>
            <div className={css.headerSpace} data-tauri-drag-region />
            <HomeActions settingsCurrent={settingsSurface} quickActions={()=>setPaletteOpen(true)}/>
          </header>
        )}
        {workSurface && !boardProject && (
          <header className={css.workHeader} data-tauri-drag-region style={overlayTitlebar ? overlayTitlebarStyle(true) : undefined}>
            <div className={css.identity} data-tauri-drag-region>
            <button type="button" ref={directoryTrigger} className={css.menuButton} data-testid="workspace-nav-toggle"
              title={t(sidebarCollapsed ? "sidebar.expand" : "sidebar.collapse")} aria-label={t(sidebarCollapsed ? "sidebar.expand" : "sidebar.collapse")}
              aria-controls="workspace-directory" aria-expanded={!sidebarCollapsed} onClick={() => {
                setDirectoryAction({action:"directory", serial: ++serial.current});
                setSidebarCollapsed(!sidebarCollapsed);
              }}><Menu size={17}/></button>
            <Link to={activeProject ? "/projects/" + encodeURIComponent(activeProject.id) : "/"}
              data-testid={activeProject ? "work-parent-project" : undefined}
              className={css.projectTitle}>{activeProject?.name || t("items.research")}</Link>
            </div>
            <div className={css.headerSpace} data-tauri-drag-region />
            <div className={css.headerActions} role="group" aria-label={t("canvasShell.navigation")} data-testid="canvas-shell-tools">
              <Link to="/" aria-label={t("items.research")} title={t("items.research")}><Home size={16}/></Link>
              <button type="button" data-testid="quick-actions-toggle" aria-label={t("commandPalette.ariaLabel")} title={t("commandPalette.ariaLabel")} onClick={()=>setPaletteOpen(true)}><CommandIcon size={16}/></button>
              <Link to="/settings" aria-label={t("sidebar.settings")} title={t("sidebar.settings")}><Settings size={16}/></Link>
            </div>
          </header>
        )}
        <div className={css.content}><Outlet /></div>
        {closeAfterNavigation && !sidebarCollapsed && <button type="button" className={css.backdrop} aria-label={t("sidebar.collapse")} tabIndex={-1}
          onClick={() => {setSidebarCollapsed(true); directoryTrigger.current?.focus();}} />}
        {(!temporaryDirectory || !sidebarCollapsed) && <div className={css.navigation}
          hidden={projectNavigation && sidebarCollapsed} data-testid="floating-left-navigation">
        {!workSurface && !slimChrome && <div className={css.tools} role="group" aria-label={t("canvasShell.navigation")} data-testid="canvas-shell-tools">
          <Link className={css.home} to="/" title={t("items.research")} aria-label={t("items.research")}>
            {sidebarCollapsed ? <Home size={16} /> : <img src="/brand/shenyan-studio.png" className="studio-wordmark" alt=""/>}
          </Link>
          <button ref={directoryTrigger} data-testid="workspace-nav-toggle" type="button" aria-label={t(sidebarCollapsed ? "sidebar.expand" : "sidebar.collapse")}
            title={t(sidebarCollapsed ? "sidebar.expand" : "sidebar.collapse")}
            aria-expanded={!sidebarCollapsed} aria-controls="workspace-directory" onClick={() => {
              setDirectoryAction({action:"directory", serial: ++serial.current});
              setSidebarCollapsed(!sidebarCollapsed);
            }}>{sidebarCollapsed ? <PanelLeftOpen size={16}/> : <PanelLeftClose size={16}/>}</button>
          <button type="button" data-testid="quick-actions-toggle" aria-label={t("commandPalette.ariaLabel")} title={t("commandPalette.ariaLabel")}
            onClick={() => setPaletteOpen(true)}><CommandIcon size={16}/></button>
          {sidebarCollapsed && <Link to="/settings" title={t("sidebar.settings")} aria-label={t("sidebar.settings")} aria-current={settingsCurrent}>
            <Settings size={16}/>
          </Link>}
        </div>}
        {(projectNavigation || !sidebarCollapsed) &&
          <div id="workspace-directory" className={css.directory} ref={directoryPanel} tabIndex={-1} data-testid="workspace-directory"
            data-directory-panel role={closeAfterNavigation ? "dialog" : "region"} aria-label={t("canvasShell.directory")}>
            {boardProject ? <ProjectDirectory key={boardProject} projectId={activeProject?.id ?? ""}/> :
              <Sidebar canvasDirectory={directoryAction} homeDirectory={projectNavigation}/>}
          </div>}
        </div>}
      </main>
      <StatusBar className={workSurface ? css.canvasStatus : undefined} />
      <CommandPalette />
      <LinkMenu />
      <JumpPalette />
      <Toaster />
      {/* Sign-in for an interactively authenticated compute host (#73): app-wide,
          because the prompt has to reach the user wherever the need arose — the
          Settings card or the conversation the agent is working in. */}
      <SshSignInDialog />
      <SettingsRequestDialog />
      <PaneDragGhost />
    </div>
    </SettingsOrigin.Provider>
  );
}
