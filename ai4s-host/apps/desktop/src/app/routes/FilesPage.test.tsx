import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DirEntry } from "@/lib/artifactFile";
import { MemoryRouter } from "react-router-dom";
import { FilesPage, SessionFilesPane } from "./FilesPage";

const listDir = vi.fn();
vi.mock("@/lib/artifactFile", () => ({
  listDir: (rel: string, root?: string) => listDir(rel, root),
}));
vi.mock("@/components/inspector/FilePreviewInspector", () => ({
  FilePreviewInspector: ({ data }: { data: { filename: string } }) => (
    <div data-testid="preview">preview:{data.filename}</div>
  ),
}));
vi.mock("@/components/notebook/NotebookEditor", () => ({
  NotebookEditor: ({ path }: { path: string }) => <div data-testid="nb">nb:{path}</div>,
}));

const root: DirEntry[] = [
  { path: "data", name: "data", isDir: true, size: 0, modified: 2 },
  { path: "figure.png", name: "figure.png", isDir: false, size: 2048, modified: 3 },
  { path: "run.ipynb", name: "run.ipynb", isDir: false, size: 500, modified: 1 },
];
const sub: DirEntry[] = [{ path: "data/genes.bed", name: "genes.bed", isDir: false, size: 120, modified: 4 }];

describe("FilesPage", () => {
  beforeEach(() => {
    window.localStorage.clear();
    listDir.mockReset();
    listDir.mockImplementation((rel: string) => Promise.resolve(rel === "data" ? sub : root));
  });

  it("lists workspace entries with sizes and opens a file in the previewer", async () => {
    render(<FilesPage />);
    expect(await screen.findByText("figure.png")).toBeInTheDocument();
    expect(screen.getByText("2 KB")).toBeInTheDocument();

    await userEvent.click(screen.getByText("figure.png"));
    expect(screen.getByTestId("preview")).toHaveTextContent("preview:figure.png");
  });

  it("is a plain tree in a pane: no dead preview half beside it", async () => {
    const opened = vi.fn();
    render(<FilesPage onOpenFile={opened} />);
    await userEvent.click(await screen.findByText("figure.png"));

    // The file opens BESIDE this pane, so there is nothing to preview here.
    // The column used to stay, permanently reading "Select a file to preview
    // it here" — half a pane that could never fill.
    expect(opened).toHaveBeenCalledWith(expect.objectContaining({ name: "figure.png" }));
    expect(screen.queryByText(/Select a file/)).not.toBeInTheDocument();
    expect(screen.queryByTestId("preview")).not.toBeInTheDocument();
  });

  it("opens notebooks in the runnable editor", async () => {
    render(<FilesPage />);
    await userEvent.click(await screen.findByText("run.ipynb"));
    expect(screen.getByTestId("nb")).toHaveTextContent("nb:run.ipynb");
  });

  it("navigates into a folder and back via the breadcrumb", async () => {
    render(<FilesPage />);
    await userEvent.click(await screen.findByText("data"));
    expect(await screen.findByText("genes.bed")).toBeInTheDocument();
    // The page is GLOBAL: every listing resolves in the base folder tree.
    expect(listDir).toHaveBeenCalledWith("data", "base");

    await userEvent.click(screen.getByRole("button", { name: "Workspace" }));
    await waitFor(() => expect(screen.getByText("figure.png")).toBeInTheDocument());
  });

  it("restores the last open directory when the global Files page is reopened", async () => {
    const first = render(<FilesPage />);
    await userEvent.click(await screen.findByText("data"));
    expect(await screen.findByText("genes.bed")).toBeInTheDocument();
    first.unmount();

    render(<FilesPage />);
    expect(await screen.findByText("genes.bed")).toBeInTheDocument();
    expect(listDir).toHaveBeenLastCalledWith("data", "base");
  });

  it("restores each session file pane to its own last open directory", async () => {
    const first = render(
      <SessionFilesPane
        sessionId="ses_1"
        sessionDir="/workspace/session-1"
        onClose={() => {}}
      />,
      { wrapper: MemoryRouter },
    );
    await userEvent.click(await screen.findByText("data"));
    expect(await screen.findByText("genes.bed")).toBeInTheDocument();
    first.unmount();

    render(
      <SessionFilesPane
        sessionId="ses_1"
        sessionDir="/workspace/session-1"
        onClose={() => {}}
      />,
      { wrapper: MemoryRouter },
    );
    expect(await screen.findByText("genes.bed")).toBeInTheDocument();
    expect(listDir).toHaveBeenLastCalledWith("data", "workspace");
  });

  it("expands in place, previews inside the project, and folds with the keyboard", async () => {
    const user = userEvent.setup();
    render(<SessionFilesPane projectId="p-a" sessionId="ses_a" sessionDir="/session/output" onClose={() => {}} />, { wrapper: MemoryRouter });
    const folder = await screen.findByRole("treeitem", { name: "data" });
    expect(folder).toHaveAttribute("aria-expanded", "false");
    expect(listDir).not.toHaveBeenCalledWith("data", "project:p-a");
    await user.click(screen.getByRole("button", { name: "data" }));
    expect(await screen.findByRole("treeitem", { name: "genes.bed" })).toHaveAttribute("aria-level", "2");
    expect(screen.getByRole("treeitem", { name: "figure.png" })).toBeVisible();
    expect(listDir).toHaveBeenCalledWith("data", "project:p-a");
    await user.keyboard("{ArrowRight}{Enter}");
    expect(screen.getByTestId("preview")).toHaveTextContent("preview:genes.bed");
    expect(screen.getByRole("treeitem", { name: "figure.png" })).toBeVisible();
    await user.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(screen.queryByRole("treeitem", { name: "genes.bed" })).not.toBeInTheDocument();
    expect(folder).toHaveAttribute("aria-expanded", "false");
  });

  it("retries only the failing directory and keeps late results in the original project", async () => {
    const user = userEvent.setup();
    let complete!: (entries: DirEntry[]) => void;
    listDir.mockImplementation((rel, scope) => {
      if (scope === "project:p-b") return Promise.resolve([root[1]]);
      if (!rel) return Promise.resolve(root);
      return new Promise<DirEntry[]>(resolve => { complete = resolve; });
    });
    const view = render(<SessionFilesPane projectId="p-a" sessionId="s" onClose={() => {}} />, { wrapper: MemoryRouter });
    listDir.mockRejectedValueOnce(new Error("folder removed"));
    await user.click(await screen.findByRole("button", { name: "data" }));
    await user.click(await screen.findByRole("button", { name: /retry/i }));
    view.rerender(<SessionFilesPane projectId="p-b" sessionId="s" onClose={() => {}} />);
    complete(sub);
    expect(await screen.findByRole("treeitem", { name: "figure.png" })).toBeVisible();
    expect(screen.queryByRole("treeitem", { name: "genes.bed" })).not.toBeInTheDocument();
    expect(listDir).toHaveBeenCalledWith("", "project:p-b");
  });
});
