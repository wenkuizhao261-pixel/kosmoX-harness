import { invoke } from "@tauri-apps/api/core";
export type RoutingEvidence =
  | { kind: "material"; material_id: string; revision: string; name?: string; locator?: string }
  | { kind: "run"; run_id: string; locator?: string }
  | { kind: "step"; step_id: string; revision: number; title?: string; check_id?: string; locator?: string }
  | { kind: "change"; change_id: string };
export type RoutingTarget = { runtime: string; adapter_id: string; account_id: string };
export type RoutingSend = { conversation_id: string; recipient_binding_id: string;
  expected_routing_revision: number; text: string; request_id: string;
  assignment_id?: string; message_type?: "primary" | "detail" };


export type RoutingContinuation = {
  plan_id?: string; plan_revision?: number; source_message_id?: string;
  evidence: RoutingEvidence[]; result_ids: string[]; blocker: string; next_action: string;
};
export type RoutingScope = { projectId: string; workId: string };
export type RoutingConversation = {
  conversation_id: string;
  routing_revision: number;
  active_recipient_binding_id: string;
};
export type RoutingBinding = {
  binding_id: string;
  conversation_id: string;
  runtime: string;
  adapter_id: string;
  account_id: string;
  native_id: string;
  source_session_id?: string;
};
export type RoutingMessage = {
  message_id: string;
  conversation_id: string;
  recipient_binding_id: string;
  text: string;
  message_type: "primary" | "detail";
  claim_id?: string;
};
export type RoutingAssignment = {
  assignment_id: string;
  conversation_id: string;
  message_id: string;
  source_binding_id: string;
  target_binding_id: string | null;
  target: RoutingTarget;
  step_id: string;
  agreement_revision: number;
};
export type RoutingAttempt = {
  attempt_id: string;
  assignment_id: string;
  target_binding_id: string | null;
  state: "created" | "dispatched" | "accepted" | "running" | "returned" | "failed" | "cancelled" | "unknown";
  last_confirmed_state: Exclude<RoutingAttempt["state"], "unknown">;
  work_revision: number;
  evidence: RoutingEvidence[];
  blocked_reason?: string;
  cancel_requested_at?: string;
  observations?: { state: string; receipt_ref?: string }[];
};
export type RoutingResult = {
  result_id: string;
  execution_id: string;
  output_id: string;
  assignment_id: string;
  attempt_id: string;
  producer_id: string;
  text?: string;
  evidence: RoutingEvidence[];
  receipt_ref?: string;
};
export type RoutingProjection = {
  conversations: RoutingConversation[];
  bindings: RoutingBinding[];
  messages: RoutingMessage[];
  assignments: RoutingAssignment[];
  attempts: RoutingAttempt[];
  results: RoutingResult[];
  deliveries: { result_id: string; recipient_binding_id: string }[];
};
export type RoutingPlanMember = {
  step_id: string;
  agreement_revision: number;
  depends_on: { step_id: string; agreement_revision: number; check_id?: string;
    deliverable?: { kind: "material"; material_id: string; revision: string; locator?: string } }[];
};
export type RoutingPlanWrite = {
  plan_id: string;
  expected_revision: number;
  request_id: string;
  objective: string;
  completion_standard: string;
  source: { text: string; session_id?: string; message_id?: string };
  reason: string;
  members: RoutingPlanMember[];
};
export type RoutingPlan = Omit<RoutingPlanWrite, "expected_revision" | "request_id"> & {
  revision: number;
  conclusion?: string | null;
  synthesis?: RoutingEvidence[];
  status?: string;
  view?: { ready: string[]; blocked: Record<string, string[]>; completed: string[] };
};
type Calls = {
  "material.read": [{ material_id: string; revision: string }, { name: string; revision: string; preview: string | null; truncated: boolean }];
  "routing.get": [{ conversation_id?: string }, RoutingProjection];
  "routing.send": [RoutingSend, RoutingMessage];
  "routing.cancel": [{ attempt_id: string; request_id: string }, RoutingAttempt];
  "routing.query": [{ attempt_id: string }, RoutingAttempt];
  "routing.handoff": [{ conversation_id: string; expected_routing_revision: number; recipient_binding_id: string; request_id: string; continuation?: RoutingContinuation }, RoutingConversation];
  "routing.assign": [{ conversation_id: string; message_id: string; target_binding_id?: string; target_runtime?: string; target_adapter_id?: string; target_account_id?: string; step_id: string; agreement_revision: number; plan_id?: string; plan_revision?: number; request_id: string }, RoutingAssignment];
  "routing.attempt": [{ assignment_id: string; work_revision: number; evidence: RoutingEvidence[]; request_id: string; acknowledge_unknown?: boolean; retry_of_attempt_id?: string }, RoutingAttempt];
  "plan.list": [Record<string, never>, { plans: Pick<RoutingPlan, "plan_id" | "objective" | "status" | "revision">[] }];
  "plan.get": [{ plan_id: string; revision?: number }, RoutingPlan];
  "plan.revise": [RoutingPlanWrite, RoutingPlan];
};

export async function workRouting<K extends keyof Calls>(scope: RoutingScope, operation: K, input: Calls[K][0]): Promise<Calls[K][1]> {
  try { return await invoke("project_work_routing", { ...scope, operation, input }); }
  catch (error) {
    const detail = error as { code?: string; message?: string } | null;
    if (detail?.code === "request_conflict" && (operation === "routing.send" || operation === "routing.handoff"))
      throw new Error("The conversation changed. Review its current recipient before submitting again.");
    throw new Error(detail?.message ?? String(error));
  }
}


export function bindRoutingSession(
  scope: RoutingScope, runtime: string, nativeId: string, requestId: string, conversationId?: string,
) {
  return invoke<RoutingBinding & Pick<RoutingConversation, "active_recipient_binding_id" | "routing_revision">>("project_work_routing_bind", { ...scope, runtime, nativeId, requestId, conversationId });
}

export function claimRoutingMessage(scope: RoutingScope, messageId: string, requestId: string) {
  return invoke<RoutingMessage & { claimed: boolean }>("project_work_routing_claim_message", { ...scope, messageId, requestId });
}

export type PaneIdentity = { runtime: string; nativeId: string };
export type RouteAddress = { binding: RoutingBinding; conversation: RoutingConversation };

export function paneAddresses(projection: RoutingProjection, pane: PaneIdentity): RouteAddress[] {
  return projection.bindings.filter(b => b.source_session_id && b.runtime === pane.runtime && b.native_id === pane.nativeId)
    .flatMap(binding => {
      const conversation = projection.conversations.find(c => c.conversation_id === binding.conversation_id);
      return conversation ? [{ binding, conversation }] : [];
    });
}

export async function routingKey(fields: unknown[]): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(fields))));
  return Array.from(hash, b => b.toString(16).padStart(2, "0")).join("");
}

export async function bindPane(scope: RoutingScope, pane: PaneIdentity, conversationId?: string) {
  const id = await routingKey(["pane-bind", scope.projectId, scope.workId, pane.runtime, pane.nativeId, conversationId ?? null]);
  return bindRoutingSession(scope, pane.runtime, pane.nativeId, id, conversationId);
}

// Preserve the original intent through lost responses. Store only its digest and opaque key.
export async function submitRoutedMessage(
  scope: RoutingScope, route: RouteAddress, text: string, attachments: string[] | undefined,
  deliver: (binding: RoutingBinding, message: RoutingMessage) => Promise<boolean>, assignmentId?: string,
) {
  const { binding, conversation } = route;
  if (!binding.source_session_id || binding.conversation_id !== conversation.conversation_id)
    throw new Error("This native conversation cannot receive a foreground message.");
  const input = { conversation_id: conversation.conversation_id, recipient_binding_id: binding.binding_id,
    expected_routing_revision: conversation.routing_revision, text,
    ...(assignmentId ? { assignment_id: assignmentId, message_type: "detail" as const } : {}) };
  const slot = "kosmox.routing.intent." + await routingKey([scope.projectId, scope.workId, input, attachments ?? []]);
  const requestId = sessionStorage.getItem(slot) || crypto.randomUUID();
  sessionStorage.setItem(slot, requestId);
  const recorded = await workRouting(scope, "routing.send", { ...input, request_id: requestId });
  const claimed = await claimRoutingMessage(scope, recorded.message_id, "send:" + recorded.message_id);
  if (claimed.message_id !== recorded.message_id || claimed.recipient_binding_id !== binding.binding_id ||
      claimed.conversation_id !== conversation.conversation_id || claimed.text !== text)
    throw new Error("The recorded recipient or message did not match. Check the Work record.");
  if (!claimed.claimed || !await deliver(binding, claimed))
    throw new Error("Delivery is unconfirmed. Check the original message in Work before sending again.");
  sessionStorage.removeItem(slot);
}
