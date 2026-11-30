"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { usePathname } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { getAppName } from "@/lib/app-name";
import {
  APP_VERSION_RELOAD_STORAGE_KEY,
  IDLE_RECHECK_INTERVAL_MS,
  VERSION_CHECK_INTERVAL_MS,
  VERSION_CHECK_MIN_GAP_MS,
  canAutoReloadForVersion,
  getClientAppVersion,
  hasUnsavedOrActivePageState,
  isNewerVersionAvailable,
} from "@/lib/app-version";

function subscribeToConnection(callback: () => void) {
  window.addEventListener("online", callback);
  window.addEventListener("offline", callback);
  return () => {
    window.removeEventListener("online", callback);
    window.removeEventListener("offline", callback);
  };
}

function readLastReloadedVersion(): string | null {
  try {
    return window.sessionStorage.getItem(APP_VERSION_RELOAD_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeLastReloadedVersion(version: string) {
  try {
    window.sessionStorage.setItem(APP_VERSION_RELOAD_STORAGE_KEY, version);
  } catch {
    // Ignore private-mode storage failures; the manual prompt still works.
  }
}

export function UpdateAvailableBanner({
  onRefresh,
}: {
  onRefresh: () => void;
}) {
  return (
    <div
      className="pwa-connection fixed inset-x-4 z-50 mx-auto max-w-md"
      data-version-update-banner="true"
    >
      <Alert role="status" className="border-border-strong shadow-lg">
        <RefreshCw aria-hidden />
        <AlertTitle>Update available</AlertTitle>
        <AlertDescription className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <span>
            A newer version of {getAppName()} is live. Refresh to load the
            latest changes.
          </span>
          <Button size="sm" className="shrink-0" onClick={onRefresh}>
            Refresh
          </Button>
        </AlertDescription>
      </Alert>
    </div>
  );
}

export default function VersionGuard() {
  const pathname = usePathname();
  const pathnameRef = useRef(pathname);
  const [latestVersion, setLatestVersion] = useState<string | null>(null);
  const latestVersionRef = useRef<string | null>(null);
  const lastActivityRef = useRef<number>(0);
  const lastCheckRef = useRef<number>(0);
  const inFlightRef = useRef(false);
  const initialFieldValuesRef = useRef<WeakMap<Element, string>>(
    new WeakMap(),
  );
  const online = useSyncExternalStore(
    subscribeToConnection,
    () => navigator.onLine,
    () => true,
  );

  useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);

  useEffect(() => {
    latestVersionRef.current = latestVersion;
  }, [latestVersion]);

  const tryAutoReload = useCallback((serverVersion: string) => {
    if (
      !canAutoReloadForVersion({
        pathname: pathnameRef.current,
        serverVersion,
        lastActivityAt: lastActivityRef.current,
        now: Date.now(),
        hasActiveState: hasUnsavedOrActivePageState(
          document,
          initialFieldValuesRef.current,
        ),
        lastReloadedVersion: readLastReloadedVersion(),
      })
    ) {
      return false;
    }
    writeLastReloadedVersion(serverVersion);
    window.location.reload();
    return true;
  }, []);

  const checkVersion = useCallback(
    async (force = false) => {
      if (inFlightRef.current || latestVersionRef.current !== null) return;
      if (!navigator.onLine) return;
      if (document.visibilityState === "hidden") return;
      const clientVersion = getClientAppVersion();
      if (clientVersion === "dev") return;

      const now = Date.now();
      if (!force && now - lastCheckRef.current < VERSION_CHECK_MIN_GAP_MS) {
        return;
      }
      lastCheckRef.current = now;
      inFlightRef.current = true;
      try {
        const res = await fetch("/api/version", { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as { version?: unknown };
        const serverVersion =
          typeof data.version === "string" ? data.version : null;
        if (
          !serverVersion ||
          !isNewerVersionAvailable(clientVersion, serverVersion)
        ) {
          return;
        }
        if (!tryAutoReload(serverVersion)) {
          latestVersionRef.current = serverVersion;
          setLatestVersion(serverVersion);
        }
      } catch {
        // Ignore transient network errors; the next interval or focus retries.
      } finally {
        inFlightRef.current = false;
      }
    },
    [tryAutoReload],
  );

  useEffect(() => {
    lastActivityRef.current = Date.now();
    lastCheckRef.current = Date.now();

    const recordFieldBaseline = (target: EventTarget | null, fallback?: string) => {
      if (
        !(
          target instanceof HTMLInputElement ||
          target instanceof HTMLTextAreaElement
        )
      ) {
        return;
      }
      if (!initialFieldValuesRef.current.has(target)) {
        initialFieldValuesRef.current.set(
          target,
          fallback !== undefined ? fallback : target.value,
        );
      }
    };

    recordFieldBaseline(document.activeElement);

    const onFocusIn = (event: FocusEvent) => {
      recordFieldBaseline(event.target);
    };
    const markActive = (event: Event) => {
      lastActivityRef.current = Date.now();
      if (event.type === "input" || event.type === "change") {
        recordFieldBaseline(event.target, "");
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void checkVersion();
      }
    };
    const onFocus = () => {
      void checkVersion();
    };
    const onOnline = () => {
      void checkVersion(true);
    };

    const interval = window.setInterval(() => {
      void checkVersion();
    }, VERSION_CHECK_INTERVAL_MS);

    document.addEventListener("focusin", onFocusIn, { passive: true });
    window.addEventListener("pointerdown", markActive, { passive: true });
    window.addEventListener("keydown", markActive, { passive: true });
    window.addEventListener("input", markActive, { passive: true });
    window.addEventListener("change", markActive, { passive: true });
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onOnline);

    return () => {
      window.clearInterval(interval);
      document.removeEventListener("focusin", onFocusIn);
      window.removeEventListener("pointerdown", markActive);
      window.removeEventListener("keydown", markActive);
      window.removeEventListener("input", markActive);
      window.removeEventListener("change", markActive);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onOnline);
    };
  }, [checkVersion]);

  // Re-check when navigating between routes in a long-lived tab.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void checkVersion();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [pathname, checkVersion]);

  // Once an update is known, auto-reload admin/walk-up pages as soon as they
  // become idle and free of unsaved or active state.
  useEffect(() => {
    if (!latestVersion || !online) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      tryAutoReload(latestVersion);
    }, IDLE_RECHECK_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [latestVersion, online, tryAutoReload]);

  if (!latestVersion || !online) return null;

  return (
    <UpdateAvailableBanner
      onRefresh={() => {
        writeLastReloadedVersion(latestVersion);
        window.location.reload();
      }}
    />
  );
}
