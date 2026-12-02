import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { WorkView } from "./workViewState";
import type { ProjectResearch, ResearchWork } from "@/lib/kosmoxResearch";
import { WorkViewWorkspace } from "./WorkViewWorkspace";

const works: ResearchWork[] = ["Window comparison", "Noise calibration"].map(
  (title, i) => ({
    id: "integration-work-" + i,
    title,
    status: "active",
    focus: "Check the baseline",
    events: [],
    updatedAt: "2026-11-28T11:03:00Z",
  }),
);
const project = {
  id: "integration-view-project",
  name: "Optics",
  path: "/project/optics",
};
const summary: ProjectResearch = {
  projectId: project.id,
  availability: "available",
  truncated: false,
  works,
};

vi.mock("./useProjectBriefs", () => ({
  useProjectBriefs: () => ({
    data: { [project.id]: summary },
    refresh: vi.fn(),
    loading: false,
  }),
}));
vi.mock("@/lib/kosmoxResearch", async load => ({
  ...await load<typeof import("@/lib/kosmoxResearch")>(),
  sessionWorks: async (_project:string,_runtime:string,id:string) => id==="native-b" ? ["integration-work-0"] : [],
}));
vi.mock("./ViewContent", () => ({
  WorkViewContent: ({
    view,
    onOpen,
  }: {
    view: WorkView;
    onOpen: (next: WorkView) => void;
  }) =>
    view.kind === "materials" ? (
      <button
        onClick={() =>
          onOpen({
            kind: "file",
            path: "window.py",
            name: "window.py",
            directory: project.path,
            projectScoped: true,
          })
        }
      >
        Open window.py
      </button>
    ) : (
      <p>{view.kind === "file" ? view.name : view.kind}</p>
    ),
}));

function Router({ children }: { children: ReactNode }) {
  return <MemoryRouter>{children}</MemoryRouter>;
}

it("keeps a pinned file and its comparison across session changes, then restores a separate layout for each Work", async () => {
  const user = userEvent.setup();
  const props = {
    project,
    sessionDir: project.path,
    paneKey: "pane",
    visible: true,
    requested: null,
    consumeRequest: vi.fn(),
  };
  const { rerender } = render(
    <WorkViewWorkspace {...props} sessionId="native-a" />,
    { wrapper: Router },
  );
  await user.click(screen.getByRole("button", { name: /Window comparison/ }));
  await user.click(screen.getByTestId("work-atlas-toggle"));
  await user.click(screen.getByRole("button", { name: "Project files" }));
  await user.click(screen.getByRole("button", { name: "Open window.py" }));
  await user.click(screen.getByTestId("work-views-toggle"));
  await user.click(screen.getByRole("button", { name: "Pin window.py" }));
  await user.click(screen.getByTestId("work-atlas-toggle"));
  await user.click(screen.getByRole("button", { name: "Split view" }));
  expect(screen.getAllByRole("tabpanel")).toHaveLength(2);
  rerender(<WorkViewWorkspace {...props} sessionId="native-b" />);
  await user.click(screen.getByTestId("work-views-toggle"));
  expect(await screen.findByRole("tab", { name: "window.py" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Unpin window.py" })).toBeVisible();
  expect(screen.getAllByRole("tabpanel")).toHaveLength(2);

  await user.click(screen.getByTestId("work-atlas-toggle"));
  await user.click(screen.getByRole("button", { name: "Research progress" }));
  await user.click(
    within(screen.getByRole("tabpanel", { name: "Overview" })).getByRole(
      "button",
      { name: "Optics" },
    ),
  );
  await user.click(screen.getByRole("button", { name: /Noise calibration/ }));
  await user.click(screen.getByTestId("work-views-toggle"));
  expect(
    screen.queryByRole("tab", { name: "window.py" }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Optics" }));
  await user.click(screen.getByRole("button", { name: /Window comparison/ }));
  expect(screen.getByRole("tab", { name: "window.py" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Unpin window.py" })).toBeVisible();
});
