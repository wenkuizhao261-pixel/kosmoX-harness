import { useCallback, useEffect, useRef, useState } from "react";
import { loadProjectResearch, sessionWorks } from "./kosmoxResearch";
import { paneAddresses, workRouting, type RoutingProjection, type RoutingScope } from "./workRouting";

export type ViewedWork = RoutingScope & { folder: string; runtime: string; nativeId: string | null };
export function useWorkRoute(project: { id: string; path: string } | undefined, nativeId: string | null,
    runtime: string, enabled: boolean, viewed: ViewedWork | null, visible = true, nativeWorking = false) {
  const key = JSON.stringify([project?.id, project?.path, runtime, nativeId]);
  const [lookup, setLookup] = useState<{ key: string; options?: string[]; failed?: boolean }>();
  const [selection, select] = useState({ key: "", work: "" });
  const chosen = enabled && viewed?.projectId === project?.id && viewed?.runtime === runtime &&
    viewed.nativeId === nativeId ? viewed.workId : "";
  useEffect(() => {
    if (!enabled || !project || !nativeId || chosen) return;
    let current = true;
    sessionWorks(project.id, runtime, nativeId).then(options => {
      if (current) setLookup({ key, options });
    }).catch(async () => {
      const research = await loadProjectResearch(project.id);
      if (current) setLookup(research.availability === "unmanaged" ? {key, options: []} : {key, failed: true});
    });
    return () => { current = false; };
  }, [enabled, project?.id, nativeId, runtime, key, chosen]);
  const options = lookup?.key === key ? lookup.options : undefined;
  const work = chosen || (options?.length === 1 ? options[0] :
    selection.key === key && options?.includes(selection.work) ? selection.work : "");
  const pending = !!(enabled && project && nativeId && !work && (!options || options.length > 1));
  const projectId = enabled ? project?.id : undefined;
  const scope = projectId && work ? { projectId, workId: work } : undefined;
  const scopeKey = JSON.stringify([projectId, work]);
  const [data, setData] = useState<{ scopeKey: string; projection?: RoutingProjection; error?: string }>();
  const serial = useRef(0);
  const refresh = useCallback(async () => {
    const ticket = ++serial.current;
    if (!projectId || !work) return;
    try {
      const projection = await workRouting({projectId, workId: work}, "routing.get", {});
      if (ticket === serial.current) setData({scopeKey, projection});
    } catch (e) {
      if (ticket === serial.current) setData(previous => ({
        scopeKey, projection: previous?.scopeKey === scopeKey ? previous.projection : undefined,
        error: e instanceof Error ? e.message : String(e),
      }));
    }
  }, [projectId, work, scopeKey]);
  useEffect(() => { void refresh(); return () => { serial.current++; }; }, [refresh]);
  const projection = data?.scopeKey === scopeKey ? data.projection : undefined;
  const unsettled = projection?.attempts.some(attempt => !["returned","cancelled","failed"].includes(attempt.state)) ||
    projection?.results.some(result => !projection.deliveries.some(d => d.result_id === result.result_id));
  // On idle Works, look for delegations initiated in a different session. Hidden windows do no polling.
  const interval = unsettled || nativeWorking ? 2000 : 15000;
  useEffect(() => {
    if (!visible || !work || !projectId) return;
    let active = true;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      clearTimeout(timer);
      if (!active || document.hidden || inFlight) return;
      inFlight = true;
      await refresh();
      inFlight = false;
      if (active && !document.hidden) timer = setTimeout(tick, interval);
    };
    const onVisibility = () => {
      clearTimeout(timer);
      if (!document.hidden) void tick();
    };
    timer = setTimeout(tick, interval);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onVisibility);
    return () => {
      active = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onVisibility);
    };
  }, [visible, interval, work, projectId, refresh]);
  const [preferred, prefer] = useState({key: "", id: ""});
  const choices = projection && nativeId ? paneAddresses(projection, {nativeId, runtime}) : [];
  const addressKey = JSON.stringify([scopeKey,key]);
  const choice = choices.length === 1 ? choices[0] :
    choices.find(c => preferred.key === addressKey && c.conversation.conversation_id === preferred.id);
  const recipient = projection?.bindings.find(b => b.binding_id === choice?.conversation.active_recipient_binding_id);
  return { scope, pending, projection, refresh, options, work, selectWork:(w:string)=>select({key,work:w}),
    lookupFailed: lookup?.key === key && lookup.failed, choices, choice, recipient,
    choose:(id:string)=>prefer({key:addressKey,id}), error: data?.scopeKey === scopeKey ? data.error : undefined };
}
