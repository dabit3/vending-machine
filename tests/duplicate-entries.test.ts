import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { claimHistory } from "../convex/claimCooldown";
import schema from "../convex/schema";
import { fileToItems } from "../lib/spreadsheet";

const modules = import.meta.glob("../convex/**/*.ts");
const owner = { subject: "admin", email: "admin@example.com", emailVerified: true };
const winner = { subject: "winner", email: "winner@example.com", emailVerified: true };
const slug = "giveaway";
const stock = Array.from({ length: 25 }, (_, i) => `TEST-${i}`);

vi.mock("read-excel-file/browser", () => ({
  default: async () => [
    { sheet: "Day 1", data: [["handle"], ["@Winner"], ["winner"]] },
    { sheet: "Day 2", data: [["handle"], ["x.com/winner"]] },
  ],
}));

beforeEach(() => {
  vi.stubEnv("RESEND_API_KEY", undefined);
});
afterEach(() => vi.unstubAllEnvs());

async function setup(identity: "email" | "x" = "email", enabled = true) {
  const t = convexTest(schema, modules);
  await t.run((ctx) => ctx.db.insert("admins", { email: owner.email }));
  const admin = t.withIdentity(owner);
  const { id: eventId } = await admin.mutation(api.events.create, {
    name: "Giveaway",
    slug,
    identity,
    countDuplicateEntries: enabled || undefined,
  });
  const user = t.withIdentity(winner);
  if (identity === "x") {
    await t.mutation(internal.xAccounts.store, {
      clerkUserId: winner.subject,
      handle: "@winner",
    });
  }
  const add = (emails: string[]) => admin.mutation(api.emails.add, { eventId, emails });
  const addCodes = (codes: string[], codeType?: string) =>
    admin.mutation(api.codes.add, { eventId, codes, codeType });
  const claim = (codeType?: string) => user.mutation(api.claims.claim, { slug, codeType });
  const inventory = () => admin.query(api.codes.list, { eventId });
  return { t, admin, user, eventId, add, addCodes, claim, inventory };
}

test.each(["email", "x"] as const)(
  "ten repeated %s entries pay ten distinct codes once, even with spare stock",
  async (identity) => {
    const { t, admin, eventId, user, add, addCodes, claim, inventory } = await setup(identity);
    const key = identity === "x" ? "@winner" : winner.email;
    const raw = identity === "x" ? "https://x.com/Winner" : "Winner@Example.com";
    const file = new File([[identity, ...Array(10).fill(raw)].join("\n")], "winners.csv");
    const kind = identity === "x" ? "handles" : "emails";
    expect(await fileToItems(file, kind)).toEqual([key]);
    const entries = await fileToItems(file, kind, true);
    expect(entries).toEqual(Array(10).fill(key));
    expect(await add(entries)).toMatchObject({ added: 10, skipped: 0 });
    expect(await admin.query(api.emails.list, { eventId })).toMatchObject([
      { email: key, entryCount: 10 },
    ]);
    expect(await admin.query(api.emails.summary, { eventId })).toMatchObject({
      total: 1, totalEntries: 10,
    });
    await addCodes(stock);
    expect(await user.query(api.claims.eligibility, { slug })).toMatchObject({ entryCount: 10 });
    const first = await claim();
    if (!first.ok) throw new Error(first.error);
    expect(first.alreadyClaimed).toBe(false);
    expect(first.codes).toHaveLength(10);
    expect(new Set(first.codes.map((c) => c.code)).size).toBe(10);
    expect(await claim()).toEqual({ ...first, alreadyClaimed: true });
    expect(await user.query(api.claims.eligibility, { slug })).toMatchObject({
      claimedCodes: first.codes,
    });
    const codes = await inventory();
    expect(codes.filter((c) => c.claimedBy === key)).toHaveLength(10);
    expect(codes.filter((c) => !c.claimedBy)).toHaveLength(15);
    expect(await t.run((ctx) => claimHistory(ctx, key))).toMatchObject({ total: 10, recent: 1 });
  }
);

test("repeated columns in one spreadsheet row are not extra entries", async () => {
  const emails = new File([
    "email,confirmation\nwinner@example.com,WINNER@example.com\nwinner@example.com,other@example.com",
  ], "list.csv");
  expect(await fileToItems(emails, "emails", true)).toEqual([
    winner.email, winner.email, "other@example.com",
  ]);
  const handles = new File(["@Winner,x.com/winner\n@winner,@other"], "list.csv");
  expect(await fileToItems(handles, "handles", true)).toEqual(["@winner", "@winner", "@other"]);
});

test("XLSX imports preserve entries within and across sheets only when opted in", async () => {
  const file = new File([], "participants.xlsx");
  expect(await fileToItems(file, "handles", true)).toEqual(Array(3).fill("@winner"));
  expect(await fileToItems(file, "handles")).toEqual(["@winner"]);
  const codes = new File(["code\nA\nA\nB"], "codes.csv");
  expect(await fileToItems(codes, "codes", true)).toEqual(["A", "B"]);
});

test.each(["email", "x"] as const)(
  "ordinary %s lists still skip repeats within and across uploads",
  async (identity) => {
    const { add, addCodes, claim } = await setup(identity, false);
    const key = identity === "x" ? "@winner" : winner.email;
    expect(await add(Array(10).fill(key))).toMatchObject({ added: 1, skipped: 9 });
    expect(await add([key.toUpperCase()])).toMatchObject({ added: 0, skipped: 1 });
    await addCodes(stock);
    const result = await claim();
    if (!result.ok) throw new Error(result.error);
    expect(result.codes).toHaveLength(1);
    expect(await claim()).toEqual({ ...result, alreadyClaimed: true });
  }
);

test("separate uploads and concurrent retries only pay the outstanding entries", async () => {
  const { add, addCodes, claim, inventory, user } = await setup("x");
  await add(["Winner", "@WINNER"]);
  await add(["x.com/winner"]);
  await addCodes(stock);
  const [first, retry] = await Promise.all([claim(), claim()]);
  if (!first.ok || !retry.ok) throw new Error("Claim failed");
  expect(first.codes).toHaveLength(3);
  expect(retry.codes).toEqual(first.codes);
  await add(["@winner", "winner"]);
  expect(await user.query(api.claims.eligibility, { slug })).toMatchObject({ pendingEntries: 2 });
  const more = await claim();
  if (!more.ok) throw new Error(more.error);
  expect(more.codes).toHaveLength(5);
  expect(more.codes).toEqual(expect.arrayContaining(first.codes));
  expect(await claim()).toEqual({ ...more, alreadyClaimed: true });
  expect((await inventory()).filter((c) => c.claimedBy)).toHaveLength(5);
});

test("a short block pays nothing, respecting expiry and other people's reservations", async () => {
  const { t, add, addCodes, claim, inventory } = await setup();
  await add(Array(3).fill(winner.email));
  await addCodes(["HELD", "OTHER", "OLD", "OPEN"], "Pro");
  await addCodes(["M1", "M2", "M3"], "Max");
  const [held, other, old] = await inventory();
  await t.run(async (ctx) => {
    await ctx.db.patch(held._id, { reservedFor: winner.email });
    await ctx.db.patch(other._id, { reservedFor: "other@example.com" });
    await ctx.db.patch(old._id, { expiresAt: Date.now() - 1000 });
  });
  expect(await claim("Pro")).toMatchObject({ ok: false, error: expect.stringContaining("Not enough") });
  expect((await inventory()).some((c) => c.claimedBy)).toBe(false);
  await addCodes(["EXTRA"], "Pro");
  const result = await claim("Pro");
  if (!result.ok) throw new Error(result.error);
  expect(result.codes.map((c) => c.code).sort()).toEqual(["EXTRA", "HELD", "OPEN"]);
  expect(await claim("Max")).toEqual({ ...result, alreadyClaimed: true });
});

test("cross-event review keeps all entries but grants none before approval", async () => {
  const { admin, add, eventId, addCodes, claim } = await setup();
  const past = await admin.mutation(api.events.create, { name: "Past" });
  await admin.mutation(api.emails.add, { eventId: past.id, emails: [winner.email] });
  await addCodes(stock);
  expect(await add([winner.email, winner.email])).toMatchObject({ flagged: 2 });
  expect(await add([winner.email])).toMatchObject({ flagged: 1 });
  expect(await claim()).toMatchObject({ ok: false });
  const { entries } = await admin.query(api.emails.listFlagged, { eventId });
  expect(entries).toMatchObject([{ email: winner.email, entryCount: 3 }]);
  await admin.mutation(api.emails.approveFlagged, { id: entries[0]._id });
  const result = await claim();
  if (!result.ok) throw new Error(result.error);
  expect(result.codes).toHaveLength(3);
});

test("approving an access request retains all the flagged entries and uses the reservation", async () => {
  const { admin, user, add, eventId, addCodes, claim, inventory } = await setup("x");
  const past = await admin.mutation(api.events.create, { name: "Past", identity: "x" });
  await admin.mutation(api.emails.add, { eventId: past.id, emails: ["winner"] });
  await addCodes(stock);
  expect(await add(["winner", "@WINNER"])).toMatchObject({ flagged: 2 });
  await user.mutation(api.waitlist.requestAccess, { slug });
  const { page } = await admin.query(api.waitlist.listRequests, {
    eventId, paginationOpts: { numItems: 10, cursor: null },
  });
  await admin.mutation(api.waitlist.approve, { requestId: page[0]._id });
  const held = (await inventory()).find((c) => c.reservedFor === "@winner");
  expect(held).toBeDefined();
  const result = await claim();
  if (!result.ok) throw new Error(result.error);
  expect(result.codes).toHaveLength(2);
  expect(result.codes.map((c) => c.code)).toContain(held?.code);
});

test("waitlist approvals cannot split the last prize between two winners", async () => {
  const { t, admin, user, add, eventId, addCodes, claim, inventory } = await setup("x");
  const other = t.withIdentity({ subject: "other" });
  await t.mutation(internal.xAccounts.store, { clerkUserId: "other", handle: "@other" });
  await user.mutation(api.waitlist.requestAccess, { slug });
  await other.mutation(api.waitlist.requestAccess, { slug });
  const { page } = await admin.query(api.waitlist.listRequests, {
    eventId, paginationOpts: { numItems: 10, cursor: null },
  });
  await add(["winner", "winner", "other", "other"]);
  await addCodes(["A", "B"]);
  for (const key of ["@winner", "@other"]) {
    const requestId = page.find((row) => row.email === key)!._id;
    expect(await admin.mutation(api.waitlist.approve, { requestId })).toMatchObject({
      reserved: key === "@winner",
    });
  }
  expect((await inventory()).map((c) => c.reservedFor)).toEqual(["@winner", "@winner"]);
  expect(await other.mutation(api.claims.claim, { slug })).toMatchObject({ ok: false });
  expect(await claim()).toMatchObject({ ok: true, codes: [{ code: "A" }, { code: "B" }] });
});

test("multiple entries require an eligible, verified identity", async () => {
  const { t, admin, eventId, add, addCodes, claim, inventory } = await setup();
  await add([winner.email, winner.email]);
  await addCodes(stock);
  const unverified = t.withIdentity({ ...winner, emailVerified: false });
  expect(await unverified.mutation(api.claims.claim, { slug })).toMatchObject({ ok: false });
  const [row] = await admin.query(api.emails.list, { eventId });
  await admin.mutation(api.emails.setBlocked, { id: row._id, blocked: true });
  expect(await claim()).toMatchObject({ ok: false });
  await admin.mutation(api.emails.setBlocked, { id: row._id, blocked: false });
  await admin.mutation(api.blacklist.add, { email: winner.email });
  expect(await claim()).toMatchObject({ ok: false });
  expect((await inventory()).some((c) => c.claimedBy)).toBe(false);
});

test("a booth QR cannot collect a prize by typing a winner's address; staff can dispense it", async () => {
  const { t, admin, eventId, add, addCodes, claim } = await setup();
  await add([winner.email, winner.email]);
  await addCodes(stock);
  const qr = await admin.mutation(api.claims.createWalkUpToken, { eventId });
  if (!qr.ok) throw new Error(qr.error);
  expect(await t.mutation(api.claims.redeemWalkUpToken, {
    token: qr.token, email: winner.email,
  })).toMatchObject({ ok: false, reason: "sign_in_required" });
  const result = await admin.mutation(api.claims.walkUpDispense, { eventId, email: winner.email });
  if (!result.ok) throw new Error("Staff claim failed");
  expect(result.codes).toHaveLength(2);
  expect(await claim()).toMatchObject({ ok: true, alreadyClaimed: true, codes: result.codes });
});

test("staff must confirm the original block before dispensing additional entries", async () => {
  const { admin, add, addCodes, eventId, claim, inventory } = await setup();
  await add([winner.email]);
  await addCodes(["P1", "P2"], "Pro");
  await addCodes(["M1", "M2"], "Max");
  expect(await claim("Pro")).toMatchObject({ ok: true });
  await add([winner.email]);
  const dispense = (codeType: string) =>
    admin.mutation(api.claims.walkUpDispense, { eventId, email: winner.email, codeType });
  expect(await dispense("Max")).toMatchObject({ ok: false, reason: "wrong_block" });
  expect((await inventory()).filter((c) => c.claimedBy)).toHaveLength(1);
  expect(await dispense("Pro")).toMatchObject({
    ok: true, codes: [{ codeType: "Pro" }, { codeType: "Pro" }],
  });
});

test("only system admins can create per-entry events, with no open access or block multiplier", async () => {
  const { t, admin, eventId, user } = await setup();
  await t.run((ctx) => ctx.db.insert("eventAdmins", { eventId, email: winner.email }));
  const args = { name: "Other", countDuplicateEntries: true };
  await expect(user.mutation(api.events.create, args)).rejects.toThrow("Not an admin");
  await expect(admin.mutation(api.events.create, { ...args, dynamic: true })).rejects.toThrow("participant list");
  await expect(admin.mutation(api.events.create, {
    ...args, allowedDomains: ["example.com"],
  })).rejects.toThrow("participant list");
  await expect(admin.mutation(api.events.create, { ...args, claimMode: "all" })).rejects.toThrow("one code per entry");
  await expect(user.mutation(api.events.setClaimMode, { id: eventId, claimMode: "all" })).rejects.toThrow("one code per list entry");
  await expect(user.mutation(api.events.update, {
    id: eventId, name: "Giveaway", slug, dynamic: true,
  })).rejects.toThrow("participant list");
});
