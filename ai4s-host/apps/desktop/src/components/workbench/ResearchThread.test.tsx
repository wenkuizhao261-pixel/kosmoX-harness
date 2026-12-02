import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import type { ResearchChange, ResearchWork } from "@/lib/kosmoxResearch";
import { readChangeSource, adoptChange } from "@/lib/changeSource";
import { ResearchThread } from "./ResearchThread";

vi.mock("@/lib/changeSource", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/changeSource")>();
  return { ...actual, readChangeSource: vi.fn(), adoptChange: vi.fn() };
});
const proposed: ResearchChange = {
  change_id: "candidate",
  question: "Can the solution start from noise?",
  statement: "Finite-amplitude solutions exist.",
  standing: "proposed",
  actor: "harness:codex",
  scope: "Axial perturbations only",
  source_at: "2026-11-22",
  recorded_at: "2026-11-29",
  evidence: [
    {
      kind: "material",
      name: "threshold_response.json",
      material_id: "threshold",
      revision: "f".repeat(64),
      locator: "$.axial_onset",
    },
  ],
};
const work: ResearchWork = {
  id: "work",
  title: "Threshold",
  focus: "",
  status: "active",
  updatedAt: "2026-11-29",
  events: [],
  changes: [proposed],
};
it("opens a pinned JSON location, returns to the same candidate, then explicitly adopts it", async () => {
  const user = userEvent.setup();
  vi.mocked(readChangeSource).mockResolvedValue({
    text: JSON.stringify({ axial_onset: 0.799021, unrelated: 1 }),
  });
  vi.mocked(adoptChange).mockResolvedValue({
    ...proposed,
    change_id: "adoption",
    standing: "adopted",
    previous_change_id: "candidate",
  });
  const changed = vi.fn();
  render(
    <ResearchThread
      projectId="project"
      work={work}
      initialChange="candidate"
      onChanged={changed}
    />,
  );
  await user.click(screen.getByRole("button", { name: /threshold_response/ }));
  expect(await screen.findByText("0.799021")).toBeVisible();
  expect(readChangeSource).toHaveBeenCalledWith(
    { projectId: "project", workId: "work", changeId: "candidate" },
    0,
  );
  await user.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByText("Proposed interpretation")).toBeVisible();
  await user.click(
    screen.getByRole("button", { name: "Adopt this statement" }),
  );
  expect(await screen.findByText("Adopted interpretation")).toBeVisible();
  expect(changed).toHaveBeenCalledTimes(1);
});
