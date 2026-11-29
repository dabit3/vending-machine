import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test, vi } from "vitest";

const { mockAuth } = vi.hoisted(() => ({
  mockAuth: vi
    .fn<() => Promise<{ userId: string | null }>>()
    .mockResolvedValue({ userId: null }),
}));

vi.mock("@clerk/nextjs/server", () => ({
  auth: mockAuth,
}));

import AppError from "../app/error";
import GlobalError from "../app/global-error";
import { POST as reportErrorPost } from "../app/api/error-report/route";
import { onRequestError } from "../instrumentation";
import {
  resetErrorAlertDedupeForTests,
  sendErrorAlert,
} from "../lib/error-alerts";

afterEach(() => {
  resetErrorAlertDedupeForTests();
  mockAuth.mockReset();
  mockAuth.mockResolvedValue({ userId: null });
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("error boundaries", () => {
  test("app/error.tsx renders recovery UI and optional digest", () => {
    const err = Object.assign(new Error("Boom"), { digest: "digest-123" });
    const html = renderToStaticMarkup(<AppError error={err} retry={() => {}} />);
    expect(html).toContain("Something went wrong");
    expect(html).toContain("Try again");
    expect(html).toContain("Go home");
    expect(html).toContain("Reference: digest-123");
    expect(html).not.toContain("Boom");
  });

  test("app/global-error.tsx renders a self-contained HTML document with recovery actions", () => {
    const err = Object.assign(new Error("Root crash"), { digest: "root-456" });
    const html = renderToStaticMarkup(
      <GlobalError error={err} retry={() => {}} />
    );
    expect(html).toContain("<html");
    expect(html).toContain("<body");
    expect(html).toContain("Something went wrong · Try Devin");
    expect(html).toContain("Try again");
    expect(html).toContain("Go home");
    expect(html).toContain("Reference: root-456");
    expect(html).not.toContain("Root crash");
  });
});

describe("runtime error alerts", () => {
  test("sendErrorAlert logs structured JSON and skips webhook when unconfigured", async () => {
    vi.stubEnv("ERROR_ALERT_WEBHOOK_URL", "");
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const res = await sendErrorAlert({
      source: "server",
      message: "Database timeout",
      digest: "abc",
      path: "/conference",
      routeType: "render",
    });

    expect(res).toEqual({ alerted: false });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledOnce();
    const logged = JSON.parse(String(errorSpy.mock.calls[0][0]));
    expect(logged).toMatchObject({
      event: "runtime_error",
      source: "server",
      message: "Database timeout",
      digest: "abc",
      path: "/conference",
      routeType: "render",
    });
  });

  test("sendErrorAlert posts to webhook and deduplicates repeated errors within 60s", async () => {
    vi.stubEnv("ERROR_ALERT_WEBHOOK_URL", "https://hooks.example.com/alert");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchMock = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const first = await sendErrorAlert(
      { source: "server", message: "Boom", digest: "d1", path: "/admin" },
      { now: 1_000 }
    );
    const duplicate = await sendErrorAlert(
      { source: "server", message: "Boom", digest: "d1", path: "/admin" },
      { now: 10_000 }
    );
    const afterWindow = await sendErrorAlert(
      { source: "server", message: "Boom", digest: "d1", path: "/admin" },
      { now: 70_000 }
    );

    expect(first).toEqual({ alerted: true });
    expect(duplicate).toEqual({ alerted: false });
    expect(afterWindow).toEqual({ alerted: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const body = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(body.text).toContain("[Try Devin] Runtime error");
    expect(body.text).toContain("/admin");
    expect(body.text).toContain("digest=d1");
  });

  test("instrumentation onRequestError forwards server errors to sendErrorAlert", async () => {
    vi.stubEnv("ERROR_ALERT_WEBHOOK_URL", "https://hooks.example.com/alert");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchMock = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const err = Object.assign(new Error("RSC failed"), { digest: "rsc-99" });
    await onRequestError(
      err,
      { path: "/sign-in?__clerk_ticket=secret_token_123#frag", method: "GET", headers: {} },
      {
        routerKind: "App Router",
        routePath: "/sign-in/[[...sign-in]]",
        routeType: "render",
        renderSource: "react-server-components",
        revalidateReason: undefined,
      }
    );

    expect(fetchMock).toHaveBeenCalledOnce();
    const body = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(body).toMatchObject({
      source: "server",
      message: "RSC failed",
      digest: "rsc-99",
      path: "/sign-in",
      method: "GET",
      routePath: "/sign-in/[[...sign-in]]",
      routeType: "render",
    });
    expect(JSON.stringify(body)).not.toContain("secret_token_123");
  });

  test("/api/error-report rejects cross-origin, missing-origin, and invalid payloads, and logs valid reports without forwarding to webhook", async () => {
    vi.stubEnv("ERROR_ALERT_WEBHOOK_URL", "https://hooks.example.com/alert");
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchMock = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const missingOrigin = await reportErrorPost(
      new Request("https://trydevin.ai/api/error-report", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ message: "no origin" }),
      })
    );
    expect(missingOrigin.status).toBe(403);

    const crossOrigin = await reportErrorPost(
      new Request("https://trydevin.ai/api/error-report", {
        method: "POST",
        headers: {
          Origin: "https://evil.example",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ message: "spoofed" }),
      })
    );
    expect(crossOrigin.status).toBe(403);

    const badJson = await reportErrorPost(
      new Request("https://trydevin.ai/api/error-report", {
        method: "POST",
        headers: {
          Origin: "https://trydevin.ai",
          "Content-Type": "application/json",
        },
        body: "not-json",
      })
    );
    expect(badJson.status).toBe(400);

    // 2,000 3-byte UTF-8 characters = 2,000 UTF-16 code units, but 6,000 bytes (> 4,096).
    const multibyteOversized = await reportErrorPost(
      new Request("https://trydevin.ai/api/error-report", {
        method: "POST",
        headers: {
          Origin: "https://trydevin.ai",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ message: "€".repeat(2000) }),
      })
    );
    expect(multibyteOversized.status).toBe(413);

    const ok = await reportErrorPost(
      new Request("https://trydevin.ai/api/error-report", {
        method: "POST",
        headers: {
          Origin: "https://trydevin.ai",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          message: "ChunkLoadError",
          digest: "cli-1",
          pathname: "/my-codes",
          boundary: "route",
        }),
      })
    );
    expect(ok.status).toBe(204);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledOnce();
    const logged = JSON.parse(String(errorSpy.mock.calls[0][0]));
    expect(logged).toMatchObject({
      event: "client_error_report",
      source: "client",
      message: "ChunkLoadError",
      digest: "cli-1",
      path: "/my-codes",
      boundary: "route",
    });

    const networkHost = await reportErrorPost(
      new Request("http://localhost:3000/api/error-report", {
        method: "POST",
        headers: {
          Host: "192.168.1.25:3000",
          Origin: "http://192.168.1.25:3000",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          message: "LAN host crash",
          pathname: "/conference",
          boundary: "route",
        }),
      })
    );
    expect(networkHost.status).toBe(204);
  });

  test("sendErrorAlert includes X-Webhook-Secret only when configured", async () => {
    vi.stubEnv("ERROR_ALERT_WEBHOOK_URL", "https://hooks.example.com/alert");
    vi.stubEnv("ERROR_ALERT_WEBHOOK_SECRET", "top-secret-token");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchMock = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await sendErrorAlert(
      { source: "server", message: "With secret", path: "/admin" },
      { now: 1_000 }
    );
    expect(fetchMock.mock.calls[0][1].headers).toEqual({
      "Content-Type": "application/json",
      "X-Webhook-Secret": "top-secret-token",
    });
    expect(fetchMock.mock.calls[0][1].redirect).toBe("manual");

    vi.stubEnv("ERROR_ALERT_WEBHOOK_SECRET", "");
    await sendErrorAlert(
      { source: "server", message: "Without secret", path: "/admin" },
      { now: 2_000 }
    );
    expect(fetchMock.mock.calls[1][1].headers).toEqual({
      "Content-Type": "application/json",
    });
    expect(fetchMock.mock.calls[1][1].redirect).toBe("follow");

    vi.stubEnv("ERROR_ALERT_WEBHOOK_URL", "http://hooks.example.com/alert");
    vi.stubEnv("ERROR_ALERT_WEBHOOK_SECRET", "top-secret-token");
    const insecureResult = await sendErrorAlert(
      { source: "server", message: "Plaintext HTTP secret", path: "/admin" },
      { now: 3_000 }
    );
    expect(insecureResult).toEqual({ alerted: false });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test("/api/error-report forwards authenticated crashes with X-Webhook-Secret and enforces dedupe + per-user and global rate limits", async () => {
    vi.stubEnv("ERROR_ALERT_WEBHOOK_URL", "https://hooks.example.com/alert");
    vi.stubEnv("ERROR_ALERT_WEBHOOK_SECRET", "webhook-secret-123");
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchMock = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const makeReq = (message: string, pathname = "/admin") =>
      new Request("https://trydevin.ai/api/error-report", {
        method: "POST",
        headers: {
          Origin: "https://trydevin.ai",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          message,
          pathname,
          boundary: "route",
        }),
      });

    // Authenticated user crash reaches the webhook with X-Webhook-Secret.
    mockAuth.mockResolvedValue({ userId: "user_admin_1" });
    const first = await reportErrorPost(makeReq("Minified React error #301"));
    expect(first.status).toBe(204);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].headers).toEqual({
      "Content-Type": "application/json",
      "X-Webhook-Secret": "webhook-secret-123",
    });
    const firstBody = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(firstBody).toMatchObject({
      source: "client",
      message: "Minified React error #301",
      path: "/admin",
      boundary: "route",
    });

    // Identical repeat is deduplicated without consuming per-user budget.
    const repeat = await reportErrorPost(makeReq("Minified React error #301"));
    expect(repeat.status).toBe(204);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 2nd and 3rd distinct crashes for the same user go through; 4th is rate-limited.
    await reportErrorPost(makeReq("Crash 2"));
    await reportErrorPost(makeReq("Crash 3"));
    await reportErrorPost(makeReq("Crash 4"));
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // Other authenticated users can still alert up to the global cap (10 total).
    for (let u = 2; u <= 5; u++) {
      mockAuth.mockResolvedValue({ userId: `user_${u}` });
      await reportErrorPost(makeReq(`User ${u} crash A`));
      await reportErrorPost(makeReq(`User ${u} crash B`));
      await reportErrorPost(makeReq(`User ${u} crash C`));
    }
    expect(fetchMock).toHaveBeenCalledTimes(10);
    // Every valid report was still logged structurally.
    expect(errorSpy).toHaveBeenCalledTimes(17);

    // Auth lookup failure degrades safely to unauthenticated (log-only, no webhook).
    resetErrorAlertDedupeForTests();
    mockAuth.mockRejectedValue(new Error("Clerk middleware unavailable"));
    const authErrRes = await reportErrorPost(makeReq("After auth error"));
    expect(authErrRes.status).toBe(204);
    expect(fetchMock).toHaveBeenCalledTimes(10);
  });
});
