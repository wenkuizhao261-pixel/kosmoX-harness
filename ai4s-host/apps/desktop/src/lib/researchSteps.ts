import { isTauri } from "./tauri";
import { gatewayGet, gatewayPost, isGatewayWeb } from "./webMode";

export const agreementFields = ["objective", "requirements", "completion_standard", "reference_basis", "check_method"] as const;
export type AgreementField = typeof agreementFields[number];
export type Agreement = { objective: string } & Partial<Record<Exclude<AgreementField, "objective">, string>>;
export type StepStatus = "active" | "completed" | "failed" | "interrupted";
export type Verdict = "passed" | "failed" | "undetermined";
export interface StepSummary {
  step_id: string; title: string; status: StepStatus; revision: number; updated_at: string;
}
export interface Check {
  check_id: string; agreement_revision: number; observed: string; verdict: Verdict; limitations?: string;
  run_id?: string; actor: string; at: string;
}
export interface StepDetail extends StepSummary {
  agreement: Agreement; current_revision: number;
  before: unknown; after: unknown; end?: { outcome: string } | null;
  truncated?: {checks: boolean; revisions: boolean};
  revisions: { revision: number; agreement: Agreement; reason?: string; actor: string; at: string }[];
  next_checks_before?: number | null;
  checks: Check[];
}
export type StepChange =
  | {action: "begin"; title: string; agreement: Agreement}
  | {action: "revise"; expected_revision: number; reason: string; agreement: Agreement}
  | {action: "check"; agreement_revision: number; observed: string; verdict: Verdict; limitations?: string; run_id?: string}
  | {action: "end"; expected_revision: number; status: Exclude<StepStatus,"active">; outcome: string};

type Scope = {projectId: string; workId: string};
type ListResult = {steps: StepSummary[]; next_cursor: string | null; truncated: boolean};

function path({projectId, workId}: Scope) {
  return "/v1/projects/" + encodeURIComponent(projectId) + "/works/" + encodeURIComponent(workId) + "/steps";
}
async function native<T>(command: string, args: Record<string, unknown>): Promise<T> {
  if (!isTauri) throw new Error("Research service unavailable");
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(command, args);
}
function received<T>(value: T | null): T {
  if (value === null) throw new Error("Research service unavailable");
  return value;
}

export async function listSteps(scope: Scope, cursor?: string): Promise<ListResult> {
  return isGatewayWeb
    ? received(await gatewayGet<ListResult>(path(scope) + (cursor ? "?cursor=" + encodeURIComponent(cursor) : "")))
    : native("project_step_list", {...scope, cursor});
}
export async function readStep(scope: Scope, stepId: string, revision?: number, checksBefore?: number): Promise<StepDetail> {
  const query = new URLSearchParams();
  if (revision !== undefined) query.set("revision", String(revision));
  if (checksBefore !== undefined) query.set("checksBefore", String(checksBefore));
  return isGatewayWeb
    ? received(await gatewayGet<StepDetail>(path(scope) + "/" + encodeURIComponent(stepId) + (query.size ? "?" + query : "")))
    : native("project_step_read", {...scope, stepId, revision, checksBefore});
}
export async function writeStep(scope: Scope, stepId: string | null, change: StepChange, requestId: string): Promise<{step_id: string}> {
  const { action, ...fields } = change;
  const body = { ...fields, request_id: requestId };
  return isGatewayWeb
    ? received(await gatewayPost<{step_id:string}>(path(scope) + (stepId ? "/" + encodeURIComponent(stepId) + "/" + action : ""), body))
    : native("project_step_write", { ...scope, stepId, change:{action,...body} });
}
