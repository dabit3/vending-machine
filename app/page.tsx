"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowRight, ArrowUpRight, LogIn, Ticket, UserPlus } from "lucide-react";
import FavoriteButton from "@/components/FavoriteButton";
import { QRCodeSVG } from "qrcode.react";
import { SignInButton, SignUpButton } from "@clerk/nextjs";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { useViewerAuth } from "@/lib/use-viewer-auth";
import {
  daysSinceEventEnded,
  formatEventDateRange,
  newestEventsFirst,
} from "@/lib/event-date";
import { markdownToPlainText } from "@/lib/markdown-plain";
import SiteHeader from "@/components/SiteHeader";
import SiteFooter from "@/components/SiteFooter";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  EmptyDescription,
} from "@/components/ui/empty";
import { cn } from "@/lib/utils";
import { APP_URL, getAppName } from "@/lib/app-name";

// Hero call-to-action: larger than the stock `lg` button, and full-width
// with a taller tap target on phones.
const HERO_BUTTON =
  "h-12 min-w-44 gap-2 px-7 text-base has-data-[icon=inline-start]:pl-6 sm:h-11 sm:min-w-0 sm:px-4.5 sm:text-[15px] sm:has-data-[icon=inline-start]:pl-3.5 [&_svg:not([class*='size-'])]:size-4.5";

interface EventItem {
  _id: string;
  _creationTime?: number;
  name: string;
  slug: string;
  description?: string;
  eventDate?: string;
  eventEndDate?: string;
  claimed: boolean;
  favorite?: boolean;
}

// A starred event; `manages` ones open the manage page.
interface StarredItem {
  _id: string;
  _creationTime?: number;
  name: string;
  slug: string;
  description?: string;
  eventDate?: string;
  eventEndDate?: string;
  manages: boolean;
}

type ManagedItem = Omit<StarredItem, "manages">;

const RECENT_EVENT_COUNT = 3;

// Events are never listed publicly: attendees arrive through the claim URL or
// QR code their organizer shares. The page introduces the app to visitors and,
// once someone signs in, lists the events their email is eligible for.
export default function Home() {
  const { authReady, signedIn, canQuery } = useViewerAuth();
  const mine = useQuery(api.events.mine, canQuery ? {} : "skip");
  const starred = useQuery(api.favorites.mine, canQuery ? {} : "skip");
  const latestManaged = useQuery(
    api.events.latestManaged,
    canQuery ? {} : "skip",
  );

  return (
    <div className="flex min-h-screen flex-col">
      <SiteHeader width="wide" showSignIn={false} />
      <main
        id="main-content"
        className="mx-auto grid w-full max-w-6xl flex-1 lg:grid-cols-2"
      >
        <section className="flex flex-col items-center justify-center px-4 py-14 text-center sm:px-6 lg:items-start lg:py-20 lg:pr-12 lg:text-left">
          <p className="eyebrow animate-in fade-in slide-in-from-bottom-2 fill-mode-both duration-500 text-muted-foreground motion-reduce:animate-none">
            {process.env.NEXT_PUBLIC_IS_DEVIN ? "Devin " : ""}Event credit
            distribution
          </p>
          <h1 className="animate-in fade-in slide-in-from-bottom-2 fill-mode-both duration-500 delay-100 mt-6 font-heading text-5xl leading-[0.98] font-semibold tracking-[-0.03em] text-balance motion-reduce:animate-none sm:text-6xl lg:text-7xl">
            {getAppName()}
          </h1>
          {!authReady ? (
            <div
              className="mt-5 flex w-full max-w-md flex-col items-center gap-2.5 lg:items-start"
              role="status"
              aria-label="Checking sign-in"
            >
              <Skeleton className="h-4 w-full rounded" />
              <Skeleton className="h-4 w-3/4 rounded" />
              <Skeleton className="mt-4 h-12 w-44 rounded-md sm:h-11 sm:w-32" />
            </div>
          ) : signedIn ? (
            <>
              <p className="animate-in fade-in slide-in-from-bottom-2 fill-mode-both duration-500 delay-200 mt-5 max-w-md text-[15px] leading-relaxed text-muted-foreground motion-reduce:animate-none">
                Welcome back. You&apos;re eligible for the events listed here.
              </p>
              <div className="animate-in fade-in slide-in-from-bottom-2 fill-mode-both duration-500 delay-300 mt-8 flex w-full max-w-md flex-wrap items-center justify-center gap-2.5 motion-reduce:animate-none lg:justify-start">
                <Link
                  href="/my-codes"
                  className={cn(
                    buttonVariants({ variant: "outline", size: "lg" }),
                    HERO_BUTTON,
                  )}
                >
                  <Ticket data-icon="inline-start" />
                  My codes
                </Link>
                <Link
                  href="/get-started"
                  className={cn(
                    buttonVariants({ variant: "ghost", size: "lg" }),
                    HERO_BUTTON,
                    "text-muted-foreground",
                  )}
                >
                  Get started with Devin
                  <ArrowRight data-icon="inline-end" aria-hidden />
                </Link>
              </div>
              <p className="mt-7 text-xs text-muted-dim">
                Not seeing your event? Contact the event organizer.
              </p>
            </>
          ) : (
            <>
              <p className="animate-in fade-in slide-in-from-bottom-2 fill-mode-both duration-500 delay-200 mt-5 max-w-md text-[15px] leading-relaxed text-muted-foreground motion-reduce:animate-none">
                Sign in to claim your credits.
              </p>
              <div className="animate-in fade-in slide-in-from-bottom-2 fill-mode-both duration-500 delay-300 mt-8 flex w-full max-w-md flex-wrap items-center justify-center gap-2.5 motion-reduce:animate-none lg:justify-start">
                <SignInButton mode="redirect" withSignUp>
                  <Button variant="brand" size="lg" className={HERO_BUTTON}>
                    <LogIn data-icon="inline-start" />
                    Sign in
                  </Button>
                </SignInButton>
                <SignUpButton mode="redirect">
                  <Button variant="outline" size="lg" className={HERO_BUTTON}>
                    Create an account
                  </Button>
                </SignUpButton>
              </div>
            </>
          )}
        </section>

        <section
          className={cn(
            "relative flex items-center justify-center overflow-hidden border-t border-border/65 px-4 py-12 sm:px-6 lg:border-t-0 lg:border-l lg:py-16",
            // A phone can't scan a QR code shown on its own screen, so the
            // signed-out card only appears alongside the intro on desktop.
            !signedIn && "hidden lg:flex",
          )}
          aria-label={signedIn ? "Your events" : "How to claim"}
        >
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 bg-dotgrid [mask-image:radial-gradient(ellipse_70%_70%_at_50%_50%,black,transparent)]"
          />
          {signedIn || !authReady ? (
            <YourEvents
              events={signedIn ? mine : undefined}
              starred={signedIn ? starred : undefined}
              managed={signedIn ? latestManaged : undefined}
            />
          ) : (
            <div className="relative w-[300px] max-w-full rounded-2xl bg-card p-6 text-center shadow-(--shadow-card) ring-1 ring-foreground/10">
              <div className="rounded-lg bg-white p-3">
                <QRCodeSVG
                  value={APP_URL}
                  size={228}
                  marginSize={0}
                  fgColor="#000000"
                  bgColor="#ffffff"
                  className="size-full"
                  aria-label={`QR code linking to ${APP_URL}`}
                />
              </div>
              <p className="eyebrow mt-4 text-muted-foreground">Scan to claim</p>
              <p className="mt-1.5 text-[13px] font-medium">
                Your event&apos;s QR code, at the venue
              </p>
            </div>
          )}
        </section>
      </main>
      <SiteFooter width="wide" />
    </div>
  );
}

function YourEvents({
  events,
  starred,
  managed,
}: {
  events: EventItem[] | null | undefined;
  // Starred events the viewer manages or attends, pinned above the list.
  starred: StarredItem[] | undefined;
  // Latest unstarred events the viewer has admin access to.
  managed: ManagedItem[] | undefined;
}) {
  const [showAll, setShowAll] = useState(false);
  if (
    events === undefined ||
    (events !== null && (starred === undefined || managed === undefined))
  ) {
    return (
      <div
        className="relative grid w-full max-w-md gap-3"
        role="status"
        aria-label="Loading your events"
      >
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-[74px] rounded-xl" />
        ))}
      </div>
    );
  }
  if (events === null) {
    return (
      <Alert variant="destructive" className="relative max-w-md">
        <AlertTitle>
          Your account needs a verified email address to see your events.
        </AlertTitle>
      </Alert>
    );
  }
  const pinned = newestEventsFirst(starred ?? []);
  const pinnedIds = new Set(pinned.map((event) => event._id));
  const managedEvents = (managed ?? []).filter(
    (event) => !pinnedIds.has(event._id),
  );
  if (events.length === 0 && pinned.length === 0 && managedEvents.length === 0) {
    return (
      <Empty className="relative w-full max-w-md border border-dashed border-border-strong bg-background/60 py-14">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Ticket />
          </EmptyMedia>
          <EmptyTitle>No events yet</EmptyTitle>
          <EmptyDescription>
            Events you&apos;re eligible for will show up here. Open the link or
            scan the QR code from your organizer to get started.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  const claimedIds = new Set(
    events.filter((event) => event.claimed).map((event) => event._id),
  );
  const sorted = newestEventsFirst(
    events.filter((event) => !pinnedIds.has(event._id)),
  );
  const hasMore = sorted.length > RECENT_EVENT_COUNT;
  const shown = showAll ? sorted : sorted.slice(0, RECENT_EVENT_COUNT);
  return (
    <div className="relative grid w-full max-w-md gap-3">
      {pinned.length > 0 ? (
        <>
          <h2 className="px-1 text-sm font-medium text-muted-foreground">
            Starred
          </h2>
          <ul
            className={cn(
              "grid min-w-0 gap-3",
              (managedEvents.length > 0 || sorted.length > 0) && "mb-3",
            )}
          >
            {pinned.map((event, index) => (
              <EventCard
                key={event._id}
                event={{
                  ...event,
                  favorite: true,
                  claimed: claimedIds.has(event._id),
                }}
                href={
                  event.manages
                    ? `/admin/events/${event._id}`
                    : `/${event.slug}`
                }
                walkUpHref={event.manages ? `/wu/${event.slug}` : undefined}
                manages={event.manages}
                index={index}
              />
            ))}
          </ul>
        </>
      ) : null}
      {managedEvents.length > 0 ? (
        <>
          <div className="flex items-center justify-between gap-2 px-1">
            <h2 className="text-sm font-medium text-muted-foreground">
              Latest events you manage
            </h2>
            <Link
              href="/admin"
              className="rounded-sm text-xs font-medium text-muted-dim transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              All admin events
            </Link>
          </div>
          <ul
            className={cn("grid min-w-0 gap-3", sorted.length > 0 && "mb-3")}
          >
            {managedEvents.map((event, index) => (
              <EventCard
                key={event._id}
                event={{
                  ...event,
                  favorite: false,
                  claimed: false,
                }}
                href={`/admin/events/${event._id}`}
                walkUpHref={`/wu/${event.slug}`}
                manages
                index={index}
              />
            ))}
          </ul>
        </>
      ) : null}
      {sorted.length > 0 ? (
        <>
          <h2 className="px-1 text-sm font-medium text-muted-foreground">
            Your events
          </h2>
          <ul id="your-events" className="grid min-w-0 gap-3">
            {shown.map((event, index) => (
              <EventCard
                key={event._id}
                event={event}
                href={`/${event.slug}`}
                index={index}
              />
            ))}
          </ul>
          {hasMore ? (
            <Button
              variant="ghost"
              size="sm"
              className="justify-self-center text-muted-foreground"
              aria-controls="your-events"
              aria-expanded={showAll}
              onClick={() => setShowAll((v) => !v)}
            >
              {showAll ? "Show fewer" : `View all ${sorted.length} events`}
            </Button>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function EventCard({
  event,
  href,
  walkUpHref,
  manages,
  index,
}: {
  event: EventItem;
  href: string;
  // Mobile/touch shortcut to the walk-up claim page for managed events.
  walkUpHref?: string;
  // The link opens the manage page rather than the claim page.
  manages?: boolean;
  index: number;
}) {
  const past = event.eventDate
    ? daysSinceEventEnded(event.eventDate, event.eventEndDate) > 0
    : false;
  return (
    <li
      className={cn(
        "flex min-w-0 flex-col overflow-hidden rounded-xl bg-card text-sm shadow-(--shadow-card) ring-1 ring-foreground/10 transition-[box-shadow,opacity] hover:ring-foreground/25 animate-in fade-in slide-in-from-bottom-1 fill-mode-both duration-300 motion-reduce:animate-none",
        past && "opacity-70 focus-within:opacity-100 hover:opacity-100",
      )}
      style={{ animationDelay: `${Math.min(index, 10) * 40}ms` }}
    >
      <div className="flex min-w-0 items-center pr-2">
        <Link
          href={href}
          className="group flex min-w-0 flex-1 items-center justify-between gap-4 rounded-xl py-4 pr-2 pl-5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <span className="min-w-0">
            <span className="block truncate font-heading text-base font-medium tracking-tight">
              {event.name}
            </span>
            {event.eventDate || event.description ? (
              <span className="mt-1 block truncate text-xs text-muted-dim">
                {event.eventDate ? (
                  <time dateTime={event.eventDate} className="tabular-nums">
                    {formatEventDateRange(event.eventDate, event.eventEndDate)}
                  </time>
                ) : null}
                {event.eventDate && event.description ? " · " : null}
                {event.description ? markdownToPlainText(event.description) : null}
              </span>
            ) : null}
          </span>
          {manages ? (
            <Badge variant="outline" className="shrink-0">
              Manage
            </Badge>
          ) : event.claimed ? (
            <Badge variant="secondary" className="shrink-0">
              Claimed
            </Badge>
          ) : (
            <ArrowUpRight
              className="size-4 shrink-0 text-muted-dim transition-colors group-hover:text-foreground"
              aria-hidden
            />
          )}
        </Link>
        <FavoriteButton
          eventId={event._id}
          eventName={event.name}
          favorite={event.favorite ?? false}
        />
      </div>
      {walkUpHref ? (
        <Link
          href={walkUpHref}
          aria-label={`Walk-up claim for ${event.name}`}
          className="flex items-center justify-between gap-2 border-t border-border/60 px-5 py-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60 lg:pointer-fine:hidden"
        >
          <span className="flex items-center gap-2">
            <UserPlus className="size-3.5 text-muted-dim" aria-hidden />
            Walk-up claim
          </span>
          <ArrowUpRight className="size-3.5 text-muted-dim" aria-hidden />
        </Link>
      ) : null}
    </li>
  );
}
