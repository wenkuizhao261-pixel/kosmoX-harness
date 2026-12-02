import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { Link, Outlet, useLocation } from "react-router-dom";
import { Home, PanelLeftClose, PanelLeftOpen, Search, Settings } from "lucide-react";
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

function subscribeToWidth(listener: () => void) {
  window.addEventListener("resize", listener);
  return () => window.removeEventListener("resize", listener);
}

export function AppShell() {
  const { t } = useTranslation("nav");
  // One tracker for every message row in the app (lib/hoverTracking).
  useHoverTracking();
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const setSidebarCollapsed = useUiStore((s) => s.setSidebarCollapsed);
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
  const previousLocation = useRef(location.key);
  useLayoutEffect(() => {
    if (compact !== previousCompact.current) {
      previousCompact.current = compact;
      useUiStore.setState({sidebarCollapsed: initialNavigationCollapsed()});
    }
  }, [compact]);
  useEffect(() => {
    const receive = (ev: Event) => {
      const action: DirectoryAction = (ev as CustomEvent<{ action?: DirectoryAction }>).detail?.action ?? "directory";
      setDirectoryAction({action, serial: ++serial.current});
      setSidebarCollapsed(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "b") {
        event.preventDefault();
        useUiStore.getState().toggleSidebar();
      }
      if (event.key === "Escape" && !event.defaultPrevented && !useUiStore.getState().sidebarCollapsed) {
        // Give the open picker / portal dialog first refusal on Escape.
        if (document.querySelector('[role="dialog"]:not([data-directory-panel]),[role="menu"]')) return;
        if (!compactNavigation() && !(event.target instanceof Node && directoryPanel.current?.contains(event.target)) &&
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
  }, [setSidebarCollapsed]);

  useEffect(() => {
    if (!sidebarCollapsed && compact && directoryAction.action === "directory") directoryPanel.current?.focus();
  }, [sidebarCollapsed, compact, directoryAction]);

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
    if (compact) setSidebarCollapsed(true);
    setDirectoryAction({action:"directory", serial: ++serial.current});
  }, [location.key, compact, setSidebarCollapsed]);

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
    <div className={css.shell} data-testid="canvas-shell" data-navigation={sidebarCollapsed ? "collapsed" : "expanded"} data-compact={compact}>
      <main className={css.surface}>
        {overlayTitlebar && <div data-tauri-drag-region className={css.nativeTitlebar} />}
        <div className={css.content}><Outlet /></div>
        {compact && !sidebarCollapsed && <button type="button" className={css.backdrop} aria-label={t("sidebar.collapse")} tabIndex={-1}
          onClick={() => {setSidebarCollapsed(true); directoryTrigger.current?.focus();}} />}
        <div className={css.navigation} data-testid="floating-left-navigation">
        <div className={css.tools} role="group" aria-label={t("canvasShell.navigation")} data-testid="canvas-shell-tools">
          <Link className={css.home} to="/" title={t("items.research")} aria-label={t("items.research")}>
            {sidebarCollapsed ? <Home size={16} /> : <img src="/brand/shenyan-studio.png" className="studio-wordmark" alt=""/>}
          </Link>
          <button ref={directoryTrigger} data-testid="workspace-nav-toggle" type="button" aria-label={t(sidebarCollapsed ? "sidebar.expand" : "sidebar.collapse")}
            title={t(sidebarCollapsed ? "sidebar.expand" : "sidebar.collapse")}
            aria-expanded={!sidebarCollapsed} aria-controls="workspace-directory" onClick={() => {
              setDirectoryAction({action:"directory", serial: ++serial.current});
              setSidebarCollapsed(!sidebarCollapsed);
            }}>{sidebarCollapsed ? <PanelLeftOpen size={16}/> : <PanelLeftClose size={16}/>}</button>
          <button type="button" aria-label={t("commandPalette.ariaLabel")} title={t("commandPalette.ariaLabel")}
            onClick={() => setPaletteOpen(true)}><Search size={16}/></button>
          {sidebarCollapsed && <Link to="/settings" title={t("sidebar.settings")} aria-label={t("sidebar.settings")} aria-current={settingsCurrent}>
            <Settings size={16}/>
          </Link>}
        </div>
        {!sidebarCollapsed &&
          <div id="workspace-directory" className={css.directory} ref={directoryPanel} tabIndex={-1} data-testid="workspace-directory"
            data-directory-panel role={compact ? "dialog" : "region"} aria-label={t("canvasShell.directory")}>
            <Sidebar canvasDirectory={directoryAction}/>
          </div>}
        </div>
      </main>
      <StatusBar />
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
  );
}
