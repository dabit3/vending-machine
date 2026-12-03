const NETWORK_ERROR_PATTERNS = [
  /^network error\.?$/i,
  /^failed to fetch\.?$/i,
  /^load failed\.?$/i,
  /^networkerror when attempting to fetch resource\.?$/i,
  /^network request failed\.?$/i,
  /^connection closed\.?$/i,
  /\bMinified React error #412\b/i,
  /react\.dev\/errors\/412\b/i,
  /^the internet connection appears to be offline\.?$/i,
  /^the network connection was lost\.?$/i,
  /^a server with the specified hostname could not be found\.?$/i,
  /\bERR_(?:NETWORK(?:_CHANGED)?|INTERNET_DISCONNECTED|CONNECTION_(?:RESET|CLOSED|REFUSED|ABORTED|TIMED_OUT)|NAME_NOT_RESOLVED|TIMED_OUT)\b/i,
];

const CHUNK_LOAD_ERROR_PATTERNS = [
  /Loading (?:CSS )?chunk [\w-]+ failed/i,
  /Failed to fetch dynamically imported module/i,
  /Importing a module script failed/i,
  /error loading dynamically imported module/i,
];

// Convex redacts every non-ConvexError failure in production to a bare
// "Server Error" (backend restarts, overloaded instances, timeouts and
// uncaught exceptions alike). The reactive query recovers once it is
// resubscribed, so the route boundary retries it like a network drop.
const CONVEX_SERVER_ERROR_PATTERN =
  /^\[CONVEX Q\([^)\s]+\)\] (?:\[Request ID: [0-9a-f]+\] )?Server Error\s*(?:Called by client)?$/i;

export const NETWORK_RETRY_DELAYS_MS = [800, 2_000] as const;
// Longer schedule (~12s total) so retries outlast a short Convex backend blip.
export const CONVEX_SERVER_ERROR_RETRY_DELAYS_MS = [1_000, 3_000, 8_000] as const;
const NETWORK_RECOVERY_WINDOW_MS = 30_000;
const CHUNK_RELOAD_COOLDOWN_MS = 15_000;
const CONNECTIVITY_PROBE_TIMEOUT_MS = 3_000;
const RETRY_STORAGE_KEY = "trydevin_network_recovery";
const CHUNK_RELOAD_STORAGE_KEY = "trydevin_chunk_reload";

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

type StoredAttempt = {
  path: string;
  count: number;
  at: number;
};

export type NetworkRecoveryPlan =
  | { action: "wait_online" }
  | { action: "reload" }
  | { action: "retry"; delayMs: number; attempt: number; maxAttempts: number }
  | { action: "exhausted" };

const memoryAttempts = new Map<string, StoredAttempt>();
const plannedByError = new WeakMap<object, NetworkRecoveryPlan>();

function hasDigest(error: object): boolean {
  return (
    "digest" in error &&
    typeof error.digest === "string" &&
    error.digest.length > 0
  );
}

function getErrorMessage(error: unknown): string {
  if (!error || typeof error !== "object") return "";
  return "message" in error && typeof error.message === "string"
    ? error.message.trim()
    : "";
}

function getErrorName(error: unknown): string {
  if (!error || typeof error !== "object") return "";
  return "name" in error && typeof error.name === "string"
    ? error.name.trim()
    : "";
}

export function isChunkLoadError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if (hasDigest(error)) return false;
  if (getErrorName(error) === "ChunkLoadError") return true;
  const message = getErrorMessage(error);
  if (!message) return false;
  return CHUNK_LOAD_ERROR_PATTERNS.some((pattern) => pattern.test(message));
}

function matchesNetworkMessage(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if (hasDigest(error)) return false;
  if (isChunkLoadError(error)) return true;
  const message = getErrorMessage(error);
  if (!message) return false;
  return NETWORK_ERROR_PATTERNS.some((pattern) => pattern.test(message));
}

export function isTransientConvexServerError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if (hasDigest(error)) return false;
  // ConvexError carries app-defined data and is never a transient failure.
  if ("data" in error && error.data !== undefined) return false;
  return CONVEX_SERVER_ERROR_PATTERN.test(getErrorMessage(error));
}

export function retryDelaysFor(error: unknown): readonly number[] {
  return isTransientConvexServerError(error)
    ? CONVEX_SERVER_ERROR_RETRY_DELAYS_MS
    : NETWORK_RETRY_DELAYS_MS;
}

export function isTransientNetworkError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  // Server-component errors carry a digest; never mask them as client network drops.
  if (hasDigest(error)) return false;
  if (matchesNetworkMessage(error)) return true;
  if ("cause" in error && error.cause && error.cause !== error) {
    return matchesNetworkMessage(error.cause);
  }
  return false;
}

function resolveStorage(
  explicit?: StorageLike | null
): StorageLike | null {
  if (explicit !== undefined) return explicit;
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function readAttempt(
  pathname: string,
  now: number,
  storage: StorageLike | null
): number {
  let raw: string | null = null;
  if (storage) {
    try {
      raw = storage.getItem(RETRY_STORAGE_KEY);
    } catch {
      raw = null;
    }
  }
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<StoredAttempt>;
      if (
        parsed.path === pathname &&
        typeof parsed.count === "number" &&
        typeof parsed.at === "number" &&
        now - parsed.at >= 0 &&
        now - parsed.at < NETWORK_RECOVERY_WINDOW_MS
      ) {
        return parsed.count;
      }
    } catch {
      // Ignore corrupt storage entries.
    }
  }
  const mem = memoryAttempts.get(pathname);
  if (
    mem &&
    now - mem.at >= 0 &&
    now - mem.at < NETWORK_RECOVERY_WINDOW_MS
  ) {
    return mem.count;
  }
  return 0;
}

function writeAttempt(
  pathname: string,
  count: number,
  now: number,
  storage: StorageLike | null
) {
  const entry: StoredAttempt = { path: pathname, count, at: now };
  memoryAttempts.set(pathname, entry);
  if (storage) {
    try {
      storage.setItem(RETRY_STORAGE_KEY, JSON.stringify(entry));
    } catch {
      // Fall back to in-memory tracking when sessionStorage is unavailable.
    }
  }
}

function canReloadForChunkError(
  pathname: string,
  now: number,
  storage: StorageLike | null
): boolean {
  // Without sessionStorage we cannot guard against an infinite reload loop.
  if (!storage) return false;
  try {
    const raw = storage.getItem(CHUNK_RELOAD_STORAGE_KEY);
    if (raw) {
      const prev = JSON.parse(raw) as { path?: unknown; at?: unknown };
      if (
        prev.path === pathname &&
        typeof prev.at === "number" &&
        now - prev.at >= 0 &&
        now - prev.at < CHUNK_RELOAD_COOLDOWN_MS
      ) {
        return false;
      }
    }
    storage.setItem(
      CHUNK_RELOAD_STORAGE_KEY,
      JSON.stringify({ path: pathname, at: now })
    );
    return true;
  } catch {
    return false;
  }
}

export function planNetworkErrorRecovery(
  error: unknown,
  options?: {
    pathname?: string;
    now?: number;
    online?: boolean;
    storage?: StorageLike | null;
  }
): NetworkRecoveryPlan {
  if (error && typeof error === "object") {
    const cached = plannedByError.get(error);
    if (cached) return cached;
  }

  const online =
    options?.online ??
    (typeof navigator !== "undefined" ? navigator.onLine : true);
  const pathname =
    options?.pathname ??
    (typeof window !== "undefined" ? window.location.pathname : "/");
  const now = options?.now ?? Date.now();
  const storage = resolveStorage(options?.storage);

  let plan: NetworkRecoveryPlan;
  if (!online) {
    plan = { action: "wait_online" };
  } else if (
    isChunkLoadError(error) &&
    canReloadForChunkError(pathname, now, storage)
  ) {
    plan = { action: "reload" };
  } else {
    plan = nextRetry(pathname, now, storage, retryDelaysFor(error));
  }

  if (error && typeof error === "object") {
    plannedByError.set(error, plan);
  }
  return plan;
}

function nextRetry(
  pathname: string,
  now: number,
  storage: StorageLike | null,
  delays: readonly number[]
): NetworkRecoveryPlan {
  const previousAttempts = readAttempt(pathname, now, storage);
  if (previousAttempts < delays.length) {
    const attempt = previousAttempts + 1;
    writeAttempt(pathname, attempt, now, storage);
    return {
      action: "retry",
      delayMs: delays[previousAttempts],
      attempt,
      maxAttempts: delays.length,
    };
  }
  return { action: "exhausted" };
}

export function advanceNetworkErrorRetry(options?: {
  pathname?: string;
  now?: number;
  online?: boolean;
  storage?: StorageLike | null;
  delays?: readonly number[];
}): NetworkRecoveryPlan {
  const online =
    options?.online ??
    (typeof navigator !== "undefined" ? navigator.onLine : true);
  if (!online) {
    return { action: "wait_online" };
  }

  const pathname =
    options?.pathname ??
    (typeof window !== "undefined" ? window.location.pathname : "/");
  const now = options?.now ?? Date.now();
  const storage = resolveStorage(options?.storage);
  return nextRetry(
    pathname,
    now,
    storage,
    options?.delays ?? NETWORK_RETRY_DELAYS_MS
  );
}

// Probes a lightweight same-origin endpoint before calling Next.js retry().
// Calling retry() while still offline triggers Next.js's hard MPA fallback,
// unloading this recovery screen before later retries or the online listener
// can run.
export async function probeNetworkConnectivity(options?: {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<boolean> {
  const fetchFn =
    options?.fetchImpl ?? (typeof fetch === "function" ? fetch : undefined);
  if (!fetchFn) return true;
  if (options?.signal?.aborted) return false;

  const controller = new AbortController();
  const timeoutMs = options?.timeoutMs ?? CONNECTIVITY_PROBE_TIMEOUT_MS;
  const onAbort = () => controller.abort();
  options?.signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetchFn("/api/version", {
      cache: "no-store",
      signal: controller.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    options?.signal?.removeEventListener("abort", onAbort);
  }
}

export function clearNetworkErrorRecoveryState(options?: {
  pathname?: string;
  storage?: StorageLike | null;
}) {
  const pathname =
    options?.pathname ??
    (typeof window !== "undefined" ? window.location.pathname : "/");
  memoryAttempts.delete(pathname);
  const storage = resolveStorage(options?.storage);
  if (storage) {
    try {
      storage.removeItem(RETRY_STORAGE_KEY);
    } catch {
      // Ignore storage errors.
    }
  }
}

export function resetNetworkRecoveryForTests() {
  memoryAttempts.clear();
}
