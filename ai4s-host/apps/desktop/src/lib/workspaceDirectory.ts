export const directoryEvent = "kosmox:workspace-directory";
export type DirectoryAction = "new" | "project" | "search" | "directory";

export function showWorkspaceDirectory(action: DirectoryAction = "directory") {
  window.dispatchEvent(new CustomEvent(directoryEvent, {detail: {action}}));
}
