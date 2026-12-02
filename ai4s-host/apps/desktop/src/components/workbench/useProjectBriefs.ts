import { useCallback, useEffect, useRef, useState } from "react";
import { loadProjectResearch, type ProjectResearch } from "@/lib/kosmoxResearch";
import { useRuntimeStore } from "@/lib/runtime";
import { projectIdForPath } from "@/lib/projectScope";

// Refresh on return or explicitly. Bound parallel disk reads on multi-project workspaces.
export function useProjectBriefs(ids: string[], graphWorkId?: string) {
  const key = JSON.stringify(ids);
  const [data, setData] = useState<Record<string, ProjectResearch>>({});
  const [loading, setLoading] = useState(false);
  const [generation, setGeneration] = useState(0);
  const mounted = useRef(true);
  const refresh = useCallback(() => setGeneration(n => n + 1), []);
  useEffect(() => {
    mounted.current = true;
    window.addEventListener("focus", refresh);
    // A finished conversation can have appended research records from the project tool.
    // Read the records again instead of interpreting a completed turn as scientific progress.
    const scope = new Set<string>(JSON.parse(key));
    const unsubscribe = useRuntimeStore.subscribe((next, before) => {
      if (!scope.size || next.runningSessions === before.runningSessions) return;
      const changed = Object.keys(before.runningSessions).some(sid => {
        if (next.runningSessions[sid]) return false;
        const session = next.sessions.find(s => s.id === sid);
        const linked = next.projects.find(p => p.linked?.some(l => l.sessionId === sid));
        return scope.has(linked?.id || projectIdForPath(session?.directory, next.projects));
      });
      if (changed) refresh();
    });
    return () => {
      mounted.current = false;
      window.removeEventListener("focus", refresh);
      unsubscribe();
    };
  }, [refresh, key]);
  useEffect(() => {
    let stopped = false;
    const pending: string[] = JSON.parse(key);
    const batch = async () => {
      while (!stopped && pending.length) {
        const id = pending.shift()!;
        let result: ProjectResearch;
        try { result = await loadProjectResearch(id, graphWorkId); }
        catch { result = { projectId: id, availability: "unavailable", truncated: false, works: [] }; }
        if (!stopped && result.projectId === id) setData(previous => ({ ...previous, [id]: result }));
      }
    };
    setLoading(pending.length > 0);
    void Promise.all(Array.from({ length: Math.min(3, pending.length) }, batch)).then(() => {
      if (!stopped && mounted.current) setLoading(false);
    });
    return () => { stopped = true; };
  }, [key, generation, graphWorkId]);
  return { data, refresh, loading };
}
