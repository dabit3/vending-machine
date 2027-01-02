import { expect, test } from "vitest";
import nextConfig from "../next.config";
import { CANONICAL_HOST, HOST_ALIASES } from "../lib/canonical-host";

test("alias hosts redirect to the canonical host inside the app, before other redirects", async () => {
  const rules = await nextConfig.redirects!();
  const aliasRules = rules.slice(0, HOST_ALIASES.length);
  expect(aliasRules.map((r) => r.has)).toEqual(
    HOST_ALIASES.map(({ host }) => [
      { type: "host", value: host.replace(/\./g, "\\.") },
    ]),
  );
  for (const rule of aliasRules) {
    expect(rule.source).toBe("/:path*");
    expect(rule.destination).toBe(`https://${CANONICAL_HOST}/:path*`);
  }
  expect(HOST_ALIASES.map((a) => a.host)).not.toContain(CANONICAL_HOST);
});

test("alias host redirects are never stored by shared caches and vary on Accept", async () => {
  const rules = await nextConfig.headers!();
  for (const { host } of HOST_ALIASES) {
    const value = host.replace(/\./g, "\\.");
    const rule = rules.find((r) =>
      r.has?.some((h) => h.type === "host" && h.value === value),
    );
    expect(rule?.source).toBe("/:path*");
    const headers = Object.fromEntries(
      rule!.headers.map((h) => [h.key, h.value]),
    );
    expect(headers["Cache-Control"]).toBe("private, no-store");
    expect(headers["Vary"]).toBe("Accept");
  }
});
