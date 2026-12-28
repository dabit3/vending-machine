import type { ChangeEventHandler } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { convexTest } from "convex-test";
import { getFunctionName, type FunctionReturnType } from "convex/server";
import { afterEach, expect, test, vi } from "vitest";
import AdminDashboard from "../app/admin/page";
import BlacklistPage from "../app/admin/blacklist/page";
import AttendeeMatchBadges from "../components/AttendeeMatchBadges";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts");
type History = FunctionReturnType<typeof api.emails.searchAttendees>;
type Effect = () => void | (() => void);
const state = vi.hoisted(() => ({
  values: [] as string[],
  index: 0,
  effects: [] as Effect[],
  onChange: undefined as ChangeEventHandler<HTMLInputElement> | undefined,
  lookup: vi.fn(),
  history: undefined as History | undefined,
}));

// Keep the admin search inputs between server renders, without a browser.
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useState(initial: unknown) {
      if (typeof initial !== "string") return react.useState(initial);
      const i = state.index++;
      return [
        state.values[i] ?? initial,
        (next: string) => {
          state.values[i] = next;
        },
      ];
    },
    useEffect(effect: Effect) {
      state.effects.push(effect);
    },
  };
});
vi.mock("@/components/ui/input-group", async (original) => ({
  ...(await original<typeof import("../components/ui/input-group")>()),
  InputGroupInput: ({ onChange }: React.ComponentProps<"input">) => {
    state.onChange = onChange;
    return null;
  },
}));
vi.mock("convex/react", () => ({
  useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
    if (args === "skip") return undefined;
    if (getFunctionName(ref) === "admins:accessLevel")
      return { isGlobalAdmin: true };
    if (getFunctionName(ref) === "events:listManaged")
      return [{ _id: "conf", name: "Conference", slug: "conf" }];
    if (getFunctionName(ref) === "events:searchByAttendee")
      return state.lookup(args);
    if (getFunctionName(ref) === "blacklist:list")
      return [{ _id: "block", email: "guest+old@example.com" }];
    if (getFunctionName(ref) === "emails:searchAttendees")
      return state.history;
  },
  useQueries: () => ({}),
  useMutation: () => ({ withOptimisticUpdate: vi.fn() }),
}));

let cleanup: ReturnType<Effect>[] = [];
function render(page = <AdminDashboard />) {
  cleanup.forEach((fn) => fn?.());
  state.index = 0;
  state.effects = [];
  const html = renderToStaticMarkup(page);
  cleanup = state.effects.map((effect) => effect());
  return html;
}

function change(value: string, page?: React.ReactElement) {
  state.onChange!({ target: { value } } as React.ChangeEvent<HTMLInputElement>);
  return render(page);
}

afterEach(() => {
  cleanup.forEach((fn) => fn?.());
  cleanup = [];
  state.values = [];
  state.lookup.mockReset();
  state.history = undefined;
  vi.useRealTimers();
});

test("entering an email finds an unclaimed registration without submitting", () => {
  vi.useFakeTimers();
  state.lookup.mockReturnValue({
    key: "guest123@example.com",
    results: [
      { _id: "conf", name: "Conference", slug: "conf", participant: true },
    ],
  });
  render();
  expect(change("  Guest123@Example.com ")).not.toContain("No events match");
  vi.runAllTimers();
  const html = render();
  expect(state.lookup).toHaveBeenCalledWith({ query: "guest123@example.com" });
  expect(html).toContain('href="/admin/events/conf"');
  expect(html).toContain("On the list, not claimed");
  expect(change("guest123@")).not.toContain("On the list, not claimed");
});

test("event filtering stays local and clearing cancels a pending search", () => {
  vi.useFakeTimers();
  render();
  expect(change("feren")).toContain("Conference");
  change("guest123@example.com");
  change("");
  vi.runAllTimers();
  expect(render()).not.toContain("Events for");
  expect(state.lookup).not.toHaveBeenCalled();
});

test("quick edits only look up the latest email and show the stored alias", () => {
  vi.useFakeTimers();
  state.lookup.mockReturnValue({
    key: "guest@example.com",
    results: [
      {
        _id: "conf",
        name: "Conference",
        slug: "conf",
        participant: true,
        matchedEmail: "guest+conf@example.com",
      },
    ],
  });
  render();
  change("previous@example.com");
  change("guest@example.com");
  expect(state.lookup).not.toHaveBeenCalled();
  vi.runAllTimers();
  expect(render()).toContain("guest+conf@example.com");
  expect(state.lookup).toHaveBeenCalledExactlyOnceWith({
    query: "guest@example.com",
  });
});

const email = "guest@example.com";

function renderHistory(history: History) {
  state.history = history;
  vi.useFakeTimers();
  const page = <BlacklistPage />;
  render(page);
  change(email, page);
  vi.runAllTimers();
  return render(page);
}

test("history marks aliases already covered by a blacklist entry", () => {
  const html = renderHistory({
    attendees: [{
      email: "guest+conf@example.com", events: [],
      eligibilityTruncated: false, claimsTruncated: false,
    }],
    hasMore: false,
  });
  expect(html).toContain("guest+conf@example.com");
  expect(html).toContain(">Blacklisted<");
  expect(html).toContain("guest+old@example.com");
  expect(html.split("Event history").at(-1)).not.toContain("<button");
});

function plainText(html: string) {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

async function giveaway(claims: number, entryCount = 5) {
  const t = convexTest(schema, modules);
  const identity = { subject: "admin", email: "admin@example.com", emailVerified: true };
  const claimedAt = new Date(2026, 8, 3, 12).getTime();
  const eventId = await t.run(async (ctx) => {
    await ctx.db.insert("admins", { email: identity.email });
    const id = await ctx.db.insert("events", {
      name: "Giveaway", slug: "giveaway", countDuplicateEntries: true,
    });
    await ctx.db.insert("emails", { eventId: id, email, entryCount, canonicalEmail: email });
    for (let i = 1; i <= claims; i++) {
      await ctx.db.insert("codes", {
        eventId: id, claimedBy: email, claimedByCanonical: email,
        code: `SYN-${i}`, claimedAt: claimedAt - i,
      });
    }
    return id;
  });
  return { t, eventId, admin: t.withIdentity(identity) };
}

test.each([
  [0, "0 of 5 claimed 5 pending"],
  [3, "3 of 5 claimed 2 pending"],
  [5, "5 of 5 claimed Fully claimed"],
  [6, "5 of 5 claimed Fully claimed"],
])(
  "blacklist search matches expanded giveaway progress with %i codes",
  async (count, expected) => {
    const { admin, eventId } = await giveaway(count);
    const args = { query: email };
    const expanded = await admin.query(api.events.searchByAttendee, args);
    if (!expanded) throw new Error("Missing expanded history");
    const badges = renderToStaticMarkup(<AttendeeMatchBadges match={expanded.results[0]} />);
    expect(plainText(badges)).toBe(expected);
    const history = await admin.query(api.emails.searchAttendees, args);
    expect(JSON.stringify(history)).not.toContain("SYN-");
    const html = renderHistory(history);
    expect(html).toContain(`href="/admin/events/${eventId}"`);
    expect(plainText(html)).toContain(`Giveaway ${expected}`);
  },
);

function checkIncomplete(history: History) {
  expect(history.attendees[0].events.filter((e) => e.entryProgress)).toEqual([]);
  const text = plainText(renderHistory(history));
  expect(text).toContain("Giveaway Claimed Sep 3, 2026");
  expect(text).toContain("Giveaway progress is unavailable");
  expect(text).not.toMatch(/\d+ of \d+ claimed|\d+ pending|Fully claimed/);
  return text;
}

test("claim overflow hides progress for seen and unseen claims", async () => {
  const { t, admin, eventId } = await giveaway(500, 500);
  const other = await t.run(async (ctx) => {
    const id = await ctx.db.insert("events", {
      name: "Other", slug: "other", countDuplicateEntries: true,
    });
    await ctx.db.insert("emails", { eventId: id, email });
    return id;
  });
  const search = () => admin.query(api.emails.searchAttendees, { query: email });
  const atCap = await search();
  expect(atCap.hasMore).toBe(true);
  expect(atCap.attendees[0].claimsTruncated).toBe(false);
  expect(atCap.attendees[0].events.find((e) => e.id === eventId)?.entryProgress)
    .toEqual({ claimed: 500, total: 500, pending: 0 });

  await t.run((ctx) => ctx.db.insert("codes", {
    eventId: other, claimedBy: email, code: "SYN-501",
  }));
  const history = await search();
  expect(history.attendees[0]).toMatchObject({ claimsTruncated: true, eligibilityTruncated: false });
  const text = checkIncomplete(history);
  expect(text).toContain("Other Eligible, claim status unknown");
  expect(text).not.toContain("Eligible, not claimed");
});

test("truncated eligibility hides progress even when the claims fit", async () => {
  const { t, admin } = await giveaway(3);
  await t.run(async (ctx) => {
    for (let i = 0; i < 500; i++) {
      const eventId = await ctx.db.insert("events", { name: "Other", slug: `other-${i}` });
      await ctx.db.insert("emails", { eventId, email });
    }
  });
  const history = await admin.query(api.emails.searchAttendees, { query: email });
  expect(history.attendees[0]).toMatchObject({ claimsTruncated: false, eligibilityTruncated: true });
  expect(history.attendees[0].events).toHaveLength(500);
  checkIncomplete(history);
});
