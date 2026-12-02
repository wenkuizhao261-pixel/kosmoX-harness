import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { OverviewList, OverviewRow } from "./OverviewSheet";

vi.mock("@canvas-harness/react", () => ({
  Canvas: () => null,
  CanvasProvider: () => null,
}));
vi.mock("@canvas-harness/core", () => ({ createCanvasStore: () => ({}) }));

it("opens a Work beyond the first group of rows and collapses the list again", async () => {
  const user = userEvent.setup();
  const open = vi.fn();
  render(
    <OverviewList id="works" title="Project works" initial={2} icon={null}>
      {["Calibration", "Baseline", "Verification"].map((name, index) => (
        <OverviewRow
          key={name}
          name={name}
          workId={String(index)}
          onOpen={() => open(index)}
        />
      ))}
    </OverviewList>,
  );
  const list = screen
    .getByRole("heading", { name: "Project works" })
    .closest("section")!;
  expect(
    within(list).queryByRole("button", { name: "Verification" }),
  ).toBeNull();
  await user.click(within(list).getByRole("button", { name: "Show 1 more" }));
  await user.click(within(list).getByRole("button", { name: "Verification" }));
  expect(open).toHaveBeenCalledWith(2);
  await user.click(within(list).getByRole("button", { name: "Show less" }));
  expect(
    within(list).queryByRole("button", { name: "Verification" }),
  ).toBeNull();
});
