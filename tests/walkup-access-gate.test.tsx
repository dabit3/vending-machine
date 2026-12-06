import { renderToStaticMarkup } from "react-dom/server";
import { getFunctionName, type FunctionReference } from "convex/server";
import { beforeEach, expect, test, vi } from "vitest";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";

const mocks = vi.hoisted(() => ({
  isAuthenticated: true,
  useQuery: vi.fn(),
  replace: vi.fn(),
}));

vi.mock("convex/react", () => ({
  useConvexAuth: () => ({
    isAuthenticated: mocks.isAuthenticated,
    isLoading: false,
  }),
  useQuery: (...args: unknown[]) => mocks.useQuery(...args),
  useMutation: () => vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mocks.replace }),
}));

function queryName(query: unknown): string {
  return getFunctionName(query as FunctionReference<"query">);
}

beforeEach(() => {
  mocks.isAuthenticated = true;
  mocks.useQuery.mockReset();
  mocks.replace.mockReset();
});

test("WalkUpClaim gates events.getBySlugForAdmin and renders empty states instead of crashing", async () => {
  const { default: WalkUpClaim } = await import("../components/WalkUpClaim");

  // Dropped auth: both queries must be skipped instead of throwing Server Error.
  mocks.isAuthenticated = false;
  mocks.useQuery.mockImplementation((query: unknown, args: unknown) => {
    if (args === "skip") return undefined;
    throw new Error(
      `Unexpected query while unauthenticated: ${queryName(query)}`,
    );
  });
  expect(() =>
    renderToStaticMarkup(<WalkUpClaim slug="other-event" />),
  ).not.toThrow();

  // Event-only organizer on another event (or unknown slug): getBySlugForAdmin is skipped.
  mocks.isAuthenticated = true;
  mocks.useQuery.mockImplementation((query: unknown, args: unknown) => {
    if (args === "skip") return undefined;
    const name = queryName(query);
    if (name === "admins:canManageEventBySlug") {
      return { allowed: false, notFound: false };
    }
    if (name === "events:getBySlugForAdmin") {
      throw new Error("[CONVEX Q(events:getBySlugForAdmin)] Server Error");
    }
    return undefined;
  });
  const deniedHtml = renderToStaticMarkup(<WalkUpClaim slug="other-event" />);
  expect(deniedHtml).toContain("No access to this event");
  expect(deniedHtml).toContain('href="/admin"');

  // Global admin on an unknown slug: getBySlugForAdmin is skipped and not-found renders.
  mocks.useQuery.mockImplementation((query: unknown, args: unknown) => {
    if (args === "skip") return undefined;
    const name = queryName(query);
    if (name === "admins:canManageEventBySlug") {
      return { allowed: false, notFound: true };
    }
    if (name === "events:getBySlugForAdmin") {
      throw new Error("[CONVEX Q(events:getBySlugForAdmin)] Server Error");
    }
    return undefined;
  });
  const notFoundHtml = renderToStaticMarkup(<WalkUpClaim slug="missing-slug" />);
  expect(notFoundHtml).toContain("Event not found.");

  // Authorized admin: subscribes to events.getBySlugForAdmin and renders event name.
  mocks.useQuery.mockImplementation((query: unknown, args: unknown) => {
    if (args === "skip") return undefined;
    const name = queryName(query);
    if (name === "admins:canManageEventBySlug") {
      return { allowed: true, notFound: false };
    }
    if (name === "events:getBySlugForAdmin") {
      return {
        _id: "evt1" as Id<"events">,
        name: "SF Hackathon",
        slug: "sf-hackathon",
        identity: "email",
        claimMode: "one",
        codeTypes: [],
        soldOut: false,
      };
    }
    return undefined;
  });
  const allowedHtml = renderToStaticMarkup(<WalkUpClaim slug="sf-hackathon" />);
  expect(allowedHtml).toContain("SF Hackathon");
  expect(allowedHtml).toContain("text-xl sm:h-14 md:text-xl");
  expect(allowedHtml).not.toContain("sm:text-5xl");
  expect(allowedHtml).not.toContain("md:text-sm");
  expect(
    mocks.useQuery.mock.calls.some(
      ([q, a]) =>
        queryName(q) === getFunctionName(api.events.getBySlugForAdmin) &&
        typeof a === "object" &&
        a !== null &&
        (a as { slug?: string }).slug === "sf-hackathon",
    ),
  ).toBe(true);
});

test("WalkUpRedirect gates events.get and renders empty states instead of crashing", async () => {
  const { default: WalkUpRedirect } = await import(
    "../components/WalkUpRedirect"
  );
  const eventId = "evt_other" as Id<"events">;

  // Dropped auth: both queries must be skipped instead of throwing Server Error.
  mocks.isAuthenticated = false;
  mocks.useQuery.mockImplementation((query: unknown, args: unknown) => {
    if (args === "skip") return undefined;
    throw new Error(
      `Unexpected query while unauthenticated: ${queryName(query)}`,
    );
  });
  expect(() =>
    renderToStaticMarkup(<WalkUpRedirect id={eventId} />),
  ).not.toThrow();

  // Event-only organizer on another event: events.get is skipped.
  mocks.isAuthenticated = true;
  mocks.useQuery.mockImplementation((query: unknown, args: unknown) => {
    if (args === "skip") return undefined;
    const name = queryName(query);
    if (name === "admins:canManageEvent") {
      return { allowed: false, invalidId: false };
    }
    if (name === "events:get") {
      throw new Error("[CONVEX Q(events:get)] Server Error");
    }
    return undefined;
  });
  const deniedHtml = renderToStaticMarkup(<WalkUpRedirect id={eventId} />);
  expect(deniedHtml).toContain("No access to this event");
  expect(deniedHtml).toContain('href="/admin"');

  // Malformed event ID: events.get is skipped and not-found renders.
  mocks.useQuery.mockImplementation((query: unknown, args: unknown) => {
    if (args === "skip") return undefined;
    const name = queryName(query);
    if (name === "admins:canManageEvent") {
      return { allowed: false, invalidId: true };
    }
    if (name === "events:get") {
      throw new Error("[CONVEX Q(events:get)] Server Error");
    }
    return undefined;
  });
  const invalidHtml = renderToStaticMarkup(
    <WalkUpRedirect id={"not-a-valid-id" as Id<"events">} />,
  );
  expect(invalidHtml).toContain("Event not found.");

  // Authorized admin: subscribes to events.get with the event ID.
  mocks.useQuery.mockImplementation((query: unknown, args: unknown) => {
    if (args === "skip") return undefined;
    const name = queryName(query);
    if (name === "admins:canManageEvent") {
      return { allowed: true, invalidId: false };
    }
    if (name === "events:get") {
      return { _id: eventId, slug: "sf-hackathon" };
    }
    return undefined;
  });
  renderToStaticMarkup(<WalkUpRedirect id={eventId} />);
  expect(
    mocks.useQuery.mock.calls.some(
      ([q, a]) =>
        queryName(q) === getFunctionName(api.events.get) &&
        typeof a === "object" &&
        a !== null &&
        (a as { id?: string }).id === eventId,
    ),
  ).toBe(true);
});
