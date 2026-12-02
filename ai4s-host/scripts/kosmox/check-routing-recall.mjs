// Run against a completed native case containing seed.json and codex-review.json.
// node scripts/kosmox/check-routing-recall.mjs <case-dir> <wheel-python> <codex> <scratch-dir> <blocker> <next-action>
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const [casePath, interpreter, executable, scratch, blocker, nextAction] = process.argv.slice(2);
assert(casePath && interpreter && executable && scratch && blocker && nextAction, "Provide all six arguments.");
const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const python = resolve(interpreter);
const caseDir = resolve(casePath);
const helper = join(here, "check-routing-recall.py");
const bridge = join(repo, "runtime/acp-server/codex-acp-2.12.1.mjs");
assert.equal(createHash("sha256").update(await readFile(bridge)).digest("hex"),
  "df41d2b8fc9d1247c035adcaf73d639c610b579ed84dbe5e6e98f51cc2940827");
await mkdir(scratch, { recursive: true });
const profile = await mkdtemp(join(resolve(scratch), "s5-"));
const project = join(profile, "work");
const workspace = join(profile, "empty");
const audit = join(profile, "audit.jsonl");
await mkdir(workspace);
const kit = join(profile, "client.mjs");
await build({ stdin: { contents: 'export { AcpRuntime } from "./packages/sdk/src/acp/AcpRuntime"; export * from "./scripts/routing-review-client";',
  resolveDir: repo }, platform: "node", format: "esm", bundle: true, outfile: kit });
const { AcpRuntime, reviewEnvironment, bridgeTransport } = await import(pathToFileURL(kit));
function setup(...args) {
  const stdout = execFileSync(python, ["-I", "-B", helper, "setup", caseDir, project, ...args], {
    encoding: "utf8", windowsHide: true, env: { ...process.env, KOSMOX_RECALL_BLOCKER: blocker, KOSMOX_RECALL_NEXT_ACTION: nextAction },
  });
  return JSON.parse(stdout);
}
const work = setup("copy");
const connection = randomUUID().replaceAll("-", "");
const env = await reviewEnvironment({ python, codex: resolve(executable) }, profile);
const transport = bridgeTransport(bridge, workspace, env);
const receive = transport.onLine.bind(transport);
const recallCalls = new Set();
const allowed = new Map();
// ACP attaches permission details to the earlier tool update, correlated by call ID.
transport.onLine = (listener) => receive((line) => {
  const message = JSON.parse(line);
  if (message.method === "session/update") {
    const update = message.params.update;
    if (update?.rawInput?.tool === "kosmox_route_recall" && update.rawInput.server === "kosmox") {
      recallCalls.add(update.toolCallId);
    }
  }
  if (message.method === "session/request_permission") {
    const { sessionId, toolCall, _meta } = message.params;
    allowed.set(sessionId, _meta?.is_mcp_tool_approval === true && recallCalls.has(toolCall?.toolCallId));
  }
  listener(line);
});
let assignment;
const runtime = new AcpRuntime({ cwd: workspace, transport, researchTools: async () => ({
  server: { name: "kosmox", command: python, env: [], args: ["-I", "-B", helper, "mcp", audit, project, work,
    "--connection", connection, "--runtime", "codex", "--workspace", project] },
  bind: async (native) => { assignment = setup("handoff", connection, native); },
}) });
const text = new Map();
const errors = [];
runtime.onEvent(event => {
  if (event.type === "text.updated") text.set(event.partId, event.text);
  if (event.type === "error") errors.push(event.type);
  if (event.type === "permission.asked") void runtime.replyPermission(event.requestId, allowed.get(event.sessionId) ? "once" : "reject");
});
const timeout = setTimeout(() => runtime.close(), 150000);
try {
  await runtime.connect();
  const session = await runtime.createSession("Recover the selected Work handoff");
  const prompt = "请调用 kosmox_route_recall 读取明确交给本会话的快照。只依据快照说明原问题、已取得的结果、阻碍和尚待验证的事项，以及下一步。逐字引用快照登记的 blocker，并注明计划修订号与已返回结果的完整标识符。不要打开文件或使用其他工具。";
  const reason = await runtime.promptWithStopReason(session, prompt);
  const calls = (await readFile(audit, "utf8")).trim().split("\n").map(line => JSON.parse(line));
  assert(calls.length > 0 && calls.every(call => call.name === "kosmox_route_recall" && !call.error));
  const handoff = calls[0].result.handoff;
  const reply = [...text.values()].join("\n");
  assert.equal(reason, "end_turn");
  assert.deepEqual(errors, []);
  assert.equal(handoff.recipient_binding_id, assignment.recipient);
  assert.equal(handoff.continuation.blocker, blocker);
  assert.equal(handoff.continuation.next_action, nextAction);
  assert.equal(handoff.continuation.plan.revision, assignment.plan_revision);
  assert(handoff.continuation.returned_results.some(result => result.result_id === assignment.result_id));
  assert(reply.includes(assignment.result_id) && reply.includes(blocker), "Receiver must cite its actual result and blocker.");
  const receipt = { scope: "A fresh authenticated Codex ACP session read the selected Work handoff from a copy",
    work_id: work, fresh_session_id: session, ...assignment, ask: prompt, reply, stop_reason: reason,
    mcp_calls: calls.map(call => ({ name: call.name, error: call.error })), frozen_handoff: handoff };
  await writeFile(join(caseDir, "codex-fresh-session-recall.json"), JSON.stringify(receipt, null, 2) + "\n");
  console.log("Verified fresh Codex receipt", session);
} finally {
  clearTimeout(timeout);
  runtime.close();
}
