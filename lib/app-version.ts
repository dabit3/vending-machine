export const APP_VERSION_RELOAD_STORAGE_KEY = "trydevin:reloaded-version";
export const VERSION_CHECK_INTERVAL_MS = 60_000;
export const VERSION_CHECK_MIN_GAP_MS = 10_000;
export const IDLE_AUTO_RELOAD_MS = 60_000;
export const IDLE_RECHECK_INTERVAL_MS = 15_000;

const NON_TEXT_INPUT_TYPES = new Set([
  "hidden",
  "checkbox",
  "radio",
  "button",
  "submit",
  "reset",
  "file",
  "image",
]);

export function getClientAppVersion(): string {
  return process.env.NEXT_PUBLIC_APP_VERSION || "dev";
}

export function isNewerVersionAvailable(
  clientVersion: string,
  serverVersion: string | null | undefined,
): boolean {
  if (!clientVersion || !serverVersion) return false;
  if (clientVersion === "dev" || serverVersion === "dev") return false;
  return clientVersion !== serverVersion;
}

export function isAdminOrWalkUpPath(
  pathname: string | null | undefined,
): boolean {
  if (!pathname) return false;
  return (
    pathname === "/admin" ||
    pathname.startsWith("/admin/") ||
    pathname === "/wu" ||
    pathname.startsWith("/wu/")
  );
}

export function hasUnsavedOrActivePageState(
  doc: Document,
  initialValues?: WeakMap<Element, string>,
): boolean {
  if (doc.querySelector('[data-prevent-auto-reload="true"]')) {
    return true;
  }
  if (doc.querySelector('[role="dialog"]')) {
    return true;
  }
  const textareas = doc.querySelectorAll("textarea");
  for (const textarea of textareas) {
    const baseline = initialValues?.get(textarea);
    if (baseline !== undefined && textarea.value !== baseline) return true;
  }
  const inputs = doc.querySelectorAll("input");
  for (const input of inputs) {
    const type = (input.getAttribute("type") || "text").toLowerCase();
    if (NON_TEXT_INPUT_TYPES.has(type)) continue;
    const baseline = initialValues?.get(input);
    if (baseline !== undefined && input.value !== baseline) return true;
  }
  return false;
}

export function canAutoReloadForVersion(params: {
  pathname: string | null | undefined;
  serverVersion: string;
  lastActivityAt: number;
  now: number;
  hasActiveState: boolean;
  lastReloadedVersion: string | null;
}): boolean {
  if (!isAdminOrWalkUpPath(params.pathname)) return false;
  if (params.hasActiveState) return false;
  if (params.now - params.lastActivityAt < IDLE_AUTO_RELOAD_MS) return false;
  if (params.lastReloadedVersion === params.serverVersion) return false;
  return true;
}
