import { isTauri } from "./tauri";
import { gatewayGet, isGatewayWeb } from "./webMode";

export interface ResearchEvent {
  id: string;
  kind: "step" | "revision" | "validation" | "note";
  at: string;
  title: string;
  detail: string;
  reason?: string;
  runId?: string;
  previousFocus?: string;
  focus?: string;
  outcome?: string;
  verdict?: string;
  limitations?: string;
}

export interface ResearchRun {
  id: string;
  at: string;
  status: string;
  method?: string;
  methodRevision?: string;
  inputId?: string;
  inputRevision?: string;
  outputId?: string;
  outputRevision?: string;
  outputPath?: string;
  sessionId?: string;
  error?: string;
}
export interface ResearchMaterial {
  id: string;
  revision: string;
  name: string;
  bytes: number;
  at: string;
  path?: string;
}
export type ResearchEvidence = { locator?: string } & (
  | { kind: "material"; material_id: string; revision: string; name: string }
  | { kind: "run"; run_id: string }
  | { kind: "step"; step_id: string; revision: number; title: string; check_id?: string }
);
export interface ResearchChange {
  change_id: string;
  question: string;
  statement: string;
  standing: "observed" | "proposed" | "adopted" | "needs_review";
  scope?: string;
  open_question?: string;
  previous_change_id?: string;
  next_step_id?: string;
  actor: string;
  session_ref?: {runtime: string; native_id: string};
  turn_ref?: string;
  source_author?: string;
  source_at: string;
  recorded_at: string;
  adoption_quote?: string;
  evidence: ResearchEvidence[];
}
export interface ResearchWork {
  id: string;
  sessionRefs?: Array<{ runtime: string; nativeId: string }>;
  title: string;
  status: "active" | "paused" | "completed" | "archived";
  focus: string;
  updatedAt: string;
  events: ResearchEvent[];
  headline?: ResearchChange;
  changes?: ResearchChange[];
  changesTruncated?: boolean;
  runs?: ResearchRun[];
  materials?: ResearchMaterial[];
  latestActivity?: {kind: string; id: string; workId: string; title?: string; outcome?: string; observed?: string; reason?: string; status?: string; session?: {runtime: string; nativeId: string}};
}

export async function sessionWorks(project: string, runtime: string, nativeId: string): Promise<string[]> {
  if (isGatewayWeb) {
    const query = new URLSearchParams({runtime,nativeId});
    return await gatewayGet<string[]>(`/v1/projects/${encodeURIComponent(project)}/research/session-works?${query}`) ?? [];
  }
  if (!isTauri) return [];
  const {invoke} = await import("@tauri-apps/api/core");
  return invoke<string[]>("project_session_works",{id:project,runtime,nativeId});
}

export interface ProjectResearch {
  projectId: string;
  availability: "available" | "unmanaged" | "unavailable";
  truncated: boolean;
  works: ResearchWork[];
}

/** Read the research records for a registered host project, without changing the active workspace. */
export async function loadProjectResearch(projectId: string, graphWorkId?: string): Promise<ProjectResearch> {
  const unavailable: ProjectResearch = { projectId, availability: "unavailable", truncated: false, works: [] };
  try {
    if (isGatewayWeb) {
      const query = graphWorkId ? "?graphWorkId=" + encodeURIComponent(graphWorkId) : "";
      return await gatewayGet<ProjectResearch>(`/v1/projects/${encodeURIComponent(projectId)}/research${query}`) ?? unavailable;
    }
    if (isTauri) {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<ProjectResearch>("project_research", { id: projectId, graphWorkId: graphWorkId || null });
    }
  } catch {
    // Removed, unreadable and disconnected projects have no reliable snapshot.
  }
  return unavailable;
}
