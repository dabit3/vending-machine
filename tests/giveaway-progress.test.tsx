import { convexTest } from "convex-test";
import { getFunctionName, type FunctionReference } from "convex/server";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";
import AttendeeMatchBadges from "../components/AttendeeMatchBadges";
import ManageEvent, { ReclaimConfirmation } from "../components/ManageEvent";
import { AlertDialog } from "../components/ui/alert-dialog";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";
import { mutationError } from "../lib/stripe-form";

const modules = import.meta.glob("../convex/**/*.ts");
const queries = new Map<string, unknown>();
const email = "winner@example.com";
const slug = "giveaway";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("convex/react", () => ({
  useConvex: () => ({}),
  useConvexAuth: () => ({ isAuthenticated: true }),
  useMutation: () => Object.assign(vi.fn(), { withOptimisticUpdate: () => vi.fn() }),
  useQuery: (ref: FunctionReference<"query">) => queries.get(getFunctionName(ref)),
  usePaginatedQuery: (ref: FunctionReference<"query">) => ({
    results: queries.get(getFunctionName(ref)) ?? [],
    status: "Exhausted",
    loadMore: vi.fn(),
  }),
}));

afterEach(() => {
  queries.clear();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function setup(countDuplicateEntries: boolean, codes = ["A", "B", "C", "D", "E", "F"]) {
  vi.stubEnv("RESEND_API_KEY", undefined);
  const t = convexTest(schema, modules);
  const org = t.withIdentity({ subject: "org", email: "org@example.com", emailVerified: true });
  const winner = t.withIdentity({ subject: "winner", email, emailVerified: true });
  const eventId = await t.run(async (ctx) => {
    const id = await ctx.db.insert("events", { name: "Giveaway", slug, countDuplicateEntries });
    await ctx.db.insert("eventAdmins", { eventId: id, email: "org@example.com" });
    return id;
  });
  await org.mutation(api.codes.add, { eventId, codes });
  const add = (emails: string[]) => org.mutation(api.emails.add, { eventId, emails });
  async function claim() {
    const result = await winner.mutation(api.claims.claim, { slug });
    if (!result.ok) throw new Error(result.error);
    return result;
  }
  const list = async (filter: "all" | "claimed" | "unclaimed", search?: string) =>
    (await org.query(api.emails.listPage, {
      eventId, filter, search, paginationOpts: { numItems: 10, cursor: null },
    })).page;
  const summary = () => org.query(api.emails.summary, { eventId });
  async function search(query = email) {
    const found = await org.query(api.events.searchByAttendee, { query });
    const match = found?.results.find((r) => r._id === eventId);
    if (!match) throw new Error("Giveaway missing from search");
    return renderToStaticMarkup(<AttendeeMatchBadges match={match} />)
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }
  async function dashboard() {
    queries.set("admins:canManageEvent", await org.query(api.admins.canManageEvent, { eventId }));
    queries.set("events:get", await org.query(api.events.get, { id: eventId }));
    queries.set("emails:summary", await summary());
    queries.set("emails:listPage", await list("all"));
    const html = renderToStaticMarkup(<ManageEvent id={eventId} />);
    const row = html.match(/<li\b[^>]*>.*?<\/li>/g)?.find((item) => item.includes(email));
    return { html, row: row?.replace(/<[^>]+>/g, " ").trim() };
  }
  return { org, eventId, winner, add, claim, list, summary, search, dashboard };
}

test("a three-code review cannot delete five claims; a fresh review resets all five", async () => {
  const { org, eventId, add, claim, list, summary } = await setup(true, ["SYN-A", "SYN-B", "SYN-C"]);
  const target = { eventId, email };
  const preview = () => org.query(api.claims.reclaimPreview, target);
  const resetLogs = async () => (await org.query(api.auditLog.list, { eventId }))
    .filter((row) => row.action === "allow_reclaim");
  await add([email, email, email]);
  const first = await org.mutation(api.claims.walkUpDispense, target);
  if (!first.ok) throw new Error(first.error);
  await add([email, email]);
  const reviewed = await preview();
  expect(reviewed.codes).toHaveLength(3);
  expect(reviewed.codes.map((c) => c.code)).toEqual((await list("unclaimed"))[0].claimedCodes);
  expect(reviewed.pickupIds).toHaveLength(1);
  expect(JSON.stringify(reviewed)).not.toContain(first.pickupToken);
  const html = renderToStaticMarkup(
    <AlertDialog open>
      <ReclaimConfirmation target={{ ...target, reviewed }} perEntry />
    </AlertDialog>
  );
  expect(html).toContain(`Let ${email} claim again?`);
  expect(html).toContain("permanently deletes all 3 codes");
  expect(html).toContain("never return to the pool");
  expect(html).toContain("pickup links will stop working");
  expect(html).toContain("keep their list entries");
  expect(html).toContain("Delete all 3 codes");
  for (const { code } of reviewed.codes) expect(html).toContain(`<code>${code}</code>`);

  await org.mutation(api.codes.add, { eventId, codes: ["SYN-D", "SYN-E"] });
  const collected = await claim();
  expect(collected.codes).toHaveLength(5);
  const inventory = await org.query(api.codes.list, { eventId });
  const event = await org.query(api.events.get, { id: eventId });
  const error = await org.mutation(api.claims.allowReclaim, { ...target, reviewed })
    .catch((err: unknown) => err);
  expect(mutationError(error, "fallback")).toContain("Nothing was deleted. Reopen Allow re-claim");
  expect(await org.query(api.codes.list, { eventId })).toEqual(inventory);
  expect(await org.query(api.events.get, { id: eventId })).toEqual(event);
  expect(await summary()).toMatchObject({ totalEntries: 5, pendingEntries: 0 });
  expect(await resetLogs()).toEqual([]);
  expect(await claim()).toEqual({ ...collected, alreadyClaimed: true });

  const fresh = await preview();
  expect(fresh.codes).toHaveLength(5);
  expect(fresh.pickupIds).toEqual(reviewed.pickupIds);
  const duplicated = { ...fresh, codes: [fresh.codes[0], ...fresh.codes.slice(0, 4)] };
  await expect(org.mutation(api.claims.allowReclaim, { ...target, reviewed: duplicated }))
    .rejects.toThrow("Nothing was deleted");
  fresh.codes.reverse();
  expect(await org.mutation(api.claims.allowReclaim, { ...target, reviewed: fresh }))
    .toEqual({ removed: 5 });
  expect(await org.query(api.codes.list, { eventId })).toEqual([]);
  expect(await summary()).toMatchObject({ totalEntries: 5, pendingEntries: 5 });
  expect(await org.mutation(api.claims.redeemPickup, { token: first.pickupToken }))
    .toEqual({ ok: false, reason: "invalid" });
  expect(await resetLogs()).toHaveLength(5);
  await org.mutation(api.codes.add, { eventId, codes: ["F", "G", "H", "I", "J"] });
  const replacement = await claim();
  expect(replacement.codes).toHaveLength(5);
  expect(await claim()).toEqual({ ...replacement, alreadyClaimed: true });
});

test("an ordinary reset requires an admin and a completed review", async () => {
  const { org, eventId, winner, add, claim, list } = await setup(false, ["ONE"]);
  const target = { eventId, email };
  await add([email]);
  await claim();
  const reviewed = await org.query(api.claims.reclaimPreview, target);
  const render = (review: { reviewed?: typeof reviewed; error?: string }) => renderToStaticMarkup(
    <AlertDialog open>
      <ReclaimConfirmation target={{ ...target, ...review }} perEntry={false} />
    </AlertDialog>
  );
  expect(render({})).not.toContain("alert-dialog-action");
  expect(render({ error: "Failed to load claimed codes." })).not.toContain("alert-dialog-action");
  const html = render({ reviewed });
  expect(html).toContain("Delete 1 code");
  expect(html).toContain("<code>ONE</code>");
  expect(html).not.toContain("pickup links");
  await expect(winner.query(api.claims.reclaimPreview, target)).rejects.toThrow("Not an admin");
  await expect(winner.mutation(api.claims.allowReclaim, { ...target, reviewed })).rejects.toThrow("Not an admin");
  // @ts-expect-error Old tabs send only the participant and event.
  await expect(org.mutation(api.claims.allowReclaim, target)).rejects.toThrow();
  expect(await org.mutation(api.claims.allowReclaim, { ...target, reviewed })).toEqual({ removed: 1 });
  expect(await list("unclaimed")).toMatchObject([{ email, claimedCodes: [] }]);
  await expect(org.mutation(api.claims.allowReclaim, { ...target, reviewed }))
    .rejects.toThrow("Nothing was deleted");
});

test("even a single code with the same text can be a different claim", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { org, eventId, add, claim, list } = await setup(false, ["ONE"]);
  const target = { eventId, email };
  await add([email]);
  await claim();
  const reviewed = await org.query(api.claims.reclaimPreview, target);
  await org.mutation(api.codes.release, { id: reviewed.codes[0].id, claimedBy: email });
  vi.setSystemTime(Date.now() + 1000);
  await claim();
  await expect(org.mutation(api.claims.allowReclaim, { ...target, reviewed }))
    .rejects.toThrow("Nothing was deleted");

  const fresh = await org.query(api.claims.reclaimPreview, target);
  await org.mutation(api.codes.release, { id: fresh.codes[0].id, claimedBy: email });
  await org.mutation(api.codes.remove, { id: fresh.codes[0].id });
  await org.mutation(api.codes.add, { eventId, codes: ["ONE"] });
  await claim();
  await expect(org.mutation(api.claims.allowReclaim, { ...target, reviewed: fresh }))
    .rejects.toThrow("Nothing was deleted");
  expect((await list("claimed"))[0].claimedCodes).toEqual(["ONE"]);
});

test("organizers see a topped-up prize as pending until the winner collects the rest", async () => {
  const { org, eventId, winner, add, claim, list, summary, search, dashboard } = await setup(true);
  await add(Array(3).fill(email));
  const first = await claim();
  expect(first.codes).toHaveLength(3);
  await add([email, email]);
  expect(await winner.query(api.claims.eligibility, { slug })).toMatchObject({ pendingEntries: 2 });

  const partial = await dashboard();
  expect.soft(await summary()).toMatchObject({
    total: 1, claimed: 1, unclaimed: 0, totalEntries: 5, pendingEntries: 2,
  });
  expect.soft(await list("unclaimed", "WINNER")).toMatchObject([{ email, claimed: true, entryCount: 5 }]);
  expect.soft(await list("claimed")).toEqual([]);
  expect.soft(partial.html.includes("0 yet to claim")).toBe(false);
  expect.soft(partial.html.includes("2 entries pending")).toBe(true);
  expect.soft(partial.html.includes(">Pending</button>")).toBe(true);
  expect.soft(partial.html.includes(">Fully claimed</button>")).toBe(true);
  expect.soft(partial.row).toContain("3 of 5 claimed");
  expect.soft(partial.row).toContain("2 pending");
  expect.soft(await search()).toBe("3 of 5 claimed 2 pending");
  expect.soft(partial.row).not.toContain("Claimed");
  expect.soft(partial.html.includes("Remove unclaimed")).toBe(false);
  expect.soft(partial.html.includes(`Allow ${email} to claim again`)).toBe(true);

  await add(["other@example.com", "other@example.com"]);
  expect.soft(await summary()).toMatchObject({ total: 2, unclaimed: 1, totalEntries: 7, pendingEntries: 4 });
  expect.soft(await list("unclaimed")).toMatchObject([
    { email, claimed: true }, { email: "other@example.com", claimed: false },
  ]);
  expect.soft((await dashboard()).html.includes("Remove unclaimed")).toBe(true);
  expect(await org.mutation(api.emails.removeUnclaimed, { eventId })).toMatchObject({ removed: 1 });
  expect(await list("all")).toMatchObject([{ email, entryCount: 5 }]);

  const more = await claim();
  expect(more.codes).toHaveLength(5);
  expect(more.codes).toEqual(expect.arrayContaining(first.codes));
  expect(await claim()).toEqual({ ...more, alreadyClaimed: true });
  expect.soft(await summary()).toMatchObject({ totalEntries: 5, pendingEntries: 0 });
  expect(await list("unclaimed")).toEqual([]);
  expect(await list("claimed")).toMatchObject([{ email, claimed: true }]);
  const complete = await dashboard();
  expect.soft(complete.html.includes("0 entries pending")).toBe(true);
  expect.soft(complete.row).toContain("5 of 5 claimed");
  expect.soft(complete.row).toContain("Fully claimed");
  expect.soft(await search()).toBe("5 of 5 claimed Fully claimed");
});

test("search counts each claim once and keeps a winner and their alias separate", async () => {
  const { org, eventId, add, claim, search } = await setup(true);
  const alias = "winner+guest@example.com";
  await add([email, email, alias]);
  await claim();
  await add([email]);
  expect(await search()).toBe(
    `2 of 3 claimed 1 pending ${alias} 0 of 1 claimed 1 pending`,
  );

  const pickup = await org.mutation(api.claims.walkUpDispense, { eventId, email: alias });
  expect(pickup.ok).toBe(true);
  expect(await search()).toBe(
    `2 of 3 claimed 1 pending ${alias} 1 of 1 claimed Fully claimed`,
  );
  await add([alias, alias, alias]);
  // Both addresses now match their exact index and the shared canonical index.
  expect(await search(alias)).toBe(
    `1 of 4 claimed 3 pending ${email} 2 of 3 claimed 1 pending`,
  );
});

test("a re-added winner's extra codes do not offset another winner's pending entries", async () => {
  const { org, eventId, add, claim, list, summary, search, dashboard } = await setup(true);
  await add([email, email]);
  await claim();
  const [winner] = await org.query(api.emails.list, { eventId });
  await org.mutation(api.emails.remove, { id: winner._id });
  await add([email, "other@example.com"]);
  expect(await summary()).toMatchObject({ totalEntries: 2, pendingEntries: 1 });
  expect(await list("claimed")).toMatchObject([{ email, entryCount: 1 }]);
  expect(await list("unclaimed")).toMatchObject([{ email: "other@example.com" }]);
  const { html, row } = await dashboard();
  expect(html).toContain("1 entry pending");
  expect(row).toContain("1 of 1 claimed");
  expect(await search()).toBe("1 of 1 claimed Fully claimed");
});

test("ordinary lists still count and filter people, not entries", async () => {
  const { add, claim, list, summary, search, dashboard } = await setup(false);
  await add([email, email, "other@example.com"]);
  const { codes } = await claim();
  expect(codes).toHaveLength(1);
  expect(await summary()).toEqual({ total: 2, claimed: 1, unclaimed: 1 });
  expect(await list("claimed")).toMatchObject([{ email }]);
  expect(await list("unclaimed")).toMatchObject([{ email: "other@example.com" }]);
  const { html, row } = await dashboard();
  expect(html).toContain("1 yet to claim");
  expect(html).toContain(">Claimed</button>");
  expect(html).toContain(">Unclaimed</button>");
  expect(row).toContain("Claimed");
  expect(row).not.toContain("Fully claimed");
  expect(await search()).toContain(`Claimed ${codes[0].code} ·`);
});
