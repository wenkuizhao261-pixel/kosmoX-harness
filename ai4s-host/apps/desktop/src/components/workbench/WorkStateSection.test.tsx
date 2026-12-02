import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import type { ResearchWork } from "@/lib/kosmoxResearch";
import {
  readWorkState,
  readWorkEvidence,
  acceptWorkItem,
  type WorkState,
} from "@/lib/workState";
import { WorkStateSection } from "./WorkStateSection";

vi.mock("@/lib/workState", async (original) => ({
  ...(await original<typeof import("@/lib/workState")>()),
  readWorkState: vi.fn(),
  readWorkEvidence: vi.fn(),
  acceptWorkItem: vi.fn(),
}));
const work: ResearchWork = {
  id: "optics",
  title: "Thresholds",
  updatedAt: "2026-11-22",
  focus: "",
  events: [],
  status: "active",
};
const scope = { projectId: "project", workId: work.id };
const proposal = {
  id: "reference",
  kind: "decision" as const,
  status: "proposed",
  text: "Use the 17-mode reference.",
};
const state: WorkState = {
  work_id: work.id,
  project_id: "pid",
  copy_id: "cid",
  revision: 1,
  items: [
    proposal,
    {
      id: "verify",
      kind: "action",
      status: "blocked",
      text: "Check onset.",
      blocked_by: "Need the new mesh.",
      links: [{ kind: proposal.kind, id: proposal.id }],
    },
    {
      id: "raw",
      kind: "result",
      status: "adopted",
      text: "Axial response",
      evidence: [
        {
          kind: "material",
          material_id: "threshold",
          revision: "a".repeat(64),
          name: "threshold.json",
          locator: "$.onset",
        },
      ],
    },
  ],
};
it("shows what blocks the next action, opens its pinned evidence and applies only the reviewed decision", async () => {
  const user = userEvent.setup();
  vi.mocked(readWorkState)
    .mockResolvedValueOnce(state)
    .mockResolvedValueOnce({
      ...state,
      revision: 2,
      items: [{ ...proposal, status: "accepted" }],
    });
  vi.mocked(readWorkEvidence).mockResolvedValue({
    text: '{"onset":0.799021,"other":3}',
  });
  vi.mocked(acceptWorkItem).mockResolvedValue(undefined);
  render(<WorkStateSection work={work} projectId={scope.projectId} />);
  expect(await screen.findByText(/Need the new mesh/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: /threshold.json/ }));
  expect(await screen.findByText("0.799021")).toBeVisible();
  expect(readWorkEvidence).toHaveBeenCalledWith(
    scope,
    1,
    expect.objectContaining({ id: "raw" }),
    0,
  );
  await user.click(screen.getByRole("button", { name: "Accept decision" }));
  expect(acceptWorkItem).toHaveBeenCalledWith(
    scope,
    1,
    proposal,
    expect.any(String),
  );
  expect(await screen.findByText("Accepted")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Accept decision" })).toBeNull();
});
it("keeps old research records usable when an earlier Core cannot read work.state", async () => {
  vi.mocked(readWorkState).mockRejectedValueOnce(
    new Error("Unknown operation"),
  );
  render(<WorkStateSection work={work} projectId={scope.projectId} />);
  expect(
    await screen.findByText(/Unable to read the work state/),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "Accept decision" })).toBeNull();
});
