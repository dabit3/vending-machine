import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { adminEmailStatus, requireAdmin, requireEventAdmin } from "./admins";
import {
  blacklistedKeySet,
  isBlacklisted,
  isInBlacklistSet,
  legacyBlacklistedCanonicals,
  recordBlacklistHit,
} from "./blacklist";
import { logAudit } from "./auditLog";
import { eventIdentity } from "./identity";
import { UPLOAD_CHUNK_SIZE } from "../lib/upload-limits";
import {
  canonicalIdentityKey,
  isValidEmailAddress,
  normalizeIdentityKey,
} from "../lib/attendee-identity";
import { claimHistory, claimHistoryUnlessClaimedInEvent } from "./claimCooldown";
import { paginationOptsValidator } from "convex/server";
import { hasAllowedDomains } from "../lib/allowed-domains";
import { entryProgress } from "../lib/email-search";

export const EMAILS_PAGE_SIZE = 100;
const EMAILS_FILTERED_SCAN_SIZE = 500;

export const list = query({
  args: { eventId: v.id("events") },
  handler: async (ctx, args) => {
    await requireEventAdmin(ctx, args.eventId);
    return await ctx.db
      .query("emails")
      .withIndex("by_event", (q) => q.eq("eventId", args.eventId))
      .collect();
  },
});

export type AdminEmailRow = {
  id?: Id<"emails">;
  email: string;
  entryCount?: number;
  name?: string;
  claimed: boolean;
  claimedCodes: string[];
  blocked?: boolean;
};

// Compact counts for the admin manage view so open tabs don't subscribe to the
// entire emails table on every claim or instruction acknowledgement.
export const summary = query({
  args: { eventId: v.id("events") },
  handler: async (ctx, args) => {
    await requireEventAdmin(ctx, args.eventId);
    const event = await ctx.db.get(args.eventId);
    if (!event) return null;
    const isSelfEnrolling = event.dynamic === true || hasAllowedDomains(event);
    const claimedCodes = await ctx.db
      .query("codes")
      .withIndex("by_event_claimedBy", (q) =>
        q.eq("eventId", args.eventId).gt("claimedBy", "")
      )
      .collect();
    const claimedCounts = new Map<string, number>();
    for (const c of claimedCodes) {
      if (!c.claimedBy) continue;
      claimedCounts.set(c.claimedBy, (claimedCounts.get(c.claimedBy) ?? 0) + 1);
    }
    if (isSelfEnrolling) {
      return {
        total: claimedCounts.size,
        claimed: claimedCounts.size,
        unclaimed: 0,
      };
    }
    const emails = await ctx.db
      .query("emails")
      .withIndex("by_event", (q) => q.eq("eventId", args.eventId))
      .collect();
    let unclaimed = 0;
    let totalEntries = 0;
    let pendingEntries = 0;
    for (const e of emails) {
      const count = claimedCounts.get(e.email) ?? 0;
      // Remove unclaimed counts people with no codes, not outstanding entries.
      if (count === 0) unclaimed++;
      if (event.countDuplicateEntries) {
        const progress = entryProgress(e.entryCount, count);
        totalEntries += progress.total;
        pendingEntries += progress.pending;
      }
    }
    return {
      total: emails.length,
      ...(event.countDuplicateEntries ? { totalEntries, pendingEntries } : {}),
      claimed: emails.length - unclaimed,
      unclaimed,
    };
  },
});

// Paginated participant / claimant list for the admin manage view.
// Self-enrolling events (dynamic / allowed-domains) paginate claimed codes
// directly instead of scanning enrollment rows; list-based events paginate
// `emails` and look up each page row's claimed codes by index.
export const listPage = query({
  args: {
    eventId: v.id("events"),
    paginationOpts: paginationOptsValidator,
    search: v.optional(v.string()),
    filter: v.optional(
      v.union(v.literal("all"), v.literal("claimed"), v.literal("unclaimed"))
    ),
  },
  handler: async (ctx, args) => {
    await requireEventAdmin(ctx, args.eventId);
    const event = await ctx.db.get(args.eventId);
    if (!event) {
      return { page: [] as AdminEmailRow[], isDone: true, continueCursor: "" };
    }
    const isSelfEnrolling = event.dynamic === true || hasAllowedDomains(event);
    const needle = args.search?.trim().toLowerCase() ?? "";
    const filter = isSelfEnrolling ? "all" : (args.filter ?? "all");
    const cap =
      needle || filter !== "all"
        ? EMAILS_FILTERED_SCAN_SIZE
        : EMAILS_PAGE_SIZE;
    const paginationOpts = {
      ...args.paginationOpts,
      numItems: Math.min(args.paginationOpts.numItems, cap),
    };

    if (isSelfEnrolling) {
      const result = await ctx.db
        .query("codes")
        .withIndex("by_event_claimedBy", (q) =>
          q.eq("eventId", args.eventId).gt("claimedBy", "")
        )
        .paginate(paginationOpts);
      const grouped = new Map<string, string[]>();
      let lastEmail: string | undefined;
      for (const code of result.page) {
        if (!code.claimedBy) continue;
        lastEmail = code.claimedBy;
        const existing = grouped.get(code.claimedBy);
        if (existing) existing.push(code.code);
        else grouped.set(code.claimedBy, [code.code]);
      }
      // Since by_event_claimedBy groups codes by claimant, only the last
      // claimant on an incomplete page can have additional codes on the next
      // page. Fetch their full set so reclaim confirmation never omits a code.
      if (!result.isDone && lastEmail !== undefined) {
        const fullClaimed = await ctx.db
          .query("codes")
          .withIndex("by_event_claimedBy", (q) =>
            q.eq("eventId", args.eventId).eq("claimedBy", lastEmail!)
          )
          .collect();
        grouped.set(
          lastEmail,
          fullClaimed.map((c) => c.code)
        );
      }
      const page: AdminEmailRow[] = [];
      for (const [email, claimedCodes] of grouped) {
        const emailRow = await ctx.db
          .query("emails")
          .withIndex("by_event_email", (q) =>
            q.eq("eventId", args.eventId).eq("email", email)
          )
          .unique();
        const name = emailRow?.name;
        if (needle && !`${email} ${name ?? ""}`.toLowerCase().includes(needle)) {
          continue;
        }
        page.push({
          email,
          name,
          claimed: true,
          claimedCodes,
        });
      }
      return { ...result, page };
    }

    const result = await ctx.db
      .query("emails")
      .withIndex("by_event", (q) => q.eq("eventId", args.eventId))
      .paginate(paginationOpts);
    const page: AdminEmailRow[] = [];
    for (const row of result.page) {
      if (
        needle &&
        !`${row.email} ${row.name ?? ""}`.toLowerCase().includes(needle)
      ) {
        continue;
      }
      const claimedRows = await ctx.db
        .query("codes")
        .withIndex("by_event_claimedBy", (q) =>
          q.eq("eventId", args.eventId).eq("claimedBy", row.email)
        )
        .collect();
      const claimed = claimedRows.length > 0;
      const fullyClaimed = event.countDuplicateEntries
        ? entryProgress(row.entryCount, claimedRows.length).pending === 0
        : claimed;
      if (filter === "claimed" && !fullyClaimed) continue;
      if (filter === "unclaimed" && fullyClaimed) continue;
      page.push({
        id: row._id,
        email: row.email,
        entryCount: row.entryCount,
        name: row.name,
        claimed,
        claimedCodes: claimedRows.map((c) => c.code),
        blocked: row.blockedAt !== undefined,
      });
    }
    return { ...result, page };
  },
});

// Adds attendees to the event's participant list. Entries are emails for
// email events and X handles ("@handle", or a profile URL) for X events;
// anything that doesn't parse as the event's identity kind is skipped.
export const add = mutation({
  args: {
    eventId: v.id("events"),
    emails: v.array(v.string()),
    // Retired: walk-up claims now go through claims.walkUpDispense. Accepted
    // in the validator only so stale tabs receive a clear refresh error instead
    // of a generic argument validation error.
    walkUp: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    await requireEventAdmin(ctx, args.eventId);
    if (args.walkUp === true) {
      throw new ConvexError(
        "This walk-up page is outdated. Refresh the page and try again so the attendee receives their code."
      );
    }
    if (args.emails.length > UPLOAD_CHUNK_SIZE) {
      throw new Error(
        `Add at most ${UPLOAD_CHUNK_SIZE} entries per request (got ${args.emails.length}).`
      );
    }
    const event = await ctx.db.get(args.eventId);
    if (!event) throw new Error("Event not found");
    const identity = eventIdentity(event);
    let added = 0;
    let skipped = 0;
    let flagged = 0;
    let blacklisted = 0;
    const entries = new Map<string, number>();
    for (const raw of args.emails) {
      const email = normalizeIdentityKey(identity, raw);
      if (!email || (!event.countDuplicateEntries && entries.has(email))) {
        skipped++;
        continue;
      }
      entries.set(email, (entries.get(email) ?? 0) + 1);
    }
    const legacyBlacklist = await legacyBlacklistedCanonicals(ctx);
    for (const [email, count] of entries) {
      if (await isBlacklisted(ctx, email, legacyBlacklist)) {
        await recordBlacklistHit(ctx, args.eventId, email);
        // A pending review flag can never be approved for a blacklisted
        // address, so it's superseded by the rejection record.
        const pendingFlag = await ctx.db
          .query("flaggedEmails")
          .withIndex("by_event_email", (q) =>
            q.eq("eventId", args.eventId).eq("email", email)
          )
          .unique();
        if (pendingFlag) {
          await ctx.db.delete(pendingFlag._id);
        }
        blacklisted += count;
        continue;
      }
      const existing = await ctx.db
        .query("emails")
        .withIndex("by_event_email", (q) =>
          q.eq("eventId", args.eventId).eq("email", email)
        )
        .unique();
      if (existing) {
        if (event.countDuplicateEntries) {
          await ctx.db.patch(existing._id, {
            entryCount: (existing.entryCount ?? 1) + count,
          });
          added += count;
        } else {
          skipped++;
        }
        continue;
      }
      // Emails already signed up for other events (exact or canonical alias)
      // are held for manual review instead of being added directly.
      const canonical = canonicalIdentityKey(email);
      const matches = new Map<Id<"emails">, Doc<"emails">>();
      for (const row of await ctx.db
        .query("emails")
        .withIndex("by_email", (q) => q.eq("email", email))
        .collect()) {
        if (row.eventId !== args.eventId) matches.set(row._id, row);
      }
      if (canonical !== email) {
        for (const row of await ctx.db
          .query("emails")
          .withIndex("by_email", (q) => q.eq("email", canonical))
          .collect()) {
          if (row.eventId !== args.eventId) matches.set(row._id, row);
        }
      }
      for (const row of await ctx.db
        .query("emails")
        .withIndex("by_canonicalEmail", (q) =>
          q.eq("canonicalEmail", canonical)
        )
        .collect()) {
        if (row.eventId !== args.eventId) matches.set(row._id, row);
      }
      const otherEvents = [...matches.values()];
      const pending = await ctx.db
        .query("flaggedEmails")
        .withIndex("by_event_email", (q) =>
          q.eq("eventId", args.eventId).eq("email", email)
        )
        .unique();
      const entryCount = event.countDuplicateEntries
        ? count + (pending?.entryCount ?? 0)
        : undefined;
      if (otherEvents.length > 0) {
        const matchedEventIds = [...new Set(otherEvents.map((e) => e.eventId))];
        if (pending) {
          // Still pending review — refresh the matches so the organizer sees
          // every event the address appears in, and report as flagged so
          // callers don't treat it as an ordinary duplicate that can claim.
          await ctx.db.patch(pending._id, { matchedEventIds, entryCount });
        } else {
          await ctx.db.insert("flaggedEmails", {
            eventId: args.eventId,
            email,
            entryCount,
            canonicalEmail: canonical,
            matchedEventIds,
          });
        }
        flagged += count;
        continue;
      }
      await ctx.db.insert("emails", {
        eventId: args.eventId,
        email,
        entryCount,
        canonicalEmail: canonical,
      });
      // A stale review entry (e.g. left over after the matching event was
      // deleted) is resolved by the address becoming eligible normally.
      if (pending) await ctx.db.delete(pending._id);
      added += count;
    }
    return { added, skipped, flagged, blacklisted };
  },
});

// Listed participants who hit the cross-event claim limit and can't claim
// here yet: how many codes they claimed recently and when the wait ends.
// Waived participants stay listed until they claim here, even once the wait
// has run out on its own, so the waiver can still be undone. Blocked
// participants and those who already claimed from this event are left out,
// since the list shows them as blocked or claimed. Paginated over
// the participant list so large events stay within read limits; a page may
// come back empty while more participants remain.
export const listCooldowns = query({
  args: { eventId: v.id("events"), paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    await requireEventAdmin(ctx, args.eventId);
    const result = await ctx.db
      .query("emails")
      .withIndex("by_event", (q) => q.eq("eventId", args.eventId))
      .paginate({
        ...args.paginationOpts,
        numItems: Math.min(args.paginationOpts.numItems, COOLDOWN_PAGE_SIZE),
      });
    const blacklistSet = await blacklistedKeySet(ctx);
    const entries = await Promise.all(
      result.page.map(async (row) => {
        if (row.blockedAt !== undefined) return null;
        if (isInBlacklistSet(blacklistSet, row.email)) return null;
        const waived = row.cooldownWaivedAt !== undefined;
        const history = await claimHistoryUnlessClaimedInEvent(
          ctx,
          args.eventId,
          row.email
        );
        if (!history) return null;
        if (history.eligibleAt === undefined && !waived) return null;
        return {
          id: row._id,
          email: row.email,
          recent: history.recent,
          eligibleAt: history.eligibleAt,
          waived,
        };
      })
    );
    const page: {
      id: Id<"emails">;
      email: string;
      recent: number;
      eligibleAt?: number;
      waived: boolean;
    }[] = entries.filter((entry) => entry !== null);
    return { ...result, page };
  },
});
export const COOLDOWN_PAGE_SIZE = 25;

// Unclaimed participants whose 60-day limit has been waived for this event,
// paginated directly via the cooldownWaivedAt index so organizers always see
// people they approved (via Flagged for review, waitlist, or Allow claim)
// without paging through the full participant list.
export const listWaivedCooldowns = query({
  args: { eventId: v.id("events"), paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    await requireEventAdmin(ctx, args.eventId);
    const result = await ctx.db
      .query("emails")
      .withIndex("by_event_cooldownWaivedAt", (q) =>
        q.eq("eventId", args.eventId).gt("cooldownWaivedAt", 0)
      )
      .order("desc")
      .paginate({
        ...args.paginationOpts,
        numItems: Math.min(args.paginationOpts.numItems, COOLDOWN_PAGE_SIZE),
      });
    const blacklistSet = await blacklistedKeySet(ctx);
    const entries = await Promise.all(
      result.page.map(async (row) => {
        if (row.blockedAt !== undefined) return null;
        if (isInBlacklistSet(blacklistSet, row.email)) return null;
        const history = await claimHistoryUnlessClaimedInEvent(
          ctx,
          args.eventId,
          row.email
        );
        if (!history) return null;
        return {
          id: row._id,
          email: row.email,
          recent: history.recent,
          eligibleAt: history.eligibleAt,
          waived: true,
        };
      })
    );
    const page: {
      id: Id<"emails">;
      email: string;
      recent: number;
      eligibleAt?: number;
      waived: boolean;
    }[] = entries.filter((entry) => entry !== null);
    return { ...result, page };
  },
});

// Lets a listed attendee claim from this event despite the cross-event
// limit of 2 codes every 60 days. Scoped to this event's participant row,
// so the limit still applies everywhere else; undoing it restores the wait.
export const setCooldownWaived = mutation({
  args: { id: v.id("emails"), waived: v.boolean() },
  handler: async (ctx, args) => {
    const email = await ctx.db.get(args.id);
    if (!email) throw new Error("Participant not found");
    const actorEmail = await requireEventAdmin(ctx, email.eventId);
    if (args.waived === (email.cooldownWaivedAt !== undefined)) return;
    await ctx.db.patch(email._id, {
      cooldownWaivedAt: args.waived ? Date.now() : undefined,
      cooldownWaivedBy: args.waived ? (actorEmail ?? undefined) : undefined,
    });
    await logAudit(ctx, {
      eventId: email.eventId,
      action: args.waived ? "cooldown_waived" : "cooldown_restored",
      actorEmail: actorEmail ?? undefined,
      subjectEmail: email.email,
    });
  },
});

const FLAGGED_PAGE_SIZE = 200;

export const listFlagged = query({
  args: { eventId: v.id("events") },
  handler: async (ctx, args) => {
    const callerEmail = await requireEventAdmin(ctx, args.eventId);
    const { isAdmin: isGlobalAdmin } = await adminEmailStatus(ctx);
    // Bounded page plus memoized per-event lookups keep the query within
    // Convex's per-request read limits after large uploads.
    const rows = await ctx.db
      .query("flaggedEmails")
      .withIndex("by_event", (q) => q.eq("eventId", args.eventId))
      .take(FLAGGED_PAGE_SIZE + 1);
    const hasMore = rows.length > FLAGGED_PAGE_SIZE;
    const eventCache = new Map<
      Id<"events">,
      { name: string; canSee: boolean } | null
    >();
    const entries = [];
    for (const f of rows.slice(0, FLAGGED_PAGE_SIZE)) {
      // Event names are only disclosed for events the caller can manage;
      // matches in other admins' events are reported as a count.
      const matchedEvents: { id: Id<"events">; name: string }[] = [];
      let otherMatchCount = 0;
      for (const eventId of f.matchedEventIds) {
        let info = eventCache.get(eventId);
        if (info === undefined) {
          const event = await ctx.db.get(eventId);
          if (!event) {
            info = null;
          } else {
            let canSee = isGlobalAdmin;
            if (!canSee && callerEmail) {
              const membership = await ctx.db
                .query("eventAdmins")
                .withIndex("by_event_email", (q) =>
                  q.eq("eventId", eventId).eq("email", callerEmail)
                )
                .unique();
              canSee = membership !== null;
            }
            info = { name: event.name, canSee };
          }
          eventCache.set(eventId, info);
        }
        if (!info) continue;
        // The stored matches are a snapshot; only show events where the
        // address (or its canonical alias) is still on the eligible list.
        const canonical = canonicalIdentityKey(f.email);
        const stillListed =
          (await ctx.db
            .query("emails")
            .withIndex("by_event_email", (q) =>
              q.eq("eventId", eventId).eq("email", f.email)
            )
            .first()) ??
          (canonical !== f.email
            ? await ctx.db
                .query("emails")
                .withIndex("by_event_email", (q) =>
                  q.eq("eventId", eventId).eq("email", canonical)
                )
                .first()
            : null) ??
          (await ctx.db
            .query("emails")
            .withIndex("by_event_canonicalEmail", (q) =>
              q.eq("eventId", eventId).eq("canonicalEmail", canonical)
            )
            .first());
        if (!stillListed) continue;
        if (info.canSee) {
          matchedEvents.push({ id: eventId, name: info.name });
        } else {
          otherMatchCount++;
        }
      }
      const { total: claimCount } = await claimHistory(ctx, f.email);
      entries.push({
        _id: f._id,
        email: f.email,
        ...(f.entryCount ? { entryCount: f.entryCount } : {}),
        matchedEvents,
        otherMatchCount,
        claimCount,
      });
    }
    return { entries, hasMore };
  },
});

export const approveFlagged = mutation({
  args: { id: v.id("flaggedEmails") },
  handler: async (ctx, args) => {
    const flagged = await ctx.db.get(args.id);
    if (!flagged) return false;
    const actorEmail = await requireEventAdmin(ctx, flagged.eventId);
    const event = await ctx.db.get(flagged.eventId);
    if (!event) {
      await ctx.db.delete(args.id);
      return false;
    }
    if (await isBlacklisted(ctx, flagged.email)) {
      throw new Error(`${flagged.email} is blacklisted and cannot be added`);
    }
    const history = await claimHistory(ctx, flagged.email);
    const waiveCooldown = history.eligibleAt !== undefined;
    const now = Date.now();
    const existing = await ctx.db
      .query("emails")
      .withIndex("by_event_email", (q) =>
        q.eq("eventId", flagged.eventId).eq("email", flagged.email)
      )
      .unique();
    if (!existing) {
      await ctx.db.insert("emails", {
        eventId: flagged.eventId,
        email: flagged.email,
        entryCount: flagged.entryCount,
        canonicalEmail: canonicalIdentityKey(flagged.email),
        ...(waiveCooldown
          ? {
              cooldownWaivedAt: now,
              cooldownWaivedBy: actorEmail ?? undefined,
            }
          : {}),
      });
    } else if (waiveCooldown && existing.cooldownWaivedAt === undefined) {
      await ctx.db.patch(existing._id, {
        cooldownWaivedAt: now,
        cooldownWaivedBy: actorEmail ?? undefined,
      });
    }
    await ctx.db.delete(args.id);
    await logAudit(ctx, {
      eventId: flagged.eventId,
      action: "flagged_email_approved",
      actorEmail: actorEmail ?? undefined,
      subjectEmail: flagged.email,
      details: `Duplicate across ${flagged.matchedEventIds.length} other event(s)${waiveCooldown ? "; waived 60-day claim limit" : ""}`,
    });
    return true;
  },
});

export const rejectFlagged = mutation({
  args: { id: v.id("flaggedEmails") },
  handler: async (ctx, args) => {
    const flagged = await ctx.db.get(args.id);
    if (!flagged) return;
    const actorEmail = await requireEventAdmin(ctx, flagged.eventId);
    await ctx.db.delete(args.id);
    // The address may have become eligible through another path (e.g. an
    // approved access request) while flagged — rejection removes it from the
    // eligible list and releases any code held for it.
    const eligible = await ctx.db
      .query("emails")
      .withIndex("by_event_email", (q) =>
        q.eq("eventId", flagged.eventId).eq("email", flagged.email)
      )
      .unique();
    if (eligible) {
      await ctx.db.delete(eligible._id);
      const reserved = await ctx.db
        .query("codes")
        .withIndex("by_event_reservedFor", (q) =>
          q.eq("eventId", flagged.eventId).eq("reservedFor", flagged.email)
        )
        .filter((q) => q.eq(q.field("claimedBy"), undefined))
        .collect();
      for (const code of reserved) {
        await ctx.db.patch(code._id, { reservedFor: undefined });
      }
      // Drop an approved access request so the attendee isn't stuck showing
      // "approved" while no longer being eligible.
      const request = await ctx.db
        .query("accessRequests")
        .withIndex("by_event_email", (q) =>
          q.eq("eventId", flagged.eventId).eq("email", flagged.email)
        )
        .unique();
      if (request && request.status === "approved") {
        await ctx.db.delete(request._id);
      }
    }
    await logAudit(ctx, {
      eventId: flagged.eventId,
      action: "flagged_email_rejected",
      actorEmail: actorEmail ?? undefined,
      subjectEmail: flagged.email,
      details: `Duplicate across ${flagged.matchedEventIds.length} other event(s)`,
    });
  },
});

const ATTENDEE_SEARCH_ROWS = 200;
const ATTENDEE_SEARCH_LIMIT = 20;
// Per-address cap on eligibility/claim rows so a request can never read an
// unbounded number of documents. Far above any real attendee's history.
const ATTENDEE_HISTORY_ROWS = 500;

// The dashboard needs full rows within the viewer's scope. History only
// discovers addresses here, so bound each scan before loading exact histories.
export async function searchRegistrationRows(
  ctx: QueryCtx,
  key: string,
  scope: { eventId?: Id<"events"> } | { prefix: true },
) {
  const prefix = "prefix" in scope;
  const eventId = prefix ? undefined : scope.eventId;
  const byEmail = (email: string) =>
    eventId
      ? ctx.db.query("emails").withIndex("by_event_email", (q) =>
          q.eq("eventId", eventId).eq("email", email)
        )
      : ctx.db.query("emails").withIndex("by_email", (q) => q.eq("email", email));
  const byClaimant = (email: string) =>
    eventId
      ? ctx.db.query("codes").withIndex("by_event_claimedBy", (q) =>
          q.eq("eventId", eventId).eq("claimedBy", email)
        )
      : ctx.db.query("codes").withIndex("by_claimedBy", (q) => q.eq("claimedBy", email));

  const upper = key + "\uffff";
  const eligible = [prefix
    ? ctx.db.query("emails").withIndex("by_email", (q) =>
        q.gte("email", key).lt("email", upper)
      )
    : byEmail(key)];
  const claimed = [prefix
    ? ctx.db.query("codes").withIndex("by_claimedBy", (q) =>
        q.gte("claimedBy", key).lt("claimedBy", upper)
      )
    : byClaimant(key)];

  if (isValidEmailAddress(key)) {
    const canonical = canonicalIdentityKey(key);
    // Also find untagged legacy rows that predate the canonical indexes.
    if (canonical !== key) {
      eligible.push(byEmail(canonical));
      claimed.push(byClaimant(canonical));
    }
    eligible.push(eventId
      ? ctx.db.query("emails").withIndex("by_event_canonicalEmail", (q) =>
          q.eq("eventId", eventId).eq("canonicalEmail", canonical)
        )
      : ctx.db.query("emails").withIndex("by_canonicalEmail", (q) =>
          q.eq("canonicalEmail", canonical)
        ));
    claimed.push(eventId
      ? ctx.db.query("codes").withIndex("by_event_claimedByCanonical", (q) =>
          q.eq("eventId", eventId).eq("claimedByCanonical", canonical)
        )
      : ctx.db.query("codes").withIndex("by_claimedByCanonical", (q) =>
          q.eq("claimedByCanonical", canonical)
        ));
  }

  const [lists, claims] = await Promise.all([
    Promise.all(eligible.map((q) => prefix ? q.take(ATTENDEE_SEARCH_ROWS) : q.collect())),
    Promise.all(claimed.map((q) => prefix ? q.take(ATTENDEE_SEARCH_ROWS) : q.collect())),
  ]);
  return {
    participants: lists.flat(),
    claims: claims.flat(),
    hasMore: prefix && [...lists, ...claims].some((rows) => rows.length === ATTENDEE_SEARCH_ROWS),
  };
}

// Single timeline for ordering events: the YYYY-MM-DD event date when set,
// otherwise when the event was created.
function eventTimestamp(event: Doc<"events">): number {
  if (event.eventDate) {
    const [year, month, day] = event.eventDate.split("-").map(Number);
    if (year && month && day) return Date.UTC(year, month - 1, day);
  }
  return event._creationTime;
}

// Cross-event history for addresses starting with `query`: every event the
// address was made eligible for, plus any code claims (which may exist even
// without an eligible-list row, e.g. after a re-claim or list cleanup).
// Full email addresses also match registered aliases.
export const searchAttendees = query({
  args: { query: v.string() },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const prefix = args.query.trim().toLowerCase();
    if (!prefix) return { attendees: [], hasMore: false };
    const found = await searchRegistrationRows(ctx, prefix, { prefix: true });
    const matched = new Set<string>();
    for (const row of found.participants) matched.add(row.email);
    for (const code of found.claims) {
      if (code.claimedBy) matched.add(code.claimedBy);
    }
    // An exact match must not be pushed out of the page by aliases.
    const exact = matched.delete(prefix);
    const emails = [...matched].sort();
    if (exact) emails.unshift(prefix);
    const hasMore = emails.length > ATTENDEE_SEARCH_LIMIT || found.hasMore;

    type EventHistory = {
      eligible: boolean;
      entryCount?: number;
      claimCount: number;
      claimedAt: number | null;
    };
    const eventCache = new Map<Id<"events">, Doc<"events"> | null>();
    const attendees = [];
    for (const email of emails.slice(0, ATTENDEE_SEARCH_LIMIT)) {
      const byEvent = new Map<Id<"events">, EventHistory>();
      const historyFor = (eventId: Id<"events">) => {
        let history = byEvent.get(eventId);
        if (!history) {
          history = { eligible: false, claimCount: 0, claimedAt: null };
          byEvent.set(eventId, history);
        }
        return history;
      };
      // One extra row past the cap tells us whether anything was cut off.
      const eligibleRows = await ctx.db
        .query("emails")
        .withIndex("by_email", (q) => q.eq("email", email))
        .take(ATTENDEE_HISTORY_ROWS + 1);
      const eligibilityTruncated = eligibleRows.length > ATTENDEE_HISTORY_ROWS;
      for (const row of eligibleRows.slice(0, ATTENDEE_HISTORY_ROWS)) {
        const history = historyFor(row.eventId);
        history.eligible = true;
        history.entryCount = row.entryCount;
      }
      const claimRows = await ctx.db
        .query("codes")
        .withIndex("by_claimedBy", (q) => q.eq("claimedBy", email))
        .take(ATTENDEE_HISTORY_ROWS + 1);
      const claimsTruncated = claimRows.length > ATTENDEE_HISTORY_ROWS;
      for (const code of claimRows.slice(0, ATTENDEE_HISTORY_ROWS)) {
        const history = historyFor(code.eventId);
        history.claimCount++;
        const claimedAt = code.claimedAt ?? code._creationTime;
        if (history.claimedAt === null || claimedAt > history.claimedAt) {
          history.claimedAt = claimedAt;
        }
      }

      const rows: { event: Doc<"events">; history: EventHistory }[] = [];
      for (const [eventId, history] of byEvent) {
        let event = eventCache.get(eventId);
        if (event === undefined) {
          event = await ctx.db.get(eventId);
          eventCache.set(eventId, event);
        }
        if (event) rows.push({ event, history });
      }
      rows.sort((a, b) => eventTimestamp(b.event) - eventTimestamp(a.event));
      const completeHistory = !eligibilityTruncated && !claimsTruncated;
      attendees.push({
        email,
        eligibilityTruncated,
        claimsTruncated,
        events: rows.map(({ event, history }) => ({
          id: event._id,
          name: event.name,
          eventDate: event.eventDate ?? null,
          eventEndDate: event.eventEndDate ?? null,
          eligible: history.eligible,
          claimedAt: history.claimedAt,
          entryProgress:
            completeHistory && event.countDuplicateEntries && history.eligible
              ? entryProgress(history.entryCount, history.claimCount)
              : undefined,
        })),
      });
    }
    return { attendees, hasMore };
  },
});

async function deleteEmail(ctx: MutationCtx, email: Doc<"emails">) {
  await ctx.db.delete(email._id);
  // Release any unclaimed code reserved for this email so it returns to
  // the general pool instead of staying locked away.
  await releaseReservations(ctx, email);
  // Drop an approved access request for this email so the attendee can
  // request access again instead of being stuck showing "approved".
  const request = await ctx.db
    .query("accessRequests")
    .withIndex("by_event_email", (q) =>
      q.eq("eventId", email.eventId).eq("email", email.email)
    )
    .unique();
  if (request && request.status === "approved") {
    await ctx.db.delete(request._id);
  }
}

async function releaseReservations(ctx: MutationCtx, email: Doc<"emails">) {
  const reserved = await ctx.db
    .query("codes")
    .withIndex("by_event_reservedFor", (q) =>
      q.eq("eventId", email.eventId).eq("reservedFor", email.email)
    )
    .filter((q) => q.eq(q.field("claimedBy"), undefined))
    .collect();
  for (const code of reserved) {
    await ctx.db.patch(code._id, { reservedFor: undefined });
  }
}

export const remove = mutation({
  args: { id: v.id("emails") },
  handler: async (ctx, args) => {
    const email = await ctx.db.get(args.id);
    if (!email) return;
    await requireEventAdmin(ctx, email.eventId);
    await deleteEmail(ctx, email);
  },
});

// Blocking keeps the attendee on the list but stops them from claiming, and
// releases any code held for them. Codes already claimed are kept.
export const setBlocked = mutation({
  args: { id: v.id("emails"), blocked: v.boolean() },
  handler: async (ctx, args) => {
    const email = await ctx.db.get(args.id);
    if (!email) throw new Error("Participant not found");
    const actorEmail = await requireEventAdmin(ctx, email.eventId);
    if (args.blocked === (email.blockedAt !== undefined)) return;
    if (args.blocked) {
      await ctx.db.patch(email._id, {
        blockedAt: Date.now(),
        blockedBy: actorEmail ?? undefined,
      });
      await releaseReservations(ctx, email);
    } else {
      await ctx.db.patch(email._id, { blockedAt: undefined, blockedBy: undefined });
    }
    await logAudit(ctx, {
      eventId: email.eventId,
      action: args.blocked ? "email_blocked" : "email_unblocked",
      actorEmail: actorEmail ?? undefined,
      subjectEmail: email.email,
    });
  },
});

// Removes the event's eligible emails that have not claimed a code, one chunk
// per call. Claimed emails stay on the list, so callers pass back `cursor` to
// resume after the last row examined while `hasMore` is true.
export const removeUnclaimed = mutation({
  args: {
    eventId: v.id("events"),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, args) => {
    const actorEmail = await requireEventAdmin(ctx, args.eventId);
    const page = await ctx.db
      .query("emails")
      .withIndex("by_event", (q) => q.eq("eventId", args.eventId))
      .paginate({ cursor: args.cursor ?? null, numItems: UPLOAD_CHUNK_SIZE });
    let removed = 0;
    for (const email of page.page) {
      const claimed = await ctx.db
        .query("codes")
        .withIndex("by_event_claimedBy", (q) =>
          q.eq("eventId", args.eventId).eq("claimedBy", email.email)
        )
        .first();
      if (claimed) continue;
      await deleteEmail(ctx, email);
      removed++;
    }
    const hasMore = !page.isDone;
    if (removed > 0) {
      await logAudit(ctx, {
        eventId: args.eventId,
        action: "emails_removed_unclaimed",
        actorEmail: actorEmail ?? undefined,
        details: `Removed ${removed} unclaimed email(s)${hasMore ? " (more remaining)" : ""}`,
      });
    }
    return { removed, hasMore, cursor: page.continueCursor };
  },
});

// Removes up to one chunk of the event's eligible emails per call so a large
// list stays within a single transaction's limits. Callers repeat while
// `hasMore` is true.
export const removeAll = mutation({
  args: { eventId: v.id("events") },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const { email: actorEmail } = await adminEmailStatus(ctx);
    const page = await ctx.db
      .query("emails")
      .withIndex("by_event", (q) => q.eq("eventId", args.eventId))
      .take(UPLOAD_CHUNK_SIZE + 1);
    const hasMore = page.length > UPLOAD_CHUNK_SIZE;
    const emails = hasMore ? page.slice(0, UPLOAD_CHUNK_SIZE) : page;
    for (const email of emails) {
      await deleteEmail(ctx, email);
    }
    if (emails.length > 0) {
      await logAudit(ctx, {
        eventId: args.eventId,
        action: "emails_removed_all",
        actorEmail: actorEmail ?? undefined,
        details: `Removed ${emails.length} email(s)${hasMore ? " (more remaining)" : ""}`,
      });
    }
    return { removed: emails.length, hasMore };
  },
});
