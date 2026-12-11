import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";
import {
  emailDomain,
  formatAllowedDomains,
  isPublicEmailDomain,
  matchesAllowedDomain,
  normalizeDomain,
  parseAllowedDomains,
} from "../lib/allowed-domains";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const modules = import.meta.glob("../convex/**/*.ts");

const adminIdentity = {
  subject: "admin-1",
  email: "admin@cognition.ai",
  emailVerified: true,
};

const acmeAlice = {
  subject: "alice",
  email: "Alice@Acme.com",
  emailVerified: true,
};

const acmeBob = {
  subject: "bob",
  email: "bob@acme.io",
  emailVerified: true,
};

const personalUser = {
  subject: "personal",
  email: "alice@gmail.com",
  emailVerified: true,
};

const subdomainUser = {
  subject: "sub",
  email: "alice@sub.acme.com",
  emailVerified: true,
};

async function setupAdmin() {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    await ctx.db.insert("admins", { email: "admin@cognition.ai" });
  });
  return { t, admin: t.withIdentity(adminIdentity) };
}

test("domain normalization, parsing, matching, and formatting", () => {
  expect(normalizeDomain("  Acme.COM  ")).toBe("acme.com");
  expect(normalizeDomain("@acme.com")).toBe("acme.com");
  expect(normalizeDomain("https://Acme.com/")).toBe("acme.com");
  expect(normalizeDomain("sub.acme.co.uk")).toBe("sub.acme.co.uk");
  expect(normalizeDomain("alice@acme.com")).toBeNull();
  expect(normalizeDomain("localhost")).toBeNull();
  expect(normalizeDomain("-bad.com")).toBeNull();
  expect(normalizeDomain("")).toBeNull();

  expect(parseAllowedDomains("Acme.com, @acme.io\nacme.com  bad@email.com")).toEqual({
    domains: ["acme.com", "acme.io"],
    invalid: ["bad@email.com"],
  });

  expect(emailDomain("Alice@Acme.com")).toBe("acme.com");
  expect(emailDomain("@handle")).toBeNull();

  expect(matchesAllowedDomain("alice@acme.com", ["acme.com"])).toBe(true);
  expect(matchesAllowedDomain("alice@sub.acme.com", ["acme.com"])).toBe(false);
  expect(matchesAllowedDomain("alice@gmail.com", ["acme.com"])).toBe(false);
  expect(matchesAllowedDomain("alice@acme.com", undefined)).toBe(false);

  expect(isPublicEmailDomain("gmail.com")).toBe(true);
  expect(isPublicEmailDomain("acme.com")).toBe(false);

  expect(formatAllowedDomains(["acme.com"])).toBe("@acme.com");
  expect(formatAllowedDomains(["acme.com", "acme.io"])).toBe("@acme.com or @acme.io");
  expect(formatAllowedDomains(["a.com", "b.com", "c.com"])).toBe("@a.com, @b.com, or @c.com");
});

test("company domain events allow matching work emails and reject other domains", async () => {
  const { t, admin } = await setupAdmin();
  const { id: eventId, slug } = await admin.mutation(api.events.create, {
    name: "Acme Corp",
    allowedDomains: ["@Acme.com", "acme.io"],
    codeBlocks: [{ codes: ["ACME-1", "ACME-2"] }],
  });

  const publicEvent = await t.query(api.events.getBySlug, { slug });
  expect(publicEvent).toMatchObject({
    dynamic: false,
    allowedDomains: ["acme.com", "acme.io"],
  });

  const alice = t.withIdentity(acmeAlice);
  const bob = t.withIdentity(acmeBob);
  const personal = t.withIdentity(personalUser);
  const sub = t.withIdentity(subdomainUser);

  // Matching domains are eligible without being pre-uploaded.
  expect(await alice.query(api.claims.eligibility, { slug })).toMatchObject({
    eligible: true,
    identity: "alice@acme.com",
  });
  expect(await bob.query(api.claims.eligibility, { slug })).toMatchObject({
    eligible: true,
    identity: "bob@acme.io",
  });

  // Personal emails and non-listed subdomains get wrong_domain.
  expect(await personal.query(api.claims.eligibility, { slug })).toMatchObject({
    eligible: false,
    reason: "wrong_domain",
    identity: "alice@gmail.com",
    allowedDomains: ["acme.com", "acme.io"],
  });
  expect(await sub.query(api.claims.eligibility, { slug })).toMatchObject({
    eligible: false,
    reason: "wrong_domain",
  });

  // Personal email cannot claim or request waitlist access.
  expect(
    await personal.mutation(api.claims.claim, { slug, name: "Alice" })
  ).toMatchObject({
    ok: false,
    error:
      "@gmail.com isn't on the list for this event. Switch accounts and sign in with your work email.",
  });
  expect(
    await personal.mutation(api.waitlist.requestAccess, { slug })
  ).toMatchObject({
    ok: false,
    error:
      "@gmail.com isn't on the list for this event. Switch accounts and sign in with your work email.",
  });

  // Name is required for self-enrolling company domain claims.
  expect(await alice.mutation(api.claims.claim, { slug })).toMatchObject({
    ok: false,
    error: "Enter your name to claim your code.",
  });

  // Alice and Bob each claim one code and are recorded in emails.
  const first = await alice.mutation(api.claims.claim, { slug, name: "Alice Smith" });
  expect(first).toMatchObject({ ok: true, alreadyClaimed: false });
  const second = await alice.mutation(api.claims.claim, { slug, name: "Alice Smith" });
  expect(second).toMatchObject({ ok: true, alreadyClaimed: true, code: first.ok ? first.code : "" });

  const bobClaim = await bob.mutation(api.claims.claim, { slug, name: "Bob Jones" });
  expect(bobClaim).toMatchObject({ ok: true, alreadyClaimed: false });
  if (first.ok && bobClaim.ok) {
    expect(bobClaim.code).not.toBe(first.code);
  }

  const participants = await admin.query(api.emails.list, { eventId });
  expect(participants.map((p) => p.email).sort()).toEqual([
    "alice@acme.com",
    "bob@acme.io",
  ]);
});

test("company domain events enforce blacklist, instructions, and code release cleanup", async () => {
  const { t, admin } = await setupAdmin();
  const { id: eventId, slug } = await admin.mutation(api.events.create, {
    name: "Acme Corp",
    allowedDomains: ["acme.com"],
    claimInstructions: "Redeem on trydevin.ai.",
    codeBlocks: [{ codes: ["ACME-1"] }],
  });

  const alice = t.withIdentity(acmeAlice);

  // Instructions gate works on domain-restricted events.
  expect(
    await alice.mutation(api.claims.claim, { slug, name: "Alice" })
  ).toMatchObject({
    ok: false,
    error: "Read the redemption instructions before claiming your code.",
  });
  await alice.mutation(api.claims.markInstructionsRead, { slug });
  expect(await alice.query(api.claims.eligibility, { slug })).toMatchObject({
    eligible: true,
    instructionsViewed: true,
  });

  // Blacklisting blocks even an employee on an allowed domain who already read instructions.
  await admin.mutation(api.blacklist.add, { email: "alice@acme.com" });
  expect(await alice.query(api.claims.eligibility, { slug })).toMatchObject({
    eligible: false,
    reason: "not_listed",
  });
  expect(
    await alice.mutation(api.claims.claim, { slug, name: "Alice" })
  ).toMatchObject({ ok: false });

  // Unblacklisting lets her claim; releasing her code removes her auto-enrolled email row.
  const bl = await admin.query(api.blacklist.list, {});
  await admin.mutation(api.blacklist.remove, { id: bl[0]._id });
  const claimed = await alice.mutation(api.claims.claim, { slug, name: "Alice" });
  expect(claimed).toMatchObject({ ok: true, code: "ACME-1" });

  const codes = await admin.query(api.codes.list, { eventId });
  await admin.mutation(api.codes.release, { id: codes[0]._id });
  expect(await admin.query(api.emails.list, { eventId })).toEqual([]);
});

test("admin create/update validates allowedDomains and rejects X-handle combinations", async () => {
  const { admin } = await setupAdmin();

  await expect(
    admin.mutation(api.events.create, {
      name: "Bad Domain",
      allowedDomains: ["alice@acme.com"],
    })
  ).rejects.toThrow(/valid email domains/i);

  await expect(
    admin.mutation(api.events.create, {
      name: "X With Domain",
      identity: "x",
      allowedDomains: ["acme.com"],
    })
  ).rejects.toThrow(/email-identified events/i);

  const { id, slug } = await admin.mutation(api.events.create, {
    name: "Acme",
    allowedDomains: ["acme.com"],
  });

  // Updating allowedDomains works and clearing with [] returns to participant list mode.
  await admin.mutation(api.events.update, {
    id,
    name: "Acme",
    slug,
    allowedDomains: ["acme.com", "acme.dev"],
  });
  const updated = await admin.query(api.events.get, { id });
  expect(updated?.allowedDomains).toEqual(["acme.com", "acme.dev"]);
  expect(updated?.dynamic).toBeUndefined();

  await admin.mutation(api.events.update, {
    id,
    name: "Acme",
    slug,
    allowedDomains: [],
  });
  const cleared = await admin.query(api.events.get, { id });
  expect(cleared?.allowedDomains).toBeUndefined();
  expect(cleared?.dynamic).toBeUndefined();
});

test("unauthenticated claimByDomainEmail emails a code, resends same code on repeat, and lets user view it after signing in", async () => {
  vi.useFakeTimers();
  try {
    vi.stubEnv("RESEND_API_KEY", "re_test_key");
    const sentPayloads: Array<{ to: string[]; text: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: { body?: string }) => {
        if (init?.body) {
          sentPayloads.push(JSON.parse(init.body));
        }
        return new Response(JSON.stringify({ id: "email_1" }), { status: 200 });
      })
    );

    const { t, admin } = await setupAdmin();
    const { id: eventId, slug } = await admin.mutation(api.events.create, {
      name: "Fiserv Workshop",
      allowedDomains: ["fiserv.com"],
      codeBlocks: [{ codes: ["FISERV-1", "FISERV-2"] }],
    });

    // Unauthenticated call with matching domain succeeds without returning the code.
    const first = await t.mutation(api.claims.claimByDomainEmail, {
      slug,
      email: "  Nader@Fiserv.com ",
    });
    expect(first).toEqual({
      ok: true,
      email: "nader@fiserv.com",
      codeCount: 1,
    });
    expect("code" in first).toBe(false);
    expect("codes" in first).toBe(false);
    expect("alreadyClaimed" in first).toBe(false);

    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(sentPayloads).toHaveLength(1);
    expect(sentPayloads[0].to).toEqual(["nader@fiserv.com"]);

    const codesAfterFirst = await admin.query(api.codes.list, { eventId });
    const claimed = codesAfterFirst.filter((c) => c.claimedBy === "nader@fiserv.com");
    expect(claimed).toHaveLength(1);
    const assignedCode = claimed[0].code;
    expect(sentPayloads[0].text).toContain(assignedCode);

    // Immediate repeat within the resend cooldown does not flood the inbox.
    const throttled = await t.mutation(api.claims.claimByDomainEmail, {
      slug,
      email: "nader@fiserv.com",
    });
    expect(throttled).toEqual({
      ok: true,
      email: "nader@fiserv.com",
      codeCount: 1,
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(sentPayloads).toHaveLength(1);

    // Repeat entry after the cooldown resends the same code rather than issuing a new one.
    vi.advanceTimersByTime(2 * 60 * 1000 + 1000);
    const second = await t.mutation(api.claims.claimByDomainEmail, {
      slug,
      email: "nader@fiserv.com",
    });
    expect(second).toEqual({
      ok: true,
      email: "nader@fiserv.com",
      codeCount: 1,
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(sentPayloads).toHaveLength(2);
    expect(sentPayloads[1].to).toEqual(["nader@fiserv.com"]);
    expect(sentPayloads[1].text).toContain(assignedCode);

    const codesAfterSecond = await admin.query(api.codes.list, { eventId });
    expect(codesAfterSecond.filter((c) => c.claimedBy)).toHaveLength(1);

    // Alias of the same email cannot claim a second code.
    const alias = await t.mutation(api.claims.claimByDomainEmail, {
      slug,
      email: "nader+second@fiserv.com",
    });
    expect(alias).toMatchObject({
      ok: false,
      error: expect.stringContaining("isn't eligible"),
    });

    // Signing in later with the same verified email shows the claimed code on the event page and /my-codes.
    const signedInNader = t.withIdentity({
      subject: "nader-1",
      email: "nader@fiserv.com",
      emailVerified: true,
    });
    const elig = await signedInNader.query(api.claims.eligibility, { slug });
    expect(elig).toMatchObject({
      eligible: true,
      identity: "nader@fiserv.com",
      claimed: { code: assignedCode },
    });
    const myCodes = await signedInNader.query(api.codes.mine, {});
    expect(myCodes?.map((c) => c.code)).toEqual([assignedCode]);
  } finally {
    vi.useRealTimers();
  }
});

test("claimByDomainEmail enforces domain, event mode, blacklist, Resend config, and all-mode", async () => {
  vi.useFakeTimers();
  try {
    const { t, admin } = await setupAdmin();
    const { slug: listSlug } = await admin.mutation(api.events.create, {
      name: "List Event",
      codeBlocks: [{ codes: ["LIST-1"] }],
    });
    const { slug: dynamicSlug } = await admin.mutation(api.events.create, {
      name: "Dynamic Event",
      dynamic: true,
      codeBlocks: [{ codes: ["DYN-1"] }],
    });
    const { id: domainEventId, slug: domainSlug } = await admin.mutation(
      api.events.create,
      {
        name: "Acme All",
        allowedDomains: ["acme.com"],
        claimMode: "all",
        codeBlocks: [
          { name: "Pro", codes: ["PRO-1"] },
          { name: "Max", codes: ["MAX-1"] },
        ],
      }
    );

    // Fails cleanly without dispensing if RESEND_API_KEY is unset.
    vi.stubEnv("RESEND_API_KEY", "");
    expect(
      await t.mutation(api.claims.claimByDomainEmail, {
        slug: domainSlug,
        email: "alice@acme.com",
      })
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining("Email delivery isn't configured"),
    });
    const untouched = await admin.query(api.codes.list, { eventId: domainEventId });
    expect(untouched.every((c) => !c.claimedBy)).toBe(true);

    // Enable Resend for remaining checks.
    vi.stubEnv("RESEND_API_KEY", "re_test_key");
    const sentPayloads: Array<{ to: string[]; text: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: { body?: string }) => {
        if (init?.body) {
          sentPayloads.push(JSON.parse(init.body));
        }
        return new Response(JSON.stringify({ id: "email_2" }), { status: 200 });
      })
    );

    // Non-domain events reject unauthenticated domain-email claims.
    expect(
      await t.mutation(api.claims.claimByDomainEmail, {
        slug: listSlug,
        email: "alice@acme.com",
      })
    ).toMatchObject({ ok: false, error: "Sign in to claim your code." });
    expect(
      await t.mutation(api.claims.claimByDomainEmail, {
        slug: dynamicSlug,
        email: "alice@acme.com",
      })
    ).toMatchObject({ ok: false, error: "Sign in to claim your code." });

    // Invalid email and wrong domain rejected.
    expect(
      await t.mutation(api.claims.claimByDomainEmail, {
        slug: domainSlug,
        email: "not-an-email",
      })
    ).toMatchObject({ ok: false, error: "Enter a valid email address." });
    expect(
      await t.mutation(api.claims.claimByDomainEmail, {
        slug: domainSlug,
        email: "alice@foo@acme.com",
      })
    ).toMatchObject({ ok: false, error: "Enter a valid email address." });
    expect(
      await t.mutation(api.claims.claimByDomainEmail, {
        slug: domainSlug,
        email: "alice foo@acme.com",
      })
    ).toMatchObject({ ok: false, error: "Enter a valid email address." });
    expect(
      await t.mutation(api.claims.claimByDomainEmail, {
        slug: domainSlug,
        email: "alice@gmail.com",
      })
    ).toMatchObject({
      ok: false,
      error:
        "@gmail.com isn't on the list for this event. Use your work email instead.",
    });

    // Blacklisted address rejected.
    await admin.mutation(api.blacklist.add, { email: "blocked@acme.com" });
    expect(
      await t.mutation(api.claims.claimByDomainEmail, {
        slug: domainSlug,
        email: "blocked@acme.com",
      })
    ).toMatchObject({ ok: false, error: expect.stringContaining("not eligible") });

    // "all" mode dispenses both blocks and emails both, then resends both on repeat.
    const allRes = await t.mutation(api.claims.claimByDomainEmail, {
      slug: domainSlug,
      email: "alice@acme.com",
    });
    expect(allRes).toEqual({
      ok: true,
      email: "alice@acme.com",
      codeCount: 2,
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(sentPayloads).toHaveLength(1);
    expect(sentPayloads[0].text).toContain("PRO-1");
    expect(sentPayloads[0].text).toContain("MAX-1");

    vi.advanceTimersByTime(2 * 60 * 1000 + 1000);
    const repeatAll = await t.mutation(api.claims.claimByDomainEmail, {
      slug: domainSlug,
      email: "alice@acme.com",
    });
    expect(repeatAll).toEqual({
      ok: true,
      email: "alice@acme.com",
      codeCount: 2,
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(sentPayloads).toHaveLength(2);
    expect(sentPayloads[1].text).toContain("PRO-1");
    expect(sentPayloads[1].text).toContain("MAX-1");

    // Out of stock for a second user.
    expect(
      await t.mutation(api.claims.claimByDomainEmail, {
        slug: domainSlug,
        email: "bob@acme.com",
      })
    ).toMatchObject({
      ok: false,
      error: "All codes for this event have been claimed.",
    });
  } finally {
    vi.useRealTimers();
  }
});

test("signed-in attendee can collect remaining all-mode blocks after a partial domain-email claim", async () => {
  vi.useFakeTimers();
  try {
    vi.stubEnv("RESEND_API_KEY", "re_test_key");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ id: "email_3" }), { status: 200 }))
    );

    const { t, admin } = await setupAdmin();
    const { id: eventId, slug } = await admin.mutation(api.events.create, {
      name: "Acme Partial All",
      allowedDomains: ["acme.com"],
      claimMode: "all",
      claimInstructions: "Redeem at checkout.",
      codeBlocks: [
        { name: "Pro", codes: ["PRO-1"] },
        { name: "Max", codes: ["MAX-1"] },
      ],
    });

    // Claim Max first with Bob so only Pro is in stock for Alice's domain-email claim.
    const bob = t.withIdentity({
      subject: "bob-1",
      email: "bob@acme.com",
      emailVerified: true,
    });
    await bob.mutation(api.claims.claim, {
      slug,
      name: "Bob",
      instructionsRead: true,
    });
    // Restock only Pro so Alice gets Pro via domain email.
    await admin.mutation(api.codes.add, {
      eventId,
      codes: ["PRO-2"],
      codeType: "Pro",
    });

    const partial = await t.mutation(api.claims.claimByDomainEmail, {
      slug,
      email: "alice@acme.com",
    });
    expect(partial).toEqual({
      ok: true,
      email: "alice@acme.com",
      codeCount: 1,
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    // Later Max is restocked; Alice signs in and clicks "Dispense it now" without
    // re-entering a name or re-acknowledging instructions.
    await admin.mutation(api.codes.add, {
      eventId,
      codes: ["MAX-2"],
      codeType: "Max",
    });
    const alice = t.withIdentity({
      subject: "alice-1",
      email: "alice@acme.com",
      emailVerified: true,
    });
    const collected = await alice.mutation(api.claims.claim, { slug });
    expect(collected).toMatchObject({ ok: true, alreadyClaimed: false });
    if (collected.ok) {
      expect(collected.codes?.map((c) => c.code).sort()).toEqual([
        "MAX-2",
        "PRO-2",
      ]);
    }
  } finally {
    vi.useRealTimers();
  }
});

test("domain cap allows up to 100 domains and hides >3 domains from public claim pages and errors", async () => {
  vi.useFakeTimers();
  try {
    vi.stubEnv("RESEND_API_KEY", "re_test_key");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ id: "email_4" }), { status: 200 }))
    );

    const { t, admin } = await setupAdmin();
    const hundredDomains = Array.from({ length: 100 }, (_, i) => `corp${i + 1}.com`);

    // 101 domains are rejected; 100 domains succeed.
    await expect(
      admin.mutation(api.events.create, {
        name: "Too Many Domains",
        allowedDomains: [...hundredDomains, "corp101.com"],
        codeBlocks: [{ codes: ["OVER-1"] }],
      })
    ).rejects.toThrow(/up to 100/);

    const { slug } = await admin.mutation(api.events.create, {
      name: "Partner Summit",
      allowedDomains: hundredDomains,
      codeBlocks: [{ codes: ["SUMMIT-1", "SUMMIT-2"] }],
    });

    // Public getBySlug marks domainRestricted=true but omits the domain list.
    const pub = await t.query(api.events.getBySlug, { slug });
    expect(pub?.domainRestricted).toBe(true);
    expect(pub?.allowedDomains).toBeUndefined();

    // Signed-in wrong-domain eligibility omits allowedDomains.
    const wrongSignedIn = t.withIdentity({
      subject: "gmail-user",
      email: "alice@gmail.com",
      emailVerified: true,
    });
    const elig = await wrongSignedIn.query(api.claims.eligibility, { slug });
    expect(elig).toEqual({
      eligible: false,
      reason: "wrong_domain",
      identity: "alice@gmail.com",
      allowedDomains: undefined,
    });

    // Signed-in wrong-domain claim names the visitor's own domain without listing allowed domains.
    const signedInClaim = await wrongSignedIn.mutation(api.claims.claim, {
      slug,
      name: "Alice",
    });
    expect(signedInClaim).toEqual({
      ok: false,
      error:
        "@gmail.com isn't on the list for this event. Switch accounts and sign in with your work email.",
    });

    // Signed-out wrong-domain email claim names the visitor's own domain without listing allowed domains.
    const unauthClaim = await t.mutation(api.claims.claimByDomainEmail, {
      slug,
      email: "alice@gmail.com",
    });
    expect(unauthClaim).toEqual({
      ok: false,
      error:
        "@gmail.com isn't on the list for this event. Use your work email instead.",
    });

    // Waitlist request also hides the >3 domain list.
    const waitlistRes = await wrongSignedIn.mutation(api.waitlist.requestAccess, {
      slug,
    });
    expect(waitlistRes).toEqual({
      ok: false,
      error:
        "@gmail.com isn't on the list for this event. Switch accounts and sign in with your work email.",
    });

    // Matching one of the 100 domains still succeeds.
    const okClaim = await t.mutation(api.claims.claimByDomainEmail, {
      slug,
      email: "bob@corp100.com",
    });
    expect(okClaim).toEqual({
      ok: true,
      email: "bob@corp100.com",
      codeCount: 1,
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  } finally {
    vi.useRealTimers();
  }
});
