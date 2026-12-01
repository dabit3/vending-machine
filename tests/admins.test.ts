import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts");
const identity = {
  subject: "admin-user",
  email: "admin@example.com",
  emailVerified: true,
};

test("an empty allowlist never grants admin access or allows self-enrollment", async () => {
  const t = convexTest(schema, modules);
  const user = t.withIdentity(identity);
  expect(await user.query(api.admins.accessLevel)).toEqual({
    isGlobalAdmin: false,
    hasEventAccess: false,
  });
  await expect(
    user.mutation(api.admins.add, { email: identity.email }),
  ).rejects.toThrow();
  await expect(
    user.mutation(api.events.create, { name: "Unauthorized" }),
  ).rejects.toThrow();
});

test("global access requires a verified, allowlisted email", async () => {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    await ctx.db.insert("admins", { email: identity.email });
  });
  expect(await t.withIdentity(identity).query(api.admins.isAdmin)).toBe(true);
  expect(
    await t
      .withIdentity({ ...identity, email: " ADMIN@example.com " })
      .query(api.admins.isAdmin),
  ).toBe(true);
  for (const emailVerified of [false, undefined]) {
    const user = t.withIdentity({ ...identity, emailVerified });
    expect(await user.query(api.admins.isAdmin)).toBe(false);
    await expect(
      user.mutation(api.events.create, { name: "Unauthorized" }),
    ).rejects.toThrow();
  }
  expect(await t.query(api.admins.isAdmin)).toBe(false);
});

test("event membership does not grant global access", async () => {
  const t = convexTest(schema, modules);
  const eventId = await t.run(async (ctx) => {
    const eventId = await ctx.db.insert("events", {
      name: "Event",
      slug: "event",
    });
    await ctx.db.insert("eventAdmins", { eventId, email: identity.email });
    return eventId;
  });
  const user = t.withIdentity(identity);
  expect(await user.query(api.admins.accessLevel)).toEqual({
    isGlobalAdmin: false,
    hasEventAccess: true,
  });
  await expect(
    user.query(api.events.get, { id: eventId }),
  ).resolves.toMatchObject({ name: "Event" });
  await expect(
    user.mutation(api.events.create, { name: "Unauthorized" }),
  ).rejects.toThrow();
  await expect(
    user.mutation(api.admins.add, { email: identity.email }),
  ).rejects.toThrow();
});

test("canManageEvent checks per-event access without throwing on unauthorized or invalid IDs", async () => {
  const t = convexTest(schema, modules);
  const { eventA, eventB } = await t.run(async (ctx) => {
    const eventA = await ctx.db.insert("events", { name: "Event A", slug: "a" });
    const eventB = await ctx.db.insert("events", { name: "Event B", slug: "b" });
    await ctx.db.insert("admins", { email: "global@example.com" });
    await ctx.db.insert("eventAdmins", { eventId: eventA, email: identity.email });
    return { eventA, eventB };
  });

  // Unauthenticated caller gets allowed: false instead of throwing Server Error.
  expect(
    await t.query(api.admins.canManageEvent, { eventId: eventA }),
  ).toEqual({ allowed: false, invalidId: false });

  // Event-only organizer is allowed on their own event and denied cleanly on another.
  const organizer = t.withIdentity(identity);
  expect(
    await organizer.query(api.admins.canManageEvent, { eventId: eventA }),
  ).toEqual({ allowed: true, invalidId: false });
  expect(
    await organizer.query(api.admins.canManageEvent, { eventId: eventB }),
  ).toEqual({ allowed: false, invalidId: false });

  // Malformed event IDs return invalidId: true without throwing validation errors.
  expect(
    await organizer.query(api.admins.canManageEvent, { eventId: "not-a-valid-id" }),
  ).toEqual({ allowed: false, invalidId: true });

  // Global admin is allowed on every valid event.
  const globalAdmin = t.withIdentity({
    subject: "global-admin",
    email: "global@example.com",
    emailVerified: true,
  });
  expect(
    await globalAdmin.query(api.admins.canManageEvent, { eventId: eventB }),
  ).toEqual({ allowed: true, invalidId: false });
});

test("canManageEventBySlug checks per-event access without throwing or leaking unknown slugs", async () => {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    const eventA = await ctx.db.insert("events", { name: "Event A", slug: "event-a" });
    await ctx.db.insert("events", { name: "Event B", slug: "event-b" });
    await ctx.db.insert("admins", { email: "global@example.com" });
    await ctx.db.insert("eventAdmins", { eventId: eventA, email: identity.email });
  });

  // Unauthenticated callers get allowed: false without throwing or distinguishing missing slugs.
  expect(
    await t.query(api.admins.canManageEventBySlug, { slug: "event-a" }),
  ).toEqual({ allowed: false, notFound: false });
  expect(
    await t.query(api.admins.canManageEventBySlug, { slug: "does-not-exist" }),
  ).toEqual({ allowed: false, notFound: false });

  // Event-only organizer is allowed on their own event, and denied cleanly on other/missing slugs.
  const organizer = t.withIdentity(identity);
  expect(
    await organizer.query(api.admins.canManageEventBySlug, { slug: "event-a" }),
  ).toEqual({ allowed: true, notFound: false });
  expect(
    await organizer.query(api.admins.canManageEventBySlug, { slug: "event-b" }),
  ).toEqual({ allowed: false, notFound: false });
  expect(
    await organizer.query(api.admins.canManageEventBySlug, { slug: "does-not-exist" }),
  ).toEqual({ allowed: false, notFound: false });

  // Global admin is allowed on every existing slug and sees notFound: true for missing slugs.
  const globalAdmin = t.withIdentity({
    subject: "global-admin",
    email: "global@example.com",
    emailVerified: true,
  });
  expect(
    await globalAdmin.query(api.admins.canManageEventBySlug, { slug: "event-b" }),
  ).toEqual({ allowed: true, notFound: false });
  expect(
    await globalAdmin.query(api.admins.canManageEventBySlug, { slug: "does-not-exist" }),
  ).toEqual({ allowed: false, notFound: true });
});
