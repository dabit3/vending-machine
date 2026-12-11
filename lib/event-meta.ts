import { createHash } from "node:crypto";
import { cache } from "react";
import { auth } from "@clerk/nextjs/server";
import { fetchQuery } from "convex/nextjs";
import { api } from "@/convex/_generated/api";
import { getAppName } from "@/lib/app-name";
import { formatEventDateRange } from "@/lib/event-date";
import { markdownToPlainText } from "@/lib/markdown-plain";
import { isValidEventSlug } from "@/lib/slug";

export type EventMeta = {
  name: string;
  description?: string;
  eventDate?: string;
  eventEndDate?: string;
};

export type EventMetaLookup =
  | { status: "found"; event: EventMeta }
  | { status: "not_found" }
  | { status: "error" };

async function getConvexAuthToken(): Promise<string | null> {
  try {
    const { getToken } = await auth();
    return (await getToken({ template: "convex" })) ?? null;
  } catch {
    return null;
  }
}

// Request-scoped lookup so generateMetadata and the route component share one
// Convex query. Distinguishes a confirmed missing slug ("not_found", which
// triggers HTTP 404) from a missing deployment URL or transient network error
// ("error", which falls back to client-side rendering). Pass
// `authenticated = true` on page routes so event admins can still open
// unpublished event and QR links without hitting 404.
export const lookupEventMeta = cache(
  async (slug: string, authenticated = false): Promise<EventMetaLookup> => {
    if (!isValidEventSlug(slug)) {
      return { status: "not_found" };
    }
    try {
      const token = authenticated ? await getConvexAuthToken() : null;
      const event = token
        ? await fetchQuery(api.events.getBySlug, { slug }, { token })
        : await fetchQuery(api.events.getBySlug, { slug });
      if (!event) return { status: "not_found" };
      const plain = event.description
        ? markdownToPlainText(event.description).replace(/\s+/g, " ").trim()
        : "";
      const description = plain ? truncate(plain, 160) : undefined;
      return {
        status: "found",
        event: {
          name: event.name,
          description,
          eventDate: event.eventDate,
          eventEndDate: event.eventEndDate,
        },
      };
    } catch {
      return { status: "error" };
    }
  },
);

export async function fetchEventMeta(slug: string): Promise<EventMeta | null> {
  const result = await lookupEventMeta(slug);
  return result.status === "found" ? result.event : null;
}

export function eventOgCard(event: EventMeta) {
  return {
    eyebrow: event.eventDate
      ? formatEventDateRange(event.eventDate, event.eventEndDate)
      : `${process.env.NEXT_PUBLIC_IS_DEVIN ? "Devin " : ""}Event credit distribution`,
    title: event.name,
    subtitle: event.description ?? "Sign in to claim your credits.",
  };
}

export function ogCardVersion(card: {
  eyebrow: string;
  title: string;
  subtitle: string;
}): string {
  return createHash("sha256")
    .update(JSON.stringify([card.eyebrow, card.title, card.subtitle]))
    .digest("hex")
    .slice(0, 12);
}

// Versioned image metadata so social crawlers and link unfurlers fetch a fresh
// card whenever the event title, description, or dates change.
export function eventOgImage(slug: string, event: EventMeta) {
  const version = ogCardVersion(eventOgCard(event));
  return {
    url: `/${slug}/opengraph-image/${version}`,
    width: 1200,
    height: 630,
    type: "image/png",
    alt: `${event.name} · ${getAppName()}`,
  };
}

function truncate(text: string, max: number) {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1).trimEnd()}…`;
}
