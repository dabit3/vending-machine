import type { NextConfig } from "next";
import {
  buildHostAliasHeaders,
  buildHostAliasRedirects,
} from "./lib/canonical-host";
import { buildSecurityHeaders } from "./lib/security-headers";

const appVersion =
  process.env.VERCEL_DEPLOYMENT_ID ||
  process.env.VERCEL_GIT_COMMIT_SHA ||
  process.env.NEXT_PUBLIC_APP_VERSION ||
  (process.env.NODE_ENV === "production"
    ? `build-${Date.now().toString(36)}`
    : "dev");

const nextConfig: NextConfig = {
  env: {
    IS_DEVIN: process.env.IS_DEVIN || "",
    NEXT_PUBLIC_APP_VERSION: appVersion,
  },
  async redirects() {
    return [
      ...buildHostAliasRedirects(),
      {
        source: "/my-codes/get-started",
        destination: "/get-started",
        permanent: true,
      },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: buildSecurityHeaders(),
      },
      {
        source: "/:path*",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      },
      {
        source: "/",
        headers: [{ key: "X-Robots-Tag", value: "index, follow" }],
      },
      {
        source: "/privacy",
        headers: [{ key: "X-Robots-Tag", value: "index, follow" }],
      },
      {
        source: "/terms",
        headers: [{ key: "X-Robots-Tag", value: "index, follow" }],
      },
      {
        source: "/get-started",
        headers: [{ key: "X-Robots-Tag", value: "index, follow" }],
      },
      ...buildHostAliasHeaders(),
      {
        source: "/sw.js",
        headers: [
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self'" },
        ],
      },
    ];
  },
};

export default nextConfig;
