import { renderToStaticMarkup } from "react-dom/server";
import { getFunctionName } from "convex/server";
import { beforeEach, expect, test, vi } from "vitest";
import ClaimPage, { DomainEmailSentCard } from "../components/ClaimPage";
import { SignInHint } from "../components/SignInHint";
import { AllowedDomainsField } from "../components/EventFormFields";

type MockEvent = {
  _id: string;
  name: string;
  slug: string;
  description?: string;
  creditAmount?: string;
  eventDate?: string;
  eventEndDate?: string;
  claimInstructions?: string;
  dynamic?: boolean;
  domainRestricted?: boolean;
  allowedDomains?: string[];
  identity: "email" | "x";
  signInMessage?: string;
  contactEmail?: string;
  claimMode: "one" | "all";
  codeTypes: string[];
  codeTypeValues?: Record<string, string>;
  codeTypeTerms?: Record<string, { durationMonths?: number; redemptionsPerCode?: number }>;
  soldOut: boolean;
  viewerIsAdmin: boolean;
};

type MockEligibility =
  | {
      eligible: true;
      identity: string;
      instructionsViewed: boolean;
      claimed?: undefined;
    }
  | {
      eligible: false;
      reason: "wrong_domain" | "not_listed";
      identity: string;
      allowedDomains?: string[];
    };

const state = vi.hoisted(() => ({
  signedIn: true,
  event: null as MockEvent | null,
  eligibility: null as MockEligibility | null,
}));

vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: state.signedIn, isLoading: false }),
  useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(ref);
    if (name === "events:getBySlug") return state.event;
    if (name === "claims:eligibility") return state.eligibility;
    return undefined;
  },
  useMutation: () => vi.fn(),
  useAction: () => vi.fn(),
}));

vi.mock("@clerk/nextjs", () => ({
  SignInButton: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SignUpButton: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SignOutButton: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: state.signedIn,
    userId: state.signedIn ? "user_1" : null,
  }),
  useUser: () => ({
    user: state.signedIn
      ? {
          fullName: "Alice Smith",
          primaryEmailAddress: { emailAddress: "alice@gmail.com" },
        }
      : null,
  }),
}));

vi.mock("../components/SiteHeader", () => ({ default: () => <header /> }));
vi.mock("../components/SiteFooter", () => ({ default: () => <footer /> }));

beforeEach(() => {
  state.signedIn = true;
  state.event = {
    _id: "ev_acme",
    name: "Acme Corp",
    slug: "acme",
    identity: "email",
    allowedDomains: ["acme.com", "acme.io"],
    claimMode: "one",
    codeTypes: [""],
    soldOut: false,
    viewerIsAdmin: false,
  };
  state.eligibility = {
    eligible: false,
    reason: "wrong_domain",
    identity: "alice@gmail.com",
    allowedDomains: ["acme.com", "acme.io"],
  };
});

test("signed-out company domain hint tells employees to enter their work email without signing in", () => {
  const html = renderToStaticMarkup(
    <SignInHint identity="email" allowedDomains={["acme.com"]} />
  );
  expect(html).toContain("Enter your work email");
  expect(html).toContain("no sign-in needed");
  expect(html).not.toContain("@acme.com");
});

test("signed-out company domain claim page shows email input form and optional sign-in link", () => {
  state.signedIn = false;
  state.eligibility = null;
  const html = renderToStaticMarkup(<ClaimPage slug="acme" />);
  expect(html).toContain("Enter your work email");
  expect(html).toContain("Work email");
  expect(html).toContain("you@company.com");
  expect(html).toContain("Email my code");
  expect(html).toContain("Want to view your code right here?");
  expect(html).toContain("Sign in with your work email");
  expect(html).not.toContain("@acme.com");
  expect(html).not.toContain("@acme.io");
});

test("signed-out sold-out company domain claim page shows sold-out notice and sign-in button", () => {
  state.signedIn = false;
  state.eligibility = null;
  state.event = { ...state.event!, soldOut: true };
  const html = renderToStaticMarkup(<ClaimPage slug="acme" />);
  expect(html).toContain("All codes for this event have been claimed");
  expect(html).toContain("Sign in to see your code");
  expect(html).not.toContain("Email my code");
});

test("DomainEmailSentCard shows inbox confirmation, sign-in CTA, and plural wording", () => {
  const singleHtml = renderToStaticMarkup(
    <DomainEmailSentCard
      eventName="Fiserv Workshop"
      email="nader@fiserv.com"
      codeCount={1}
      returnUrl="/fiserv"
      onReset={() => {}}
    />
  );
  expect(singleHtml).toContain("Check your inbox");
  expect(singleHtml).toContain("Code sent");
  expect(singleHtml).toContain("nader@fiserv.com");
  expect(singleHtml).toContain("Sign in with this email anytime to view it here now or revisit it later.");
  expect(singleHtml).toContain("Sign in to view your code");
  expect(singleHtml).toContain("Use a different email");

  const pluralHtml = renderToStaticMarkup(
    <DomainEmailSentCard
      eventName="Fiserv Workshop"
      email="nader@fiserv.com"
      codeCount={2}
      returnUrl="/fiserv"
      onReset={() => {}}
    />
  );
  expect(pluralHtml).toContain("Code sent");
  expect(pluralHtml).toContain("We sent your codes to");
  expect(pluralHtml).toContain("Sign in to view your codes");
});

test("wrong-domain signed-in user sees a clear domain mismatch message", () => {
  const html = renderToStaticMarkup(<ClaimPage slug="acme" />);
  expect(html).toContain("Use your work email");
  expect(html).toContain("@gmail.com");
  expect(html).toContain(
    "isn&#x27;t on the list for this event. Switch accounts and sign in with your work email."
  );
  expect(html).not.toContain("@acme.com");
  expect(html).not.toContain("@acme.io");
});

test("events with more than 3 allowed domains hide the domain list on claim pages", () => {
  state.event = {
    ...state.event!,
    domainRestricted: true,
    allowedDomains: undefined,
  };

  // Signed-out view uses generic work-email copy and placeholder.
  state.signedIn = false;
  state.eligibility = null;
  const signedOutHtml = renderToStaticMarkup(<ClaimPage slug="acme" />);
  expect(signedOutHtml).toContain("Enter your work email");
  expect(signedOutHtml).toContain("you@company.com");
  expect(signedOutHtml).toContain("Sign in with your work email");
  expect(signedOutHtml).not.toContain("@acme.com");

  // Signed-in wrong-domain view names the visitor's own domain.
  state.signedIn = true;
  state.eligibility = {
    eligible: false,
    reason: "wrong_domain",
    identity: "alice@gmail.com",
    allowedDomains: undefined,
  };
  const wrongDomainHtml = renderToStaticMarkup(<ClaimPage slug="acme" />);
  expect(wrongDomainHtml).toContain("Use your work email");
  expect(wrongDomainHtml).toContain("@gmail.com");
  expect(wrongDomainHtml).toContain(
    "isn&#x27;t on the list for this event. Switch accounts and sign in with your work email."
  );
  expect(wrongDomainHtml).not.toContain("@acme.com");

  // SignInHint also hides the list if >3 domains are passed directly.
  const hintHtml = renderToStaticMarkup(
    <SignInHint
      identity="email"
      domainRestricted
      allowedDomains={["a.com", "b.com", "c.com", "d.com"]}
    />
  );
  expect(hintHtml).toContain("Enter your work email");
  expect(hintHtml).not.toContain("@a.com");
});

test("eligible company domain user sees the name field to claim", () => {
  state.eligibility = {
    eligible: true,
    identity: "alice@acme.com",
    instructionsViewed: true,
  };
  const html = renderToStaticMarkup(<ClaimPage slug="acme" />);
  expect(html).toContain("Your name");
  expect(html).toContain("Dispense my code");
});

test("AllowedDomainsField renders parsed badges, errors for emails, and public provider warning", () => {
  const validHtml = renderToStaticMarkup(
    <AllowedDomainsField id="domains" value="acme.com, acme.io" onChange={() => {}} />
  );
  expect(validHtml).toContain("@acme.com");
  expect(validHtml).toContain("@acme.io");
  expect(validHtml).not.toContain("public email provider");

  const errorHtml = renderToStaticMarkup(
    <AllowedDomainsField id="domains" value="alice@acme.com" onChange={() => {}} />
  );
  expect(errorHtml).toContain("not a full email address");

  const publicHtml = renderToStaticMarkup(
    <AllowedDomainsField id="domains" value="gmail.com" onChange={() => {}} />
  );
  expect(publicHtml).toContain("public email provider");
});
