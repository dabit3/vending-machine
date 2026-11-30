import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import SignInPage from "../app/sign-in/[[...sign-in]]/page";
import { safeReturnPath } from "../lib/return-url";

vi.mock("@clerk/nextjs", () => ({
  SignIn: (props: Record<string, unknown>) => (
    <div data-testid="clerk-sign-in" data-props={JSON.stringify(props)} />
  ),
}));
vi.mock("../components/SiteHeader", () => ({
  default: ({ showSignIn }: { showSignIn?: boolean }) => (
    <header data-show-sign-in={String(showSignIn ?? true)} />
  ),
}));
vi.mock("../components/SiteFooter", () => ({ default: () => <footer /> }));

// Admin links (the walk-up page in particular) are opened signed out on a
// phone; proxy.ts sends the visitor to /sign-in?redirect_url=<that page>,
// and the page must come back there rather than the default destination.
test("/sign-in forces the redirect back to the protected admin page", async () => {
  const html = renderToStaticMarkup(
    await SignInPage({
      searchParams: Promise.resolve({
        redirect_url: "https://trydevin.ai/admin/events/abc/walkup",
      }),
    }),
  );
  expect(html).toContain('data-testid="clerk-sign-in"');
  expect(html).toContain(
    JSON.stringify({
      forceRedirectUrl: "/admin/events/abc/walkup",
      signUpForceRedirectUrl: "/admin/events/abc/walkup",
      withSignUp: true,
    }).replace(/"/g, "&quot;"),
  );
});

test("/sign-in without redirect_url leaves Clerk's default redirect alone", async () => {
  const html = renderToStaticMarkup(
    await SignInPage({ searchParams: Promise.resolve({}) }),
  );
  expect(html).toContain(
    `data-props="${JSON.stringify({ withSignUp: true }).replace(/"/g, "&quot;")}"`,
  );
});

// An unknown email at sign-in should start account creation, not error out.
test("/sign-in offers account creation for unknown users", async () => {
  const html = renderToStaticMarkup(
    await SignInPage({ searchParams: Promise.resolve({}) }),
  );
  expect(html).toContain("&quot;withSignUp&quot;:true");
});

test("/sign-in honors sign_in_force_redirect_url from SignInButton redirect mode", async () => {
  const html = renderToStaticMarkup(
    await SignInPage({
      searchParams: Promise.resolve({
        sign_in_force_redirect_url: "https://trydevin.ai/my-event?preview=1",
      }),
    }),
  );
  expect(html).toContain(
    JSON.stringify({
      forceRedirectUrl: "/my-event?preview=1",
      signUpForceRedirectUrl: "/my-event?preview=1",
      withSignUp: true,
    }).replace(/"/g, "&quot;"),
  );
  expect(html).toContain("Sign in to your account");
  expect(html).not.toContain("control room");
  expect(html).toContain('data-show-sign-in="false"');
});

test("/sign-in shows operator copy only for /admin and /wu return paths", async () => {
  const adminHtml = renderToStaticMarkup(
    await SignInPage({
      searchParams: Promise.resolve({ redirect_url: "/admin/events/abc" }),
    }),
  );
  expect(adminHtml).toContain("Operator access");
  expect(adminHtml).toContain("Sign in to the control room");

  const walkUpHtml = renderToStaticMarkup(
    await SignInPage({
      searchParams: Promise.resolve({ redirect_url: "/wu/my-event" }),
    }),
  );
  expect(walkUpHtml).toContain("Operator access");
  expect(walkUpHtml).toContain("Sign in to the control room");

  const slugHtml = renderToStaticMarkup(
    await SignInPage({
      searchParams: Promise.resolve({ redirect_url: "/admin-meetup" }),
    }),
  );
  expect(slugHtml).toContain("Sign in to your account");
  expect(slugHtml).not.toContain("control room");

  const wuSlugHtml = renderToStaticMarkup(
    await SignInPage({
      searchParams: Promise.resolve({ redirect_url: "/wu-meetup" }),
    }),
  );
  expect(wuSlugHtml).toContain("Sign in to your account");
  expect(wuSlugHtml).not.toContain("control room");
});

// Clerk's modal mode keeps email verification steps in memory only, so
// switching to a phone's email app and returning resets the screen.
test("sign-in and sign-up buttons redirect to dedicated auth routes instead of modals", () => {
  const files = [
    "../app/page.tsx",
    "../app/my-codes/page.tsx",
    "../components/ClaimPage.tsx",
    "../components/HeaderAuth.tsx",
  ];
  for (const rel of files) {
    const source = readFileSync(new URL(rel, import.meta.url), "utf8");
    expect(source, rel).not.toMatch(/mode=["']modal["']/);
    expect(source, rel).toMatch(/mode=["']redirect["']/);
  }
});

test("safeReturnPath keeps only same-site paths", () => {
  expect(safeReturnPath("/admin/events/abc/walkup")).toBe("/admin/events/abc/walkup");
  expect(safeReturnPath("/my-event?preview=1")).toBe("/my-event?preview=1");
  expect(safeReturnPath("http://localhost:3000/admin?x=1")).toBe("/admin?x=1");
  expect(safeReturnPath(["/admin/codes", "/other"])).toBe("/admin/codes");
  expect(safeReturnPath(undefined)).toBeUndefined();
  expect(safeReturnPath("")).toBeUndefined();
  expect(safeReturnPath("/")).toBeUndefined();
  expect(safeReturnPath("/sign-in")).toBeUndefined();
  expect(safeReturnPath("/sign-up/continue")).toBeUndefined();
  expect(safeReturnPath("/sign-in?redirect_url=%2Fadmin")).toBeUndefined();
  expect(safeReturnPath("/sign-in#continue")).toBeUndefined();
  expect(safeReturnPath("https://trydevin.ai/sign-up#x")).toBeUndefined();
  expect(safeReturnPath("/admin/codes#new")).toBe("/admin/codes");
  expect(safeReturnPath("/sign-invite")).toBe("/sign-invite");
  expect(safeReturnPath("/sign-upgrade?preview=1")).toBe("/sign-upgrade?preview=1");
  expect(safeReturnPath("//evil.example/admin")).toBeUndefined();
  expect(safeReturnPath("javascript:alert(1)")).toBeUndefined();
  expect(safeReturnPath("mailto:a@b.c")).toBeUndefined();
  expect(safeReturnPath("/admin\\@evil.example")).toBeUndefined();
  expect(safeReturnPath("not a url")).toBeUndefined();
});
