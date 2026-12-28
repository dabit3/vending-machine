import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts");
const adminIdentity = {
  subject: "admin",
  email: "admin@example.com",
  emailVerified: true,
};
const eventAdminIdentity = {
  subject: "event-admin",
  email: "helper@example.com",
  emailVerified: true,
};

async function setup() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    await ctx.db.insert("admins", { email: "admin@example.com" });
    const listed = await ctx.db.insert("events", { name: "Listed", slug: "listed" });
    const claimed = await ctx.db.insert("events", { name: "Claimed", slug: "claimed" });
    const other = await ctx.db.insert("events", { name: "Other", slug: "other" });
    const xEvent = await ctx.db.insert("events", {
      name: "X event",
      slug: "x-event",
      identity: "x",
    });
    await ctx.db.insert("emails", { eventId: listed, email: "ada@example.com" });
    await ctx.db.insert("emails", { eventId: claimed, email: "ada@example.com" });
    await ctx.db.insert("codes", {
      eventId: claimed,
      code: "CODE-1",
      claimedBy: "ada@example.com",
      claimedAt: 1,
    });
    await ctx.db.insert("emails", { eventId: other, email: "someone@example.com" });
    await ctx.db.insert("accessRequests", {
      eventId: other,
      email: "ada@example.com",
      status: "pending",
    });
    await ctx.db.insert("emails", { eventId: xEvent, email: "@ada" });
    await ctx.db.insert("eventAdmins", { eventId: listed, email: "helper@example.com" });
    return { listed, claimed, other, xEvent };
  });
  return { t, ids };
}

test("system admins find every event an email appears on, case-insensitively", async () => {
  const { t } = await setup();
  const admin = t.withIdentity(adminIdentity);
  const found = await admin.query(api.events.searchByAttendee, {
    query: "  Ada@Example.com ",
  });
  expect(found?.key).toBe("ada@example.com");
  const byName = Object.fromEntries(
    (found?.results ?? []).map((r) => [r.name, r])
  );
  expect(Object.keys(byName).sort()).toEqual(["Claimed", "Listed", "Other"]);
  expect(byName.Listed).toMatchObject({ participant: true, flagged: false });
  expect(byName.Listed.claimedCode).toBeUndefined();
  expect(byName.Claimed).toMatchObject({ participant: true, claimedCode: "CODE-1" });
  expect(byName.Other).toMatchObject({ participant: false, accessRequest: "pending" });
});

test("X handles are searchable in any accepted form", async () => {
  const { t } = await setup();
  const admin = t.withIdentity(adminIdentity);
  for (const query of ["@ADA", "ada", "https://x.com/ada", "https://twitter.com/@Ada"]) {
    const found = await admin.query(api.events.searchByAttendee, { query });
    expect(found?.key).toBe("@ada");
    expect(found?.results.map((r) => r.name)).toEqual(["X event"]);
  }
});

test.each([
  ["exact", "guest123@gmail.com", "  Guest123@Gmail.com "],
  ["registered alias", "gu.est123+conf@googlemail.com", "guest123@gmail.com"],
  ["searched alias", "guest123@gmail.com", "gu.est123+conf@googlemail.com"],
  ["custom domain tag", "guest+conf@example.com", "guest@example.com"],
])(
  "both global searches find an unclaimed registration: %s",
  async (_, email, query) => {
    const { t, ids } = await setup();
    const admin = t.withIdentity(adminIdentity);
    const result = await admin.mutation(api.emails.add, {
      eventId: ids.listed,
      emails: [email],
    });
    expect(result.added).toBe(1);
    const list = await admin.query(api.emails.listPage, {
      eventId: ids.listed,
      search: email,
      paginationOpts: { cursor: null, numItems: 10 },
    });
    expect(list.page).toMatchObject([{ email, claimed: false }]);
    const dashboard = await admin.query(api.events.searchByAttendee, { query });
    const history = await admin.query(api.emails.searchAttendees, { query });
    expect(dashboard?.results).toMatchObject([
      { _id: ids.listed, participant: true },
    ]);
    if (email !== query.trim().toLowerCase()) {
      expect(dashboard?.results[0].matchedEmail).toBe(email);
    }
    expect(history.attendees).toMatchObject([
      { email, events: [{ id: ids.listed, eligible: true, claimedAt: null }] },
    ]);
  },
);

test("exact registrations, aliases and claim-only rows keep separate statuses and permissions", async () => {
  const { t, ids } = await setup();
  const query = "ada@example.com";
  const alias = "ada+conf@example.com";
  await t.run(async (ctx) => {
    await ctx.db.patch(ids.listed, { countDuplicateEntries: true });
    await ctx.db.patch(ids.other, { countDuplicateEntries: true });
    await ctx.db.insert("emails", {
      eventId: ids.listed,
      email: alias,
      canonicalEmail: query,
      entryCount: 2,
      blockedAt: 1,
    });
    await ctx.db.insert("codes", {
      eventId: ids.listed,
      code: "PRIZE",
      claimedBy: alias,
      claimedByCanonical: query,
      claimedAt: 3,
    });
    await ctx.db.insert("codes", {
      eventId: ids.other,
      code: "CLAIM",
      claimedBy: alias,
      claimedByCanonical: query,
      claimedAt: 2,
    });
  });
  const admin = t.withIdentity(adminIdentity);
  const dashboard = await admin.query(api.events.searchByAttendee, { query });
  const byId = new Map(dashboard?.results.map((r) => [r._id, r]));
  expect(byId.get(ids.listed)).toMatchObject({
    participant: true,
    blocked: false,
    entryProgress: { total: 1, claimed: 0, pending: 1 },
    otherMatches: [{
      matchedEmail: alias,
      blocked: true,
      entryProgress: { total: 2, claimed: 1, pending: 1 },
    }],
  });
  expect(byId.get(ids.other)).toMatchObject({
    accessRequest: "pending",
    participant: false,
    otherMatches: [
      { matchedEmail: alias, claimedCode: "CLAIM", participant: false },
    ],
  });
  expect(byId.get(ids.other)?.entryProgress).toBeUndefined();
  expect(byId.get(ids.other)?.otherMatches[0].entryProgress).toBeUndefined();
  expect(byId.get(ids.claimed)?.entryProgress).toBeUndefined();
  const history = await admin.query(api.emails.searchAttendees, { query });
  expect(history.attendees.map((r) => r.email)).toEqual([query, alias]);
  const [exact, tagged] = history.attendees.map((r) =>
    new Map(r.events.map((e) => [e.id, e])),
  );
  expect(exact.get(ids.listed)?.entryProgress).toEqual({ total: 1, claimed: 0, pending: 1 });
  expect(tagged.get(ids.listed)?.entryProgress).toEqual({ total: 2, claimed: 1, pending: 1 });
  expect(exact.get(ids.claimed)?.claimedAt).toBe(1);
  expect(exact.get(ids.claimed)?.entryProgress).toBeUndefined();
  expect(exact.has(ids.other)).toBe(false);
  expect(tagged.get(ids.other)).toMatchObject({ eligible: false, claimedAt: 2 });
  expect(tagged.get(ids.other)?.entryProgress).toBeUndefined();
  const helper = t.withIdentity(eventAdminIdentity);
  const scoped = await helper.query(api.events.searchByAttendee, { query });
  expect(scoped?.results).toMatchObject([
    { _id: ids.listed, otherMatches: [{ matchedEmail: alias }] },
  ]);
  await expect(
    helper.query(api.emails.searchAttendees, { query }),
  ).rejects.toThrow();
});

test("full aliases find legacy addresses without changing partial prefix matching", async () => {
  const { t, ids } = await setup();
  const admin = t.withIdentity(adminIdentity);
  const query = "ada+tag@example.com";
  const dashboard = await admin.query(api.events.searchByAttendee, { query });
  expect(dashboard?.results.map((r) => r.name).sort()).toEqual([
    "Claimed",
    "Listed",
  ]);
  const history = await admin.query(api.emails.searchAttendees, { query });
  expect(history.attendees).toMatchObject([{ email: "ada@example.com" }]);
  const partial = await admin.query(api.emails.searchAttendees, {
    query: "ada+tag@",
  });
  expect(partial.attendees).toEqual([]);
  const prefix = await admin.query(api.emails.searchAttendees, {
    query: "ADA@",
  });
  expect(prefix.attendees[0].events.map((r) => r.id)).toContain(ids.claimed);
});

test("pending duplicate review is not an eligible registration", async () => {
  const { t, ids } = await setup();
  const admin = t.withIdentity(adminIdentity);
  const query = "pending@example.com";
  await admin.mutation(api.emails.add, {
    eventId: ids.listed,
    emails: [query],
  });
  const duplicate = await admin.mutation(api.emails.add, {
    eventId: ids.other,
    emails: [query],
  });
  expect(duplicate).toMatchObject({ added: 0, flagged: 1 });
  const dashboard = await admin.query(api.events.searchByAttendee, { query });
  const history = await admin.query(api.emails.searchAttendees, { query });
  expect(dashboard?.results.find((r) => r._id === ids.other)).toMatchObject({
    participant: false,
    flagged: true,
  });
  expect(history.attendees).toMatchObject([
    { email: query, events: [{ id: ids.listed }] },
  ]);
});

test("many aliases cannot displace the exact match from history", async () => {
  const { t, ids } = await setup();
  const admin = t.withIdentity(adminIdentity);
  const query = "guest@example.com";
  const aliases = Array.from(
    { length: 21 },
    (_, i) => `guest+${i}@example.com`,
  );
  await admin.mutation(api.emails.add, {
    eventId: ids.listed,
    emails: [...aliases, query],
  });
  const history = await admin.query(api.emails.searchAttendees, { query });
  expect(history.hasMore).toBe(true);
  expect(history.attendees[0].email).toBe(query);
});

test("event admins only see matches in events they manage", async () => {
  const { t } = await setup();
  const helper = t.withIdentity(eventAdminIdentity);
  const found = await helper.query(api.events.searchByAttendee, {
    query: "ada@example.com",
  });
  expect(found?.results.map((r) => r.name)).toEqual(["Listed"]);
});

test("invalid queries and anonymous callers get no results", async () => {
  const { t } = await setup();
  expect(
    await t.withIdentity(adminIdentity).query(api.events.searchByAttendee, {
      query: "not an email",
    })
  ).toBeNull();
  expect(
    await t.query(api.events.searchByAttendee, { query: "ada@example.com" })
  ).toBeNull();
  const stranger = t.withIdentity({
    subject: "s",
    email: "stranger@example.com",
    emailVerified: true,
  });
  expect(
    await stranger.query(api.events.searchByAttendee, { query: "ada@example.com" })
  ).toEqual({ key: "ada@example.com", results: [] });
});

test("history includes blocked rows and blacklist rejections, past events too", async () => {
  const { t, ids } = await setup();
  const past = await t.run(async (ctx) => {
    const past = await ctx.db.insert("events", {
      name: "Past",
      slug: "past",
      eventDate: "2020-01-01",
    });
    const rejected = await ctx.db.insert("events", { name: "Rejected", slug: "rejected" });
    await ctx.db.insert("emails", {
      eventId: past,
      email: "ada@example.com",
      blockedAt: 1,
    });
    await ctx.db.insert("blacklistedEmails", { email: "ada@example.com" });
    await ctx.db.insert("blacklistHits", { eventId: rejected, email: "ada@example.com" });
    await ctx.db.insert("blacklistHits", { eventId: ids.listed, email: "ada@example.com" });
    return past;
  });
  const admin = t.withIdentity(adminIdentity);
  const found = await admin.query(api.events.searchByAttendee, {
    query: "ada@example.com",
  });
  const byName = Object.fromEntries(
    (found?.results ?? []).map((r) => [r.name, r])
  );
  expect(Object.keys(byName).sort()).toEqual([
    "Claimed",
    "Listed",
    "Other",
    "Past",
    "Rejected",
  ]);
  expect(byName.Past).toMatchObject({ _id: past, participant: true, blocked: true });
  expect(byName.Rejected).toMatchObject({
    participant: false,
    blacklistRejected: true,
  });
  expect(byName.Listed).toMatchObject({ blocked: false, blacklistRejected: true });

  const helper = t.withIdentity(eventAdminIdentity);
  const scoped = await helper.query(api.events.searchByAttendee, {
    query: "ada@example.com",
  });
  expect(scoped?.results.map((r) => r.name)).toEqual(["Listed"]);
  expect(scoped?.results[0]).toMatchObject({ blacklistRejected: true });
});
