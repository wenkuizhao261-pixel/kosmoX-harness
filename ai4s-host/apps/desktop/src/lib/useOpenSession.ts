import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { SessionMeta } from "@ai4s/sdk";
import { useLayoutStore } from "@/lib/layout";
import { sessionWorks } from "@/lib/kosmoxResearch";
import { projectSessionPath, sessionOwner } from "@/lib/projectSessions";
import { useRuntimeStore } from "@/lib/runtime";
import { useIsMobile } from "@/lib/useIsMobile";
import { isGatewayWeb } from "@/lib/webMode";
import { validHistoryRef } from "@/lib/nativeHistoryRef";

/** Resume through the project's canvas whenever the runtime record identifies a single owner. */
export function useOpenSession(): (id: string, listedOpenCodeRow?: SessionMeta) => void {
  const navigate = useNavigate();
  const location = useLocation();
  const isMobile = useIsMobile();
  const latest = useRef(0);
  useEffect(() => () => { latest.current++; }, [location.key]);
  return (nativeId, listedOpenCodeRow) => {
    const { sessions, projects, acpSessions } = useRuntimeStore.getState();
    const record = acpSessions[nativeId];
    const rows = sessions.filter(s => s.id === nativeId);
    if (rows.length > 1 || (record && (listedOpenCodeRow || isGatewayWeb))) return;
    const runtime = record?.agentId ?? "opencode";
    const row = listedOpenCodeRow?.id === nativeId ? listedOpenCodeRow : rows[0] ??
      (record ? {id:nativeId, title:record.title, directory:record.directory} : undefined);
    const ticket = ++latest.current;
    const open = (owner?: string) => {
      if (ticket !== latest.current) return;
      if (owner && row && !row.parentId && !row.archived) {
        const base = "/projects/" + encodeURIComponent(owner);
        const current = base === location.pathname;
        navigate(projectSessionPath(owner, current ? location.search : "", {nativeId, runtime}), {state:current ? location.state : null});
      } else {
        if (!isMobile && !isGatewayWeb) useLayoutStore.getState().openSessionEphemeral(nativeId, owner);
        navigate("/live/" + encodeURIComponent(nativeId));
      }
    };
    const owner = row && sessionOwner(row, projects, record);
    if (owner !== "" || !row || row.parentId || row.archived || !validHistoryRef(runtime, nativeId)) {
      open(owner || undefined);
      return;
    }
    // A historical Work binding can outlast its original directory. Check the
    // selected native identity only and keep ambiguous sessions independent.
    void Promise.all(projects.map(async project => {
      try { return (await sessionWorks(project.id, runtime, nativeId)).length ? project.id : null; }
      catch { return undefined; }
    })).then(matches => {
      const owners = matches.filter((value): value is string => typeof value === "string");
      open(!matches.includes(undefined) && owners.length === 1 ? owners[0] : undefined);
    });
  };
}
