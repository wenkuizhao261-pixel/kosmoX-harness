/** OpenCode validates its native identifiers before reading the history. ACP ids are opaque. */
export function validHistoryRef(runtime: string, nativeId: string): boolean {
  return nativeId.length > 0 && nativeId.length <= 500 &&
    (runtime !== "opencode" || nativeId.startsWith("ses"));
}
