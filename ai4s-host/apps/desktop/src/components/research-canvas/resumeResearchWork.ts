import type { SessionMeta } from "@ai4s/sdk";
import type { ResearchWork } from "@/lib/kosmoxResearch";
import { validHistoryRef } from "@/lib/nativeHistoryRef";

/** Only matching, explicit runtime bindings are eligible for Work resumption. */
export function resumeOptions(
  work: ResearchWork,
  sessions: SessionMeta[],
  runtime: (id: string) => string,
  isRunning: (id: string) => boolean = () => false,
) {
  const known = [...(work.sessionRefs || [])];
  const source = work.latestActivity?.session;
  if (source) known.push(source);
  const options = known
    .filter(
      (ref, i) =>
        known.findIndex(
          (r) => r.nativeId === ref.nativeId && r.runtime === ref.runtime,
        ) === i,
    )
    .filter(
      (ref) =>
        validHistoryRef(ref.runtime, ref.nativeId) && sessions.some(
          (s) => s.id === ref.nativeId && !s.archived && !s.parentId,
        ) && runtime(ref.nativeId) === ref.runtime,
    );
  const running = options.filter((ref) => isRunning(ref.nativeId));
  if (running.length)
    return {
      options: running,
      active: running.length === 1 ? running[0] : undefined,
    };
  const recorded =
    source &&
    options.find(
      (r) => source.nativeId === r.nativeId && source.runtime === r.runtime,
    );
  return {
    options,
    active: recorded || (options.length === 1 ? options[0] : undefined),
  };
}

/** Only a successful matching lookup can resume an unlisted OpenCode binding. */
export async function verifyOlderWorkSessions(
  work: ResearchWork,
  sessions: SessionMeta[],
  lookup: (id: string) => Promise<SessionMeta | null>,
) {
  const found: Array<{runtime: string; nativeId: string}> = [];
  let unavailable = false;
  const refs = [...(work.sessionRefs || []), ...(work.latestActivity?.session ? [work.latestActivity.session] : [])];
  const ids = new Set(refs.filter(r => r.runtime === "opencode" && validHistoryRef(r.runtime,r.nativeId) &&
    !sessions.some(s => s.id === r.nativeId)).map(r => r.nativeId));
  for (const id of ids) {
    try {
      const row = await lookup(id);
      if (row?.id === id && !row.archived && !row.parentId) found.push({runtime:"opencode",nativeId:id});
    } catch {
      unavailable = true;
    }
  }
  return {found,unavailable};
}
