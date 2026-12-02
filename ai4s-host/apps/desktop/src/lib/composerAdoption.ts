import { adoptChange } from "./changeSource";
import { loadProjectResearch, sessionWorks } from "./kosmoxResearch";

/** A single explicit instruction quoting the proposal verbatim. Pasted passages,
 * questions, negative commands, and attachments remain ordinary chat content. */
export function adoptionStatement(text: string): string | undefined {
  const quoted = /^(?:(?:我(?:确认)?|请)?(?:采纳|采用)(?:这个判断|此判断|该判断)?[：:\s]*|(?:I adopt|Please adopt|Adopt)(?: this conclusion)?[:\s]+)(?:“([^“”「」"\r\n]+)”|「([^“”「」"\r\n]+)」|"([^“”「」"\r\n]+)")[。.!！]?$/i.exec(text.trim());
  return quoted?.[1] ?? quoted?.[2] ?? quoted?.[3];
}

export async function prepareComposerAdoption(projectId: string, runtime: string, nativeSession: string, expression: string) {
  const statement = adoptionStatement(expression);
  if (!statement) return;
  const bindings = await sessionWorks(projectId, runtime, nativeSession);
  if (bindings.length !== 1) return;
  const workId = bindings[0];
  const research = await loadProjectResearch(projectId, workId);
  const work = research.works.find(item => item.id === workId);
  const changes = work?.changes ?? [];
  const superseded = new Set(changes.filter(row => row.standing !== "proposed").map(row => row.previous_change_id));
  const matches = changes.filter(row => row.standing === "proposed" && row.statement === statement && !superseded.has(row.change_id));
  if (matches.length !== 1) return;
  const scope = { projectId, workId, changeId: matches[0].change_id };
  const requestId = crypto.randomUUID();
  return () => adoptChange(scope, requestId, { expression, runtime, nativeSession });
}
