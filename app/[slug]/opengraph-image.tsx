import { getAppName } from "@/lib/app-name";
import { formatEventDateRange } from "@/lib/event-date";
import { lookupEventMeta, type EventMeta } from "@/lib/event-meta";
import {
  OG_CONTENT_TYPE,
  OG_SIZE,
  type OgCard,
  homeCard,
  ogCardVersion,
  renderOgImage,
} from "@/lib/og-image";

export const dynamic = "force-dynamic";

function eventCard(event: EventMeta): OgCard {
  return {
    eyebrow: event.eventDate
      ? formatEventDateRange(event.eventDate, event.eventEndDate)
      : homeCard().eyebrow,
    title: event.name,
    subtitle: event.description ?? "Sign in to claim your credits.",
  };
}

// Include a content hash in the generated image URL so social platforms and
// link unfurlers fetch a fresh card whenever the event title, description,
// or dates change instead of reusing a cached image for the old URL.
export async function generateImageMetadata({
  params,
}: {
  params: { slug: string };
}) {
  const { slug } = await params;
  const result = await lookupEventMeta(slug);
  if (result.status === "not_found") {
    return [];
  }
  if (result.status === "error") {
    const card = homeCard();
    return [
      {
        id: ogCardVersion(card),
        alt: "Sign in to claim your credits.",
        size: OG_SIZE,
        contentType: OG_CONTENT_TYPE,
      },
    ];
  }
  const card = eventCard(result.event);
  return [
    {
      id: ogCardVersion(card),
      alt: `${result.event.name} · ${getAppName()}`,
      size: OG_SIZE,
      contentType: OG_CONTENT_TYPE,
    },
  ];
}

export default async function Image({
  params,
}: {
  params: Promise<{ slug: string }>;
  id?: Promise<string>;
}) {
  const { slug } = await params;
  const result = await lookupEventMeta(slug);
  if (result.status === "not_found") {
    return new Response("Not Found", { status: 404 });
  }
  if (result.status === "error") {
    return renderOgImage(homeCard());
  }
  return renderOgImage(eventCard(result.event));
}
