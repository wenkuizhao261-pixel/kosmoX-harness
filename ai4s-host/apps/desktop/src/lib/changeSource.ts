import { isTauri } from "./tauri";
import { gatewayGet, gatewayPost, isGatewayWeb } from "./webMode";
import type { ResearchChange } from "./kosmoxResearch";

type Scope = { projectId: string; workId: string; changeId: string };
function url(scope: Scope) {
  return (
    "/v1/projects/" +
    encodeURIComponent(scope.projectId) +
    "/works/" +
    encodeURIComponent(scope.workId) +
    "/changes/" +
    encodeURIComponent(scope.changeId)
  );
}
export async function readChangeSource<T>(
  scope: Scope,
  index?: number,
): Promise<T> {
  if (isGatewayWeb) {
    const data = await gatewayGet<T>(
      url(scope) + (index == null ? "" : "?index=" + index),
    );
    if (data != null) return data;
  } else if (isTauri) {
    return (await import("@tauri-apps/api/core")).invoke<T>(
      "project_change_source",
      { ...scope, index },
    );
  }
  throw Error("Source unavailable");
}
export interface ComposerAdoption { expression: string; runtime: string; nativeSession: string }
export async function adoptChange(scope: Scope, requestId: string, composer?: ComposerAdoption) {
  if (isGatewayWeb) {
    const data = await gatewayPost<ResearchChange>(url(scope) + "/adopt", {
      requestId,
      composer,
    });
    if (data) return data;
  } else if (isTauri) {
    return (await import("@tauri-apps/api/core")).invoke<ResearchChange>(
      "project_adopt_change",
      { ...scope, requestId, composer },
    );
  }
  throw Error("Research change unavailable");
}

/** A locator is descriptive. Only resolve a location whose meaning we can verify. */
export function locateEvidence(
  text: string,
  locator?: string,
): string | undefined {
  const lines = /^(?:lines?\s+|L)(\d+)(?:\s*[-–:]\s*L?(\d+))?$/i.exec(
    locator?.trim() || "",
  );
  if (lines) {
    const start = Number(lines[1]),
      end = Number(lines[2] || lines[1]),
      source = text.split(/\r?\n/);
    if (start >= 1 && end >= start && end <= source.length)
      return source.slice(start - 1, end).join("\n");
  }
  if (!locator || !/^\$(?:\.[\w-]+|\[\d+\])+$/.test(locator)) return;
  try {
    let result = JSON.parse(text);
    for (const key of locator.slice(1).match(/[\w-]+/g) || []) {
      if (
        result === null ||
        typeof result !== "object" ||
        !Object.prototype.hasOwnProperty.call(result, key)
      )
        return;
      result = result[key];
    }
    return JSON.stringify(result, null, 2);
  } catch {
    return;
  }
}
