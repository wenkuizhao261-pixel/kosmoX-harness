import { describe, expect, it } from "vitest";
import {
  closeView,
  initialLayout,
  openView,
  splitView,
  viewId,
  type WorkView,
} from "./workViewState";

const oldFile: WorkView = {
  kind: "file",
  path: "curve.csv",
  name: "curve.csv",
  directory: "/lab",
  projectScoped: true,
  revision: "v1",
};
const newFile: WorkView = { ...oldFile, revision: "v2" };

describe("Work view layout", () => {
  it("keeps the two revisions separate and changes only the active comparison pane", () => {
    const opened = openView(initialLayout(), oldFile);
    const split = splitView(opened, { kind: "materials" });
    const comparison = openView(split, newFile);
    expect(comparison.primary).toBe(viewId(oldFile));
    expect(comparison.secondary).toBe(viewId(newFile));
    const focusLeft = openView(comparison, oldFile);
    const trace: WorkView = { kind: "trace", sessionId: "session-A" };
    const changed = openView(focusLeft, trace);
    expect(changed.primary).toBe(viewId(trace));
    expect(changed.secondary).toBe(viewId(newFile));
    expect(changed.tabs.some((t) => t.id === viewId(oldFile))).toBe(true);
  });

  it("closing a comparison promotes its remaining pane and preserves a pinned view", () => {
    const opened = openView(initialLayout(), oldFile);
    const split = openView(splitView(opened, { kind: "materials" }), newFile);
    const pinned = {
      ...split,
      tabs: split.tabs.map((t) => ({ ...t, pinned: t.id === viewId(newFile) })),
    };
    expect(closeView(pinned, viewId(newFile))).toBe(pinned);
    const result = closeView(pinned, viewId(oldFile));
    expect(result.primary).toBe(viewId(newFile));
    expect(result.secondary).toBeNull();
  });
});
