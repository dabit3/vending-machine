import { eventOgCard, lookupEventMeta } from "@/lib/event-meta";
import { homeCard, renderOgImage } from "@/lib/og-image";

export const dynamic = "force-dynamic";

const NO_STALE_CACHE_HEADERS = {
  "Cache-Control": "public, max-age=0, must-revalidate",
};

// Serves both versioned URLs (/<slug>/opengraph-image/<hash>) and legacy
// unversioned URLs (/<slug>/opengraph-image) with the latest event card so
// pre-existing link previews never 404 after an event edit.
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ slug: string; version?: string[] }> },
) {
  const { slug } = await params;
  const result = await lookupEventMeta(slug);
  if (result.status === "not_found") {
    return new Response("Not Found", { status: 404 });
  }
  const card = result.status === "found" ? eventOgCard(result.event) : homeCard();
  return renderOgImage(card, { headers: NO_STALE_CACHE_HEADERS });
}
