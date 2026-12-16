export const CANONICAL_HOST = "www.trydevin.ai";

export const HOST_ALIASES: ReadonlyArray<{ host: string; permanent: boolean }> =
  [
    { host: "trydevin.ai", permanent: true },
    { host: "devinvendingmachine.com", permanent: true },
    { host: "www.devinvendingmachine.com", permanent: false },
  ];

// Shared caches in front of the app (Cloudflare) cache redirects for
// static-looking paths, and the redirect body is negotiated on Accept.
export const HOST_ALIAS_REDIRECT_HEADERS = [
  { key: "Cache-Control", value: "private, no-store" },
  { key: "Vary", value: "Accept" },
];

function hostCondition(host: string) {
  return [{ type: "host" as const, value: host.replace(/\./g, "\\.") }];
}

export function buildHostAliasRedirects() {
  return HOST_ALIASES.map(({ host, permanent }) => ({
    source: "/:path*",
    has: hostCondition(host),
    destination: `https://${CANONICAL_HOST}/:path*`,
    permanent,
  }));
}

export function buildHostAliasHeaders() {
  return HOST_ALIASES.map(({ host }) => ({
    source: "/:path*",
    has: hostCondition(host),
    headers: HOST_ALIAS_REDIRECT_HEADERS,
  }));
}
