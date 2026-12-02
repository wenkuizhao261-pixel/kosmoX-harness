const COLLAPSED_KEY = "kosmox.workspace.navigation.collapsed.v1";
const OVERLAY_BELOW = 960;

export function compactNavigation() {
  return typeof window !== "undefined" && window.innerWidth < OVERLAY_BELOW;
}

export function initialNavigationCollapsed() {
  if (compactNavigation()) return true;
  try {
    return window.localStorage.getItem(COLLAPSED_KEY) === "true";
  } catch {
    return false;
  }
}

export function rememberNavigationCollapsed(collapsed: boolean) {
  if (compactNavigation()) return;
  try {
    window.localStorage.setItem(COLLAPSED_KEY, String(collapsed));
  } catch {
    // In-memory navigation still works when storage is unavailable.
  }
}
