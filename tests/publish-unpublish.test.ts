import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts");

const adminIdentity = {
  subject: "admin-1",
  email: "admin@example.com",
  emailVerified: true,
};

const eventAdminIdentity = {
  subject: "event-admin-1",
  email: "organizer@example.com",
  emailVerified: true,
};

const attendeeIdentity = {
  subject: "attendee-1",
  email: "alice@acme.com",
  emailVerified: true,
};

const otherAttendeeIdentity = {
  subject: "attendee-2",
  email: "bob@acme.com",
  emailVerified: true,
};

async function setup() {
  const t = convexTest(schema, modules);
  await t.run((ctx) => ctx.db.insert("admins", { email: adminIdentity.email }));
  const admin = t.withIdentity(adminIdentity);
  const created = await admin.mutation(api.events.create, {
    name: "Acme Launch",
    allowedDomains: ["acme.com"],
    codeBlocks: [{ codes: ["CODE-1", "CODE-2"] }],
  });
  await admin.mutation(api.eventAdmins.add, {
    eventId: created.id,
    email: eventAdminIdentity.email,
  });
  return {
    t,
    admin,
    eventAdmin: t.withIdentity(eventAdminIdentity),
    alice: t.withIdentity(attendeeIdentity),
    bob: t.withIdentity(otherAttendeeIdentity),
    event: created,
  };
}

test("unpublishing hides an event from public visitors and blocks new claims without deleting data", async () => {
  const { t, admin, eventAdmin, alice, bob, event } = await setup();

  // Alice claims a code while published.
  const firstClaim = await alice.mutation(api.claims.claim, {
    slug: event.slug,
    name: "Alice",
  });
  expect(firstClaim).toMatchObject({ ok: true });
  if (!firstClaim.ok) throw new Error("expected first claim to succeed");
  const aliceCode = firstClaim.code;

  // Create a walk-up self-claim token while published.
  const walkUp = await admin.mutation(api.claims.createWalkUpToken, {
    eventId: event.id,
  });
  expect(walkUp.ok).toBe(true);
  if (!walkUp.ok) throw new Error("expected token");

  // Alice and the organizer star the event while published.
  await alice.mutation(api.favorites.set, {
    eventId: event.id,
    favorite: true,
  });
  await eventAdmin.mutation(api.favorites.set, {
    eventId: event.id,
    favorite: true,
  });

  // Event admin unpublishes the event.
  expect(
    await eventAdmin.mutation(api.events.setPublished, {
      id: event.id,
      published: false,
    }),
  ).toEqual({ published: false });

  // Admin queries reflect unpublished state.
  const adminEvent = await admin.query(api.events.get, { id: event.id });
  expect(adminEvent?.unpublishedAt).toEqual(expect.any(Number));
  const managed = await admin.query(api.events.listManaged, {});
  expect(managed[0]?.unpublished).toBe(true);

  // Public unauthenticated and non-admin queries return null / not_found.
  expect(await t.query(api.events.getBySlug, { slug: event.slug })).toBeNull();
  expect(
    await bob.query(api.events.getBySlug, { slug: event.slug }),
  ).toBeNull();
  expect(
    await bob.query(api.claims.eligibility, { slug: event.slug }),
  ).toEqual({ eligible: false, reason: "not_found" });

  // Admins can still see and preview the unpublished event.
  const adminPublic = await eventAdmin.query(api.events.getBySlug, {
    slug: event.slug,
  });
  expect(adminPublic).toMatchObject({
    slug: event.slug,
    viewerIsAdmin: true,
    unpublished: true,
  });
  expect(
    await eventAdmin.query(api.claims.eligibility, {
      slug: event.slug,
      preview: true,
    }),
  ).toMatchObject({ eligible: true, preview: true });

  // All claim and waitlist paths are blocked while unpublished.
  expect(
    await bob.mutation(api.claims.claim, { slug: event.slug, name: "Bob" }),
  ).toEqual({ ok: false, error: "This event is currently unpublished." });
  expect(
    await t.mutation(api.claims.claimByDomainEmail, {
      slug: event.slug,
      email: "bob@acme.com",
    }),
  ).toEqual({ ok: false, error: "This event is currently unpublished." });
  expect(
    await bob.mutation(api.waitlist.requestAccess, { slug: event.slug }),
  ).toEqual({ ok: false, error: "This event is currently unpublished." });
  expect(
    await t.query(api.claims.getWalkUpToken, { token: walkUp.token }),
  ).toMatchObject({ status: "revoked" });
  expect(
    await admin.query(api.claims.getWalkUpTokenStatus, { token: walkUp.token }),
  ).toMatchObject({ status: "revoked" });
  expect(
    await admin.mutation(api.claims.createWalkUpToken, { eventId: event.id }),
  ).toMatchObject({ ok: false, reason: "unpublished" });
  expect(
    await t.mutation(api.claims.redeemWalkUpToken, {
      token: walkUp.token,
      email: "bob@acme.com",
    }),
  ).toMatchObject({ ok: false, reason: "revoked" });

  // Non-admins cannot self-enroll via markInstructionsRead while unpublished.
  await bob.mutation(api.claims.markInstructionsRead, { slug: event.slug });
  const bobEmailRow = await t.run((ctx) =>
    ctx.db
      .query("emails")
      .withIndex("by_event_email", (q) =>
        q.eq("eventId", event.id).eq("email", "bob@acme.com"),
      )
      .unique(),
  );
  expect(bobEmailRow).toBeNull();

  // Previously claimed code stays intact in Alice's codes, while the
  // unpublished event is hidden from attendee "Your events" and "Starred"
  // lists (managers still keep their starred admin link).
  const myCodes = await alice.query(api.codes.mine, {});
  expect(myCodes).toHaveLength(1);
  expect(myCodes?.[0]?.code).toBe(aliceCode);
  expect(await alice.query(api.events.mine, {})).toEqual([]);
  expect(await alice.query(api.favorites.mine, {})).toEqual([]);
  expect(await eventAdmin.query(api.favorites.mine, {})).toMatchObject([
    { _id: event.id, manages: true },
  ]);

  // Re-publishing restores public access, claiming, and walk-up tokens.
  expect(
    await admin.mutation(api.events.setPublished, {
      id: event.id,
      published: true,
    }),
  ).toEqual({ published: true });

  expect(await alice.query(api.events.mine, {})).toMatchObject([
    { _id: event.id },
  ]);
  expect(await alice.query(api.favorites.mine, {})).toMatchObject([
    { _id: event.id, manages: false },
  ]);

  const republished = await t.query(api.events.getBySlug, { slug: event.slug });
  expect(republished).toMatchObject({ slug: event.slug, unpublished: false });
  const bobClaim = await bob.mutation(api.claims.claim, {
    slug: event.slug,
    name: "Bob",
  });
  expect(bobClaim).toMatchObject({ ok: true });
  if (!bobClaim.ok) throw new Error("expected bob claim to succeed");
  expect(bobClaim.code).not.toBe(aliceCode);

  const logs = await admin.query(api.auditLog.list, { eventId: event.id });
  const actions = logs.map((l) => l.action);
  expect(actions).toContain("event_unpublished");
  expect(actions).toContain("event_published");
});

test("non-admins cannot publish or unpublish an event", async () => {
  const { alice, event } = await setup();
  await expect(
    alice.mutation(api.events.setPublished, {
      id: event.id,
      published: false,
    }),
  ).rejects.toThrow();
});
