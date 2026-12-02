import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Link, MemoryRouter, Route, Routes, useLocation, useParams } from "react-router-dom";
import { afterEach, expect, it } from "vitest";
import { useUiStore } from "@/lib/store";
import { initialNavigationCollapsed } from "@/lib/workspaceNavigation";
import { AppShell } from "./AppShell";
import { SettingsCanvas } from "@/components/settings/SettingsCanvas";
import { HomeDirectory } from "./HomeDirectory";

const originalWidth = window.innerWidth;

function resize(width: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  window.dispatchEvent(new Event("resize"));
}
function CurrentWorkspace() {
  const location = useLocation();
  return <output data-testid="current-workspace">{JSON.stringify({pathname:location.pathname, search:location.search, hash:location.hash, state:location.state})}</output>;
}

function SettingsFixture() {
  const {section} = useParams();
  return <SettingsCanvas section={section}><p>Settings fixture</p></SettingsCanvas>;
}

function openWindow(path = "/", state: Record<string,unknown> | null = null) {
  const { pathname, search, hash } = new URL(path, "http://localhost");
  return render(
    <MemoryRouter initialEntries={[{pathname, search, hash, state}]}>
      <Routes>
        <Route element={<AppShell />}>
          <Route index element={<><p>Home fixture</p><Link to="/live">Start a chat</Link></>} />
          <Route path="/live" element={<Link to="/live/test-session">Resume conversation</Link>} />
          <Route path="/history" element={<Link to="/live/test-session">Read history thread</Link>} />
          <Route path="/live/:sessionId" element={<><p>Work fixture</p><CurrentWorkspace/></>} />
          <Route path="/projects/:projectId" element={<CurrentWorkspace/>} />
          <Route path="/projects" element={<p>Projects fixture</p>} />
          <Route path="/files" element={<p>Files fixture</p>} />
          <Route path="/settings/:section?" element={<SettingsFixture/>} />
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

it("opens the Work directory over the canvas and restores the home directory preference on return", async () => {
  const user = userEvent.setup();
  resize(1440);
  localStorage.removeItem("kosmox.workspace.navigation.collapsed.v1");
  useUiStore.setState({sidebarCollapsed: false});
  openWindow("/live/test-session?tools=research&project=example-project&work=example-work");
  const toggle = screen.getByTestId("workspace-nav-toggle");
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  await user.click(toggle);
  expect(screen.getByTestId("workspace-directory")).toHaveAttribute("role", "dialog");
  await user.keyboard("{Escape}");
  expect(toggle).toHaveFocus();
  expect(screen.queryByTestId("workspace-directory")).toBeNull();
  await user.keyboard("{Control>}b{/Control}");
  expect(screen.getByTestId("workspace-directory")).toBeVisible();
  const home = within(screen.getByTestId("canvas-shell-tools")).getByRole("link", {name: /research/i});
  await user.click(home);
  expect(await screen.findByText("Home fixture")).toBeVisible();
  expect(screen.getByTestId("workspace-nav-toggle")).toHaveAttribute("aria-expanded", "true");
});

it.each([
  ["/live/active-42", {draftKey:"draft:leaf-1"}],
  ["/projects/lab?work=w-12&page=page-4#paper", {dock:"review", selection:{step:2}}],
] as const)("returns from multiple Settings categories to the exact workspace %s", async (path, state) => {
  const user = userEvent.setup();
  resize(1440);
  useUiStore.setState({sidebarCollapsed:false});
  openWindow(path, state);
  const origin = screen.getByTestId("current-workspace").textContent;
  const rail = screen.getByTestId(path.startsWith("/projects") ? "project-directory" : "home-project-list");
  expect(rail).toBeVisible();
  expect(screen.getByTestId("workspace-directory")).toHaveAttribute("role","region");
  if (path.startsWith("/projects")) expect(within(rail).getByRole("link",{name:"My projects"})).toHaveAttribute("href","/");
  else expect(screen.getByRole("link",{name:"Conversations"})).toHaveAttribute("href","/history");
  await user.click(screen.getByTestId("home-settings-link"));
  await user.click(screen.getByRole("link",{name:"Appearance"}));
  await user.click(screen.getByRole("link",{name:"Privacy"}));
  await user.click(screen.getByTestId("settings-return"));
  expect(screen.getByTestId("current-workspace")).toHaveTextContent(origin!);
  expect(screen.getByTestId("workspace-directory")).toHaveAttribute("role","region");
});

it("restores a bookmarked settings category with its saved workspace, and falls back to Home without one", async () => {
  const user = userEvent.setup();
  resize(1440);
  const origin = {pathname:"/projects/lab",search:"?work=w-1&page=p-2",hash:"#evidence",state:{sheet:"notes"}};
  const mounted = openWindow("/settings/privacy", {settingsOrigin:origin});
  await user.click(screen.getByTestId("settings-return"));
  expect(screen.getByTestId("current-workspace")).toHaveTextContent(JSON.stringify(origin));
  mounted.unmount();
  openWindow("/settings/privacy");
  await user.click(screen.getByTestId("settings-return"));
  expect(screen.getByText("Home fixture")).toBeVisible();
});

it("retains the mounted home directory and its filters across drafts, ordinary chats and collapse", async () => {
  const user = userEvent.setup();
  resize(1440);
  useUiStore.setState({sidebarCollapsed: false});
  openWindow();
  const rail = screen.getByTestId("home-project-list");
  const search = screen.getByRole("searchbox", {name:"Search projects"});
  await user.type(search, "floquet");
  await user.click(screen.getByRole("button", {name:"Pinned"}));
  await user.click(screen.getByRole("link", {name:"Start a chat"}));
  expect(screen.getByTestId("home-project-list")).toBe(rail);
  expect(screen.getByRole("searchbox")).toBe(search);
  const toggle = screen.getByTestId("workspace-nav-toggle");
  await user.click(toggle);
  await user.click(screen.getByRole("link", {name:"Resume conversation"}));
  expect(toggle).toHaveAttribute("aria-expanded","false");
  await user.click(toggle);
  expect(search).toBeVisible();
  expect(search).toHaveValue("floquet");
  expect(screen.getByRole("button", {name:"Pinned"})).toHaveAttribute("aria-pressed","true");
  expect(screen.getByTestId("home-project-list")).toBe(rail);
  expect(screen.getByTestId("workspace-directory")).toHaveAttribute("role","region");
  await user.click(screen.getByTestId("home-more-menu"));
  await user.click(screen.getByRole("menuitem", {name:"Sessions"}));
  expect(screen.getByRole("searchbox")).toBe(search);
  await user.click(screen.getByRole("link",{name:"Read history thread"}));
  expect(screen.getByTestId("home-project-list")).toBe(rail);
});

it("dismisses the compact project menu when an ordinary conversation is opened", async () => {
  const user = userEvent.setup();
  resize(420);
  useUiStore.setState({sidebarCollapsed: initialNavigationCollapsed()});
  openWindow();
  const toggle = screen.getByTestId("workspace-nav-toggle");
  await user.click(toggle);
  expect(screen.getByTestId("workspace-directory")).toHaveAttribute("role","dialog");
  await user.click(screen.getByRole("link",{name:"Start a chat"}));
  expect(toggle).toHaveAttribute("aria-expanded","false");
  expect(screen.getByTestId("home-project-list")).not.toBeVisible();
  await user.click(toggle);
  await user.click(within(screen.getByTestId("workspace-directory")).getByRole("link",{name:"All projects"}));
  expect(await screen.findByText("Projects fixture")).toBeVisible();
  expect(screen.getByTestId("workspace-nav-toggle")).toHaveAttribute("aria-expanded","false");
});

it("keeps the desktop navigation open across routes and restores its collapsed preference after a compact overlay", async () => {
  const user = userEvent.setup();
  resize(1440);
  localStorage.removeItem("kosmox.workspace.navigation.collapsed.v1");
  useUiStore.setState({sidebarCollapsed: initialNavigationCollapsed()});
  openWindow();
  await user.click(screen.getByTestId("home-more-menu"));
  await user.click(screen.getByRole("menuitem", {name: "Files"}));
  expect(await screen.findByText("Files fixture")).toBeVisible();
  const filesToggle=screen.getByTestId("workspace-nav-toggle");
  expect(filesToggle).toHaveAttribute("aria-expanded", "true");
  await user.click(filesToggle);
  expect(initialNavigationCollapsed()).toBe(true);
  expect(screen.queryByTestId("workspace-directory")).toBeNull();

  act(() => { resize(700); });
  await user.click(filesToggle);
  expect(screen.getByTestId("workspace-directory")).toHaveAttribute("role", "dialog");
  await user.keyboard("{Escape}");
  expect(filesToggle).toHaveFocus();
  await user.click(filesToggle);
  act(() => { resize(1440); });
  expect(filesToggle).toHaveAttribute("aria-expanded", "false");
  await user.click(filesToggle);
  expect(initialNavigationCollapsed()).toBe(false);
});

it("opens the settings categories from home without another permanent rail", async () => {
  const user = userEvent.setup();
  resize(1440);
  useUiStore.setState({sidebarCollapsed: false});
  openWindow();
  expect(screen.getByTestId("home-project-list")).toBeVisible();
  await user.click(screen.getByTestId("home-settings-link"));
  expect(screen.getByText("Settings fixture")).toBeVisible();
  expect(screen.queryByTestId("workspace-directory")).toBeNull();
  await user.click(screen.getByRole("link", {name:"Your research"}));
  expect(screen.getByTestId("home-project-list")).toBeVisible();
});

it("keeps project search and the pinned filter scoped to real accessible projects", async () => {
  const user = userEvent.setup();
  const common = {path:"/work", imported:false, createdAt:Date.now()};
  const projects = [
    {...common,id:"a",name:"Thermal calibration",pinned:false},
    {...common,id:"b",name:"Optical calibration",pinned:true},
  ];
  render(<MemoryRouter><HomeDirectory projects={projects} recencyOf={p=>p.createdAt}/></MemoryRouter>);
  const list=within(screen.getByTestId("home-project-list"));
  expect(list.getAllByRole("link")).toHaveLength(2);
  await user.click(screen.getByRole("button",{name:"Pinned"}));
  expect(list.getAllByRole("link")).toHaveLength(1);
  expect(list.getByRole("link",{name:/Optical/})).toHaveAttribute("href","/projects/b");
  const search=screen.getByRole("searchbox",{name:"Search projects"});
  await user.type(search,"therm");
  expect(list.getByText("No projects match.")).toBeVisible();
  await user.click(screen.getByRole("button",{name:"My projects"}));
  expect(list.getAllByRole("link")).toHaveLength(1);
  expect(list.getByRole("link",{name:/Thermal/})).toHaveAttribute("href","/projects/a");
});
