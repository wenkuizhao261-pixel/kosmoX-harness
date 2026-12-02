import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ResearchWork } from "@/lib/kosmoxResearch";
import { ResearchGraph } from "./ResearchGraph";
import { buildResearchMap, layoutMap, visibleMap } from "./researchGraphModel";

const work: ResearchWork = {
  id: "w",
  title: "Check drift",
  status: "active",
  focus: "Compare controls",
  updatedAt: "2026-11-01",
  events: [
    {
      kind: "step",
      id: "stepA",
      at: "2026-11-01",
      title: "Repeat calibration",
      detail: "Control temperature",
      runId: "runA",
    },
    {
      kind: "step",
      id: "stepB",
      at: "2026-11-02",
      title: "Independent reading",
      detail: "Measure again",
      runId: "runB",
    },
    {
      kind: "revision",
      id: "2",
      at: "2026-11-03",
      title: "Restrict range",
      detail: "Inspect boundary",
      reason: "Shift persisted",
      runId: "runB",
    },
    {
      kind: "validation",
      id: "check",
      at: "2026-11-04",
      title: "Window sensitivity",
      detail: "Observed two bins",
      verdict: "failed",
      runId: "runB",
    },
    {
      kind: "note",
      id: "note",
      at: "2026-11-05",
      title: "",
      detail: "New examiner is available",
    },
  ],
  runs: [
    {
      id: "runA",
      at: "2026-11-01",
      status: "succeeded",
      method: "unique method",
      outputId: "resultA",
      outputRevision: "abc",
    },
    {
      id: "runB",
      at: "2026-11-02",
      status: "succeeded",
      method: "shared method",
      inputId: "raw",
      inputRevision: "xyz",
      outputId: "resultB",
      outputRevision: "def",
      outputPath: "fixed/final/output.json",
    },
  ],
};

describe("research graph", () => {
  beforeEach(() => localStorage.clear());

  it("groups a step's private receipt and exposes a shared receipt and only recorded dependencies", () => {
    const map = buildResearchMap(work, false);
    const initial = visibleMap(map, new Set(), new Set());
    expect(initial.nodes.some((n) => n.id === "run:runA")).toBe(false);
    expect(initial.nodes.some((n) => n.id === "run:runB")).toBe(true);
    expect(initial.edges).toContainEqual({
      from: "run:runB",
      to: "revision:2",
      relation: "basis",
    });
    expect(initial.edges).toContainEqual({
      from: "run:runB",
      to: "validation:check",
      relation: "checks",
    });
    expect(initial.edges).not.toContainEqual({
      from: "revision:2",
      to: "note:note",
      relation: "basis",
    });
    const open = visibleMap(map, new Set(["step:stepA"]), new Set());
    expect(open.nodes.find((n) => n.id === "output:resultA@abc")).toBeDefined();
    const positions = layoutMap(open.nodes, open.edges);
    expect(positions["revision:2"].x).toBeGreaterThan(positions["run:runB"].x);
  });

  it("keeps shared downstream records available through their other branch", () => {
    const map = buildResearchMap(
      {
        ...work,
        events: [
          ...work.events,
          {
            kind: "revision",
            id: "3",
            at: "2026-12-01",
            title: "Require new calibration",
            detail: "Recheck",
            runId: "runA",
          },
        ],
      },
      false,
    );
    const visible = visibleMap(map, new Set(), new Set(["run:runA"]));
    expect(visible.nodes.find((n) => n.id === "revision:3")).toBeDefined();
    expect(
      visible.nodes.find((n) => n.id === "output:resultA@abc"),
    ).toBeUndefined();
    expect(visible.edges).toContainEqual({
      from: "revision:2",
      to: "revision:3",
      relation: "revises",
    });
  });

  it("selects, opens a target, and only adds a reference to chat through the explicit action", async () => {
    const onOpen = vi.fn(),
      onDiscuss = vi.fn(),
      user = userEvent.setup();
    render(
      <ResearchGraph
        projectId="p"
        work={work}
        onOpen={onOpen}
        onDiscuss={onDiscuss}
      />,
    );
    const step = screen.getByRole("button", {
      name: "Research step · Repeat calibration",
    });
    await user.click(step);
    const details = screen.getByRole("region", { name: "Record details" });
    expect(within(details).getByText("Control temperature")).toBeVisible();
    expect(onDiscuss).not.toHaveBeenCalled();
    await user.click(
      within(details).getByRole("button", { name: "Add to chat draft" }),
    );
    expect(onDiscuss).toHaveBeenCalledWith(
      expect.stringContaining("step:stepA"),
    );
    expect(onDiscuss.mock.calls[0][0]).toContain("Work ID · w");
    await user.click(
      screen.getByRole("button", {
        name: "Show evidence · Repeat calibration",
      }),
    );
    expect(
      screen.getByRole("button", { name: "Run · unique method" }),
    ).toBeVisible();

    fireEvent.doubleClick(
      screen.getAllByRole("button", { name: "Run output · output.json" })[1],
    );
    expect(onOpen).toHaveBeenCalledWith({
      kind: "file",
      path: "fixed/final/output.json",
      title: "output.json",
      revision: "def",
    });
  });
});
