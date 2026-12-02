import { base64ToBytes, previewUrl, readArtifact, type FileRoot } from "./artifactFile";
import { isTauri } from "./tauri";
import { isGatewayWeb } from "./webMode";

const MAX_VIEW_BYTES = 16 * 1024 * 1024;

export async function workFileDigest(bytes: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}

/** Capture a bounded file as read by this caller. Native previews cannot be fetched through CORS. */
export async function loadWorkFileBytes(path: string, root: FileRoot | undefined, directory: string | undefined, signal: AbortSignal) {
  if (isTauri && !isGatewayWeb) {
    const file = await readArtifact(path, root);
    if (!file || file.size > MAX_VIEW_BYTES) throw Error("Preview unavailable");
    signal.throwIfAborted();
    const bytes = file.encoding === "base64" ? base64ToBytes(file.data) : new TextEncoder().encode(file.data).buffer;
    return { bytes, type: file.mime };
  }
  const url = await previewUrl(path, root, directory);
  if (!url) throw Error("File unavailable");
  const response = await fetch(url, {signal});
  if (!response.ok || Number(response.headers.get("content-length")) > MAX_VIEW_BYTES) throw Error("Preview unavailable");
  const reader = response.body?.getReader();
  if (!reader) throw Error("Missing response");
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.byteLength;
    if (size > MAX_VIEW_BYTES) {
      await reader.cancel();
      throw Error("Preview too large");
    }
    chunks.push(new Uint8Array(part.value));
  }
  return { bytes: await new Blob(chunks).arrayBuffer(), type: response.headers.get("content-type")?.split(";")[0] || "" };
}
