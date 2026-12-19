import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";
import { slugify } from "../lib/slug";
import { mutationError } from "../lib/stripe-form";

const modules = import.meta.glob("../convex/**/*.ts");
const sysAdmin = { subject: "admin", email: "admin@example.com", emailVerified: true };
const organizer = { subject: "org", email: "org@example.com", emailVerified: true };
const stranger = { subject: "str", email: "str@example.com", emailVerified: true };

async function setup() {
  const t = convexTest(schema, modules);
  await t.run((ctx) => ctx.db.insert("admins", { email: sysAdmin.email }));
  const admin = t.withIdentity(sysAdmin);
  const { id } = await admin.mutation(api.events.create, {
    name: "Meetup",
    slug: "meetup",
    description: "Monthly",
  });
  await t.run((ctx) =>
    ctx.db.insert("eventAdmins", { eventId: id, email: organizer.email })
  );
  return { t, admin, id };
}

test.each([
  ["Güngören", "gungoren"],
  ["GU\u0308NGO\u0308REN", "gungoren"],
  ["İstanbul — Iğdır", "istanbul-igdir"],
  ["  São Paulo --- Café 2026! ", "sao-paulo-cafe-2026"],
  ["Łódź, Straße & København", "lodz-strasse-kobenhavn"],
  ["sf-hackathon-2026", "sf-hackathon-2026"],
  ["🎉 !!!", ""],
])("the claim URL preview for %j is %j", (name, expected) => {
  expect(slugify(name)).toBe(expected);
});

test("accented event names generate readable URLs without changing legacy links", async () => {
  const { t, admin } = await setup();
  const name = "Güngören";
  const legacy = await t.run((ctx) => ctx.db.insert("events", { name, slug: "gngren" }));
  const created = await admin.mutation(api.events.create, { name });
  expect(created.slug).toBe("gungoren");
  expect(await t.query(api.events.getBySlug, { slug: "gungoren" })).toMatchObject({
    _id: created.id,
    name,
  });
  expect((await t.query(api.events.getBySlug, { slug: "gngren" }))?._id).toBe(legacy);
});

test("custom URLs use the same folding on create and update, before checking uniqueness", async () => {
  const { admin, id } = await setup();
  const created = await admin.mutation(api.events.create, { name: "Event", slug: "Çeşme" });
  expect(created.slug).toBe("cesme");
  const event = { id, name: "Meetup" };
  await expect(
    admin.mutation(api.events.update, { ...event, slug: "Çeşmé" })
  ).rejects.toThrow('Slug "cesme" is already taken');
  await expect(
    admin.mutation(api.events.update, { ...event, slug: "İzmir" })
  ).resolves.toEqual({ slug: "izmir" });
});

test("an organizer renames the event; the claim URL and other details stay", async () => {
  const { t, id } = await setup();
  const result = await t
    .withIdentity(organizer)
    .mutation(api.events.rename, { id, name: "  Meetup, November  " });
  expect(result).toEqual({ name: "Meetup, November" });
  const event = await t.query(api.events.getBySlug, { slug: "meetup" });
  expect(event).toMatchObject({ name: "Meetup, November", description: "Monthly" });
});

test("a blank name is refused with a readable message", async () => {
  const { t, admin, id } = await setup();
  const error = await admin
    .mutation(api.events.rename, { id, name: "   " })
    .catch((err: unknown) => err);
  expect(mutationError(error, "fallback")).toBe("Enter a name for the event.");
  expect((await t.query(api.events.getBySlug, { slug: "meetup" }))?.name).toBe("Meetup");
});

test("someone who does not manage the event cannot rename it", async () => {
  const { t, id } = await setup();
  await expect(
    t.withIdentity(stranger).mutation(api.events.rename, { id, name: "Hijacked" })
  ).rejects.toThrow();
  await expect(t.mutation(api.events.rename, { id, name: "Hijacked" })).rejects.toThrow();
  expect((await t.query(api.events.getBySlug, { slug: "meetup" }))?.name).toBe("Meetup");
});

test("creating or updating an event cannot claim a reserved static route slug like get-started", async () => {
  const { admin, id } = await setup();
  const created = await admin.mutation(api.events.create, {
    name: "Get Started",
    slug: "get-started",
  });
  expect(created.slug).not.toBe("get-started");
  expect(created.slug).toMatch(/^event-[a-z0-9]+$/);

  const adminNamed = await admin.mutation(api.events.create, {
    name: "Admin",
  });
  expect(adminNamed.slug).toMatch(/^event-[a-z0-9]+$/);

  await expect(
    admin.mutation(api.events.update, {
      id,
      name: "Meetup",
      slug: "get-started",
    })
  ).rejects.toThrow('Slug "get-started" is reserved');

  const wuNamed = await admin.mutation(api.events.create, {
    name: "WU",
    slug: "wu",
  });
  expect(wuNamed.slug).toMatch(/^event-[a-z0-9]+$/);

  await expect(
    admin.mutation(api.events.update, {
      id,
      name: "Meetup",
      slug: "wu",
    })
  ).rejects.toThrow('Slug "wu" is reserved');
});
