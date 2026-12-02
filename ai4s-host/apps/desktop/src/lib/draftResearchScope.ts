import { samePath } from "./workspacePath";

export interface DraftResearchScope {
  draftKey: string;
  projectId: string;
  workId: string;
  folder: string;
}

const drafts = new Map<string, DraftResearchScope>();

/** A draft belongs to the pane displaying this Work, including when other panes are open. */
export function registerDraftResearchScope(draftKey: string, projectId: string, workId: string, folder: string) {
  const scope = { draftKey, projectId, workId, folder };
  drafts.set(draftKey, scope);
  return () => {
    if (drafts.get(draftKey) === scope) drafts.delete(draftKey);
  };
}

export function originatingResearchScope(draftKey: string, folder?: string | null) {
  const scope = drafts.get(draftKey);
  return scope && folder && samePath(scope.folder, folder) ? scope : undefined;
}

type Handoff = { scope: DraftResearchScope; expires: number };
const handoffs = new Map<string, Handoff>();
const key = (nativeId: string, runtime: string) => JSON.stringify([runtime, nativeId]);

/** Keep the board mounted across native-session creation and the ensuing route change. */
export function rememberCreatedResearch(nativeId: string, runtime: string, scope: DraftResearchScope) {
  const now = Date.now();
  for (const [id, handoff] of handoffs) {
    if (handoff.expires <= now) handoffs.delete(id);
  }
  if (handoffs.size >= 64) handoffs.delete(handoffs.keys().next().value!);
  handoffs.set(key(nativeId, runtime), { scope, expires: now + 120_000 });
}

export function createdResearchScope(nativeId: string, runtime: string, projectId: string | undefined) {
  const handoff = handoffs.get(key(nativeId, runtime));
  if (handoff && handoff.expires > Date.now() && handoff.scope.projectId === projectId) {
    return handoff.scope;
  }
}
