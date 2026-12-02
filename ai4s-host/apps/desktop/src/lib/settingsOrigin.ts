import { createContext, useContext, useLayoutEffect, useRef } from "react";
import { useLocation, useNavigate, type Location } from "react-router-dom";

type WorkspaceLocation = Pick<Location<unknown>, "pathname" | "search" | "hash" | "state">;
const home: WorkspaceLocation = { pathname: "/", search: "", hash: "", state: null };
const settingsPath = (path: string) => path === "/settings" || path.startsWith("/settings/");
export const SettingsOrigin = createContext<WorkspaceLocation>(home);

function savedOrigin(state: unknown): WorkspaceLocation | undefined {
  const origin = (state as { settingsOrigin?: WorkspaceLocation } | null)?.settingsOrigin;
  if (!origin || typeof origin.pathname !== "string" || !/^\/(?!\/)/.test(origin.pathname)
    || origin.pathname.includes("\\") || settingsPath(origin.pathname)
    || typeof origin.search !== "string" || typeof origin.hash !== "string") return;
  return origin;
}

/** Store the entry point on the Settings history entry so reloading a category can also return. */
export function useWorkspaceBeforeSettings(): WorkspaceLocation {
  const location = useLocation();
  const navigate = useNavigate();
  const previous = useRef<WorkspaceLocation>(home);
  const isSettings = settingsPath(location.pathname);
  const saved = isSettings ? savedOrigin(location.state) : undefined;
  useLayoutEffect(() => {
    if (!isSettings) {
      const { pathname, search, hash, state } = location;
      previous.current = { pathname, search, hash, state };
    } else if (!saved && previous.current !== home) {
      navigate({ pathname: location.pathname, search: location.search, hash: location.hash }, {
        replace: true, state: { ...location.state, settingsOrigin: previous.current },
      });
    } else if (saved) {
      previous.current = saved;
    }
  }, [isSettings, location, saved, navigate]);
  return isSettings ? saved ?? previous.current : location;
}

/** Outside Settings this is the active route. In Settings it is the workspace to resume. */
export function useSettingsOrigin() {
  return useContext(SettingsOrigin);
}
