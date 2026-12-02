import { fireEvent, render, screen } from "@testing-library/react";
import { RouterProvider, createMemoryRouter } from "react-router-dom";
import { routes } from "@/app/router";

/** Render the whole app at a given route, using an in-memory router. */
export function renderAt(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  return render(<RouterProvider router={router} />);
}

/** Exercise directory actions the same way as a canvas user, via the global directory control. */
export function renderAtDirectory(path: string) {
  const mounted = renderAt(path);
  openDirectory();
  return mounted;
}

export function openDirectory() {
  if (!screen.queryByTestId("workspace-directory")) {
    fireEvent.click(screen.getByTestId("canvas-shell-tools").querySelector<HTMLButtonElement>('[aria-controls="workspace-directory"]')!);
  }
}
