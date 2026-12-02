export type ResearchSurface = "overview" | "graph" | "steps" | "trace" | "materials";

export interface ResearchToolsEntry {
  researchProjectId: string;
  researchWorkId: string;
  researchSurface?: ResearchSurface;
}

function researchSurface(value: unknown): ResearchSurface | undefined {
  switch (value) {
    case "overview": case "graph": case "steps": case "trace": case "materials": return value;
    default: return undefined;
  }
}

/** Work membership alone never changes how a conversation opens. */
export function researchToolsEntry(location: { search: string; state: unknown }): ResearchToolsEntry | null {
  const params = new URLSearchParams(location.search);
  if (params.get("tools") === "research") {
    const project = params.get("project"), work = params.get("work");
    return project && work ? {researchProjectId:project, researchWorkId:work, researchSurface:researchSurface(params.get("surface"))} : null;
  }
  const state = location.state as Partial<ResearchToolsEntry> | null;
  const surface = researchSurface(state?.researchSurface);
  return surface && state?.researchProjectId && state.researchWorkId
    ? {researchProjectId:state.researchProjectId, researchWorkId:state.researchWorkId, researchSurface:surface} : null;
}

export function researchToolsPath(sessionId: string | null, entry: ResearchToolsEntry): string {
  const params = new URLSearchParams({tools:"research", project:entry.researchProjectId, work:entry.researchWorkId});
  if (entry.researchSurface) params.set("surface", entry.researchSurface);
  return (sessionId ? "/live/" + encodeURIComponent(sessionId) : "/live") + "?" + params;
}
