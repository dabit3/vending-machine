import { convexTest } from "convex-test";
import { getFunctionName, type FunctionReference } from "convex/server";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";
import ManageEvent from "../components/ManageEvent";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";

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
  vi.unstubAllEnvs();
});

async function setup(countDuplicateEntries: boolean) {
  vi.stubEnv("RESEND_API_KEY", undefined);
  const t = convexTest(schema, modules);
  const org = t.withIdentity({ subject: "org", email: "org@example.com", emailVerified: true });
  const winner = t.withIdentity({ subject: "winner", email, emailVerified: true });
  const eventId = await t.run(async (ctx) => {
    const id = await ctx.db.insert("events", { name: "Giveaway", slug, countDuplicateEntries });
    await ctx.db.insert("eventAdmins", { eventId: id, email: "org@example.com" });
    return id;
  });
  await org.mutation(api.codes.add, { eventId, codes: ["A", "B", "C", "D", "E", "F"] });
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
  async function dashboard() {
    queries.set("admins:canManageEvent", await org.query(api.admins.canManageEvent, { eventId }));
    queries.set("events:get", await org.query(api.events.get, { id: eventId }));
    queries.set("emails:summary", await summary());
    queries.set("emails:listPage", await list("all"));
    const html = renderToStaticMarkup(<ManageEvent id={eventId} />);
    const row = html.match(/<li\b[^>]*>.*?<\/li>/g)?.find((item) => item.includes(email));
    return { html, row: row?.replace(/<[^>]+>/g, " ").trim() };
  }
  return { org, eventId, winner, add, claim, list, summary, dashboard };
}

test("organizers see a topped-up prize as pending until the winner collects the rest", async () => {
  const { org, eventId, winner, add, claim, list, summary, dashboard } = await setup(true);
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
});

test("a re-added winner's extra codes do not offset another winner's pending entries", async () => {
  const { org, eventId, add, claim, list, summary, dashboard } = await setup(true);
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
});

test("ordinary lists still count and filter people, not entries", async () => {
  const { add, claim, list, summary, dashboard } = await setup(false);
  await add([email, email, "other@example.com"]);
  expect((await claim()).codes).toHaveLength(1);
  expect(await summary()).toEqual({ total: 2, claimed: 1, unclaimed: 1 });
  expect(await list("claimed")).toMatchObject([{ email }]);
  expect(await list("unclaimed")).toMatchObject([{ email: "other@example.com" }]);
  const { html, row } = await dashboard();
  expect(html).toContain("1 yet to claim");
  expect(html).toContain(">Claimed</button>");
  expect(html).toContain(">Unclaimed</button>");
  expect(row).toContain("Claimed");
  expect(row).not.toContain("Fully claimed");
});
