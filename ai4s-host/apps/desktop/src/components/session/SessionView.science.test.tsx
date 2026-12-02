import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";
import { renderAt } from "@/test/render";
import { makeLeaf, useLayoutStore } from "@/lib/layout";
import { useRuntimeStore } from "@/lib/runtime";

const layout = useLayoutStore.getState();
const runtime = useRuntimeStore.getState();

afterEach(() => {
  useLayoutStore.setState(layout, true);
  useRuntimeStore.setState(runtime, true);
});

it("keeps the unsent conversation in its own dock while the researcher inspects the session trace", async () => {
  const leaf = makeLeaf("ses_science");
  const group = { id: "science-screen", name: "", tree: leaf, focusedLeafId: leaf.id, zoomedLeafId: null };
  useLayoutStore.setState({ groups: [group], activeGroupId: group.id, tree: leaf, focusedLeafId: leaf.id, zoomedLeafId: null });
  useRuntimeStore.setState({ status: "ready", panes: {}, sessions: [
    { id: "ses_science", title: "Precision check", directory: "/research/optics", created: 1, updated: 1 },
  ] });
  renderAt("/live");
  const workspace = await screen.findByRole("region", { name: "Research workbench" });
  const agent = screen.getByRole("complementary", { name: "Agent" });
  const draft = within(agent).getByRole("textbox", { name: "Ask anything" });
  const user = userEvent.setup();
  const resize = within(agent).getByRole("separator");
  const initialWidth = Number(resize.getAttribute("aria-valuenow"));
  resize.focus();
  await user.keyboard("{ArrowRight}");
  expect(resize).toHaveAttribute("aria-valuenow", String(initialWidth + 24));
  expect(localStorage.getItem("kosmox.workbench.agentWidth")).toBe(String(initialWidth + 24));
  await user.keyboard("{ArrowLeft}");
  await user.type(draft, "Check that figure again");
  await user.click(screen.getByTestId("work-agent-hide"));
  expect(agent).not.toBeVisible();
  await user.click(screen.getByTestId("work-agent-open"));
  expect(within(agent).getByRole("textbox", { name: "Ask anything" })).toHaveValue("Check that figure again");
  await user.click(screen.getByTestId("work-atlas-toggle"));
  await user.click(within(workspace).getByRole("button", { name: "Session trace" }));
  expect(await within(workspace).findByRole("button", { name: "Close trajectory" })).toBeVisible();
  expect(within(agent).getByRole("textbox", { name: "Ask anything" })).toHaveValue("Check that figure again");
  await user.click(screen.getByTestId("work-atlas-toggle"));
  await user.click(within(workspace).getByRole("button", { name: "Research progress" }));
  await user.click(screen.getByTestId("work-views-toggle"));
  expect(within(workspace).queryByRole("button", { name: "Close trajectory" })).not.toBeInTheDocument();
  expect(within(workspace).getByRole("tab", { name: /Trace.*Precision check/ })).toHaveAttribute("aria-selected", "false");
  expect(draft).toHaveValue("Check that figure again");
});
