import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { formatClaimEmail } from "../convex/notifications";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts");
const adminIdentity = {
  subject: "admin",
  email: "admin@example.com",
  emailVerified: true,
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function setupWithRequest() {
  const t = convexTest(schema, modules);
  await t.run((ctx) => ctx.db.insert("admins", { email: adminIdentity.email }));
  const admin = t.withIdentity(adminIdentity);
  const event = await admin.mutation(api.events.create, { name: "Summit" });
  const requestId = await t.run((ctx) =>
    ctx.db.insert("accessRequests", {
      eventId: event.id,
      email: "attendee@example.com",
      status: "approved",
    })
  );
  return { t, admin, event, requestId };
}

describe("sendApprovalEmail", () => {
  test("skips cleanly without alerting when RESEND_API_KEY is unset", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    vi.stubEnv("ERROR_ALERT_WEBHOOK_URL", "https://hooks.example.com/alert");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const { t, event, requestId } = await setupWithRequest();
    const result = await t.action(internal.notifications.sendApprovalEmail, {
      eventId: event.id,
      requestId,
      email: "attendee@example.com",
      eventName: "Summit",
      eventSlug: event.slug,
      reserved: true,
      alreadyClaimed: false,
    });

    expect(result).toEqual({ sent: false, skipped: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("marks access request as sent when Resend succeeds", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test_123");
    vi.stubEnv("SITE_URL", "https://trydevin.ai");
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ id: "em_1" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const { t, admin, event, requestId } = await setupWithRequest();
    const result = await t.action(internal.notifications.sendApprovalEmail, {
      eventId: event.id,
      requestId,
      email: "attendee@example.com",
      eventName: "Summit",
      eventSlug: event.slug,
      reserved: true,
      alreadyClaimed: false,
    });

    expect(result).toEqual({ sent: true });
    const body = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(body.text).toContain("https://trydevin.ai/get-started");
    const req = await t.run((ctx) => ctx.db.get(requestId));
    expect(req?.emailStatus).toBe("sent");
    expect(req?.emailError).toBeUndefined();
    const audit = await admin.query(api.auditLog.list, { eventId: event.id });
    expect(audit).toEqual([]);
  });

  test("records audit log, patches access request, and fires webhook on Resend HTTP error", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test_123");
    vi.stubEnv("ERROR_ALERT_WEBHOOK_URL", "https://hooks.example.com/alert");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("rate limited", { status: 429 }))
      .mockResolvedValueOnce(new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const { t, admin, event, requestId } = await setupWithRequest();
    const result = await t.action(internal.notifications.sendApprovalEmail, {
      eventId: event.id,
      requestId,
      email: "attendee@example.com",
      eventName: "Summit",
      eventSlug: event.slug,
      reserved: true,
      alreadyClaimed: false,
    });

    expect(result).toEqual({ sent: false, error: "HTTP 429: rate limited" });
    const req = await t.run((ctx) => ctx.db.get(requestId));
    expect(req?.emailStatus).toBe("failed");
    expect(req?.emailError).toBe("HTTP 429: rate limited");

    const audit = await admin.query(api.auditLog.list, { eventId: event.id });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      action: "approval_email_failed",
      subjectEmail: "attendee@example.com",
      details: "HTTP 429: rate limited",
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe("https://hooks.example.com/alert");
    const webhookBody = JSON.parse(String(fetchMock.mock.calls[1][1].body));
    expect(webhookBody.text).toContain("attendee@example.com");
    expect(webhookBody.text).toContain("HTTP 429: rate limited");
  });

  test("catches network errors from Resend and persists failure", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test_123");
    vi.stubEnv("ERROR_ALERT_WEBHOOK_URL", "");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchMock = vi.fn().mockRejectedValue(new Error("socket hang up"));
    vi.stubGlobal("fetch", fetchMock);

    const { t, admin, event, requestId } = await setupWithRequest();
    const result = await t.action(internal.notifications.sendApprovalEmail, {
      eventId: event.id,
      requestId,
      email: "attendee@example.com",
      eventName: "Summit",
      eventSlug: event.slug,
      reserved: false,
      alreadyClaimed: false,
    });

    expect(result).toEqual({ sent: false, error: "socket hang up" });
    const req = await t.run((ctx) => ctx.db.get(requestId));
    expect(req?.emailStatus).toBe("failed");
    expect(req?.emailError).toBe("socket hang up");

    const audit = await admin.query(api.auditLog.list, { eventId: event.id });
    expect(audit[0]).toMatchObject({
      action: "approval_email_failed",
      subjectEmail: "attendee@example.com",
      details: "socket hang up",
    });
  });
});

describe("sendClaimEmail", () => {
  test("skips cleanly when RESEND_API_KEY is unset", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const { t, event } = await setupWithRequest();
    const result = await t.action(internal.notifications.sendClaimEmail, {
      eventId: event.id,
      email: "attendee@example.com",
      eventName: "Summit",
      eventSlug: event.slug,
      codes: [{ code: "DEVIN-1234", creditAmount: "200" }],
    });

    expect(result).toEqual({ sent: false, skipped: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("sends text and escaped HTML email via Resend with code, value, expiry, and instructions", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test_123");
    vi.stubEnv("RESEND_FROM_EMAIL", "Try Devin <codes@trydevin.ai>");
    vi.stubEnv("SITE_URL", "https://trydevin.ai/");
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ id: "em_claim_1" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const { t, event } = await setupWithRequest();
    const expiresAt = Date.UTC(2030, 5, 15, 12, 0, 0);
    const result = await t.action(internal.notifications.sendClaimEmail, {
      eventId: event.id,
      email: "attendee@example.com",
      eventName: "Summit <2030>",
      eventSlug: event.slug,
      instructions: "Visit [Devin](https://app.devin.ai/) and paste your code.",
      contactEmail: "support@cognition.ai",
      codes: [
        {
          code: "DEVIN-9999",
          codeType: "Pro",
          creditAmount: "20",
          expiresAt,
        },
      ],
    });

    expect(result).toEqual({ sent: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(body.from).toBe("Try Devin <codes@trydevin.ai>");
    expect(body.to).toEqual(["attendee@example.com"]);
    expect(body.subject).toBe("Your Summit <2030> credit code");
    expect(body.text).toContain("DEVIN-9999");
    expect(body.text).toContain("$20 in credits");
    expect(body.text).toContain("UTC");
    expect(body.text).toContain("Devin (https://app.devin.ai/)");
    expect(body.text).toContain("https://trydevin.ai/get-started");
    expect(body.text).toContain("https://trydevin.ai/my-codes");
    expect(body.text).toContain(`https://trydevin.ai/${event.slug}`);
    expect(body.text).toContain("support@cognition.ai");
    expect(body.text.indexOf("DEVIN-9999")).toBeLessThan(
      body.text.indexOf("https://trydevin.ai/get-started")
    );
    expect(body.text.indexOf("https://trydevin.ai/get-started")).toBeLessThan(
      body.text.indexOf("How to redeem:")
    );
    expect(body.html).toContain("Summit &lt;2030&gt;");
    expect(body.html).toContain('href="https://trydevin.ai/get-started"');
    expect(body.html).toContain("DEVIN-9999");
    expect(body.html.indexOf("DEVIN-9999")).toBeLessThan(
      body.html.indexOf('href="https://trydevin.ai/get-started"')
    );
    expect(
      body.html.indexOf('href="https://trydevin.ai/get-started"')
    ).toBeLessThan(body.html.indexOf("How to redeem"));
    expect(body.html).not.toContain("<2030>");
  });

  test("formats multiple codes cleanly", () => {
    const formatted = formatClaimEmail({
      eventName: "Hackathon",
      eventSlug: "hackathon",
      siteUrl: "https://trydevin.ai",
      codes: [
        { code: "PRO-1", codeType: "Pro", creditAmount: "20" },
        { code: "MAX-2", codeType: "Max", creditAmount: "200" },
      ],
    });
    expect(formatted.subject).toBe("Your Hackathon credit codes");
    expect(formatted.text).toContain("PRO-1");
    expect(formatted.text).toContain("MAX-2");
    expect(formatted.html).toContain("PRO-1");
    expect(formatted.html).toContain("MAX-2");
  });

  test("retries on Resend 429 rate limit and succeeds on retry", async () => {
    vi.useFakeTimers();
    vi.stubEnv("RESEND_API_KEY", "re_test_123");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("rate limited", {
          status: 429,
          headers: { "retry-after": "2" },
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "em_retry_ok" }), { status: 200 })
      );
    vi.stubGlobal("fetch", fetchMock);

    const { t, admin, event } = await setupWithRequest();
    const first = await t.action(internal.notifications.sendClaimEmail, {
      eventId: event.id,
      email: "attendee@example.com",
      eventName: "Summit",
      eventSlug: event.slug,
      codes: [{ code: "RETRY-OK" }],
    });

    expect(first).toEqual({
      sent: false,
      retrying: true,
      attempt: 1,
      error: "HTTP 429: rate limited",
    });

    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // Both attempts send the same Idempotency-Key header.
    expect(fetchMock.mock.calls[0][1].headers["Idempotency-Key"]).toBe(
      fetchMock.mock.calls[1][1].headers["Idempotency-Key"]
    );
    const audit = await admin.query(api.auditLog.list, { eventId: event.id });
    expect(audit).toEqual([]);
    vi.useRealTimers();
  });

  test("records audit log and fires webhook on final Resend error without leaking the code", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test_123");
    vi.stubEnv("ERROR_ALERT_WEBHOOK_URL", "https://hooks.example.com/alert");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("rate limited", { status: 429 }))
      .mockResolvedValueOnce(new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const { t, admin, event } = await setupWithRequest();
    const result = await t.action(internal.notifications.sendClaimEmail, {
      eventId: event.id,
      email: "attendee@example.com",
      eventName: "Summit",
      eventSlug: event.slug,
      attempt: 4,
      codes: [{ code: "SECRET-DO-NOT-LEAK" }],
    });

    expect(result).toEqual({ sent: false, error: "HTTP 429: rate limited" });
    const audit = await admin.query(api.auditLog.list, { eventId: event.id });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      action: "claim_email_failed",
      subjectEmail: "attendee@example.com",
      details: "HTTP 429: rate limited",
    });
    expect(JSON.stringify(audit)).not.toContain("SECRET-DO-NOT-LEAK");

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const webhookBody = String(fetchMock.mock.calls[1][1].body);
    expect(webhookBody).toContain("Claim email failed");
    expect(webhookBody).not.toContain("SECRET-DO-NOT-LEAK");
  });

  test("uses distinct Idempotency-Key values across separate claims of the same code", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test_123");
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ id: "em_1" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const { t, event } = await setupWithRequest();
    const payload = {
      eventId: event.id,
      email: "attendee@example.com",
      eventName: "Summit",
      eventSlug: event.slug,
      codes: [{ code: "RECLAIM-1" }],
    };

    await t.action(internal.notifications.sendClaimEmail, payload);
    await t.action(internal.notifications.sendClaimEmail, payload);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const key1 = fetchMock.mock.calls[0][1].headers["Idempotency-Key"];
    const key2 = fetchMock.mock.calls[1][1].headers["Idempotency-Key"];
    expect(key1).toBeTruthy();
    expect(key2).toBeTruthy();
    expect(key1).not.toBe(key2);
    expect(key1).not.toContain("RECLAIM-1");
  });
});

describe("claim email scheduling", () => {
  test("claims.claim emails freshly dispensed codes and skips repeat claims", async () => {
    vi.useFakeTimers();
    vi.stubEnv("RESEND_API_KEY", "re_test_123");
    vi.stubEnv("SITE_URL", "https://trydevin.ai");
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ id: "em_1" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const t = convexTest(schema, modules);
    await t.run((ctx) => ctx.db.insert("admins", { email: adminIdentity.email }));
    const admin = t.withIdentity(adminIdentity);
    const event = await admin.mutation(api.events.create, {
      name: "Launch Night",
    });
    await admin.mutation(api.emails.add, {
      eventId: event.id,
      emails: ["ada@example.com"],
    });
    await admin.mutation(api.codes.add, {
      eventId: event.id,
      value: "100",
      codes: ["LAUNCH-100"],
    });

    const attendee = t.withIdentity({
      subject: "user_ada",
      email: "ada@example.com",
      emailVerified: true,
    });
    const first = await attendee.mutation(api.claims.claim, { slug: event.slug });
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.alreadyClaimed).toBe(false);
      expect(first.emailedTo).toBe("ada@example.com");
    }

    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(payload.to).toEqual(["ada@example.com"]);
    expect(payload.text).toContain("LAUNCH-100");
    expect(payload.text).toContain("$100 in credits");

    // Repeat claim returns alreadyClaimed without sending a second email.
    const repeat = await attendee.mutation(api.claims.claim, { slug: event.slug });
    expect(repeat.ok).toBe(true);
    if (repeat.ok) {
      expect(repeat.alreadyClaimed).toBe(true);
      expect("emailedTo" in repeat ? repeat.emailedTo : undefined).toBeUndefined();
    }
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  test("claims.claim in all-mode emails every newly dispensed code", async () => {
    vi.useFakeTimers();
    vi.stubEnv("RESEND_API_KEY", "re_test_123");
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ id: "em_all" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const t = convexTest(schema, modules);
    await t.run((ctx) => ctx.db.insert("admins", { email: adminIdentity.email }));
    const admin = t.withIdentity(adminIdentity);
    const event = await admin.mutation(api.events.create, {
      name: "Bundle Event",
      claimMode: "all",
    });
    await admin.mutation(api.emails.add, {
      eventId: event.id,
      emails: ["ada@example.com"],
    });
    await admin.mutation(api.codes.add, {
      eventId: event.id,
      codeType: "Pro",
      codes: ["PRO-111"],
    });
    await admin.mutation(api.codes.add, {
      eventId: event.id,
      codeType: "Max",
      codes: ["MAX-222"],
    });

    const attendee = t.withIdentity({
      subject: "user_ada",
      email: "ada@example.com",
      emailVerified: true,
    });
    const res = await attendee.mutation(api.claims.claim, { slug: event.slug });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.emailedTo).toBe("ada@example.com");
    }

    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(payload.subject).toBe("Your Bundle Event credit codes");
    expect(payload.text).toContain("PRO-111");
    expect(payload.text).toContain("MAX-222");
    vi.useRealTimers();
  });
});
