import { getClientAppVersion } from "@/lib/app-version";

export const dynamic = "force-dynamic";

export function GET(): Response {
  return Response.json(
    { version: getClientAppVersion() },
    {
      headers: {
        "Cache-Control": "no-store, no-cache, must-revalidate",
      },
    },
  );
}
