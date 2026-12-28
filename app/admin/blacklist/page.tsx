"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Ban, ChevronDown, Search, ShieldAlert, X } from "lucide-react";
import { toast } from "sonner";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { addBlacklistOptimistic, isOptimisticId, removeBlacklistOptimistic } from "@/lib/admin-optimistic";
import { Id } from "@/convex/_generated/dataModel";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import AttendeeMatchBadges, {
  EntryProgressBadges,
} from "@/components/AttendeeMatchBadges";
import { cn } from "@/lib/utils";
import { canonicalIdentityKey, isValidEmailAddress } from "@/lib/attendee-identity";
import {
  daysSinceEventEnded,
  formatEventDateRange,
  newestEventsFirst,
} from "@/lib/event-date";

const SEARCH_DEBOUNCE_MS = 250;

export default function BlacklistPage() {
  const access = useQuery(api.admins.accessLevel);
  const entries = useQuery(
    api.blacklist.list,
    access?.isGlobalAdmin ? {} : "skip",
  );
  const addEmail = useMutation(api.blacklist.add).withOptimisticUpdate(addBlacklistOptimistic);
  const removeEmail = useMutation(api.blacklist.remove).withOptimisticUpdate(removeBlacklistOptimistic);

  const [email, setEmail] = useState("");
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<Set<Id<"blacklistedEmails">>>(
    () => new Set(),
  );

  function toggleExpanded(id: Id<"blacklistedEmails">) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const normalizedSearch = search.trim().toLowerCase();
  const canonicalSearch = isValidEmailAddress(normalizedSearch)
    ? canonicalIdentityKey(normalizedSearch)
    : null;
  const visibleEntries = (entries ?? []).filter(
    (entry) =>
      entry.email.includes(normalizedSearch) ||
      (canonicalSearch !== null && canonicalIdentityKey(entry.email) === canonicalSearch),
  );
  const blacklisted = new Set(entries?.map((entry) => canonicalIdentityKey(entry.email)));
  const isBlacklisted = (address: string) => blacklisted.has(canonicalIdentityKey(address));

  // The attendee lookup hits the backend, so it trails typing slightly
  // instead of re-querying on every keystroke.
  const [historyQuery, setHistoryQuery] = useState("");
  useEffect(() => {
    const timer = setTimeout(
      () => setHistoryQuery(normalizedSearch),
      SEARCH_DEBOUNCE_MS,
    );
    return () => clearTimeout(timer);
  }, [normalizedSearch]);
  const history = useQuery(
    api.emails.searchAttendees,
    access?.isGlobalAdmin && historyQuery ? { query: historyQuery } : "skip",
  );
  const historyLoading =
    entries === undefined || history === undefined || historyQuery !== normalizedSearch;

  async function blacklist(address: string) {
    try {
      await addEmail({ email: address });
      toast.success(`${address.trim().toLowerCase()} is now blacklisted`);
      return true;
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to blacklist email",
      );
      return false;
    }
  }

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    const address = email;
    setEmail("");
    if (!(await blacklist(address))) {
      setEmail((current) => current === "" ? address : current);
    }
  }

  async function handleQuickAdd(address: string) {
    await blacklist(address);
  }

  async function handleRemove(id: Id<"blacklistedEmails">) {
    try {
      await removeEmail({ id });
      toast.success("Removed from blacklist");
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to remove from blacklist",
      );
    }
  }

  if (access && !access.isGlobalAdmin) {
    return (
      <div className="mx-auto max-w-2xl">
        <Alert>
          <ShieldAlert />
          <AlertTitle>Global admins only</AlertTitle>
          <AlertDescription>
            Only global admins can manage the email blacklist. You have
            event-level access. Head back to your events.
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  const blacklistRows =
    entries === undefined ? (
      <div className="flex flex-col gap-2">
        <Skeleton className="h-12 rounded-md" />
        <Skeleton className="h-12 rounded-md" />
      </div>
    ) : entries.length === 0 ? (
      <Empty className="border border-dashed border-border-strong py-16">
        <EmptyHeader>
          <EmptyDescription>No blacklisted emails.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    ) : visibleEntries.length === 0 ? (
      <Empty className="border border-dashed border-border-strong py-10">
        <EmptyHeader>
          <EmptyDescription>
            No blacklisted emails match &ldquo;{search.trim()}&rdquo;.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    ) : (
      <ul className="divide-y divide-border border-y border-border">
        {visibleEntries.map((entry) => (
          <li key={entry._id}>
            <div className="flex min-h-12 items-center justify-between gap-3 px-1 py-2 transition-colors hover:bg-surface">
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-sm">{entry.email}</span>
                {entry.addedBy ? (
                  <span className="truncate text-xs text-muted-dim">
                    Added by {entry.addedBy}
                  </span>
                ) : null}
              </span>
              <span className="flex shrink-0 items-center gap-1">
                <Button
                  variant="ghost"
                  size="xs"
                  aria-expanded={expanded.has(entry._id)}
                  aria-controls={`blacklist-events-${entry._id}`}
                  onClick={() => toggleExpanded(entry._id)}
                  className="text-muted-foreground"
                >
                  Events
                  <ChevronDown
                    data-icon="inline-end"
                    className={cn(
                      "transition-transform",
                      expanded.has(entry._id) && "rotate-180",
                    )}
                  />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Remove ${entry.email} from blacklist`}
                  onClick={() => handleRemove(entry._id)}
                  disabled={isOptimisticId(entry._id)}
                  className="shrink-0 text-muted-foreground"
                >
                  <X />
                </Button>
              </span>
            </div>
            {expanded.has(entry._id) ? (
              <div id={`blacklist-events-${entry._id}`} className="px-1 pb-3">
                <BlacklistedEventHistory email={entry.email} />
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    );

  return (
    <div className="mx-auto max-w-2xl">
      <div className="mb-10">
        <h1 className="font-heading text-3xl font-semibold tracking-[-0.02em]">
          Blacklist
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Blacklisted emails are rejected whenever they would be added to any
          event: uploads, flagged-email approvals, and access-request approvals
          all skip them.
        </p>
      </div>

      <form onSubmit={handleAdd} className="mb-10">
        <Field>
          <FieldLabel htmlFor="blacklist-email">
            Blacklist an email or X handle
          </FieldLabel>
          <InputGroup>
            <InputGroupInput
              id="blacklist-email"
              type="text"
              required
              autoCapitalize="none"
              spellCheck={false}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="bad-actor@example.com or @handle"
              className="text-sm"
            />
            <InputGroupAddon align="inline-end">
              <InputGroupButton
                type="submit"
                variant="default"
                size="xs"
              >
                <Ban data-icon="inline-start" />
                Blacklist
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
        </Field>
      </form>

      <div className="mb-4 flex items-center justify-between gap-3">
        <InputGroup className="max-w-sm">
          <InputGroupAddon align="inline-start">
            <Search />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search emails"
            aria-label="Search blacklisted emails and event history"
            className="text-sm"
          />
        </InputGroup>
        {entries && entries.length > 0 ? (
          <span className="shrink-0 text-xs text-muted-dim">
            {normalizedSearch
              ? `${visibleEntries.length} of ${entries.length} blacklisted`
              : `${entries.length} ${entries.length === 1 ? "email" : "emails"}`}
          </span>
        ) : null}
      </div>
      <p className="-mt-2 mb-6 text-xs text-muted-dim">
        Filters the blacklist and looks up which events an address has been
        eligible for or claimed a code at.
      </p>

      {normalizedSearch === "" ? (
        blacklistRows
      ) : (
        <div className="flex flex-col gap-10">
          <section>
            <h2 className="eyebrow mb-3 text-muted-foreground">Blacklist</h2>
            {blacklistRows}
          </section>

          <section>
            <h2 className="eyebrow mb-3 text-muted-foreground">
              Event history
            </h2>
            {historyLoading ? (
              <div className="flex flex-col gap-2">
                <Skeleton className="h-16 rounded-md" />
                <Skeleton className="h-16 rounded-md" />
              </div>
            ) : history.attendees.length === 0 ? (
              <Empty className="border border-dashed border-border-strong py-10">
                <EmptyHeader>
                  <EmptyDescription>
                    No attendees start with &ldquo;{search.trim()}&rdquo;.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <>
                <ul className="divide-y divide-border border-y border-border">
                  {history.attendees.map((attendee) => (
                    <li key={attendee.email} className="px-1 py-3">
                      <div className="flex items-center justify-between gap-3">
                        <span className="flex min-w-0 items-center gap-2">
                          <span className="truncate text-sm">
                            {attendee.email}
                          </span>
                          {isBlacklisted(attendee.email) ? (
                            <Badge variant="destructive">Blacklisted</Badge>
                          ) : null}
                        </span>
                        {isBlacklisted(attendee.email) ? null : (
                          <Button
                            variant="ghost"
                            size="xs"
                            onClick={() => handleQuickAdd(attendee.email)}
                            className="shrink-0 text-muted-foreground"
                          >
                            <Ban data-icon="inline-start" />
                            Blacklist
                          </Button>
                        )}
                      </div>
                      <ul className="mt-2 flex flex-col gap-1">
                        {attendee.events.map((event) => (
                          <li
                            key={event.id}
                            className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs"
                          >
                            <span className="flex min-w-0 items-baseline gap-2">
                              <Link
                                href={`/admin/events/${event.id}`}
                                className="truncate text-foreground underline-offset-4 hover:underline"
                              >
                                {event.name}
                              </Link>
                              {event.eventDate ? (
                                <span className="shrink-0 text-muted-dim">
                                  {formatEventDateRange(
                                    event.eventDate,
                                    event.eventEndDate ?? undefined,
                                  )}
                                </span>
                              ) : null}
                            </span>
                            <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
                              {event.entryProgress ? (
                                <EntryProgressBadges progress={event.entryProgress} />
                              ) : (
                                formatClaimStatus(event.claimedAt, attendee.claimsTruncated)
                              )}
                            </span>
                          </li>
                        ))}
                      </ul>
                      {attendee.eligibilityTruncated ||
                      attendee.claimsTruncated ? (
                        <p className="mt-2 text-xs text-muted-dim">
                          History is too long to show in full; some events may
                          be missing. Giveaway progress is unavailable.
                        </p>
                      ) : null}
                    </li>
                  ))}
                </ul>
                {history.hasMore ? (
                  <p className="mt-3 text-xs text-muted-dim">
                    Showing the first {history.attendees.length} matches. Keep
                    typing to narrow the search.
                  </p>
                ) : null}
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

// Every event the address has been listed on, claimed at, flagged for,
// requested access to, or been rejected from by the blacklist.
function BlacklistedEventHistory({ email }: { email: string }) {
  const found = useQuery(api.events.searchByAttendee, { query: email });
  if (found === undefined) {
    return <Skeleton className="h-12 rounded-md" />;
  }
  const results = newestEventsFirst(found?.results ?? []);
  if (results.length === 0) {
    return (
      <p className="rounded-md bg-surface px-3 py-2.5 text-xs text-muted-foreground">
        Not on any event.
      </p>
    );
  }
  return (
    <ul className="divide-y divide-border rounded-md bg-surface">
      {results.map((event) => (
        <li
          key={event._id}
          className={cn(
            "px-3 py-2.5",
            event.eventDate &&
              daysSinceEventEnded(event.eventDate, event.eventEndDate) > 0 &&
              "opacity-70",
          )}
        >
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <Link
              href={`/admin/events/${event._id}`}
              className="truncate font-medium underline-offset-4 hover:underline"
            >
              {event.name}
            </Link>
            {event.eventDate ? (
              <span className="shrink-0 text-xs text-muted-dim tabular-nums">
                {formatEventDateRange(event.eventDate, event.eventEndDate)}
              </span>
            ) : null}
          </div>
          <AttendeeMatchBadges match={event} />
        </li>
      ))}
    </ul>
  );
}

function formatClaimStatus(claimedAt: number | null, claimsTruncated: boolean): string {
  if (claimedAt === null) {
    return claimsTruncated ? "Eligible, claim status unknown" : "Eligible, not claimed";
  }
  const date = new Date(claimedAt).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  return `Claimed ${date}`;
}
