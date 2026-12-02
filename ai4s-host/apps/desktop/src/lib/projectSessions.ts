import { useEffect, useMemo, useState } from "react";
import type { SessionMeta } from "@ai4s/sdk";
import type { AcpSessionRecord } from "./acpAgents";
import { sessionWorks, type ResearchWork } from "./kosmoxResearch";
import { validHistoryRef } from "./nativeHistoryRef";
import type { ProjectCanvasSession } from "./projectResearchScene";
import { projectIdForPath } from "./projectScope";
import { getClient, useRuntimeStore } from "./runtime";
import type { ProjectInfo } from "./tauri";
import { isGatewayWeb } from "./webMode";
import { isWithin, samePath } from "./workspacePath";

export type ProjectSessionRef = { nativeId: string; runtime: string };
const key = (runtime: string, id: string) => JSON.stringify([runtime, id]);

/** A recorded link takes precedence over a folder. Conflicting links do not identify an owner. */
export function sessionOwner(row: SessionMeta, projects: ProjectInfo[], acp?: AcpSessionRecord): string | undefined {
  const directory = acp?.directory ?? row.directory;
  const recorded = acp?.research?.projectId;
  if (recorded) return projects.some(p => p.id === recorded) ? recorded : undefined;
  const links = projects.filter(p => p.linked?.some(link => link.sessionId === row.id &&
    (!directory || samePath(link.path, directory))));
  if (links.length) return links.length === 1 ? links[0].id : undefined;
  const matchedId = projectIdForPath(directory, projects);
  const pathOwner = projects.find(p => p.id === matchedId);
  return pathOwner && directory && isWithin(directory, pathOwner.path) ? pathOwner.id : "";
}

export function projectSessionPath(projectId: string, search: string, session: ProjectSessionRef) {
  const params = new URLSearchParams(search);
  params.set("session", session.nativeId);
  params.set("runtime", session.runtime);
  return "/projects/" + encodeURIComponent(projectId) + "?" + params;
}

function workBindings(works: readonly ResearchWork[]) {
  const result = new Map<string, Set<string>>();
  for (const work of works) {
    const latest = work.latestActivity;
    const refs = [...work.sessionRefs ?? []];
    if (latest?.workId === work.id && latest.session) refs.push(latest.session);
    for (const {runtime, nativeId} of refs) {
      if (!validHistoryRef(runtime, nativeId)) continue;
      const identity = key(runtime, nativeId);
      const ids = result.get(identity) ?? new Set<string>();
      ids.add(work.id);
      result.set(identity, ids);
    }
  }
  return result;
}

export function projectSessions(
  projectId: string, projects: ProjectInfo[], works: readonly ResearchWork[], sessions: SessionMeta[],
  acp: Record<string,AcpSessionRecord>, older: SessionMeta[] = [], nativeDesktop = !isGatewayWeb,
  selectedBinding?: { ref: ProjectSessionRef; workIds: string[] },
): ProjectCanvasSession[] {
  if (!projectId || !projects.some(project => project.id === projectId)) return [];
  const refs = workBindings(works);
  if (selectedBinding) {
    const identity = key(selectedBinding.ref.runtime, selectedBinding.ref.nativeId);
    refs.set(identity, new Set([...(refs.get(identity) ?? []), ...selectedBinding.workIds]));
  }
  const known = new Map<string, SessionMeta>();
  const conflicts = new Set<string>();
  for (const row of [...sessions, ...older]) {
    if (known.has(row.id)) conflicts.add(row.id);
    known.set(row.id, row);
  }
  if (nativeDesktop) {
    for (const [id, record] of Object.entries(acp)) {
      if (!known.has(id)) known.set(id, { id, title:record.title, directory:record.directory, updated:record.updated });
    }
  }
  const result: ProjectCanvasSession[] = [];
  for (const row of [...known.values()].sort((a,b)=>(b.updated ?? b.created ?? 0) - (a.updated ?? a.created ?? 0))) {
    const record = acp[row.id];
    if (row.parentId || row.archived || conflicts.has(row.id) || (record && !nativeDesktop)) continue;
    const runtime = record?.agentId ?? "opencode";
    if (!runtime || !row.id || row.id.length > 500) continue;
    const owner = sessionOwner(row, projects, record);
    const workIds = refs.get(key(runtime, row.id));
    if (owner !== projectId && (owner !== "" || !workIds?.size)) continue;
    result.push({ runtime, nativeId:row.id, title:record?.title || row.title, workIds:[...workIds ?? []] });
  }
  return result;
}

const ongoing = new WeakMap<object,Map<string,Promise<SessionMeta | null>>>();
function oldSession(client: NonNullable<ReturnType<typeof getClient>>, id: string) {
  const requests = ongoing.get(client) ?? new Map<string, Promise<SessionMeta | null>>();
  ongoing.set(client, requests);
  let request = requests.get(id);
  if (!request) {
    request = client.sessionMeta(id).catch(() => null).finally(() => requests.delete(id));
    requests.set(id, request);
  }
  return request;
}

/** Only an exact OpenCode lookup can make an unlisted historical reference openable. */
export function useProjectSessions(projectId: string, works: readonly ResearchWork[], requested?: ProjectSessionRef | null) {
  const sessions = useRuntimeStore(s => s.sessions);
  const projects = useRuntimeStore(s => s.projects);
  const acp = useRuntimeStore(s => s.acpSessions);
  const status = useRuntimeStore(s => s.status);
  const registered = projects.some(project => project.id === projectId);
  const ids = new Set<string>();
  if (registered) {
    for (const pair of workBindings(works).keys()) {
      const [runtime, nativeId] = JSON.parse(pair) as [string,string];
      if (runtime === "opencode") ids.add(nativeId);
    }
    if (requested?.runtime === "opencode" && validHistoryRef("opencode", requested.nativeId)) ids.add(requested.nativeId);
  }
  sessions.forEach(row => ids.delete(row.id));
  Object.keys(acp).forEach(id => ids.delete(id));
  const query = JSON.stringify([...ids].sort());
  const [verified, setVerified] = useState<{projectId:string; query:string; rows:SessionMeta[]}>();
  useEffect(() => {
    let active = true;
    const client = getClient();
    if (!registered || !client || query === "[]") return;
    const queue: string[] = JSON.parse(query);
    const rows: SessionMeta[] = [];
    async function worker() {
      while (active && queue.length) {
        const id = queue.shift()!;
        const row = await oldSession(client!, id);
        if (row?.id === id) rows.push(row);
      }
    }
    void Promise.all(Array.from({length:Math.min(3,queue.length)},worker)).then(() => {
      if (active) setVerified({projectId, query, rows});
    });
    return () => { active = false; };
  }, [projectId, registered, query, status]);
  const selectedId = requested?.nativeId;
  const selectedRuntime = requested?.runtime;
  const [binding, setBinding] = useState<{projectId:string; ref:ProjectSessionRef; workIds:string[]}>();
  useEffect(() => {
    let current = true;
    if (!registered || !selectedId || !selectedRuntime || !validHistoryRef(selectedRuntime, selectedId)) return;
    const localRuntime = acp[selectedId]?.agentId ?? "opencode";
    if (localRuntime !== selectedRuntime || (isGatewayWeb && selectedRuntime !== "opencode")) return;
    // The selected Work can be outside the dashboard's bounded research summary.
    void sessionWorks(projectId, selectedRuntime, selectedId).then(workIds => {
      if (current) setBinding({ projectId, ref:{runtime:selectedRuntime,nativeId:selectedId}, workIds });
    }).catch(() => { /* Rows already confirmed by the current summary still work. */ });
    return () => { current = false; };
  }, [registered, projectId, selectedId, selectedRuntime, acp]);
  const selectedBinding = binding?.projectId === projectId && binding.ref.nativeId === selectedId &&
    binding.ref.runtime === selectedRuntime ? binding : undefined;
  return useMemo(() => projectSessions(projectId, projects, works, sessions, acp,
    verified?.projectId === projectId && verified.query === query ? verified.rows : [], !isGatewayWeb, selectedBinding),
    [projectId, projects, works, sessions, acp, verified, query, selectedBinding]);
}
