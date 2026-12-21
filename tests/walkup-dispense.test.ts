import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { PICKUP_TOKEN_TTL_MS } from "../convex/claims";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts");
const sysAdmin = {
  subject: "admin",
  email: "admin@example.com",
  emailVerified: true,
};
const organizer = {
  subject: "org",
  email: "org@example.com",
  emailVerified: true,
};
const stranger = {
  subject: "stranger",
  email: "stranger@example.com",
  emailVerified: true,
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function setupEvent(opts?: {
  identity?: "email" | "x";
  claimMode?: "all";
  claimInstructions?: string;
  contactEmail?: string;
  codes?: string[];
  codeBlocks?: { codeType: string; value?: string; codes: string[] }[];
}) {
  const t = convexTest(schema, modules);
  await t.run((ctx) => ctx.db.insert("admins", { email: sysAdmin.email }));
  const admin = t.withIdentity(sysAdmin);
  const { id: eventId, slug } = await admin.mutation(api.events.create, {
    name: "SF Hackathon",
    slug: "sf-hackathon",
    identity: opts?.identity,
    claimMode: opts?.claimMode,
    claimInstructions: opts?.claimInstructions,
    contactEmail: opts?.contactEmail,
  });
  if (opts?.codes) {
    await admin.mutation(api.codes.add, { eventId, codes: opts.codes });
  }
  if (opts?.codeBlocks) {
    for (const block of opts.codeBlocks) {
      await admin.mutation(api.codes.add, {
        eventId,
        codes: block.codes,
        codeType: block.codeType,
        value: block.value,
      });
    }
  }
  await t.run((ctx) =>
    ctx.db.insert("eventAdmins", { eventId, email: organizer.email }),
  );
  return { t, admin, eventId, slug };
}

describe("walkUpDispense & redeemPickup", () => {
  test("enforces event-admin authorization", async () => {
    const { t, eventId } = await setupEvent({ codes: ["CODE-1"] });

    await expect(
      t.mutation(api.claims.walkUpDispense, {
        eventId,
        email: "alice@example.com",
      }),
    ).rejects.toThrow("Not authenticated");

    await expect(
      t.withIdentity(stranger).mutation(api.claims.walkUpDispense, {
        eventId,
        email: "alice@example.com",
      }),
    ).rejects.toThrow("Not an admin for this event");
  });

  test("enrolls attendee, dispenses code, emails via Resend, and issues a one-time no-sign-in pickup token", async () => {
    vi.useFakeTimers();
    vi.stubEnv("RESEND_API_KEY", "re_test_key");
    vi.stubEnv("SITE_URL", "https://trydevin.ai");
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ id: "em_walkup" }), { status: 200 }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const { t, eventId } = await setupEvent({
      codes: ["WALK-100"],
      claimInstructions: "Apply at app.devin.ai/settings/plans",
      contactEmail: "help@trydevin.ai",
    });

    const dispensed = await t
      .withIdentity(organizer)
      .mutation(api.claims.walkUpDispense, {
        eventId,
        email: "  Alice@Example.com ",
      });

    expect(dispensed.ok).toBe(true);
    if (!dispensed.ok) throw new Error("expected ok");
    expect(dispensed.email).toBe("alice@example.com");
    expect(dispensed.alreadyClaimed).toBe(false);
    expect(dispensed.emailedTo).toBe("alice@example.com");
    expect(dispensed.codes.map((c) => c.code)).toEqual(["WALK-100"]);
    expect(dispensed.pickupToken).toBeTruthy();

    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(init.body as string);
    expect(body.to).toEqual(["alice@example.com"]);
    expect(body.text).toContain("WALK-100");
    expect(body.html).toContain("WALK-100");

    // Unauthenticated phone scan redeems the one-time token and sees the same code.
    const pickup = await t.mutation(api.claims.redeemPickup, {
      token: dispensed.pickupToken,
    });
    expect(pickup).toEqual({
      ok: true,
      eventName: "SF Hackathon",
      eventSlug: "sf-hackathon",
      instructions: "Apply at app.devin.ai/settings/plans",
      contactEmail: "help@trydevin.ai",
      email: "alice@example.com",
      identity: "email",
      codes: dispensed.codes,
    });

    // Second open of the same token is rejected as already used.
    const secondPickup = await t.mutation(api.claims.redeemPickup, {
      token: dispensed.pickupToken,
    });
    expect(secondPickup).toEqual({
      ok: false,
      reason: "used",
      eventName: "SF Hackathon",
      eventSlug: "sf-hackathon",
      identity: "email",
    });
  });

  test("repeat walk-up for an already-claimed attendee does not burn a second code or re-email", async () => {
    vi.useFakeTimers();
    vi.stubEnv("RESEND_API_KEY", "re_test_key");
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ id: "em_1" }), { status: 200 }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const { t, admin, eventId } = await setupEvent({
      codes: ["CODE-1", "CODE-2"],
    });

    const first = await admin.mutation(api.claims.walkUpDispense, {
      eventId,
      email: "bob@example.com",
    });
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error("expected ok");
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const second = await admin.mutation(api.claims.walkUpDispense, {
      eventId,
      email: "bob@example.com",
    });
    expect(second.ok).toBe(true);
    if (!second.ok) throw new Error("expected ok");
    expect(second.alreadyClaimed).toBe(true);
    expect(second.emailedTo).toBeUndefined();
    expect(second.codes).toEqual(first.codes);
    expect(second.pickupToken).not.toBe(first.pickupToken);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Fresh pickup token works once for their existing code.
    const pickup = await t.mutation(api.claims.redeemPickup, {
      token: second.pickupToken,
    });
    expect(pickup.ok).toBe(true);
    if (pickup.ok) {
      expect(pickup.codes).toEqual(first.codes);
    }
  });

  test("respects cross-event cooldown and dispenses once waived", async () => {
    const { t, admin, eventId } = await setupEvent({ codes: ["CODE-3"] });
    const e1 = await admin.mutation(api.events.create, { name: "Past 1" });
    const e2 = await admin.mutation(api.events.create, { name: "Past 2" });
    const now = Date.now();
    await t.run(async (ctx) => {
      await ctx.db.insert("codes", {
        eventId: e1.id,
        code: "P1",
        claimedBy: "repeat@example.com",
        claimedByCanonical: "repeat@example.com",
        claimedAt: now - 1000,
      });
      await ctx.db.insert("codes", {
        eventId: e2.id,
        code: "P2",
        claimedBy: "repeat@example.com",
        claimedByCanonical: "repeat@example.com",
        claimedAt: now - 2000,
      });
    });

    const blocked = await admin.mutation(api.claims.walkUpDispense, {
      eventId,
      email: "repeat@example.com",
    });
    expect(blocked.ok).toBe(false);
    if (blocked.ok) throw new Error("expected cooldown");
    expect(blocked.reason).toBe("cooldown");
    if (blocked.reason === "cooldown") {
      expect(blocked.added).toBe(true);
      expect(blocked.cooldownEligibleAt).toBeGreaterThan(now);
    }

    // Waive cooldown on the newly added participant row, then walk-up succeeds.
    const row = await t.run((ctx) =>
      ctx.db
        .query("emails")
        .withIndex("by_event_email", (q) =>
          q.eq("eventId", eventId).eq("email", "repeat@example.com"),
        )
        .unique(),
    );
    expect(row).not.toBeNull();
    await admin.mutation(api.emails.setCooldownWaived, {
      id: row!._id,
      waived: true,
    });

    const allowed = await admin.mutation(api.claims.walkUpDispense, {
      eventId,
      email: "repeat@example.com",
    });
    expect(allowed.ok).toBe(true);
    if (allowed.ok) {
      expect(allowed.codes.map((c) => c.code)).toEqual(["CODE-3"]);
    }
  });

  test("rejects blacklisted, blocked, invalid, and out-of-stock requests", async () => {
    const { t, admin, eventId } = await setupEvent({ codes: ["ONLY-1"] });
    await admin.mutation(api.blacklist.add, {
      email: "bad@example.com",
    });
    await admin.mutation(api.emails.add, {
      eventId,
      emails: ["blocked@example.com"],
    });
    const blockedRow = await t.run((ctx) =>
      ctx.db
        .query("emails")
        .withIndex("by_event_email", (q) =>
          q.eq("eventId", eventId).eq("email", "blocked@example.com"),
        )
        .unique(),
    );
    await admin.mutation(api.emails.setBlocked, {
      id: blockedRow!._id,
      blocked: true,
    });

    expect(
      await admin.mutation(api.claims.walkUpDispense, {
        eventId,
        email: "not-an-email",
      }),
    ).toMatchObject({ ok: false, reason: "invalid" });

    expect(
      await admin.mutation(api.claims.walkUpDispense, {
        eventId,
        email: "bad@example.com",
      }),
    ).toEqual({ ok: false, reason: "blacklisted", email: "bad@example.com" });

    expect(
      await admin.mutation(api.claims.walkUpDispense, {
        eventId,
        email: "blocked@example.com",
      }),
    ).toEqual({ ok: false, reason: "blocked", email: "blocked@example.com" });

    // Consume the only code, then verify out_of_stock.
    const ok = await admin.mutation(api.claims.walkUpDispense, {
      eventId,
      email: "first@example.com",
    });
    expect(ok.ok).toBe(true);

    const empty = await admin.mutation(api.claims.walkUpDispense, {
      eventId,
      email: "second@example.com",
    });
    expect(empty).toMatchObject({ ok: false, reason: "out_of_stock" });
  });

  test("supports multi-block selection and claimMode='all'", async () => {
    const { admin, eventId } = await setupEvent({
      codeBlocks: [
        { codeType: "Pro", value: "20", codes: ["PRO-1"] },
        { codeType: "Max", value: "100", codes: ["MAX-1"] },
      ],
    });
    const info = await admin.query(api.events.getBySlugForAdmin, {
      slug: "sf-hackathon",
    });
    expect(info?.codeTypes).toEqual(["Pro", "Max"]);
    expect(info?.soldOut).toBe(false);

    const chosen = await admin.mutation(api.claims.walkUpDispense, {
      eventId,
      email: "max@example.com",
      codeType: "Max",
    });
    expect(chosen.ok).toBe(true);
    if (chosen.ok) {
      expect(chosen.codes.map((c) => c.code)).toEqual(["MAX-1"]);
    }

    const { t: tAll, admin: adminAll, eventId: allEventId } = await setupEvent({
      claimMode: "all",
      codeBlocks: [
        { codeType: "API", value: "50", codes: ["API-1"] },
        { codeType: "Web", value: "25", codes: ["WEB-1"] },
      ],
    });
    const allRes = await adminAll.mutation(api.claims.walkUpDispense, {
      eventId: allEventId,
      email: "both@example.com",
    });
    expect(allRes.ok).toBe(true);
    if (!allRes.ok) throw new Error("expected ok");
    expect(allRes.codes.map((c) => c.code)).toEqual(["API-1", "WEB-1"]);

    const pickup = await tAll.mutation(api.claims.redeemPickup, {
      token: allRes.pickupToken,
    });
    expect(pickup.ok).toBe(true);
    if (pickup.ok) {
      expect(pickup.codes.map((c) => c.code)).toEqual(["API-1", "WEB-1"]);
    }
  });

  test("a new pickup link invalidates a review even when both blocks' claims are unchanged", async () => {
    vi.stubEnv("RESEND_API_KEY", undefined);
    const { t, admin, eventId } = await setupEvent({
      claimMode: "all",
      codeBlocks: [
        { codeType: "API", codes: ["API-1"] },
        { codeType: "Web", codes: ["WEB-1", "WEB-2"] },
      ],
    });
    const target = { eventId, email: "both@example.com" };
    await admin.mutation(api.claims.walkUpDispense, target);
    const reviewed = await admin.query(api.claims.reclaimPreview, target);
    expect(reviewed.codes.map((c) => c.codeType)).toEqual(["API", "Web"]);
    const repeat = await admin.mutation(api.claims.walkUpDispense, target);
    if (!repeat.ok) throw new Error("expected a new pickup link");
    const fresh = await admin.query(api.claims.reclaimPreview, target);
    expect(fresh.codes).toEqual(reviewed.codes);
    expect(fresh.pickupIds).toHaveLength(2);
    await expect(admin.mutation(api.claims.allowReclaim, { ...target, reviewed }))
      .rejects.toThrow("Nothing was deleted");
    expect(await admin.query(api.claims.reclaimPreview, target)).toEqual(fresh);
    expect(await admin.mutation(api.claims.allowReclaim, { ...target, reviewed: fresh }))
      .toEqual({ removed: 2 });
    expect(await t.mutation(api.claims.redeemPickup, { token: repeat.pickupToken }))
      .toEqual({ ok: false, reason: "invalid" });
    expect(await admin.query(api.events.get, { id: eventId })).toMatchObject({ codeTypes: ["Web"] });
  });

  test("dispenses X-identified walk-up without emailing", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test_key");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const { t, admin, eventId } = await setupEvent({
      identity: "x",
      codes: ["X-CODE-1"],
    });
    const res = await admin.mutation(api.claims.walkUpDispense, {
      eventId,
      email: "NaderDabit",
    });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("expected ok");
    expect(res.email).toBe("@naderdabit");
    expect(res.emailedTo).toBeUndefined();
    await t.finishInProgressScheduledFunctions();
    expect(fetchMock).not.toHaveBeenCalled();

    const pickup = await t.mutation(api.claims.redeemPickup, {
      token: res.pickupToken,
    });
    expect(pickup.ok).toBe(true);
    if (pickup.ok) {
      expect(pickup.identity).toBe("x");
      expect(pickup.codes.map((c) => c.code)).toEqual(["X-CODE-1"]);
    }
  });

  test("handles expired, invalid, allowReclaim-revoked tokens, reserved slug, and event deletion", async () => {
    const { t, admin, eventId } = await setupEvent({
      codes: ["EXP-1", "REV-1"],
    });

    expect(
      await t.mutation(api.claims.redeemPickup, { token: "does-not-exist" }),
    ).toEqual({ ok: false, reason: "invalid" });

    // Expired token
    const expRes = await admin.mutation(api.claims.walkUpDispense, {
      eventId,
      email: "exp@example.com",
    });
    if (!expRes.ok) throw new Error("expected ok");
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("pickupTokens")
        .withIndex("by_token", (q) => q.eq("token", expRes.pickupToken))
        .unique();
      await ctx.db.patch(row!._id, {
        expiresAt: Date.now() - PICKUP_TOKEN_TTL_MS,
      });
    });
    expect(
      await t.mutation(api.claims.redeemPickup, { token: expRes.pickupToken }),
    ).toEqual({
      ok: false,
      reason: "expired",
      eventName: "SF Hackathon",
      eventSlug: "sf-hackathon",
      identity: "email",
    });

    // allowReclaim invalidates outstanding pickup tokens
    const revRes = await admin.mutation(api.claims.walkUpDispense, {
      eventId,
      email: "rev@example.com",
    });
    if (!revRes.ok) throw new Error("expected ok");
    const target = { eventId, email: "rev@example.com" };
    await admin.mutation(api.claims.allowReclaim, {
      ...target,
      reviewed: await admin.query(api.claims.reclaimPreview, target),
    });
    expect(
      await t.mutation(api.claims.redeemPickup, { token: revRes.pickupToken }),
    ).toEqual({ ok: false, reason: "invalid" });

    // "pickup" is a reserved slug
    const reservedAttempt = await admin.mutation(api.events.create, {
      name: "Pickup",
      slug: "pickup",
    });
    expect(reservedAttempt.slug).not.toBe("pickup");
    await expect(
      admin.mutation(api.events.update, {
        id: reservedAttempt.id,
        name: "Pickup",
        slug: "pickup",
      }),
    ).rejects.toThrow('Slug "pickup" is reserved');

    // Deleting the event purges pickupTokens
    await admin.mutation(api.events.remove, { id: eventId });
    const remainingTokens = await t.run((ctx) =>
      ctx.db
        .query("pickupTokens")
        .withIndex("by_event", (q) => q.eq("eventId", eventId))
        .collect(),
    );
    expect(remainingTokens).toEqual([]);
  });

  test("enforces company-domain restrictions on walk-up dispenses", async () => {
    const t = convexTest(schema, modules);
    await t.run((ctx) => ctx.db.insert("admins", { email: sysAdmin.email }));
    const admin = t.withIdentity(sysAdmin);
    const { id: eventId } = await admin.mutation(api.events.create, {
      name: "Acme Event",
      allowedDomains: ["acme.com"],
    });
    await admin.mutation(api.codes.add, { eventId, codes: ["ACME-1"] });

    const rejected = await admin.mutation(api.claims.walkUpDispense, {
      eventId,
      email: "outsider@gmail.com",
    });
    expect(rejected).toMatchObject({ ok: false, reason: "wrong_domain" });

    const accepted = await admin.mutation(api.claims.walkUpDispense, {
      eventId,
      email: "alice@acme.com",
    });
    expect(accepted.ok).toBe(true);
  });

  test("blocks canonical email aliases from getting a second code on dynamic events", async () => {
    const t = convexTest(schema, modules);
    await t.run((ctx) => ctx.db.insert("admins", { email: sysAdmin.email }));
    const admin = t.withIdentity(sysAdmin);
    const { id: eventId } = await admin.mutation(api.events.create, {
      name: "Open Meetup",
      dynamic: true,
    });
    await admin.mutation(api.codes.add, { eventId, codes: ["DYN-1", "DYN-2"] });

    const first = await admin.mutation(api.claims.walkUpDispense, {
      eventId,
      email: "alice@gmail.com",
    });
    expect(first.ok).toBe(true);

    const alias = await admin.mutation(api.claims.walkUpDispense, {
      eventId,
      email: "a.lice+booth@gmail.com",
    });
    expect(alias).toMatchObject({ ok: false, reason: "duplicate_alias" });
  });
});
