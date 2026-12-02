// Official @agentclientprotocol/codex-acp 2.12.1 from the npm registry.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export async function stageReviewBridge(outDir) {
  const archive = fileURLToPath(new URL("./vendor/codex-acp-2.12.1.tgz", import.meta.url));
  const integrity = createHash("sha512").update(await readFile(archive)).digest("base64");
  if (integrity !== "4RGVK+bI2T7kkcfzj4hkmCtX1bVmoXB1nR2IXmzX9KVCXUY6cj9clHkyuGQBuIs2swr9Tf0AdWcY+5fQaYHpZQ==") {
    throw new Error("The pinned Codex ACP archive has changed");
  }
  // The package is a self-contained ESM entry when CODEX_PATH selects the installed CLI.
  for (const [member, name] of [["package/dist/index.js", "codex-acp-2.12.1.mjs"], ["package/LICENSE", "codex-acp-LICENSE"]]) {
    const data = execFileSync("tar", ["-xOf", archive, member], { maxBuffer: 4 * 1024 * 1024, windowsHide: true });
    await writeFile(join(outDir, name), data);
  }
}
