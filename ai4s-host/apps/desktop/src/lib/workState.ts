import type { ResearchEvidence } from "./kosmoxResearch";
import { isTauri } from "./tauri";
import { gatewayGet, gatewayPost, isGatewayWeb } from "./webMode";

export const workKinds = [
  "focus",
  "decision",
  "question",
  "action",
  "result",
] as const;
export type WorkKind = (typeof workKinds)[number];
export type StateReference =
  | ResearchEvidence
  | { kind: "change"; change_id: string };
export type ItemLink = { kind: WorkKind; id: string };
export interface StateItem extends ItemLink {
  text: string;
  status: string;
  blocked_by?: string;
  reason?: string;
  scope?: string;
  evidence?: StateReference[];
  links?: ItemLink[];
}
export interface WorkState {
  project_id: string;
  copy_id: string;
  work_id: string;
  revision: number;
  items: StateItem[];
  legacy_current?: {
    title: string;
    focus: string;
    status: string;
    work_revision: number;
  };
}
type Scope = { projectId: string; workId: string };
function path({ projectId, workId }: Scope) {
  return (
    "/v1/projects/" +
    encodeURIComponent(projectId) +
    "/works/" +
    encodeURIComponent(workId) +
    "/state"
  );
}
async function get<T>(
  url: string,
  command: string,
  args: Record<string, unknown>,
): Promise<T> {
  if (isGatewayWeb) {
    const result = await gatewayGet<T>(url);
    if (result !== null) return result;
  } else if (isTauri) {
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke<T>(command, args);
  }
  throw Error("Work state unavailable");
}
export function readWorkState(scope: Scope, revision?: number) {
  return get<WorkState>(
    path(scope) + (revision === undefined ? "" : "?revision=" + revision),
    "project_work_state",
    { ...scope, revision },
  );
}
export function readWorkEvidence(
  scope: Scope,
  revision: number,
  item: ItemLink,
  index: number,
) {
  const suffix = [revision, item.kind, item.id, "evidence", index]
    .map(String)
    .map(encodeURIComponent)
    .join("/");
  return get<{ text?: string; base64?: string; [key: string]: unknown }>(
    path(scope) + "/" + suffix,
    "project_work_state_evidence",
    { ...scope, revision, kind: item.kind, itemId: item.id, index },
  );
}
export async function acceptWorkItem(
  scope: Scope,
  expectedRevision: number,
  item: ItemLink,
  requestId: string,
) {
  const request = {
    expectedRevision,
    requestId,
    kind: item.kind,
    itemId: item.id,
  };
  if (isGatewayWeb) {
    if (await gatewayPost(path(scope) + "/accept", request)) return;
  } else if (isTauri) {
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke("project_accept_work_item", { ...scope, request });
  }
  throw Error("Could not save this decision");
}
