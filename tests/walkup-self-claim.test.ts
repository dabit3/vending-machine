import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { WALKUP_TOKEN_TTL_MS } from "../convex/claims";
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
  allowedDomains?: string[];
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
    allowedDomains: opts?.allowedDomains,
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

describe("walk-up one-time self-claim QR tokens", () => {
  test("enforces event-admin authorization on create, status, and revoke", async () => {
    const { t, eventId } = await setupEvent({ codes: ["SELF-1"] });

    await expect(
      t.mutation(api.claims.createWalkUpToken, { eventId }),
    ).rejects.toThrow("Not authenticated");

    await expect(
      t.withIdentity(stranger).mutation(api.claims.createWalkUpToken, {
        eventId,
      }),
    ).rejects.toThrow("Not an admin for this event");

    const created = await t
      .withIdentity(organizer)
      .mutation(api.claims.createWalkUpToken, { eventId });
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error("expected ok");

    await expect(
      t.query(api.claims.getWalkUpTokenStatus, { token: created.token }),
    ).rejects.toThrow("Not authenticated");

    await expect(
      t
        .withIdentity(stranger)
        .query(api.claims.getWalkUpTokenStatus, { token: created.token }),
    ).rejects.toThrow("Not an admin for this event");

    await expect(
      t.mutation(api.claims.revokeWalkUpToken, { token: created.token }),
    ).rejects.toThrow("Not authenticated");

    await expect(
      t
        .withIdentity(stranger)
        .mutation(api.claims.revokeWalkUpToken, { token: created.token }),
    ).rejects.toThrow("Not an admin for this event");
  });

  test("issues a 10-minute single-use QR, dispenses + emails code on submit, and blocks reuse", async () => {
    vi.useFakeTimers();
    vi.stubEnv("RESEND_API_KEY", "re_test_key");
    vi.stubEnv("SITE_URL", "https://trydevin.ai");
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ id: "em_self_claim" }), { status: 200 }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const { t, eventId } = await setupEvent({
      codes: ["QR-100", "QR-200"],
      claimInstructions: "Apply at app.devin.ai/settings/plans",
      contactEmail: "help@trydevin.ai",
    });

    const created = await t
      .withIdentity(organizer)
      .mutation(api.claims.createWalkUpToken, { eventId });
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error("expected ok");
    expect(created.expiresAt - Date.now()).toBe(WALKUP_TOKEN_TTL_MS);

    // Public read-only query can be called repeatedly without consuming the token.
    const preview1 = await t.query(api.claims.getWalkUpToken, {
      token: created.token,
    });
    const preview2 = await t.query(api.claims.getWalkUpToken, {
      token: created.token,
    });
    expect(preview1.status).toBe("ready");
    expect(preview2.status).toBe("ready");

    // Admin status shows active before redemption.
    const statusBefore = await t
      .withIdentity(organizer)
      .query(api.claims.getWalkUpTokenStatus, { token: created.token });
    expect(statusBefore?.status).toBe("active");

    // Attendee scans QR and enters email without signing in.
    const redeemed = await t.mutation(api.claims.redeemWalkUpToken, {
      token: created.token,
      email: "  Alice@Example.com ",
    });
    expect(redeemed.ok).toBe(true);
    if (!redeemed.ok) throw new Error("expected ok");
    expect(redeemed.email).toBe("alice@example.com");
    expect(redeemed.emailedTo).toBe("alice@example.com");
    expect(redeemed.codes).toHaveLength(1);
    expect(["QR-100", "QR-200"]).toContain(redeemed.codes[0].code);
    expect(redeemed.instructions).toBe("Apply at app.devin.ai/settings/plans");
    expect(redeemed.contactEmail).toBe("help@trydevin.ai");

    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Admin status immediately reflects claimedBy.
    const statusAfter = await t
      .withIdentity(organizer)
      .query(api.claims.getWalkUpTokenStatus, { token: created.token });
    expect(statusAfter?.status).toBe("used");
    expect(statusAfter?.claimedBy).toBe("alice@example.com");

    // Public query now reports used.
    const previewAfter = await t.query(api.claims.getWalkUpToken, {
      token: created.token,
    });
    expect(previewAfter.status).toBe("used");

    // Attempting to reuse the QR code with another email fails and dispenses no second code.
    const secondAttempt = await t.mutation(api.claims.redeemWalkUpToken, {
      token: created.token,
      email: "bob@example.com",
    });
    expect(secondAttempt.ok).toBe(false);
    if (secondAttempt.ok) throw new Error("expected used");
    expect(secondAttempt.reason).toBe("used");

    // Verify only 1 code was claimed total, and audit log recorded the claim.
    const dbState = await t.run(async (ctx) => {
      const codes = await ctx.db
        .query("codes")
        .withIndex("by_event", (q) => q.eq("eventId", eventId))
        .collect();
      const logs = await ctx.db
        .query("auditLogs")
        .withIndex("by_event", (q) => q.eq("eventId", eventId))
        .collect();
      return { codes, logs };
    });
    expect(dbState.codes.filter((c) => c.claimedBy !== undefined)).toHaveLength(
      1,
    );
    expect(
      dbState.logs.some(
        (l) =>
          l.action === "walkup_qr_claim" &&
          l.subjectEmail === "alice@example.com" &&
          l.actorEmail === organizer.email,
      ),
    ).toBe(true);
  });

  test("expires after 10 minutes if unused", async () => {
    vi.useFakeTimers();
    const { t, eventId } = await setupEvent({ codes: ["EXP-1"] });

    const created = await t
      .withIdentity(organizer)
      .mutation(api.claims.createWalkUpToken, { eventId });
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error("expected ok");

    vi.advanceTimersByTime(WALKUP_TOKEN_TTL_MS + 1000);

    const preview = await t.query(api.claims.getWalkUpToken, {
      token: created.token,
    });
    expect(preview.status).toBe("expired");

    const status = await t
      .withIdentity(organizer)
      .query(api.claims.getWalkUpTokenStatus, { token: created.token });
    expect(status?.status).toBe("expired");

    const redeemed = await t.mutation(api.claims.redeemWalkUpToken, {
      token: created.token,
      email: "late@example.com",
    });
    expect(redeemed.ok).toBe(false);
    if (redeemed.ok) throw new Error("expected expired");
    expect(redeemed.reason).toBe("expired");
  });

  test("revoked token cannot be redeemed, and used token cannot be revoked", async () => {
    const { t, eventId } = await setupEvent({ codes: ["REV-1", "REV-2"] });

    const created = await t
      .withIdentity(organizer)
      .mutation(api.claims.createWalkUpToken, { eventId });
    if (!created.ok) throw new Error("expected ok");

    const revoked = await t
      .withIdentity(organizer)
      .mutation(api.claims.revokeWalkUpToken, { token: created.token });
    expect(revoked).toEqual({ ok: true });

    const preview = await t.query(api.claims.getWalkUpToken, {
      token: created.token,
    });
    expect(preview.status).toBe("revoked");

    const attempt = await t.mutation(api.claims.redeemWalkUpToken, {
      token: created.token,
      email: "alice@example.com",
    });
    expect(attempt.ok).toBe(false);
    if (attempt.ok) throw new Error("expected revoked");
    expect(attempt.reason).toBe("revoked");

    // Second token claimed, then revoke returns already_used.
    const created2 = await t
      .withIdentity(organizer)
      .mutation(api.claims.createWalkUpToken, { eventId });
    if (!created2.ok) throw new Error("expected ok");

    const claimed = await t.mutation(api.claims.redeemWalkUpToken, {
      token: created2.token,
      email: "bob@example.com",
    });
    expect(claimed.ok).toBe(true);

    const revokeAfter = await t
      .withIdentity(organizer)
      .mutation(api.claims.revokeWalkUpToken, { token: created2.token });
    expect(revokeAfter).toEqual({ ok: false, reason: "already_used" });

    // Replacing an active token via replaceToken atomically revokes the old one.
    const activeOld = await t
      .withIdentity(organizer)
      .mutation(api.claims.createWalkUpToken, { eventId });
    if (!activeOld.ok) throw new Error("expected ok");

    const replacement = await t
      .withIdentity(organizer)
      .mutation(api.claims.createWalkUpToken, {
        eventId,
        replaceToken: activeOld.token,
      });
    expect(replacement.ok).toBe(true);
    if (!replacement.ok) throw new Error("expected ok");

    const oldStatus = await t.query(api.claims.getWalkUpToken, {
      token: activeOld.token,
    });
    expect(oldStatus.status).toBe("revoked");

    const oldAttempt = await t.mutation(api.claims.redeemWalkUpToken, {
      token: activeOld.token,
      email: "stale@example.com",
    });
    expect(oldAttempt.ok).toBe(false);
    if (!oldAttempt.ok) expect(oldAttempt.reason).toBe("revoked");
  });

  test("never leaks existing codes for already-claimed emails or Gmail aliases", async () => {
    const { t, eventId } = await setupEvent({ codes: ["SEC-1", "SEC-2"] });

    // First attendee claims normally via walkUpDispense.
    const first = await t
      .withIdentity(organizer)
      .mutation(api.claims.walkUpDispense, {
        eventId,
        email: "victim@gmail.com",
      });
    expect(first.ok).toBe(true);

    const qr = await t
      .withIdentity(organizer)
      .mutation(api.claims.createWalkUpToken, { eventId });
    if (!qr.ok) throw new Error("expected ok");

    // Exact email rejected without returning any code.
    const exact = await t.mutation(api.claims.redeemWalkUpToken, {
      token: qr.token,
      email: "victim@gmail.com",
    });
    expect(exact.ok).toBe(false);
    if (exact.ok) throw new Error("expected already_claimed");
    expect(exact.reason).toBe("already_claimed");
    expect("codes" in exact).toBe(false);

    // Plus-tag / dot alias also rejected without returning any code.
    const alias = await t.mutation(api.claims.redeemWalkUpToken, {
      token: qr.token,
      email: "v.i.c.t.i.m+alias@gmail.com",
    });
    expect(alias.ok).toBe(false);
    if (alias.ok) throw new Error("expected already_claimed");
    expect(alias.reason).toBe("already_claimed");

    // Token remains usable for a legitimate fresh attendee.
    const fresh = await t.mutation(api.claims.redeemWalkUpToken, {
      token: qr.token,
      email: "fresh@example.com",
    });
    expect(fresh.ok).toBe(true);
  });

  test("enforces blacklist, blocked, allowedDomains, and cooldown", async () => {
    const { t, admin, eventId } = await setupEvent({
      codes: ["GUARD-1", "GUARD-2"],
      allowedDomains: ["acme.com"],
    });

    await t.run(async (ctx) => {
      await ctx.db.insert("blacklistedEmails", {
        email: "bad@acme.com",
        canonicalEmail: "bad@acme.com",
      });
      await ctx.db.insert("emails", {
        eventId,
        email: "blocked@acme.com",
        canonicalEmail: "blocked@acme.com",
        blockedAt: Date.now(),
      });
    });

    // Seed two prior events' claims for cooldown@acme.com so they hit the 2-event limit.
    const { id: past1 } = await admin.mutation(api.events.create, {
      name: "Past 1",
      slug: "past-1",
    });
    const { id: past2 } = await admin.mutation(api.events.create, {
      name: "Past 2",
      slug: "past-2",
    });
    await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert("codes", {
        eventId: past1,
        code: "P1",
        claimedBy: "cooldown@acme.com",
        claimedByCanonical: "cooldown@acme.com",
        claimedAt: now - 1000,
      });
      await ctx.db.insert("codes", {
        eventId: past2,
        code: "P2",
        claimedBy: "cooldown@acme.com",
        claimedByCanonical: "cooldown@acme.com",
        claimedAt: now - 1000,
      });
    });

    const qr = await t
      .withIdentity(organizer)
      .mutation(api.claims.createWalkUpToken, { eventId });
    if (!qr.ok) throw new Error("expected ok");

    const wrongDomain = await t.mutation(api.claims.redeemWalkUpToken, {
      token: qr.token,
      email: "alice@other.com",
    });
    expect(wrongDomain.ok).toBe(false);
    if (!wrongDomain.ok) expect(wrongDomain.reason).toBe("wrong_domain");

    const blacklisted = await t.mutation(api.claims.redeemWalkUpToken, {
      token: qr.token,
      email: "bad@acme.com",
    });
    expect(blacklisted.ok).toBe(false);
    if (!blacklisted.ok) expect(blacklisted.reason).toBe("blacklisted");

    const blocked = await t.mutation(api.claims.redeemWalkUpToken, {
      token: qr.token,
      email: "blocked@acme.com",
    });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.reason).toBe("blocked");

    const cooldown = await t.mutation(api.claims.redeemWalkUpToken, {
      token: qr.token,
      email: "cooldown@acme.com",
    });
    expect(cooldown.ok).toBe(false);
    if (!cooldown.ok) expect(cooldown.reason).toBe("cooldown");

    // Legitimate acme.com attendee succeeds.
    const good = await t.mutation(api.claims.redeemWalkUpToken, {
      token: qr.token,
      email: "good@acme.com",
    });
    expect(good.ok).toBe(true);
  });

  test("honors admin-selected codeType in single-block mode and dispenses all blocks in all mode", async () => {
    const single = await setupEvent({
      codeBlocks: [
        { codeType: "Pro", value: "20", codes: ["PRO-1"] },
        { codeType: "Max", value: "100", codes: ["MAX-1"] },
      ],
    });

    const proQr = await single.t
      .withIdentity(organizer)
      .mutation(api.claims.createWalkUpToken, {
        eventId: single.eventId,
        codeType: "Pro",
      });
    expect(proQr.ok).toBe(true);
    if (!proQr.ok) throw new Error("expected ok");

    const preview = await single.t.query(api.claims.getWalkUpToken, {
      token: proQr.token,
    });
    expect(preview.status).toBe("ready");
    if (preview.status === "ready") {
      expect(preview.codeType).toBe("Pro");
      expect(preview.codeTypeValue).toBe("20");
    }

    const claimedPro = await single.t.mutation(api.claims.redeemWalkUpToken, {
      token: proQr.token,
      email: "pro@example.com",
    });
    expect(claimedPro.ok).toBe(true);
    if (!claimedPro.ok) throw new Error("expected ok");
    expect(claimedPro.codes.map((c) => c.code)).toEqual(["PRO-1"]);

    // Creating another Pro QR now fails with out_of_stock.
    const emptyPro = await single.t
      .withIdentity(organizer)
      .mutation(api.claims.createWalkUpToken, {
        eventId: single.eventId,
        codeType: "Pro",
      });
    expect(emptyPro.ok).toBe(false);
    if (!emptyPro.ok) expect(emptyPro.reason).toBe("out_of_stock");

    // "all" claimMode dispenses one code from every open block.
    const allEvent = await setupEvent({
      claimMode: "all",
      codeBlocks: [
        { codeType: "Pro", codes: ["ALL-PRO-1"] },
        { codeType: "Bonus", codes: ["ALL-BONUS-1"] },
      ],
    });
    const allQr = await allEvent.t
      .withIdentity(organizer)
      .mutation(api.claims.createWalkUpToken, { eventId: allEvent.eventId });
    if (!allQr.ok) throw new Error("expected ok");

    const claimedAll = await allEvent.t.mutation(api.claims.redeemWalkUpToken, {
      token: allQr.token,
      email: "both@example.com",
    });
    expect(claimedAll.ok).toBe(true);
    if (!claimedAll.ok) throw new Error("expected ok");
    expect(claimedAll.codes.map((c) => c.code)).toEqual([
      "ALL-PRO-1",
      "ALL-BONUS-1",
    ]);

    // A single-set QR created before switching claimMode to "all" still only
    // dispenses its locked codeType.
    const switched = await setupEvent({
      codeBlocks: [
        { codeType: "Pro", value: "20", codes: ["SW-PRO-1", "SW-PRO-2", "SW-PRO-3"] },
        { codeType: "Max", value: "100", codes: ["SW-MAX-1", "SW-MAX-2"] },
      ],
    });
    const lockedQr = await switched.t
      .withIdentity(organizer)
      .mutation(api.claims.createWalkUpToken, {
        eventId: switched.eventId,
        codeType: "Pro",
      });
    if (!lockedQr.ok) throw new Error("expected ok");

    const lockedMaxQr = await switched.t
      .withIdentity(organizer)
      .mutation(api.claims.createWalkUpToken, {
        eventId: switched.eventId,
        codeType: "Max",
      });
    if (!lockedMaxQr.ok) throw new Error("expected ok");

    const lockedProForExisting = await switched.t
      .withIdentity(organizer)
      .mutation(api.claims.createWalkUpToken, {
        eventId: switched.eventId,
        codeType: "Pro",
      });
    if (!lockedProForExisting.ok) throw new Error("expected ok");

    const duplicateProQr = await switched.t
      .withIdentity(organizer)
      .mutation(api.claims.createWalkUpToken, {
        eventId: switched.eventId,
        codeType: "Pro",
      });
    if (!duplicateProQr.ok) throw new Error("expected ok");

    // Claim Max while the event is still in "one" mode.
    const firstMax = await switched.t.mutation(api.claims.redeemWalkUpToken, {
      token: lockedMaxQr.token,
      email: "partial@example.com",
    });
    expect(firstMax.ok).toBe(true);

    await switched.t.run((ctx) =>
      ctx.db.patch(switched.eventId, { claimMode: "all" }),
    );

    const claimedLocked = await switched.t.mutation(
      api.claims.redeemWalkUpToken,
      {
        token: lockedQr.token,
        email: "locked@example.com",
      },
    );
    expect(claimedLocked.ok).toBe(true);
    if (!claimedLocked.ok) throw new Error("expected ok");
    expect(claimedLocked.codes).toHaveLength(1);
    expect(claimedLocked.codes[0].codeType).toBe("Pro");
    expect(claimedLocked.codes[0].code).toMatch(/^SW-PRO-/);

    // Attendee who already holds Max can still redeem a locked Pro QR once the
    // event allows one code per set, and gets only Pro.
    const missingSet = await switched.t.mutation(
      api.claims.redeemWalkUpToken,
      {
        token: lockedProForExisting.token,
        email: "partial@example.com",
      },
    );
    expect(missingSet.ok).toBe(true);
    if (!missingSet.ok) throw new Error("expected ok");
    expect(missingSet.codes).toHaveLength(1);
    expect(missingSet.codes[0].codeType).toBe("Pro");
    expect(missingSet.codes[0].code).toMatch(/^SW-PRO-/);
    expect(missingSet.codes[0].code).not.toBe(claimedLocked.codes[0].code);

    // Redeeming a second locked Pro QR once they already hold Pro is rejected.
    const dupSet = await switched.t.mutation(api.claims.redeemWalkUpToken, {
      token: duplicateProQr.token,
      email: "partial@example.com",
    });
    expect(dupSet.ok).toBe(false);
    if (!dupSet.ok) expect(dupSet.reason).toBe("already_claimed");
  });

  test("purges walkUpTokens when event is deleted and reserves the 'claim' slug", async () => {
    const { t, admin, eventId } = await setupEvent({ codes: ["DEL-1"] });

    const qr = await t
      .withIdentity(organizer)
      .mutation(api.claims.createWalkUpToken, { eventId });
    if (!qr.ok) throw new Error("expected ok");

    await admin.mutation(api.events.remove, { id: eventId });

    const remaining = await t.run((ctx) =>
      ctx.db.query("walkUpTokens").collect(),
    );
    expect(remaining).toHaveLength(0);

    const reserved = await admin.mutation(api.events.create, {
      name: "Reserved",
      slug: "claim",
    });
    expect(reserved.slug).not.toBe("claim");
    expect(reserved.slug).toMatch(/^event-/);
  });
});
