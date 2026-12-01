import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts");
const adminIdentity = { subject: "admin", email: "admin@example.com", emailVerified: true };
const organizer = { subject: "org", email: "org@example.com", emailVerified: true };
const attendee = { subject: "att", email: "att@example.com", emailVerified: true };
const unverified = { subject: "unv", email: "admin@example.com", emailVerified: false };

async function setup() {
  const t = convexTest(schema, modules);
  await t.run((ctx) => ctx.db.insert("admins", { email: adminIdentity.email }));
  const admin = t.withIdentity(adminIdentity);
  const e1 = await admin.mutation(api.events.create, {
    name: "First",
    slug: "first",
    adminNote: "secret note",
    adminEmails: [organizer.email],
  });
  const e2 = await admin.mutation(api.events.create, {
    name: "Second",
    slug: "second",
    adminEmails: [organizer.email],
  });
  const e3 = await admin.mutation(api.events.create, {
    name: "Third",
    slug: "third",
  });
  const e4 = await admin.mutation(api.events.create, {
    name: "Fourth",
    slug: "fourth",
    adminEmails: [organizer.email],
  });
  const e5 = await admin.mutation(api.events.create, {
    name: "Fifth",
    slug: "fifth",
    adminEmails: [organizer.email],
  });
  await admin.mutation(api.emails.add, { eventId: e5.id, emails: [attendee.email] });
  return {
    t,
    admin,
    org: t.withIdentity(organizer),
    user: t.withIdentity(attendee),
    unverified: t.withIdentity(unverified),
    ids: { e1: e1.id, e2: e2.id, e3: e3.id, e4: e4.id, e5: e5.id },
  };
}

test("global admins get the 3 latest unarchived unstarred events, newest created first", async () => {
  const { admin, ids } = await setup();

  const initial = await admin.query(api.events.latestManaged, {});
  expect(initial.map((e) => e._id)).toEqual([ids.e5, ids.e4, ids.e3]);

  // Starring one skips it and backfills the next latest event.
  await admin.mutation(api.favorites.set, { eventId: ids.e4, favorite: true });
  const afterStar = await admin.query(api.events.latestManaged, {});
  expect(afterStar.map((e) => e._id)).toEqual([ids.e5, ids.e3, ids.e2]);

  // Archiving one skips it and backfills the next latest event.
  await admin.mutation(api.events.setArchived, { id: ids.e5, archived: true });
  const afterArchive = await admin.query(api.events.latestManaged, {});
  expect(afterArchive.map((e) => e._id)).toEqual([ids.e3, ids.e2, ids.e1]);

  // Internal fields like adminNote are never exposed.
  const first = afterArchive.find((e) => e._id === ids.e1);
  expect(first).toBeDefined();
  expect("adminNote" in first!).toBe(false);
});

test("event admins only see the latest 3 unarchived unstarred events they manage", async () => {
  const { admin, org, ids } = await setup();

  // Organizer manages e1, e2, e4, e5 (not e3).
  const initial = await org.query(api.events.latestManaged, {});
  expect(initial.map((e) => e._id)).toEqual([ids.e5, ids.e4, ids.e2]);

  // Starring e5 excludes it and brings in e1; e3 is never included.
  await org.mutation(api.favorites.set, { eventId: ids.e5, favorite: true });
  const afterStar = await org.query(api.events.latestManaged, {});
  expect(afterStar.map((e) => e._id)).toEqual([ids.e4, ids.e2, ids.e1]);

  // Archiving e4 leaves only e2 and e1.
  await admin.mutation(api.events.setArchived, { id: ids.e4, archived: true });
  const afterArchive = await org.query(api.events.latestManaged, {});
  expect(afterArchive.map((e) => e._id)).toEqual([ids.e2, ids.e1]);
});

test("attendees, unverified emails, and signed-out callers get an empty list", async () => {
  const { t, user, unverified } = await setup();
  expect(await user.query(api.events.latestManaged, {})).toEqual([]);
  expect(await unverified.query(api.events.latestManaged, {})).toEqual([]);
  expect(await t.query(api.events.latestManaged, {})).toEqual([]);
});
