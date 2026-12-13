import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { api } from "../convex/_generated/api";
import { COOLDOWN_PAGE_SIZE } from "../convex/emails";
import type { Id } from "../convex/_generated/dataModel";
import schema from "../convex/schema";
import {
  CLAIM_WINDOW_MS,
  claimCooldown,
  cooldownNotice,
} from "../lib/claim-cooldown";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 8, 8, 12);

test("claimCooldown counts recent claims and derives the next eligible date", () => {
  expect(claimCooldown([], NOW)).toEqual({ total: 0, recent: 0 });
  expect(claimCooldown([{ claimedAt: NOW - DAY }], NOW)).toEqual({
    total: 1,
    recent: 1,
  });
  // Two claims inside the window: wait until the older one ages out.
  expect(
    claimCooldown([{ claimedAt: NOW - 10 * DAY }, { claimedAt: NOW - DAY }], NOW)
  ).toEqual({ total: 2, recent: 2, eligibleAt: NOW - 10 * DAY + CLAIM_WINDOW_MS });
  // Three inside the window: the second-oldest must age out.
  expect(
    claimCooldown(
      [
        { claimedAt: NOW - 30 * DAY },
        { claimedAt: NOW - 10 * DAY },
        { claimedAt: NOW - DAY },
      ],
      NOW
    ).eligibleAt
  ).toBe(NOW - 10 * DAY + CLAIM_WINDOW_MS);
  // Claims older than 60 days and legacy claims without a date count in
  // the total but not toward the window.
  expect(
    claimCooldown(
      [{ claimedAt: NOW - 61 * DAY }, { claimedAt: NOW - 90 * DAY }, {}, { claimedAt: NOW - DAY }],
      NOW
    )
  ).toEqual({ total: 4, recent: 1 });
});

test("cooldownNotice wording", () => {
  expect(cooldownNotice({ recent: 2, eligibleAt: Date.UTC(2026, 9, 20, 12) })).toBe(
    "Already claimed at 2 events in the past 60 days, eligible again on Oct 20, 2026"
  );
});

const modules = import.meta.glob("../convex/**/*.ts");
const adminIdentity = { subject: "admin", email: "admin@example.com", emailVerified: true };
const attendee = { subject: "att", email: "Att@Example.com", emailVerified: true };
const attendeeKey = "att@example.com";

async function setup() {
  const t = convexTest(schema, modules);
  await t.run((ctx) => ctx.db.insert("admins", { email: adminIdentity.email }));
  const admin = t.withIdentity(adminIdentity);
  const ids: Id<"events">[] = [];
  for (const slug of ["a", "b", "c"]) {
    const ev = await admin.mutation(api.events.create, { name: slug.toUpperCase(), slug });
    await admin.mutation(api.codes.add, { eventId: ev.id, codes: [`${slug}1`, `${slug}2`] });
    await t.run((ctx) => ctx.db.insert("emails", { eventId: ev.id, email: attendeeKey }));
    ids.push(ev.id);
  }
  return { t, admin, user: t.withIdentity(attendee), ids };
}

test("a third claim within 60 days is refused, existing codes stay retrievable", async () => {
  const { t, admin, user, ids } = await setup();
  const first = await user.mutation(api.claims.claim, { slug: "a" });
  expect(first).toMatchObject({ ok: true });
  if (!first.ok) throw new Error("first claim failed");
  expect(["a1", "a2"]).toContain(first.code);
  const second = await user.mutation(api.claims.claim, { slug: "b" });
  expect(second).toMatchObject({ ok: true });
  if (!second.ok) throw new Error("second claim failed");
  expect(["b1", "b2"]).toContain(second.code);

  const eligibility = await user.query(api.claims.eligibility, { slug: "c" });
  expect(eligibility).toMatchObject({ eligible: true, cooldown: { recent: 2 } });
  const eligibleAt =
    eligibility.eligible && "cooldown" in eligibility ? eligibility.cooldown?.eligibleAt : undefined;
  expect(eligibleAt).toBeGreaterThan(Date.now() + 59 * DAY);

  const third = await user.mutation(api.claims.claim, { slug: "c" });
  expect(third.ok).toBe(false);
  if (!third.ok) {
    expect(third.error).toMatch(/already claimed codes at 2 events in the past 60 days/);
    expect(third.error).toMatch(/already be in your account/);
  }
  await t.run(async (ctx) => {
    const codes = await ctx.db
      .query("codes")
      .withIndex("by_event", (q) => q.eq("eventId", ids[2]))
      .collect();
    expect(codes.every((c) => c.claimedBy === undefined)).toBe(true);
  });

  // Revisiting an event already claimed from returns that code, no refusal.
  expect(await user.mutation(api.claims.claim, { slug: "a" })).toMatchObject({
    ok: true,
    code: first.code,
    alreadyClaimed: true,
  });

  // The manage page lists the waiting attendee only on the event they
  // can't claim from yet.
  const page = { numItems: 500, cursor: null };
  expect(await admin.query(api.emails.listCooldowns, { eventId: ids[2], paginationOpts: page })).toMatchObject({
    page: [{ email: attendeeKey, recent: 2 }],
    isDone: true,
  });
  expect(
    (await admin.query(api.emails.listCooldowns, { eventId: ids[0], paginationOpts: page })).page
  ).toEqual([]);

  // Blocked participants can't claim at all, so they aren't listed as waiting.
  await t.run(async (ctx) => {
    const row = await ctx.db
      .query("emails")
      .withIndex("by_event_email", (q) => q.eq("eventId", ids[2]).eq("email", attendeeKey))
      .unique();
    await ctx.db.patch(row!._id, { blockedAt: Date.now(), blockedBy: "admin@example.com" });
  });
  expect(
    (await admin.query(api.emails.listCooldowns, { eventId: ids[2], paginationOpts: page })).page
  ).toEqual([]);
  await t.run(async (ctx) => {
    const row = await ctx.db
      .query("emails")
      .withIndex("by_event_email", (q) => q.eq("eventId", ids[2]).eq("email", attendeeKey))
      .unique();
    await ctx.db.patch(row!._id, { blockedAt: undefined, blockedBy: undefined });
  });

  // Once one claim is older than 60 days the attendee can claim again.
  await t.run(async (ctx) => {
    const [a1] = await ctx.db
      .query("codes")
      .withIndex("by_event_claimedBy", (q) => q.eq("eventId", ids[0]).eq("claimedBy", attendeeKey))
      .collect();
    await ctx.db.patch(a1._id, { claimedAt: Date.now() - 61 * DAY });
  });
  expect(await user.query(api.claims.eligibility, { slug: "c" })).not.toHaveProperty("cooldown");
  expect(
    (await admin.query(api.emails.listCooldowns, { eventId: ids[2], paginationOpts: page })).page
  ).toEqual([]);
  const thirdClaim = await user.mutation(api.claims.claim, { slug: "c" });
  expect(thirdClaim).toMatchObject({ ok: true });
  if (!thirdClaim.ok) throw new Error("third claim failed");
  expect(["c1", "c2"]).toContain(thirdClaim.code);
});

test("flagged entries report how many codes the identity has claimed before", async () => {
  const { admin, user } = await setup();
  await user.mutation(api.claims.claim, { slug: "a" });
  await user.mutation(api.claims.claim, { slug: "b" });
  const d = await admin.mutation(api.events.create, { name: "D", slug: "d" });
  await admin.mutation(api.emails.add, {
    eventId: d.id,
    emails: [attendeeKey, "fresh@example.com"],
  });
  const flagged = await admin.query(api.emails.listFlagged, { eventId: d.id });
  expect(flagged.entries).toHaveLength(1);
  expect(flagged.entries[0]).toMatchObject({ email: attendeeKey, claimCount: 2 });
});

test("organizers can let a waiting attendee claim from one event anyway", async () => {
  const { t, admin, user, ids } = await setup();
  await user.mutation(api.claims.claim, { slug: "a" });
  await user.mutation(api.claims.claim, { slug: "b" });
  const page = { numItems: 500, cursor: null };
  const [waiting] = (
    await admin.query(api.emails.listCooldowns, { eventId: ids[2], paginationOpts: page })
  ).page;
  expect(waiting).toMatchObject({ email: attendeeKey, waived: false });

  // An event admin (not a system admin) can waive it too.
  await t.run((ctx) =>
    ctx.db.insert("eventAdmins", { eventId: ids[2], email: "org@example.com" })
  );
  const organizer = t.withIdentity({
    subject: "org",
    email: "org@example.com",
    emailVerified: true,
  });
  await organizer.mutation(api.emails.setCooldownWaived, { id: waiting.id, waived: true });

  // Still listed so the waiver can be undone, but the attendee can now claim.
  expect(
    (await admin.query(api.emails.listCooldowns, { eventId: ids[2], paginationOpts: page })).page
  ).toMatchObject([{ email: attendeeKey, waived: true }]);
  expect(await user.query(api.claims.eligibility, { slug: "c" })).not.toHaveProperty("cooldown");
  // The waiver is per event: nowhere else.
  const d = await admin.mutation(api.events.create, { name: "D", slug: "d" });
  await admin.mutation(api.codes.add, { eventId: d.id, codes: ["d1"] });
  await t.run((ctx) => ctx.db.insert("emails", { eventId: d.id, email: attendeeKey }));
  expect((await user.mutation(api.claims.claim, { slug: "d" })).ok).toBe(false);

  // A waived attendee stays listed (so the waiver can be undone) even once
  // the wait has run out on its own.
  await t.run(async (ctx) => {
    const [a1] = await ctx.db
      .query("codes")
      .withIndex("by_event_claimedBy", (q) => q.eq("eventId", ids[0]).eq("claimedBy", attendeeKey))
      .collect();
    await ctx.db.patch(a1._id, { claimedAt: Date.now() - 61 * DAY });
  });
  expect(
    (await admin.query(api.emails.listCooldowns, { eventId: ids[2], paginationOpts: page })).page
  ).toMatchObject([{ email: attendeeKey, recent: 1, waived: true }]);
  await t.run(async (ctx) => {
    const [a1] = await ctx.db
      .query("codes")
      .withIndex("by_event_claimedBy", (q) => q.eq("eventId", ids[0]).eq("claimedBy", attendeeKey))
      .collect();
    await ctx.db.patch(a1._id, { claimedAt: Date.now() - DAY });
  });

  // Undo restores the wait before they claim.
  await organizer.mutation(api.emails.setCooldownWaived, { id: waiting.id, waived: false });
  expect((await user.mutation(api.claims.claim, { slug: "c" })).ok).toBe(false);
  await organizer.mutation(api.emails.setCooldownWaived, { id: waiting.id, waived: true });
  const thirdClaim = await user.mutation(api.claims.claim, { slug: "c" });
  expect(thirdClaim).toMatchObject({ ok: true });
  if (!thirdClaim.ok) throw new Error("third claim failed");
  expect(["c1", "c2"]).toContain(thirdClaim.code);
  // Claimed here now, so they leave the waiting list.
  expect(
    (await admin.query(api.emails.listCooldowns, { eventId: ids[2], paginationOpts: page })).page
  ).toEqual([]);

  // Attendees can't waive their own wait.
  await expect(
    user.mutation(api.emails.setCooldownWaived, { id: waiting.id, waived: false })
  ).rejects.toThrow();
});

test("listCooldowns caps page size at COOLDOWN_PAGE_SIZE and tolerates duplicate admin rows", async () => {
  const t = convexTest(schema, import.meta.glob("../convex/**/*.ts"));
  const adminIdentity = {
    subject: "adm",
    email: "admin@example.com",
    emailVerified: true,
  };
  const orgIdentity = {
    subject: "org",
    email: "org@example.com",
    emailVerified: true,
  };
  const { eventA, eventB, eventC } = await t.run(async (ctx) => {
    // Duplicate admin and eventAdmin rows should not crash read paths.
    await ctx.db.insert("admins", { email: adminIdentity.email });
    await ctx.db.insert("admins", { email: adminIdentity.email });
    const eventA = await ctx.db.insert("events", { name: "A", slug: "a" });
    const eventB = await ctx.db.insert("events", { name: "B", slug: "b" });
    const eventC = await ctx.db.insert("events", { name: "C", slug: "c" });
    await ctx.db.insert("eventAdmins", { eventId: eventC, email: orgIdentity.email });
    await ctx.db.insert("eventAdmins", { eventId: eventC, email: orgIdentity.email });

    const now = Date.now();
    // Insert more than COOLDOWN_PAGE_SIZE participants so a single request
    // with numItems: 500 is clamped and paginates across pages.
    for (let i = 0; i < COOLDOWN_PAGE_SIZE + 5; i++) {
      await ctx.db.insert("emails", {
        eventId: eventC,
        email: `u${i}@example.com`,
      });
    }
    const targetEmail = `u${COOLDOWN_PAGE_SIZE + 2}@example.com`;
    await ctx.db.insert("codes", {
      eventId: eventA,
      code: "A1",
      claimedBy: targetEmail,
      claimedAt: now - DAY,
    });
    await ctx.db.insert("codes", {
      eventId: eventB,
      code: "B1",
      claimedBy: targetEmail,
      claimedAt: now - DAY,
    });
    return { eventA, eventB, eventC };
  });

  const admin = t.withIdentity(adminIdentity);
  const org = t.withIdentity(orgIdentity);

  // Both events:getBySlug and emails:listCooldowns succeed despite duplicate admin rows.
  const slugResult = await org.query(api.events.getBySlug, { slug: "c" });
  expect(slugResult).toMatchObject({ _id: eventC, viewerIsAdmin: true });

  const firstPage = await admin.query(api.emails.listCooldowns, {
    eventId: eventC,
    paginationOpts: { numItems: 500, cursor: null },
  });
  expect(firstPage.isDone).toBe(false);
  expect(firstPage.page).toEqual([]);

  const secondPage = await org.query(api.emails.listCooldowns, {
    eventId: eventC,
    paginationOpts: { numItems: 500, cursor: firstPage.continueCursor },
  });
  expect(secondPage.isDone).toBe(true);
  expect(secondPage.page).toMatchObject([
    { email: `u${COOLDOWN_PAGE_SIZE + 2}@example.com`, recent: 2, waived: false },
  ]);

  // Removing a duplicate-granted event organizer or system admin revokes all
  // duplicate rows at once, while still refusing to remove the last distinct admin.
  const [orgRow] = await t.run((ctx) =>
    ctx.db
      .query("eventAdmins")
      .withIndex("by_event_email", (q) =>
        q.eq("eventId", eventC).eq("email", orgIdentity.email)
      )
      .collect()
  );
  await admin.mutation(api.eventAdmins.remove, { id: orgRow._id });
  expect(await org.query(api.events.getBySlug, { slug: "c" })).toMatchObject({
    _id: eventC,
    viewerIsAdmin: false,
  });

  const [onlyAdminRow] = await t.run((ctx) =>
    ctx.db
      .query("admins")
      .withIndex("by_email", (q) => q.eq("email", adminIdentity.email))
      .collect()
  );
  await expect(
    admin.mutation(api.admins.remove, { id: onlyAdminRow._id })
  ).rejects.toThrow(/Cannot remove the last admin/);

  await admin.mutation(api.admins.add, { email: "second@example.com" });
  await admin.mutation(api.admins.remove, { id: onlyAdminRow._id });
  expect(await admin.query(api.admins.isAdmin)).toBe(false);

  expect(eventA).toBeTruthy();
  expect(eventB).toBeTruthy();
});

test("listCooldowns filters blacklisted aliases (including legacy rows) and already-claimed participants", async () => {
  const t = convexTest(schema, modules);
  const now = Date.now();
  const { eventC } = await t.run(async (ctx) => {
    await ctx.db.insert("admins", { email: "admin@example.com" });
    const eventA = await ctx.db.insert("events", { name: "A", slug: "a" });
    const eventB = await ctx.db.insert("events", { name: "B", slug: "b" });
    const eventC = await ctx.db.insert("events", { name: "C", slug: "c" });

    // Legacy blacklist row without canonicalEmail + modern row
    await ctx.db.insert("blacklistedEmails", { email: "banned.user@gmail.com" });

    // Three participants with 2 recent claims in A & B:
    // 1) canonical alias of blacklisted address -> excluded
    // 2) already claimed in eventC -> excluded
    // 3) eligible for cooldown banner -> included
    const attendees = [
      "banneduser+tag@gmail.com",
      "claimed@example.com",
      "waiting@example.com",
    ];
    for (const email of attendees) {
      await ctx.db.insert("emails", { eventId: eventC, email });
      await ctx.db.insert("codes", {
        eventId: eventA,
        code: `A-${email}`,
        claimedBy: email,
        claimedAt: now - 1000,
      });
      await ctx.db.insert("codes", {
        eventId: eventB,
        code: `B-${email}`,
        claimedBy: email,
        claimedAt: now - 500,
      });
    }
    await ctx.db.insert("codes", {
      eventId: eventC,
      code: "C-claimed",
      claimedBy: "claimed@example.com",
      claimedAt: now - 100,
    });
    return { eventC };
  });

  const admin = t.withIdentity({
    subject: "admin",
    email: "admin@example.com",
    emailVerified: true,
  });
  const res = await admin.query(api.emails.listCooldowns, {
    eventId: eventC,
    paginationOpts: { numItems: 50, cursor: null },
  });
  expect(res.isDone).toBe(true);
  expect(res.page).toMatchObject([
    { email: "waiting@example.com", recent: 2, waived: false },
  ]);
});

test("approving a flagged repeat claimer waives cooldown and surfaces them in listWaivedCooldowns past page 1", async () => {
  const { t, admin, user } = await setup();
  await user.mutation(api.claims.claim, { slug: "a" });
  await user.mutation(api.claims.claim, { slug: "b" });

  // A second attendee who appeared in event A's list but never claimed.
  const neverClaimedEmail = "never@example.com";
  await t.run(async (ctx) => {
    const evA = await ctx.db
      .query("events")
      .withIndex("by_slug", (q) => q.eq("slug", "a"))
      .unique();
    await ctx.db.insert("emails", { eventId: evA!._id, email: neverClaimedEmail });
  });

  const evD = await admin.mutation(api.events.create, { name: "D", slug: "d" });
  await admin.mutation(api.codes.add, { eventId: evD.id, codes: ["d1", "d2"] });

  // Fill more than COOLDOWN_PAGE_SIZE first-time participants before approving
  // flagged rows so newly approved rows land past page 1 of listCooldowns.
  const firstTimers = Array.from(
    { length: COOLDOWN_PAGE_SIZE + 5 },
    (_, i) => `fresh${i}@example.com`
  );
  await admin.mutation(api.emails.add, {
    eventId: evD.id,
    emails: [...firstTimers, attendeeKey, neverClaimedEmail],
  });

  const flagged = await admin.query(api.emails.listFlagged, { eventId: evD.id });
  expect(flagged.entries.map((f) => f.email).sort()).toEqual(
    [attendeeKey, neverClaimedEmail].sort()
  );

  // Approve both flagged entries (same mutation used by Approve and Approve all).
  for (const entry of flagged.entries) {
    expect(await admin.mutation(api.emails.approveFlagged, { id: entry._id })).toBe(true);
  }

  // First page of listCooldowns only scans the first 25 fresh rows, but
  // listWaivedCooldowns immediately surfaces the approved repeat claimer —
  // and does NOT include the never-claimed attendee.
  const firstPage = await admin.query(api.emails.listCooldowns, {
    eventId: evD.id,
    paginationOpts: { numItems: 500, cursor: null },
  });
  expect(firstPage.page).toEqual([]);
  const waived = await admin.query(api.emails.listWaivedCooldowns, {
    eventId: evD.id,
    paginationOpts: { numItems: 50, cursor: null },
  });
  expect(waived.isDone).toBe(true);
  expect(waived.page).toMatchObject([
    { email: attendeeKey, recent: 2, waived: true },
  ]);

  // The approved repeat claimer can immediately see eligibility and claim a code.
  expect(await user.query(api.claims.eligibility, { slug: "d" })).toMatchObject({
    eligible: true,
    identity: attendeeKey,
  });
  expect(await user.query(api.claims.eligibility, { slug: "d" })).not.toHaveProperty("cooldown");
  const claimed = await user.mutation(api.claims.claim, { slug: "d" });
  expect(claimed).toMatchObject({ ok: true });

  // Once claimed, they leave listWaivedCooldowns.
  expect(
    (
      await admin.query(api.emails.listWaivedCooldowns, {
        eventId: evD.id,
        paginationOpts: { numItems: 50, cursor: null },
      })
    ).page
  ).toEqual([]);
});

test("approving a waitlist request for a repeat claimer waives cooldown so they can claim their reserved code", async () => {
  const { t, admin, user } = await setup();
  await user.mutation(api.claims.claim, { slug: "a" });
  await user.mutation(api.claims.claim, { slug: "b" });

  const evD = await admin.mutation(api.events.create, { name: "D", slug: "d" });
  await admin.mutation(api.codes.add, { eventId: evD.id, codes: ["d1"] });

  const req = await user.mutation(api.waitlist.requestAccess, { slug: "d" });
  expect(req).toMatchObject({ ok: true, status: "pending" });
  const requestId = await t.run(async (ctx) => {
    const row = await ctx.db
      .query("accessRequests")
      .withIndex("by_event_email", (q) =>
        q.eq("eventId", evD.id).eq("email", attendeeKey)
      )
      .unique();
    return row!._id;
  });

  const approved = await admin.mutation(api.waitlist.approve, { requestId });
  expect(approved).toEqual({ reserved: true, alreadyClaimed: false });

  // Visible immediately in listWaivedCooldowns.
  expect(
    (
      await admin.query(api.emails.listWaivedCooldowns, {
        eventId: evD.id,
        paginationOpts: { numItems: 50, cursor: null },
      })
    ).page
  ).toMatchObject([{ email: attendeeKey, recent: 2, waived: true }]);

  // Eligible without cooldown and receives the reserved code.
  expect(await user.query(api.claims.eligibility, { slug: "d" })).not.toHaveProperty("cooldown");
  expect(await user.mutation(api.claims.claim, { slug: "d" })).toMatchObject({
    ok: true,
    code: "d1",
  });
});
