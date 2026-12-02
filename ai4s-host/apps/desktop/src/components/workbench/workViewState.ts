import { useSyncExternalStore } from "react";
import type { SpectrumMode, SpectrumRef } from "@/lib/kosmoxSpectrum";

export type WorkView =
  | { kind: "canvas" }
  | { kind: "overview" }
  | { kind: "steps" }
  | { kind: "graph" }
  | { kind: "materials" }
  | { kind: "spectra" }
  | { kind: "spectrum"; mode: SpectrumMode; input: SpectrumRef }
  | {
      kind: "file";
      path: string;
      name: string;
      directory: string;
      projectScoped: boolean;
      revision?: string;
    }
  | { kind: "trace" | "runs" | "agents"; sessionId: string }
  | { kind: "run"; runId: string }
  | { kind: "event"; eventId: string }
  | { kind: "record"; nodeId: string; title: string };

export interface WorkTab {
  id: string;
  view: WorkView;
  pinned: boolean;
}
export interface ViewLayout {
  tabs: WorkTab[];
  primary: string;
  secondary: string | null;
  focus: "primary" | "secondary";
}
export function viewId(view: WorkView): string {
  switch (view.kind) {
    case "spectrum":
      return JSON.stringify([view.kind, view.mode, view.input.artifact_id, view.input.revision, view.input.representation]);
    case "file":
      return JSON.stringify([
        view.kind,
        view.directory,
        view.path,
        view.projectScoped,
        view.revision || "",
      ]);
    case "trace":
    case "runs":
    case "agents":
      return JSON.stringify([view.kind, view.sessionId]);
    case "run":
      return JSON.stringify([view.kind, view.runId]);
    case "event":
      return JSON.stringify([view.kind, view.eventId]);
    case "record":
      return JSON.stringify([view.kind, view.nodeId]);
    default:
      return view.kind;
  }
}

export function initialLayout(): ViewLayout {
  return {
    tabs: [{ id: "overview", view: { kind: "overview" }, pinned: false }],
    primary: "overview",
    secondary: null,
    focus: "primary",
  };
}

export function openView(layout: ViewLayout, view: WorkView): ViewLayout {
  const id = viewId(view);
  if (id === layout.primary) return { ...layout, focus: "primary" };
  if (id === layout.secondary) return { ...layout, focus: "secondary" };
  const tabs = layout.tabs.some((tab) => tab.id === id)
    ? layout.tabs
    : [...layout.tabs, { id, view, pinned: false }];
  if (layout.focus === "secondary" && layout.secondary)
    return { ...layout, tabs, secondary: id };
  return { ...layout, tabs, primary: id, focus: "primary" };
}

export function closeView(layout: ViewLayout, id: string): ViewLayout {
  if (layout.tabs.find((tab) => tab.id === id)?.pinned) return layout;
  const tabs = layout.tabs.filter((tab) => tab.id !== id);
  if (!tabs.length) return initialLayout();
  if (id === layout.secondary)
    return { ...layout, tabs, secondary: null, focus: "primary" };
  if (id === layout.primary) {
    if (layout.secondary)
      return {
        ...layout,
        tabs,
        primary: layout.secondary,
        secondary: null,
        focus: "primary",
      };
    const index = layout.tabs.findIndex((tab) => tab.id === id);
    return {
      ...layout,
      tabs,
      primary: tabs[Math.min(index, tabs.length - 1)].id,
    };
  }
  return { ...layout, tabs };
}

export function splitView(layout: ViewLayout, other: WorkView): ViewLayout {
  if (layout.secondary) return { ...layout, secondary: null, focus: "primary" };
  const previous = [...layout.tabs]
    .reverse()
    .find((tab) => tab.id !== layout.primary);
  const view = previous?.view ?? other;
  const id = viewId(view);
  if (id === layout.primary) return layout;
  return {
    ...layout,
    tabs: previous
      ? layout.tabs
      : [...layout.tabs, { id, view, pinned: false }],
    secondary: id,
    focus: "secondary",
  };
}

// Both instances refer to the same immutable input; each keeps its own display state.
export function compareSpectrum(layout: ViewLayout, input: SpectrumRef): ViewLayout {
  const chart: WorkView = { kind: "spectrum", mode: "chart", input };
  const table: WorkView = { kind: "spectrum", mode: "table", input };
  const tabs = [...layout.tabs];
  for (const view of [chart, table]) {
    const id = viewId(view);
    if (!tabs.some(tab => tab.id === id)) tabs.push({ id, view, pinned: false });
  }
  return { tabs, primary: viewId(chart), secondary: viewId(table), focus: "primary" };
}

const prefix = "kosmox.viewWorkspace.v1.";
const listeners = new Set<() => void>();
const layouts = new Map<string, ViewLayout>();
const selections = new Map<string, string>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
const notify = () => listeners.forEach((fn) => fn());
function str(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 4096;
}

function validView(value: unknown): value is WorkView {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  switch (v.kind) {
    case "canvas":
    case "overview":
    case "steps":
    case "materials":
    case "spectra":
    case "graph":
      return true;
    case "spectrum": {
      const input = v.input as Partial<SpectrumRef> | null;
      return (v.mode === "table" || v.mode === "chart") && !!input &&
        typeof input.artifact_id === "string" && /^[a-f0-9]{64}$/.test(input.artifact_id) &&
        typeof input.revision === "string" && /^[a-f0-9]{64}$/.test(input.revision) &&
        input.representation === "floquet.periodic-ports@1" && str(input.name);
    }
    case "file":
      return (
        str(v.path) &&
        str(v.name) &&
        str(v.directory) &&
        typeof v.projectScoped === "boolean" &&
        (v.revision === undefined || str(v.revision))
      );
    case "trace":
    case "runs":
    case "agents":
      return str(v.sessionId);
    case "event":
      return str(v.eventId);
    case "run":
      return str(v.runId);
    case "record":
      return str(v.nodeId) && str(v.title);
    default:
      return false;
  }
}

function readLayout(key: string): ViewLayout {
  const known = layouts.get(key);
  if (known) return known;
  let layout = initialLayout();
  // Only a registered Work has a persistent editable board. Keep existing layouts.
  try {
    const [kind,,work] = JSON.parse(key);
    if (kind === "project" && work && "__TAURI_INTERNALS__" in window) {
      layout = { tabs:[{id:"canvas",view:{kind:"canvas"},pinned:false}],primary:"canvas",secondary:null,focus:"primary" };
    }
  } catch { /* Missing Work, including the global session layout. */ }
  try {
    const raw = JSON.parse(localStorage.getItem(prefix + key) || "null");
    if (raw && Array.isArray(raw.tabs)) {
      const seen = new Set<string>();
      const tabs: WorkTab[] = [];
      for (const entry of raw.tabs) {
        if (!entry || !validView(entry.view)) continue;
        const id = viewId(entry.view);
        if (!seen.has(id))
          tabs.push({ id, view: entry.view, pinned: entry.pinned === true });
        seen.add(id);
      }
      if (tabs.length) {
        const primary = seen.has(raw.primary)
          ? (raw.primary as string)
          : tabs[0].id;
        const secondary =
          seen.has(raw.secondary) && primary !== raw.secondary
            ? (raw.secondary as string)
            : null;
        layout = {
          tabs,
          primary,
          secondary,
          focus:
            secondary && raw.focus === "secondary" ? "secondary" : "primary",
        };
      }
    }
  } catch {
    /* An older or unavailable local store opens a fresh canvas. */
  }
  layouts.set(key, layout);
  return layout;
}

export function useWorkLayout(scope: string) {
  const layout = useSyncExternalStore(subscribe, () => readLayout(scope));
  const change = (update: (previous: ViewLayout) => ViewLayout) => {
    const next = update(readLayout(scope));
    layouts.set(scope, next);
    try {
      localStorage.setItem(prefix + scope, JSON.stringify(next));
    } catch {
      /* in-memory fallback */
    }
    notify();
  };
  return [layout, change] as const;
}

export function viewedWork(projectId: string | undefined) {
    const key = prefix + "selection." + (projectId || "");
    if (!selections.has(key)) {
      let saved = "";
      try {
        saved = localStorage.getItem(key) || "";
      } catch {
        /* no storage */
      }
      selections.set(key, saved);
    }
    return selections.get(key) || "";
}

export function useViewedWork(projectId: string | undefined) {
  const key = prefix + "selection." + (projectId || "");
  const read = () => viewedWork(projectId);
  const id = useSyncExternalStore(subscribe, read);
  const select = (next: string) => {
    if (!projectId || read() === next) return;
    selections.set(key, next);
    try {
      localStorage.setItem(key, next);
    } catch {
      /* no storage */
    }
    notify();
  };
  return [id, select] as const;
}
