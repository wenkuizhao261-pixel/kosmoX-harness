import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { TrajectoryPane } from "./TrajectoryPane";

it("offers recovery for unavailable history and excludes its error line from excerpts", () => {
  const quote=vi.fn(), close=vi.fn(), back=vi.fn();
  render(<TrajectoryPane blocks={[{kind:"status-line",text:"Failed to load messages (400)",tone:"error",retry:true}]}
    onClose={close} onAddExcerpt={quote} onReturn={back} />);
  expect(screen.getByTestId("trace-history-unavailable")).toBeVisible();
  expect(screen.queryByText(/Failed to load messages/)).toBeNull();
  expect(screen.queryByRole("table")).toBeNull();
  fireEvent.click(screen.getByTestId("trace-return"));
  expect(back).toHaveBeenCalledOnce();
  expect(quote).not.toHaveBeenCalled();
});
