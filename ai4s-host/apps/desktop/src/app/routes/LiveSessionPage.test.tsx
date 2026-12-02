import { act, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useLayoutStore } from "@/lib/layout";
import { draftKeyFor, useRuntimeStore } from "@/lib/runtime";
import { originatingResearchScope } from "@/lib/draftResearchScope";
import { researchToolsEntry, researchToolsPath } from "@/lib/researchToolsRoute";
import { LiveSessionPage, screenVisibility } from "./LiveSessionPage";

describe("how a Screen is hidden", () => {
  it("shows the active one", () => {
    const { className, style } = screenVisibility(true, false);
    expect(className).toBe("absolute inset-0");
    expect(style).toBeUndefined();
  });

  it("makes a warm Screen untouchable, not merely unpainted", () => {
    const { className, style } = screenVisibility(false, true);

    // `content-visibility: hidden` skips the subtree's LAYOUT, which is why a
    // warm Screen is cheap to keep. But it leaves the element in the hit-test
    // tree, and a warm Screen is `absolute inset-0` over the live one — so on
    // its own it turns into an invisible sheet that eats every wheel, click and
    // keystroke. `invisible` is what makes it untouchable. Both, or neither
    // works.
    expect(style).toEqual({ contentVisibility: "hidden" });
    expect(className).toContain("invisible");
    // …and NOT display:none, which is what "warm" exists to avoid.
    expect(className).not.toContain("hidden");
  });

  it("drops a cold Screen out of the layout entirely", () => {
    const { className, style } = screenVisibility(false, false);
    expect(className).toContain("hidden");
    expect(style).toBeUndefined();
  });
});

const project = {id:"optics", name:"Optics", path:"/lab/optics", createdAt:1, imported:false, pinned:false};
const session = {id:"native-1", title:"Check calibration", directory:project.path, created:1000, updated:2000};
const entry = {researchProjectId:project.id, researchWorkId:"work-a"};

describe("opening a conversation or its explicitly requested tools", () => {
  beforeEach(() => {
    useLayoutStore.getState().adoptLayout({
      groups:[{id:"g0", name:"", tree:null, focusedLeafId:null, zoomedLeafId:null, projectId:""}], activeGroupId:"g0",
    });
    useRuntimeStore.setState({
      projects:[project], projectsLoaded:true, sessions:[session], currentId:null,
      threads:{}, draftWorkspaces:{}, status:"ready", openSession:vi.fn(async () => {}),
    });
  });
  const mount = (url: string, state?: Record<string,unknown>) => {
    const start = new URL(url, "http://localhost");
    const router = createMemoryRouter([{path:"/live/:sessionId?",element:<LiveSessionPage/>}], {
      initialEntries:[{pathname:start.pathname,search:start.search,state}],
    });
    render(<RouterProvider router={router}/>);
    return router;
  };
  it("opens a blank composer and a reopened session directly, including one with a Work association", async () => {
    const router = mount("/live");
    expect(await screen.findByRole("textbox",{name:"Ask anything"})).toBeVisible();
    expect(screen.queryByTestId("scientific-workbench")).not.toBeInTheDocument();
    await act(() => router.navigate("/live/native-1", {state:entry}));
    expect(await screen.findByRole("heading",{name:session.title})).toBeVisible();
    expect(screen.queryByTestId("scientific-workbench")).not.toBeInTheDocument();
  });
  it("opens a history conversation without replacing a focused file pane", async () => {
    const st = useLayoutStore.getState();
    const id = st.openInNewGroup(null, project.id);
    st.replacePane(id, {content:{kind:"files", path:project.path}});
    const filesLeaf = useLayoutStore.getState().focusedLeafId;
    mount("/live/native-1");
    expect(await screen.findByRole("heading",{name:session.title})).toBeVisible();
    expect(screen.getByRole("textbox",{name:"Ask anything"})).toBeVisible();
    expect(useLayoutStore.getState().groups.some(group => group.tree?.kind==="leaf" && group.tree.id===filesLeaf && group.tree.content?.kind==="files")).toBe(true);
  });
  it("restores explicitly chosen tools from the URL and preserves the Work when a draft acquires a session", async () => {
    const router = mount(researchToolsPath(null, entry));
    expect(await screen.findByTestId("scientific-workbench")).toBeVisible();
    const layout = useLayoutStore.getState();
    const leaf = layout.focusedLeafId!;
    expect(originatingResearchScope(draftKeyFor(leaf),project.path)?.workId).toBe("work-a");
    act(() => layout.bindSession(leaf, session.id));
    await waitFor(() => expect(router.state.location.pathname).toBe("/live/native-1"));
    expect(researchToolsEntry(router.state.location)).toMatchObject(entry);
    expect(screen.getByTestId("scientific-workbench")).toBeVisible();
    await act(() => router.navigate("/live/native-1"));
    expect(screen.queryByTestId("scientific-workbench")).not.toBeInTheDocument();
    expect(screen.getByRole("textbox",{name:"Ask anything"})).toBeVisible();
  });
  it("honours a previous explicit research surface and a bookmarked session link without history state", async () => {
    const router = mount("/live/native-1", {...entry,researchSurface:"materials"});
    expect(await screen.findByRole("tabpanel",{name:"Materials"})).toBeVisible();
    await act(() => router.navigate(researchToolsPath(session.id, {...entry,researchSurface:"materials"}), {state:null}));
    expect(await screen.findByRole("tabpanel",{name:"Materials"})).toBeVisible();
  });
});
