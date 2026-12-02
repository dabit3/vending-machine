import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, test, vi } from "vitest";
import { convexTest } from "convex-test";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";

const mocks = vi.hoisted(() => ({
  getToken: vi.fn(),
  fetchQuery: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
  pathname: "/wu/sf-hackathon",
}));

vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ getToken: mocks.getToken }),
}));

vi.mock("convex/nextjs", () => ({
  fetchQuery: mocks.fetchQuery,
}));

vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
  useQuery: () => ({ isGlobalAdmin: true, hasEventAccess: true }),
}));

vi.mock("next/navigation", () => ({
  redirect: mocks.redirect,
  usePathname: () => mocks.pathname,
}));

vi.mock("../components/WalkUpClaim", () => ({
  default: ({ slug }: { slug: string }) => <div data-walkup-slug={slug} />,
}));

vi.mock("../components/WalkUpRedirect", () => ({
  default: ({ id }: { id: string }) => <div data-walkup-redirect={id} />,
}));

vi.mock("../components/PickupPage", () => ({
  default: ({ token }: { token: string }) => <div data-pickup-token={token} />,
}));

vi.mock("../components/WalkUpSelfClaimPage", () => ({
  default: ({ token }: { token: string }) => (
    <div data-self-claim-token={token} />
  ),
}));

vi.mock("../components/ProfileMenu", () => ({
  default: () => <div data-profile-menu="true" />,
}));

vi.mock("../components/AdminGate", () => ({
  default: ({ children }: { children: React.ReactNode }) => (
    <div data-admin-gate="true">{children}</div>
  ),
}));

const modules = import.meta.glob("../convex/**/*.ts");
const sysAdmin = { subject: "admin", email: "admin@example.com", emailVerified: true };
const organizer = { subject: "org", email: "org@example.com", emailVerified: true };
const otherOrganizer = { subject: "other", email: "other@example.com", emailVerified: true };
const stranger = { subject: "str", email: "str@example.com", emailVerified: true };

beforeEach(() => {
  mocks.getToken.mockReset();
  mocks.fetchQuery.mockReset();
  mocks.redirect.mockClear();
  mocks.pathname = "/wu/sf-hackathon";
});

test("events.getBySlugForAdmin enforces event-admin authorization", async () => {
  const t = convexTest(schema, modules);
  await t.run((ctx) => ctx.db.insert("admins", { email: sysAdmin.email }));
  const admin = t.withIdentity(sysAdmin);
  const { id } = await admin.mutation(api.events.create, {
    name: "SF Hackathon",
    slug: "sf-hackathon",
  });
  const { id: otherId } = await admin.mutation(api.events.create, {
    name: "NYC Meetup",
    slug: "nyc-meetup",
  });
  await t.run(async (ctx) => {
    await ctx.db.insert("eventAdmins", { eventId: id, email: organizer.email });
    await ctx.db.insert("eventAdmins", { eventId: otherId, email: otherOrganizer.email });
  });

  expect(
    await admin.query(api.events.getBySlugForAdmin, { slug: "sf-hackathon" }),
  ).toEqual({
    _id: id,
    name: "SF Hackathon",
    slug: "sf-hackathon",
    identity: "email",
    claimMode: "one",
    codeTypes: [],
    codeTypeValues: undefined,
    soldOut: true,
  });

  expect(
    await admin.query(api.events.getBySlugForAdmin, { slug: "does-not-exist" }),
  ).toBeNull();

  expect(
    await t
      .withIdentity(organizer)
      .query(api.events.getBySlugForAdmin, { slug: "sf-hackathon" }),
  ).toEqual({
    _id: id,
    name: "SF Hackathon",
    slug: "sf-hackathon",
    identity: "email",
    claimMode: "one",
    codeTypes: [],
    codeTypeValues: undefined,
    soldOut: true,
  });

  await expect(
    t
      .withIdentity(otherOrganizer)
      .query(api.events.getBySlugForAdmin, { slug: "sf-hackathon" }),
  ).rejects.toThrow("Not an admin for this event");

  await expect(
    t
      .withIdentity(otherOrganizer)
      .query(api.events.getBySlugForAdmin, { slug: "does-not-exist" }),
  ).rejects.toThrow("Not an admin for this event");

  await expect(
    t
      .withIdentity(stranger)
      .query(api.events.getBySlugForAdmin, { slug: "sf-hackathon" }),
  ).rejects.toThrow("Not an admin for this event");

  await expect(
    t.query(api.events.getBySlugForAdmin, { slug: "sf-hackathon" }),
  ).rejects.toThrow("Not authenticated");
});

test("/wu/[slug] renders WalkUpClaim with the route slug", async () => {
  const { default: WalkUpPage } = await import("../app/wu/[slug]/page");
  const html = renderToStaticMarkup(
    await WalkUpPage({ params: Promise.resolve({ slug: "sf-hackathon" }) }),
  );
  expect(html).toContain('data-walkup-slug="sf-hackathon"');
});

test("/admin/events/[id]/walkup redirects to /wu/<slug> on the server", async () => {
  const { default: LegacyWalkUpPage } = await import(
    "../app/admin/events/[id]/walkup/page"
  );
  mocks.getToken.mockResolvedValueOnce("jwt-token");
  mocks.fetchQuery.mockResolvedValueOnce({ slug: "sf-hackathon" });

  await expect(
    LegacyWalkUpPage({ params: Promise.resolve({ id: "evt123" }) }),
  ).rejects.toThrow("NEXT_REDIRECT:/wu/sf-hackathon");

  expect(mocks.fetchQuery).toHaveBeenCalledWith(
    api.events.get,
    { id: "evt123" },
    { token: "jwt-token" },
  );
  expect(mocks.redirect).toHaveBeenCalledWith("/wu/sf-hackathon");
});

test("/admin/events/[id]/walkup falls back to WalkUpRedirect when lookup fails or returns null", async () => {
  const { default: LegacyWalkUpPage } = await import(
    "../app/admin/events/[id]/walkup/page"
  );

  mocks.getToken.mockResolvedValueOnce("jwt-token");
  mocks.fetchQuery.mockRejectedValueOnce(new Error("Not an admin for this event"));
  const errorFallback = renderToStaticMarkup(
    await LegacyWalkUpPage({ params: Promise.resolve({ id: "evt123" }) }),
  );
  expect(errorFallback).toContain('data-walkup-redirect="evt123"');

  mocks.getToken.mockResolvedValueOnce("jwt-token");
  mocks.fetchQuery.mockResolvedValueOnce(null);
  const nullFallback = renderToStaticMarkup(
    await LegacyWalkUpPage({ params: Promise.resolve({ id: "evt456" }) }),
  );
  expect(nullFallback).toContain('data-walkup-redirect="evt456"');
  expect(mocks.redirect).not.toHaveBeenCalled();
});

test("AdminNav highlights Events while on /wu/<slug>", async () => {
  const { default: AdminNav } = await import("../components/AdminNav");
  const html = renderToStaticMarkup(<AdminNav />);
  expect(html).toContain('href="/admin"');
  expect(html).toContain('aria-current="page"');
});

test("proxy.ts protects /wu and /wu/<slug> without intercepting public /wu-* event slugs", async () => {
  const { createRouteMatcher } = await vi.importActual<
    typeof import("@clerk/nextjs/server")
  >("@clerk/nextjs/server");
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("../proxy.ts", import.meta.url), "utf8");
  const match = source.match(/createRouteMatcher\(\[([^\]]+)\]\)/);
  expect(match).toBeTruthy();
  const patterns = [...match![1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  const isAdminRoute = createRouteMatcher(patterns);
  const req = (pathname: string) =>
    ({ nextUrl: { pathname } }) as Parameters<typeof isAdminRoute>[0];

  expect(isAdminRoute(req("/wu"))).toBe(true);
  expect(isAdminRoute(req("/wu/sf-hackathon"))).toBe(true);
  expect(isAdminRoute(req("/wu-meetup"))).toBe(false);
  expect(isAdminRoute(req("/wu-meetup/qr"))).toBe(false);
  expect(isAdminRoute(req("/pickup/abc123"))).toBe(false);
  expect(isAdminRoute(req("/claim/abc123"))).toBe(false);
});

test("/pickup/[token] renders PickupPage with the route token", async () => {
  const { default: CodePickupPage } = await import("../app/pickup/[token]/page");
  const html = renderToStaticMarkup(
    await CodePickupPage({ params: Promise.resolve({ token: "tok_abc123" }) }),
  );
  expect(html).toContain('data-pickup-token="tok_abc123"');
});

test("/claim/[token] renders WalkUpSelfClaimPage with the route token", async () => {
  const { default: WalkUpSelfClaimRoutePage } = await import(
    "../app/claim/[token]/page"
  );
  const html = renderToStaticMarkup(
    await WalkUpSelfClaimRoutePage({
      params: Promise.resolve({ token: "self_tok_123" }),
    }),
  );
  expect(html).toContain('data-self-claim-token="self_tok_123"');
});

test("WalkUpLayout renders minimal chrome with logo, profile menu, and footer but no admin nav links", async () => {
  const { default: WalkUpLayout } = await import("../app/wu/layout");
  const { default: AdminShell } = await import("../components/AdminShell");

  const walkUpHtml = renderToStaticMarkup(
    <WalkUpLayout>
      <div>walk-up body</div>
    </WalkUpLayout>,
  );
  expect(walkUpHtml).toContain('href="/"');
  expect(walkUpHtml).toContain('data-profile-menu="true"');
  expect(walkUpHtml).toContain('data-admin-gate="true"');
  expect(walkUpHtml).toContain("<footer");
  expect(walkUpHtml).toContain('id="main-content"');
  expect(walkUpHtml).not.toContain('href="/admin"');
  expect(walkUpHtml).not.toContain('href="/admin/codes"');
  expect(walkUpHtml).not.toContain('href="/admin/blacklist"');
  expect(walkUpHtml).not.toContain('href="/admin/admins"');
  expect(walkUpHtml).not.toContain(">Admin<");

  const defaultAdminHtml = renderToStaticMarkup(
    <AdminShell>
      <div>admin body</div>
    </AdminShell>,
  );
  expect(defaultAdminHtml).toContain('href="/admin"');
  expect(defaultAdminHtml).toContain(">Admin<");
});
