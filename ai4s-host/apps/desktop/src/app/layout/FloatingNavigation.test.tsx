import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, expect, it } from "vitest";
import { useUiStore } from "@/lib/store";
import { initialNavigationCollapsed } from "@/lib/workspaceNavigation";
import { AppShell } from "./AppShell";

const originalWidth = window.innerWidth;

function resize(width: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  window.dispatchEvent(new Event("resize"));
}
function openWindow() {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route element={<AppShell />}>
          <Route index element={<p>Home fixture</p>} />
          <Route path="/files" element={<p>Files fixture</p>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

afterEach(() => {
  act(() => { resize(originalWidth); });
  localStorage.removeItem("kosmox.workspace.navigation.collapsed.v1");
  useUiStore.setState({sidebarCollapsed: initialNavigationCollapsed()});
});

it("keeps the desktop navigation open across routes and restores its collapsed preference after a compact overlay", async () => {
  const user = userEvent.setup();
  resize(1440);
  localStorage.removeItem("kosmox.workspace.navigation.collapsed.v1");
  useUiStore.setState({sidebarCollapsed: initialNavigationCollapsed()});
  openWindow();
  const toggle = screen.getByTestId("workspace-nav-toggle");
  await user.click(within(screen.getByTestId("workspace-directory")).getByRole("button", {name: "Files"}));
  expect(await screen.findByText("Files fixture")).toBeVisible();
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  await user.click(toggle);
  expect(initialNavigationCollapsed()).toBe(true);
  expect(screen.queryByTestId("workspace-directory")).toBeNull();

  act(() => { resize(700); });
  await user.click(toggle);
  expect(screen.getByTestId("workspace-directory")).toHaveAttribute("role", "dialog");
  await user.keyboard("{Escape}");
  expect(toggle).toHaveFocus();
  await user.click(toggle);
  act(() => { resize(1440); });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  await user.click(toggle);
  expect(initialNavigationCollapsed()).toBe(false);
});
