import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test, vi } from "vitest";

type Effect = () => void | (() => void);
const hookState = vi.hoisted(() => ({
  effects: [] as Effect[],
}));

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect: (effect: Effect) => {
    hookState.effects.push(effect);
  },
}));

import EventError from "../app/[slug]/error";
import AppError from "../app/error";
import {
  CONVEX_SERVER_ERROR_RETRY_DELAYS_MS,
  NETWORK_RETRY_DELAYS_MS,
  clearNetworkErrorRecoveryState,
  isChunkLoadError,
  isTransientConvexServerError,
  isTransientNetworkError,
  planNetworkErrorRecovery,
  resetNetworkRecoveryForTests,
} from "../lib/network-error-recovery";

function makeMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

function makeFakeWindow(options: {
  pathname: string;
  storage?: ReturnType<typeof makeMemoryStorage>;
  reload?: ReturnType<typeof vi.fn>;
}) {
  const listeners = new Map<string, Set<() => void>>();
  const timers: Array<{ id: number; delay: number; fn: () => void; cleared: boolean }> = [];
  let nextTimerId = 1;

  const win = {
    location: {
      href: `https://trydevin.ai${options.pathname}`,
      origin: "https://trydevin.ai",
      pathname: options.pathname,
      reload: options.reload ?? vi.fn(),
    },
    sessionStorage: options.storage ?? makeMemoryStorage(),
    addEventListener: (event: string, listener: () => void) => {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(listener);
    },
    removeEventListener: (event: string, listener: () => void) => {
      listeners.get(event)?.delete(listener);
    },
    setTimeout: (fn: () => void, delay: number) => {
      const id = nextTimerId++;
      timers.push({ id, delay, fn, cleared: false });
      return id;
    },
    clearTimeout: (id: number) => {
      const entry = timers.find((t) => t.id === id);
      if (entry) entry.cleared = true;
    },
    dispatchEvent: (event: string) => {
      for (const listener of listeners.get(event) ?? []) {
        listener();
      }
    },
    timers,
  };

  return win;
}

afterEach(() => {
  hookState.effects = [];
  resetNetworkRecoveryForTests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("transient network error classification", () => {
  test("recognizes browser network and chunk-load errors without false positives", () => {
    // Exact production Chromium ReadableStream error on /laravel-rust.
    expect(isTransientNetworkError(new TypeError("network error"))).toBe(true);
    expect(isTransientNetworkError(new TypeError("Failed to fetch"))).toBe(true);
    expect(isTransientNetworkError(new TypeError("Load failed"))).toBe(true);
    expect(
      isTransientNetworkError(
        new TypeError("NetworkError when attempting to fetch resource.")
      )
    ).toBe(true);
    expect(
      isTransientNetworkError(
        new Error("The Internet connection appears to be offline.")
      )
    ).toBe(true);
    expect(
      isTransientNetworkError(new Error("net::ERR_NETWORK_CHANGED"))
    ).toBe(true);
    // Truncated React Flight / RSC stream (prod #412 and dev "Connection closed.").
    expect(
      isTransientNetworkError(
        new Error(
          "Minified React error #412; visit https://react.dev/errors/412 for the full message."
        )
      )
    ).toBe(true);
    expect(isTransientNetworkError(new Error("Connection closed."))).toBe(true);

    // Wrapped cause.
    expect(
      isTransientNetworkError(
        new Error("Route fetch failed", { cause: new TypeError("network error") })
      )
    ).toBe(true);

    // Chunk load / stale deployment errors.
    const chunkErr = Object.assign(new Error("Loading chunk 412 failed."), {
      name: "ChunkLoadError",
    });
    expect(isChunkLoadError(chunkErr)).toBe(true);
    expect(isTransientNetworkError(chunkErr)).toBe(true);
    expect(
      isChunkLoadError(
        new Error("Failed to fetch dynamically imported module: /_next/static/chunks/app.js")
      )
    ).toBe(true);

    // Non-network errors must NOT be classified as transient network errors.
    expect(isTransientNetworkError(new Error("Boom"))).toBe(false);
    expect(isTransientNetworkError(new Error("Minified React error #301"))).toBe(
      false
    );
    expect(
      isTransientNetworkError(new Error("The object can not be found here."))
    ).toBe(false);
    expect(isTransientNetworkError(null)).toBe(false);

    // Server errors carry a digest and must never be masked as client network drops.
    const serverErr = Object.assign(new Error("network error"), {
      digest: "server-digest-123",
    });
    expect(isTransientNetworkError(serverErr)).toBe(false);
    expect(isChunkLoadError(serverErr)).toBe(false);
  });
});

describe("network error recovery planning", () => {
  test("schedules bounded backoff retries per path and is idempotent per error instance", () => {
    const storage = makeMemoryStorage();
    const firstErr = new TypeError("network error");

    const plan1 = planNetworkErrorRecovery(firstErr, {
      pathname: "/laravel-rust",
      now: 1_000,
      online: true,
      storage,
    });
    expect(plan1).toEqual({
      action: "retry",
      delayMs: NETWORK_RETRY_DELAYS_MS[0],
      attempt: 1,
      maxAttempts: NETWORK_RETRY_DELAYS_MS.length,
    });

    // Strict Mode double-effect with the same error instance does not burn an attempt.
    expect(
      planNetworkErrorRecovery(firstErr, {
        pathname: "/laravel-rust",
        now: 1_010,
        online: true,
        storage,
      })
    ).toEqual(plan1);

    // Second failure within window gets the next backoff delay.
    const secondErr = new TypeError("network error");
    expect(
      planNetworkErrorRecovery(secondErr, {
        pathname: "/laravel-rust",
        now: 2_000,
        online: true,
        storage,
      })
    ).toEqual({
      action: "retry",
      delayMs: NETWORK_RETRY_DELAYS_MS[1],
      attempt: 2,
      maxAttempts: NETWORK_RETRY_DELAYS_MS.length,
    });

    // Third failure within window stops auto-retrying.
    const thirdErr = new TypeError("network error");
    expect(
      planNetworkErrorRecovery(thirdErr, {
        pathname: "/laravel-rust",
        now: 4_500,
        online: true,
        storage,
      })
    ).toEqual({ action: "exhausted" });

    // Manual retry clears the budget so recovery can run fresh.
    clearNetworkErrorRecoveryState({ pathname: "/laravel-rust", storage });
    const afterManual = new TypeError("network error");
    expect(
      planNetworkErrorRecovery(afterManual, {
        pathname: "/laravel-rust",
        now: 5_000,
        online: true,
        storage,
      })
    ).toMatchObject({ action: "retry", attempt: 1 });
  });

  test("waits for online event when browser is offline and reloads once on ChunkLoadError", () => {
    const storage = makeMemoryStorage();
    expect(
      planNetworkErrorRecovery(new TypeError("network error"), {
        pathname: "/laravel-rust",
        now: 1_000,
        online: false,
        storage,
      })
    ).toEqual({ action: "wait_online" });

    const chunk1 = new Error("Loading chunk 99 failed");
    expect(
      planNetworkErrorRecovery(chunk1, {
        pathname: "/laravel-rust",
        now: 2_000,
        online: true,
        storage,
      })
    ).toEqual({ action: "reload" });

    // Second chunk error within cooldown does not reload-loop; falls back to retry.
    const chunk2 = new Error("Loading chunk 99 failed");
    expect(
      planNetworkErrorRecovery(chunk2, {
        pathname: "/laravel-rust",
        now: 5_000,
        online: true,
        storage,
      })
    ).toMatchObject({ action: "retry", attempt: 1 });
  });
});

const flushAsync = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("event page route boundary network recovery", () => {
  test("reproduces /laravel-rust network error: shows inline notice, auto-retries without crash alert, and reports only after retries exhaust", async () => {
    const storage = makeMemoryStorage();
    const reload = vi.fn();
    const win = makeFakeWindow({
      pathname: "/laravel-rust",
      storage,
      reload,
    });
    const sendBeacon = vi.fn().mockReturnValue(true);
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ version: "v1" }), { status: 200 }));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("window", win);
    vi.stubGlobal("navigator", { onLine: true, sendBeacon });
    vi.stubGlobal("fetch", fetchMock);

    // Attempt 1: transient "network error" on /laravel-rust.
    const err1 = new TypeError("network error");
    const retry1 = vi.fn();
    hookState.effects = [];
    const html = renderToStaticMarkup(<EventError error={err1} retry={retry1} />);

    // Renders a compact inline notice rather than the route crash screen.
    expect(html).toContain("Reconnecting…");
    expect(html).toContain("Try now");
    expect(html).not.toContain("Something went wrong");

    const cleanups1 = hookState.effects.map((fn) => fn());
    expect(sendBeacon).not.toHaveBeenCalled();
    expect(win.timers).toHaveLength(1);
    expect(win.timers[0].delay).toBe(NETWORK_RETRY_DELAYS_MS[0]);

    // Timer fires, probes /api/version, and calls Next.js retry() once reachable.
    win.timers[0].fn();
    await flushAsync();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/version",
      expect.objectContaining({ cache: "no-store" })
    );
    expect(retry1).toHaveBeenCalledTimes(1);
    cleanups1.forEach((c) => c?.());

    // Attempt 2: still failing -> schedules second retry, still no alert.
    const err2 = new TypeError("network error");
    const retry2 = vi.fn();
    hookState.effects = [];
    renderToStaticMarkup(<EventError error={err2} retry={retry2} />);
    const cleanups2 = hookState.effects.map((fn) => fn());
    expect(sendBeacon).not.toHaveBeenCalled();
    expect(win.timers).toHaveLength(2);
    expect(win.timers[1].delay).toBe(NETWORK_RETRY_DELAYS_MS[1]);
    win.timers[1].fn();
    await flushAsync();
    expect(retry2).toHaveBeenCalledTimes(1);
    cleanups2.forEach((c) => c?.());

    // Attempt 3: retries exhausted while online -> reports error once and still recovers on online event.
    const err3 = new TypeError("network error");
    const retry3 = vi.fn();
    hookState.effects = [];
    renderToStaticMarkup(<EventError error={err3} retry={retry3} />);
    hookState.effects.forEach((fn) => fn());
    expect(sendBeacon).toHaveBeenCalledTimes(1);
    expect(win.timers).toHaveLength(2); // No more automatic timers.

    // When connectivity returns, the online listener probes and triggers retry().
    win.dispatchEvent("online");
    await flushAsync();
    expect(retry3).toHaveBeenCalledTimes(1);
  });

  test("stays mounted across a failed first probe instead of calling retry() into a dead network", async () => {
    const storage = makeMemoryStorage();
    const win = makeFakeWindow({ pathname: "/laravel-rust", storage });
    const sendBeacon = vi.fn().mockReturnValue(true);
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ version: "v1" }), { status: 200 })
      );
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("window", win);
    vi.stubGlobal("navigator", { onLine: true, sendBeacon });
    vi.stubGlobal("fetch", fetchMock);

    const err = new TypeError("network error");
    const retry = vi.fn();
    hookState.effects = [];
    renderToStaticMarkup(<EventError error={err} retry={retry} />);
    const cleanups = hookState.effects.map((fn) => fn());

    // First timer fires while network is still down: probe rejects, so retry()
    // is NOT called (preventing Next.js MPA fallback) and second timer is scheduled.
    expect(win.timers).toHaveLength(1);
    expect(win.timers[0].delay).toBe(NETWORK_RETRY_DELAYS_MS[0]);
    win.timers[0].fn();
    await flushAsync();

    expect(retry).not.toHaveBeenCalled();
    expect(sendBeacon).not.toHaveBeenCalled();
    expect(win.timers).toHaveLength(2);
    expect(win.timers[1].delay).toBe(NETWORK_RETRY_DELAYS_MS[1]);

    // Second timer fires after connectivity returns: probe succeeds -> calls retry().
    win.timers[1].fn();
    await flushAsync();

    expect(retry).toHaveBeenCalledTimes(1);
    expect(sendBeacon).not.toHaveBeenCalled();
    cleanups.forEach((c) => c?.());
  });

  test("waits for reconnect without alerting when visitor is offline", async () => {
    const win = makeFakeWindow({ pathname: "/laravel-rust" });
    const sendBeacon = vi.fn().mockReturnValue(true);
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ version: "v1" }), { status: 200 }));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("window", win);
    vi.stubGlobal("navigator", { onLine: false, sendBeacon });
    vi.stubGlobal("fetch", fetchMock);

    const err = new TypeError("network error");
    const retry = vi.fn();
    hookState.effects = [];
    renderToStaticMarkup(<AppError error={err} retry={retry} />);
    hookState.effects.forEach((fn) => fn());

    expect(sendBeacon).not.toHaveBeenCalled();
    expect(win.timers).toHaveLength(0);

    win.dispatchEvent("online");
    await flushAsync();
    expect(retry).toHaveBeenCalledTimes(1);
  });

  test("early online event whose immediate probe fails still schedules backoff retries instead of exhausting", async () => {
    const storage = makeMemoryStorage();
    const win = makeFakeWindow({ pathname: "/laravel-rust", storage });
    const sendBeacon = vi.fn().mockReturnValue(true);
    const fetchMock = vi
      .fn()
      // Attempt 1 timer probe fails -> schedules attempt 2 (final timer).
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      // Early `online` event probe fails (e.g. Wi-Fi up before DNS).
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      // Backoff retry after `online` succeeds.
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ version: "v1" }), { status: 200 })
      );
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("window", win);
    vi.stubGlobal("navigator", { onLine: true, sendBeacon });
    vi.stubGlobal("fetch", fetchMock);

    const err = new TypeError("network error");
    const retry = vi.fn();
    hookState.effects = [];
    renderToStaticMarkup(<EventError error={err} retry={retry} />);
    const cleanups = hookState.effects.map((fn) => fn());

    // Attempt 1 fails -> attempt 2 timer is now scheduled.
    win.timers[0].fn();
    await flushAsync();
    expect(win.timers).toHaveLength(2);
    expect(retry).not.toHaveBeenCalled();

    // Browser fires `online` before attempt 2 runs, and the immediate probe fails.
    win.dispatchEvent("online");
    await flushAsync();
    expect(win.timers[1].cleared).toBe(true);
    expect(retry).not.toHaveBeenCalled();
    expect(sendBeacon).not.toHaveBeenCalled();
    // A fresh backoff retry is scheduled instead of giving up.
    expect(win.timers).toHaveLength(3);
    expect(win.timers[2].delay).toBe(NETWORK_RETRY_DELAYS_MS[0]);

    // Backoff retry probe succeeds -> recovers via retry().
    win.timers[2].fn();
    await flushAsync();
    expect(retry).toHaveBeenCalledTimes(1);
    expect(sendBeacon).not.toHaveBeenCalled();
    cleanups.forEach((c) => c?.());
  });

  test("reloads once on ChunkLoadError without firing a crash alert", () => {
    const reload = vi.fn();
    const win = makeFakeWindow({ pathname: "/laravel-rust", reload });
    const sendBeacon = vi.fn().mockReturnValue(true);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("window", win);
    vi.stubGlobal("navigator", { onLine: true, sendBeacon });

    const chunkErr = Object.assign(new Error("Loading chunk 77 failed"), {
      name: "ChunkLoadError",
    });
    hookState.effects = [];
    renderToStaticMarkup(<EventError error={chunkErr} retry={() => {}} />);
    hookState.effects.forEach((fn) => fn());

    expect(reload).toHaveBeenCalledTimes(1);
    expect(sendBeacon).not.toHaveBeenCalled();
  });
});

// Exact client-side message Convex React throws for a redacted prod failure.
function convexServerError(udfPath: string, requestId: string) {
  return new Error(
    `[CONVEX Q(${udfPath})] [Request ID: ${requestId}] Server Error\n  Called by client`
  );
}

describe("transient Convex server error recovery", () => {
  test("classifies redacted Convex query Server Errors but not app errors", () => {
    expect(
      isTransientConvexServerError(
        convexServerError("events:getBySlug", "ee622a9e7b279f9e")
      )
    ).toBe(true);
    expect(
      isTransientConvexServerError(
        convexServerError("codes:summary", "d92b5c519cd2bf74")
      )
    ).toBe(true);
    // Not classified as a browser network drop.
    expect(
      isTransientNetworkError(
        convexServerError("events:getBySlug", "ee622a9e7b279f9e")
      )
    ).toBe(false);

    // ConvexError (app-defined data) and unredacted messages stay crashes.
    const appErr = Object.assign(
      new Error(
        "[CONVEX Q(events:getBySlug)] [Request ID: abc123] Server Error\nUncaught ConvexError: Not found\n  Called by client"
      ),
      { data: "Not found" }
    );
    expect(isTransientConvexServerError(appErr)).toBe(false);
    expect(
      isTransientConvexServerError(
        Object.assign(convexServerError("events:getBySlug", "abc123"), {
          data: { code: "x" },
        })
      )
    ).toBe(false);
    expect(
      isTransientConvexServerError(
        new Error(
          "[CONVEX Q(events:getBySlug)] [Request ID: abc123] Server Error\nUncaught Error: boom"
        )
      )
    ).toBe(false);
    expect(
      isTransientConvexServerError(
        new Error("[CONVEX M(claims:claim)] [Request ID: abc123] Server Error")
      )
    ).toBe(false);
    expect(isTransientConvexServerError(new Error("Server Error"))).toBe(false);
    expect(
      isTransientConvexServerError(
        Object.assign(convexServerError("events:getBySlug", "abc123"), {
          digest: "server-digest",
        })
      )
    ).toBe(false);
  });

  test("plans the longer Convex backoff schedule", () => {
    const storage = makeMemoryStorage();
    const plans = CONVEX_SERVER_ERROR_RETRY_DELAYS_MS.map((_, i) =>
      planNetworkErrorRecovery(convexServerError("events:getBySlug", `a${i}`), {
        pathname: "/laravel-rust",
        now: 1_000 + i * 1_000,
        online: true,
        storage,
      })
    );
    expect(plans).toEqual(
      CONVEX_SERVER_ERROR_RETRY_DELAYS_MS.map((delayMs, i) => ({
        action: "retry",
        delayMs,
        attempt: i + 1,
        maxAttempts: CONVEX_SERVER_ERROR_RETRY_DELAYS_MS.length,
      }))
    );
    expect(
      planNetworkErrorRecovery(convexServerError("events:getBySlug", "last"), {
        pathname: "/laravel-rust",
        now: 9_000,
        online: true,
        storage,
      })
    ).toEqual({ action: "exhausted" });
  });

  test("reproduces /laravel-rust getBySlug Server Error: auto-retries instead of the crash screen and alerts only after retries exhaust", async () => {
    const storage = makeMemoryStorage();
    const win = makeFakeWindow({ pathname: "/laravel-rust", storage });
    const sendBeacon = vi.fn().mockReturnValue(true);
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ version: "v1" }), { status: 200 }));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("window", win);
    vi.stubGlobal("navigator", { onLine: true, sendBeacon });
    vi.stubGlobal("fetch", fetchMock);

    const err1 = convexServerError("events:getBySlug", "ee622a9e7b279f9e");
    const retry1 = vi.fn();
    hookState.effects = [];
    const html = renderToStaticMarkup(<EventError error={err1} retry={retry1} />);
    expect(html).toContain("Reconnecting…");
    expect(html).toContain("temporary problem");
    expect(html).not.toContain("Something went wrong");

    const cleanups1 = hookState.effects.map((fn) => fn());
    expect(sendBeacon).not.toHaveBeenCalled();
    expect(win.timers[0].delay).toBe(CONVEX_SERVER_ERROR_RETRY_DELAYS_MS[0]);
    win.timers[0].fn();
    await flushAsync();
    expect(retry1).toHaveBeenCalledTimes(1);
    cleanups1.forEach((c) => c?.());

    // Each further failure within the window uses the next delay, still silent.
    for (let i = 1; i < CONVEX_SERVER_ERROR_RETRY_DELAYS_MS.length; i++) {
      const retry = vi.fn();
      hookState.effects = [];
      renderToStaticMarkup(
        <EventError
          error={convexServerError("events:getBySlug", `fa15a2616${i}`)}
          retry={retry}
        />
      );
      const cleanups = hookState.effects.map((fn) => fn());
      expect(win.timers[i].delay).toBe(CONVEX_SERVER_ERROR_RETRY_DELAYS_MS[i]);
      win.timers[i].fn();
      await flushAsync();
      expect(retry).toHaveBeenCalledTimes(1);
      expect(sendBeacon).not.toHaveBeenCalled();
      cleanups.forEach((c) => c?.());
    }

    // Persistent failure: reports once.
    hookState.effects = [];
    renderToStaticMarkup(
      <EventError
        error={convexServerError("events:getBySlug", "final")}
        retry={vi.fn()}
      />
    );
    hookState.effects.forEach((fn) => fn());
    expect(sendBeacon).toHaveBeenCalledTimes(1);
    expect(win.timers).toHaveLength(CONVEX_SERVER_ERROR_RETRY_DELAYS_MS.length);
  });

  test("admin codes:summary Server Error recovers through the app route boundary", async () => {
    const win = makeFakeWindow({
      pathname: "/admin/events/jd7azcpy2809dst104w64cszh98kc3qy",
    });
    const sendBeacon = vi.fn().mockReturnValue(true);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("window", win);
    vi.stubGlobal("navigator", { onLine: true, sendBeacon });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("{}", { status: 200 }))
    );

    const retry = vi.fn();
    hookState.effects = [];
    const html = renderToStaticMarkup(
      <AppError
        error={convexServerError("codes:summary", "d92b5c519cd2bf74")}
        retry={retry}
      />
    );
    expect(html).not.toContain("Something went wrong");
    hookState.effects.forEach((fn) => fn());
    win.timers[0].fn();
    await flushAsync();
    expect(retry).toHaveBeenCalledTimes(1);
    expect(sendBeacon).not.toHaveBeenCalled();
  });

  test("uncaught non-Convex errors still show the crash screen and alert immediately", () => {
    const win = makeFakeWindow({ pathname: "/laravel-rust" });
    const sendBeacon = vi.fn().mockReturnValue(true);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("window", win);
    vi.stubGlobal("navigator", { onLine: true, sendBeacon });

    hookState.effects = [];
    const html = renderToStaticMarkup(
      <EventError error={new Error("Boom")} retry={vi.fn()} />
    );
    expect(html).toContain("Something went wrong");
    hookState.effects.forEach((fn) => fn());
    expect(sendBeacon).toHaveBeenCalledTimes(1);
    expect(win.timers).toHaveLength(0);
  });
});
