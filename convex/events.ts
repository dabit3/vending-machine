import {
  internalMutation,
  mutation,
  query,
  type MutationCtx,
} from "./_generated/server";
import { internal } from "./_generated/api";
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { normalizeEmail, normalizeXHandle } from "../lib/attendee-identity";
import { entryProgress } from "../lib/email-search";
import {
  hasAllowedDomains,
  MAX_ALLOWED_DOMAINS,
  normalizeAllowedDomainsList,
  publicAllowedDomains,
} from "../lib/allowed-domains";
import {
  MAX_ORGANIZERS_ON_CREATE,
  parseOrganizerEmails,
} from "../lib/organizer-emails";
import { attachBatchToEvent, startBatch } from "./stripeBatchModel";
import { addCodesToEvent, startStripeSync } from "./codes";
import { probeBlockCode } from "./claims";
import { logAudit } from "./auditLog";
import { slugify } from "../lib/slug";
import { truncateStripeBatchName } from "../lib/stripe-name";
import { UPLOAD_CHUNK_SIZE } from "../lib/upload-limits";
import { generationFields } from "./stripeValidation";
import { notExpired } from "./codeExpiry";
import { codeTerms } from "./codeTerms";
import {
  activeCodeTypes,
  blockKey,
  isArchivedType,
} from "./blockValues";
import type { CodeTerms } from "../lib/block-value";
import { isBlacklisted } from "./blacklist";
import { favoriteEventIds } from "./favorites";
import { searchRegistrationRows } from "./emails";
import { eventIdentity, resolveViewer, viewerIdentityKeys } from "./identity";
import {
  adminEmailStatus,
  isEventAdmin,
  requireAdmin,
  requireEventAdmin,
} from "./admins";

// Top-level static Next.js routes that take precedence over app/[slug]/page.tsx.
const RESERVED_SLUGS = new Set([
  "admin",
  "api",
  "claim",
  "get-started",
  "my-codes",
  "pickup",
  "privacy",
  "sign-in",
  "sign-up",
  "terms",
  "wu",
]);

const identityValidator = v.union(v.literal("email"), v.literal("x"));

// Empty -> undefined; expects YYYY-MM-DD from the date input.
function normalizeEventDate(raw?: string): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? new Date(`${trimmed}T00:00:00Z`)
    : null;
  // Round-trip so overflow days like 2026-02-30 are rejected.
  if (!parsed || isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== trimmed) {
    throw new Error("Enter a valid event date");
  }
  return trimmed;
}

// A multi-day event's end date only counts when it falls after the start;
// an end on or before the start (or without one) means a single-day event.
function resolveEventEndDate(
  start: string | undefined,
  rawEnd?: string
): string | undefined {
  const end = normalizeEventDate(rawEnd);
  return start && end && end > start ? end : undefined;
}

// Events are never listed publicly; attendees reach them through the claim
// URL / QR code their organizer shares. Clients built before the home page
// stopped listing events still subscribe to this until they reload.
export const list = query({
  args: {},
  handler: async () => [],
});

// Upper bound on the participant-list and claim rows read for one viewer.
// Nobody is on anywhere near this many events; it exists so a single query
// can never exceed Convex's per-request read limits.
const MINE_ROWS = 200;

// The home page only lists the events the signed-in viewer is on the
// participant list for (which, for dynamic events, means they have already
// interacted with it) or has claimed a code from, soonest first.
export const mine = query({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return null;
    // A viewer may be known by their email on some events and by their X
    // handle on others; list both.
    const keys = await viewerIdentityKeys(ctx);
    if (keys.length === 0) return null;
    const memberships: Doc<"emails">[] = [];
    const claimed: Doc<"codes">[] = [];
    for (const key of keys) {
      if (await isBlacklisted(ctx, key)) continue;
      memberships.push(
        ...(
          await ctx.db
            .query("emails")
            .withIndex("by_email", (q) => q.eq("email", key))
            .take(MINE_ROWS)
        ).filter((m) => m.blockedAt === undefined)
      );
      claimed.push(
        ...(await ctx.db
          .query("codes")
          .withIndex("by_claimedBy", (q) => q.eq("claimedBy", key))
          .take(MINE_ROWS))
      );
    }
    const claimedEventIds = new Set(claimed.map((c) => c.eventId));
    const eventIds = [
      ...new Set([...memberships.map((m) => m.eventId), ...claimedEventIds]),
    ];
    const events = await Promise.all(eventIds.map((id) => ctx.db.get(id)));
    const starred = await favoriteEventIds(ctx);
    return events
      .filter(
        (event): event is Doc<"events"> =>
          event !== null && event.unpublishedAt === undefined
      )
      .map((event) => ({
        _id: event._id,
        _creationTime: event._creationTime,
        name: event.name,
        slug: event.slug,
        description: event.description,
        eventDate: event.eventDate,
        eventEndDate: event.eventEndDate,
        claimed: claimedEventIds.has(event._id),
        favorite: starred.has(event._id),
      }))
      .sort((a, b) => {
        if (a.eventDate && b.eventDate) return a.eventDate.localeCompare(b.eventDate);
        if (a.eventDate) return -1;
        if (b.eventDate) return 1;
        return b._creationTime - a._creationTime;
      });
  },
});

export const getBySlug = query({
  args: { slug: v.string() },
  handler: async (ctx, args) => {
    const event = await ctx.db
      .query("events")
      .withIndex("by_slug", (q) => q.eq("slug", args.slug))
      .unique();
    if (!event) return null;
    const viewerIsAdmin = await isEventAdmin(ctx, event._id);
    if (event.unpublishedAt !== undefined && !viewerIsAdmin) return null;
    // A code counts as available for the viewer when it is unclaimed and
    // either unreserved or reserved for the viewer's identity, matching what
    // claims.claim would actually hand out. The event carries its (at most
    // two) distinct code types, so availability is one bounded probe per type
    // instead of a scan of the pool. An unnamed pool is represented as ""; two
    // pools are always both named. Events created before the type list existed
    // have a single unnamed pool.
    const viewer = await resolveViewer(ctx, event);
    const viewerKey = viewer.ok ? viewer.key : undefined;
    // An archived event never offers codes, even if a block was reopened on
    // it without restoring the event.
    const candidateTypes =
      event.archivedAt !== undefined
        ? []
        : (event.codeTypes ?? [""]).filter((t) => !isArchivedType(event, t));
    const availableTypes = new Set<string>();
    // Terms of the code each block would dispense next, for the type picker.
    const codeTypeTerms: Record<string, CodeTerms> = {};
    const [blockProbes, reserved] = await Promise.all([
      Promise.all(
        candidateTypes.map(async (typeKey) => {
          const hit = await probeBlockCode(
            ctx,
            event._id,
            typeKey === "" ? undefined : typeKey
          );
          const terms = hit ? await codeTerms(ctx, hit) : undefined;
          return { typeKey, hit, terms };
        })
      ),
      viewerKey && event.archivedAt === undefined
        ? ctx.db
            .query("codes")
            .withIndex("by_event_reservedFor", (q) =>
              q.eq("eventId", event._id).eq("reservedFor", viewerKey)
            )
            .filter(notExpired)
            .filter((q) => q.eq(q.field("claimedBy"), undefined))
            .first()
        : Promise.resolve(null),
    ]);
    for (const { typeKey, hit, terms } of blockProbes) {
      if (hit) availableTypes.add(typeKey);
      if (terms) codeTypeTerms[blockKey(typeKey)] = terms;
    }
    if (reserved && !isArchivedType(event, reserved.codeType)) {
      const typeKey = reserved.codeType ?? "";
      availableTypes.add(typeKey);
      // claims.claim dispenses the viewer's reservation first.
      const terms = await codeTerms(ctx, reserved);
      if (terms) codeTypeTerms[blockKey(typeKey)] = terms;
      else delete codeTypeTerms[blockKey(typeKey)];
    }
    return {
      _id: event._id,
      _creationTime: event._creationTime,
      name: event.name,
      slug: event.slug,
      description: event.description,
      eventDate: event.eventDate,
      eventEndDate: event.eventEndDate,
      claimInstructions: event.claimInstructions,
      creditAmount: event.creditAmount,
      codeTypeValues: event.codeTypeValues,
      codeTypeTerms,
      dynamic: event.dynamic ?? false,
      domainRestricted: hasAllowedDomains(event),
      allowedDomains: publicAllowedDomains(event.allowedDomains),
      // "all": one claim dispenses a code from every block listed below.
      claimMode: event.claimMode === "all" ? ("all" as const) : ("one" as const),
      identity: eventIdentity(event),
      signInMessage: event.signInMessage,
      claimMessage: event.claimMessage,
      contactEmail: event.contactEmail,
      // Lets the claim page show a manage link to this event's admins.
      viewerIsAdmin,
      unpublished: event.unpublishedAt !== undefined,
      soldOut: availableTypes.size === 0,
      // Preserve the event's stored (creation) order of code types.
      codeTypes: [
        ...candidateTypes.filter((t) => availableTypes.has(t)),
        ...[...availableTypes].filter((t) => !candidateTypes.includes(t)),
      ],
    };
  },
});

export const get = query({
  args: { id: v.id("events") },
  handler: async (ctx, args) => {
    await requireEventAdmin(ctx, args.id);
    const event = await ctx.db.get(args.id);
    if (!event) return null;
    const { isAdmin } = await adminEmailStatus(ctx);
    return {
      _id: event._id,
      _creationTime: event._creationTime,
      name: event.name,
      slug: event.slug,
      description: event.description,
      adminNote: event.adminNote,
      creditAmount: event.creditAmount,
      codeTypes: event.codeTypes,
      codeTypeValues: event.codeTypeValues,
      archivedCodeTypes: event.archivedCodeTypes,
      // Stripe error text is for system admins only, like batch history.
      stripeArchiveSync:
        event.stripeArchiveSync && !isAdmin
          ? Object.fromEntries(
              Object.entries(event.stripeArchiveSync).map(([key, sync]) => {
                const visible = { ...sync };
                delete visible.error;
                return [key, visible];
              })
            )
          : event.stripeArchiveSync,
      stripeRedemptionSync:
        event.stripeRedemptionSync && !isAdmin
          ? (() => {
              const visible = { ...event.stripeRedemptionSync };
              delete visible.error;
              return visible;
            })()
          : event.stripeRedemptionSync,
      eventDate: event.eventDate,
      eventEndDate: event.eventEndDate,
      claimInstructions: event.claimInstructions,
      dynamic: event.dynamic,
      allowedDomains: event.allowedDomains,
      claimMode: event.claimMode,
      ...(event.countDuplicateEntries ? { countDuplicateEntries: true } : {}),
      identity: eventIdentity(event),
      signInMessage: event.signInMessage,
      claimMessage: event.claimMessage,
      contactEmail: event.contactEmail,
      createdBy: event.createdBy,
      archivedAt: event.archivedAt,
      unpublishedAt: event.unpublishedAt,
    };
  },
});

export const getBySlugForAdmin = query({
  args: { slug: v.string() },
  handler: async (ctx, args) => {
    const { email, isAdmin } = await adminEmailStatus(ctx);
    if (!email) throw new Error("Not authenticated");
    const event = await ctx.db
      .query("events")
      .withIndex("by_slug", (q) => q.eq("slug", args.slug))
      .unique();
    if (!event) {
      if (!isAdmin) throw new Error("Not an admin for this event");
      return null;
    }
    if (!isAdmin && !(await isEventAdmin(ctx, event._id))) {
      throw new Error("Not an admin for this event");
    }
    const candidateTypes =
      event.archivedAt !== undefined
        ? []
        : (event.codeTypes ?? [""]).filter((t) => !isArchivedType(event, t));
    const blockProbes = await Promise.all(
      candidateTypes.map(async (typeKey) => ({
        typeKey,
        hit: await probeBlockCode(
          ctx,
          event._id,
          typeKey === "" ? undefined : typeKey
        ),
      }))
    );
    const availableTypes = new Set(
      blockProbes.filter(({ hit }) => hit !== null).map(({ typeKey }) => typeKey)
    );
    return {
      _id: event._id,
      name: event.name,
      slug: event.slug,
      identity: eventIdentity(event),
      claimMode: event.claimMode === "all" ? ("all" as const) : ("one" as const),
      ...(event.countDuplicateEntries ? { countDuplicateEntries: true } : {}),
      codeTypes: candidateTypes.filter((t) => availableTypes.has(t)),
      codeTypeValues: event.codeTypeValues,
      soldOut: availableTypes.size === 0,
    };
  },
});

// Dashboard listing: global admins see every event, event admins only theirs.
export const listManaged = query({
  args: {},
  handler: async (ctx) => {
    const { email, isAdmin } = await adminEmailStatus(ctx);
    let events;
    if (isAdmin) {
      events = await ctx.db.query("events").order("desc").collect();
    } else {
      if (!email) return [];
      const memberships = await ctx.db
        .query("eventAdmins")
        .withIndex("by_email", (q) => q.eq("email", email))
        .collect();
      const loaded = await Promise.all(
        memberships.map((m) => ctx.db.get(m.eventId))
      );
      events = loaded
        .filter((event) => event !== null)
        .sort((a, b) => b._creationTime - a._creationTime);
    }
    const starred = await favoriteEventIds(ctx);
    return events.map((event) => ({
      _id: event._id,
      _creationTime: event._creationTime,
      name: event.name,
      slug: event.slug,
      description: event.description,
      adminNote: event.adminNote,
      eventDate: event.eventDate,
      eventEndDate: event.eventEndDate,
      favorite: starred.has(event._id),
      dynamic: event.dynamic,
      allowedDomains: event.allowedDomains,
      identity: eventIdentity(event),
      createdBy: event.createdBy,
      archived: event.archivedAt !== undefined,
      unpublished: event.unpublishedAt !== undefined,
    }));
  },
});

const LATEST_MANAGED_COUNT = 3;
const LATEST_MANAGED_SCAN_LIMIT = 500;

// Latest unstarred, unarchived events the viewer has admin access to, for the
// home page. Global admins see the latest across all events; event admins only
// theirs. Ordered newest-created first, matching `listManaged`.
export const latestManaged = query({
  args: {},
  handler: async (ctx) => {
    const { email, isAdmin } = await adminEmailStatus(ctx);
    if (!isAdmin && !email) return [];
    let events: Doc<"events">[] = [];
    if (isAdmin) {
      const starred = await favoriteEventIds(ctx);
      let scanned = 0;
      for await (const event of ctx.db.query("events").order("desc")) {
        scanned++;
        if (event.archivedAt === undefined && !starred.has(event._id)) {
          events.push(event);
          if (events.length >= LATEST_MANAGED_COUNT) break;
        }
        if (scanned >= LATEST_MANAGED_SCAN_LIMIT) break;
      }
    } else if (email) {
      const memberships = await ctx.db
        .query("eventAdmins")
        .withIndex("by_email", (q) => q.eq("email", email))
        .order("desc")
        .take(MINE_ROWS);
      if (memberships.length === 0) return [];
      const uniqueIds = [...new Set(memberships.map((m) => m.eventId))];
      const [loaded, starred] = await Promise.all([
        Promise.all(uniqueIds.map((id) => ctx.db.get(id))),
        favoriteEventIds(ctx),
      ]);
      events = loaded
        .filter(
          (event): event is Doc<"events"> =>
            event !== null &&
            event.archivedAt === undefined &&
            !starred.has(event._id)
        )
        .sort((a, b) => b._creationTime - a._creationTime)
        .slice(0, LATEST_MANAGED_COUNT);
    }
    return events.map((event) => ({
      _id: event._id,
      _creationTime: event._creationTime,
      name: event.name,
      slug: event.slug,
      description: event.description,
      eventDate: event.eventDate,
      eventEndDate: event.eventEndDate,
    }));
  },
});

const MAX_DASHBOARD_STATS_EVENTS = 5;

// Stock, queue, and Stripe redemption counts for a batch of managed events,
// used by the /admin dashboard to show remaining codes, pending access
// requests, flagged entries, low-stock alerts, and Stripe redemptions without
// opening each event individually.
export const dashboardStats = query({
  args: { eventIds: v.array(v.id("events")) },
  handler: async (ctx, args) => {
    if (args.eventIds.length === 0) return {};
    const { email, isAdmin } = await adminEmailStatus(ctx);
    if (!email) return {};

    let allowedIds: Set<Id<"events">> | null = null;
    if (!isAdmin) {
      const memberships = await ctx.db
        .query("eventAdmins")
        .withIndex("by_email", (q) => q.eq("email", email))
        .collect();
      allowedIds = new Set(memberships.map((m) => m.eventId));
    }

    const uniqueIds = [...new Set(args.eventIds)]
      .filter((id) => allowedIds === null || allowedIds.has(id))
      .slice(0, MAX_DASHBOARD_STATS_EVENTS);

    const now = Date.now();
    const entries = await Promise.all(
      uniqueIds.map(async (eventId) => {
        const event = await ctx.db.get(eventId);
        if (!event) return null;
        const [codes, pendingRequests, flagged] = await Promise.all([
          ctx.db
            .query("codes")
            .withIndex("by_event", (q) => q.eq("eventId", eventId))
            .collect(),
          ctx.db
            .query("accessRequests")
            .withIndex("by_event_status", (q) =>
              q.eq("eventId", eventId).eq("status", "pending")
            )
            .collect(),
          ctx.db
            .query("flaggedEmails")
            .withIndex("by_event", (q) => q.eq("eventId", eventId))
            .collect(),
        ]);

        let claimedCodes = 0;
        let remainingCodes = 0;
        let stripeClaimedCodes = 0;
        let stripeRedeemedCodes = 0;
        let stripeSyncedCodes = 0;
        const eventArchived = event.archivedAt !== undefined;

        for (const c of codes) {
          if (c.claimedBy !== undefined) {
            claimedCodes++;
            if (c.stripeBatchId !== undefined) {
              stripeClaimedCodes++;
              if (c.stripeRedemptionSyncedAt !== undefined) {
                stripeSyncedCodes++;
              }
              if ((c.stripeTimesRedeemed ?? 0) > 0) {
                stripeRedeemedCodes++;
              }
            }
          } else if (
            !eventArchived &&
            !isArchivedType(event, c.codeType) &&
            (c.expiresAt === undefined || c.expiresAt > now)
          ) {
            remainingCodes++;
          }
        }

        return [
          eventId as string,
          {
            totalCodes: codes.length,
            claimedCodes,
            remainingCodes,
            pendingRequests: pendingRequests.length,
            flaggedCount: flagged.length,
            stripeClaimedCodes,
            stripeRedeemedCodes,
            stripeSyncedCodes,
            stripeRedemptionSyncedAt: event.stripeRedemptionSync?.at,
            stripeRedemptionSyncStatus: event.stripeRedemptionSync?.status,
          },
        ] as const;
      })
    );

    return Object.fromEntries(
      entries.filter((entry): entry is NonNullable<typeof entry> => entry !== null)
    );
  },
});

const X_PROFILE_URL = /^(?:https?:\/\/)?(?:www\.)?(?:x|twitter)\.com\//i;

// Registrations and claims include email aliases. Review decisions, requests
// and blacklist hits remain specific to the address searched.
export const searchByAttendee = query({
  args: { query: v.string() },
  handler: async (ctx, args) => {
    const { email, isAdmin } = await adminEmailStatus(ctx);
    if (!email) return null;
    const raw = args.query.trim();
    const key =
      raw.includes("@") && !raw.startsWith("@") && !X_PROFILE_URL.test(raw)
        ? normalizeEmail(raw)
        : normalizeXHandle(raw);
    if (!key) return null;

    // System admins read each table's index for the key; event admins look
    // up the key within each event they manage.
    let eventIds: Id<"events">[] | null = null;
    if (!isAdmin) {
      const memberships = await ctx.db
        .query("eventAdmins")
        .withIndex("by_email", (q) => q.eq("email", email))
        .collect();
      eventIds = memberships.map((m) => m.eventId);
    }
    const perEvent = async <T>(
      lookup: (eventId: Id<"events">) => Promise<T[]>
    ) => (await Promise.all((eventIds ?? []).map(lookup))).flat();

    const [registrations, flagged, requests, hits] = await Promise.all([
      Promise.all(
        (eventIds ?? [undefined]).map((eventId) =>
          searchRegistrationRows(ctx, key, { eventId }),
        ),
      ),
      eventIds
        ? perEvent((eventId) =>
            ctx.db
              .query("flaggedEmails")
              .withIndex("by_event_email", (q) =>
                q.eq("eventId", eventId).eq("email", key)
              )
              .collect()
          )
        : ctx.db
            .query("flaggedEmails")
            .withIndex("by_email", (q) => q.eq("email", key))
            .collect(),
      eventIds
        ? perEvent((eventId) =>
            ctx.db
              .query("accessRequests")
              .withIndex("by_event_email", (q) =>
                q.eq("eventId", eventId).eq("email", key)
              )
              .collect()
          )
        : ctx.db
            .query("accessRequests")
            .withIndex("by_email", (q) => q.eq("email", key))
            .collect(),
      eventIds
        ? perEvent((eventId) =>
            ctx.db
              .query("blacklistHits")
              .withIndex("by_event_email", (q) =>
                q.eq("eventId", eventId).eq("email", key)
              )
              .collect()
          )
        : ctx.db
            .query("blacklistHits")
            .withIndex("by_email", (q) => q.eq("email", key))
            .collect(),
    ]);

    type Match = {
      matchedEmail?: string;
      participant: boolean;
      blocked: boolean;
      entryCount?: number;
      claimedIds: Set<Id<"codes">>;
      claimedCode?: string;
      claimedAt?: number;
      flagged: boolean;
      blacklistRejected: boolean;
      accessRequest?: Doc<"accessRequests">["status"];
    };
    // A single event can list several aliases with different claim statuses.
    const matches = new Map<Id<"events">, Map<string, Match>>();
    const entry = (eventId: Id<"events">, address = key) => {
      let byAddress = matches.get(eventId);
      if (!byAddress) {
        byAddress = new Map();
        matches.set(eventId, byAddress);
      }
      let match = byAddress.get(address);
      if (!match) {
        match = {
          matchedEmail: address !== key ? address : undefined,
          participant: false,
          blocked: false,
          claimedIds: new Set(),
          flagged: false,
          blacklistRejected: false,
        };
        byAddress.set(address, match);
      }
      return match;
    };
    for (const { participants, claims } of registrations) {
      for (const row of participants) {
        const match = entry(row.eventId, row.email);
        match.participant = true;
        match.entryCount = row.entryCount;
        match.blocked = row.blockedAt !== undefined;
      }
      for (const row of claims) {
        if (!row.claimedBy) continue;
        const match = entry(row.eventId, row.claimedBy);
        // Exact and canonical lookups can return the same code document.
        match.claimedIds.add(row._id);
        match.claimedCode = row.code;
        match.claimedAt = row.claimedAt;
      }
    }
    for (const row of flagged) entry(row.eventId).flagged = true;
    for (const row of requests) entry(row.eventId).accessRequest = row.status;
    for (const row of hits) entry(row.eventId).blacklistRejected = true;

    const events = await Promise.all(
      [...matches.keys()].map((id) => ctx.db.get(id))
    );
    const results = events
      .filter((event) => event !== null)
      .sort((a, b) => b._creationTime - a._creationTime)
      .flatMap((event) => {
        const byAddress = matches.get(event._id);
        if (!byAddress) return [];
        const rows = [...byAddress.values()];
        const match = byAddress.get(key) ?? rows[0];
        const otherMatches = rows.filter((row) => row !== match);
        const summarize = ({ entryCount, claimedIds, ...row }: Match) => ({
          ...row,
          entryProgress:
            event.countDuplicateEntries && row.participant
              ? entryProgress(entryCount, claimedIds.size)
              : undefined,
        });
        return [{
          event,
          match: summarize(match),
          otherMatches: otherMatches.map(summarize),
        }];
      })
      .map(({ event, match, otherMatches }) => ({
        _id: event._id,
        _creationTime: event._creationTime,
        name: event.name,
        slug: event.slug,
        eventDate: event.eventDate,
        eventEndDate: event.eventEndDate,
        dynamic: event.dynamic,
        allowedDomains: event.allowedDomains,
        identity: eventIdentity(event),
        createdBy: event.createdBy,
        ...match,
        otherMatches,
      }));
    return { key, results };
  },
});

const claimModeValidator = v.union(v.literal("one"), v.literal("all"));

const codeBlockFields = {
  // Block label attendees see. Required for pasted codes when there are two
  // blocks; generated and saved batches default to the batch name.
  name: v.optional(v.string()),
  // Free-text value for pasted codes, e.g. "5000".
  value: v.optional(v.string()),
  generation: v.optional(v.object(generationFields)),
  batchId: v.optional(v.id("stripeBatches")),
  codes: v.optional(v.array(v.string())),
};

// Validates the blocks named at event creation and returns the label each
// will carry, in order.
async function codeBlockNames(
  ctx: { db: { get: (id: Id<"stripeBatches">) => Promise<Doc<"stripeBatches"> | null> } },
  blocks: {
    name?: string;
    generation?: { name: string };
    batchId?: Id<"stripeBatches">;
    codes?: string[];
  }[]
): Promise<string[]> {
  if (blocks.length > 2) {
    throw new ConvexError("An event can have at most two code blocks.");
  }
  const names: string[] = [];
  for (const block of blocks) {
    const sources = [block.generation, block.batchId, block.codes].filter(
      (source) => source !== undefined
    );
    if (sources.length !== 1) {
      throw new ConvexError("Choose one source for each code block.");
    }
    if (block.codes) {
      if (!block.codes.some((code) => code.trim() !== "")) {
        throw new ConvexError("Paste at least one code, or remove the block.");
      }
      if (block.codes.length > UPLOAD_CHUNK_SIZE) {
        throw new ConvexError(
          `Paste up to ${UPLOAD_CHUNK_SIZE} codes here; more can be added on the manage page.`
        );
      }
    }
    let name = block.name?.trim() ?? "";
    if (!name && block.generation) {
      name = truncateStripeBatchName(block.generation.name.trim()).trimEnd();
    }
    if (!name && block.batchId) {
      name = (await ctx.db.get(block.batchId))?.name ?? "";
    }
    if (name.length > 80) {
      throw new ConvexError("Block names must be 80 characters or fewer.");
    }
    names.push(name);
  }
  // A code belongs to one block: inserting the second block would silently
  // drop any code the first already holds, leaving it short or empty.
  const pasted = new Set<string>();
  for (const block of blocks) {
    const own = new Set((block.codes ?? []).map((code) => code.trim()));
    own.delete("");
    for (const code of own) {
      if (pasted.has(code)) {
        throw new ConvexError(
          `The code "${code}" is in both blocks. Each code can only be in one.`
        );
      }
      pasted.add(code);
    }
  }
  if (blocks.length === 2) {
    if (names.some((name) => name === "")) {
      throw new ConvexError(
        "Name both code blocks so attendees can tell them apart."
      );
    }
    if (names[0] === names[1]) {
      throw new ConvexError("Give the two code blocks different names.");
    }
  }
  return names;
}

// Switches a two-block event between giving each attendee one code from
// every block ("all") and letting them pick one ("one").
export const setClaimMode = mutation({
  args: { id: v.id("events"), claimMode: claimModeValidator },
  handler: async (ctx, args) => {
    const actorEmail = await requireEventAdmin(ctx, args.id);
    const event = await ctx.db.get(args.id);
    if (!event) throw new ConvexError("Event not found.");
    const next = args.claimMode === "all" ? ("all" as const) : undefined;
    if (event.countDuplicateEntries && next === "all") {
      throw new ConvexError("This event gives one code per list entry, not one from each block.");
    }
    if (event.claimMode === next) return;
    await ctx.db.patch(args.id, { claimMode: next });
    await logAudit(ctx, {
      eventId: args.id,
      action: "claim_mode_changed",
      actorEmail: actorEmail ?? undefined,
      details:
        next === "all"
          ? "Attendees now receive one code from every block"
          : "Attendees now choose one code",
    });
  },
});

export const create = mutation({
  args: {
    name: v.string(),
    slug: v.optional(v.string()),
    description: v.optional(v.string()),
    adminNote: v.optional(v.string()),
    eventDate: v.optional(v.string()),
    eventEndDate: v.optional(v.string()),
    claimInstructions: v.optional(v.string()),
    dynamic: v.optional(v.boolean()),
    allowedDomains: v.optional(v.array(v.string())),
    // Accepted but ignored: walk-up additions now always skip duplicate
    // review; kept for admin forms loaded before the toggle was removed.
    walkUpSkipsReview: v.optional(v.boolean()),
    identity: v.optional(identityValidator),
    signInMessage: v.optional(v.string()),
    claimMessage: v.optional(v.string()),
    contactEmail: v.optional(v.string()),
    // Accepted but ignored: sent by admin forms loaded before the Hidden
    // option was removed.
    hidden: v.optional(v.boolean()),
    stripeGeneration: v.optional(v.object(generationFields)),
    stripeBatchId: v.optional(v.id("stripeBatches")),
    // The event's code blocks (at most two), each from exactly one source:
    // a new Stripe batch, a saved batch, or pasted codes. Replaces the two
    // single-source args above, which older admin forms still send.
    codeBlocks: v.optional(v.array(v.object(codeBlockFields))),
    // With two blocks: "all" gives each attendee one code from every block,
    // "one" (the default) lets them pick a block.
    claimMode: v.optional(claimModeValidator),
    countDuplicateEntries: v.optional(v.boolean()),
    // Organizers (event admins) to assign as soon as the event exists.
    adminEmails: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args) => {
    const identity = await requireAdmin(ctx);
    const creator = identity.email!.trim().toLowerCase();
    if (args.stripeGeneration && args.stripeBatchId) throw new ConvexError("Choose one code source.");
    const blocks = args.codeBlocks ?? [];
    if (blocks.length > 0 && (args.stripeGeneration || args.stripeBatchId)) {
      throw new ConvexError("Choose one code source.");
    }
    const blockNames = await codeBlockNames(ctx, blocks);
    const organizers = parseOrganizerEmails((args.adminEmails ?? []).join("\n"));
    if (organizers.invalid.length > 0) {
      throw new ConvexError(
        `Enter valid organizer email addresses: ${organizers.invalid.join(", ")}`
      );
    }
    if (organizers.emails.length > MAX_ORGANIZERS_ON_CREATE) {
      throw new ConvexError(
        `Add up to ${MAX_ORGANIZERS_ON_CREATE} organizers here; more can be added on the manage page.`
      );
    }
    const base = slugify(args.slug?.trim() || args.name);
    if (!base) throw new Error("Event name must contain letters or numbers");
    const prefix = RESERVED_SLUGS.has(base) ? "event" : base;
    let slug = base;
    while (
      RESERVED_SLUGS.has(slug) ||
      (await ctx.db
        .query("events")
        .withIndex("by_slug", (q) => q.eq("slug", slug))
        .unique())
    ) {
      slug = `${prefix}-${Math.random().toString(36).slice(2, 8)}`;
    }
    const eventDate = normalizeEventDate(args.eventDate);
    const allowedDomains = resolveAllowedDomains(
      args.allowedDomains,
      args.identity === "x" ? "x" : "email"
    );
    const dynamic = !allowedDomains && args.dynamic ? true : undefined;
    if (
      args.countDuplicateEntries &&
      (dynamic || allowedDomains || args.claimMode === "all")
    ) {
      throw new ConvexError(
        "Counting repeated entries requires a participant list and one code per entry."
      );
    }
    const id = await ctx.db.insert("events", {
      name: args.name.trim(),
      slug,
      description: args.description?.trim() || undefined,
      adminNote: args.adminNote?.trim() || undefined,
      eventDate,
      eventEndDate: resolveEventEndDate(eventDate, args.eventEndDate),
      claimInstructions: args.claimInstructions?.trim() || undefined,
      dynamic,
      allowedDomains,
      identity: args.identity === "x" ? "x" : undefined,
      signInMessage: args.signInMessage?.trim() || undefined,
      claimMessage: args.claimMessage?.trim() || undefined,
      contactEmail: resolveContactEmail(args.contactEmail),
      createdBy: creator,
      claimMode: args.claimMode === "all" ? "all" : undefined,
      countDuplicateEntries: args.countDuplicateEntries || undefined,
      // Two blocks keep the order they were entered in, whichever source
      // finishes first.
      codeTypes: blocks.length === 2 ? blockNames : undefined,
    });
    for (const email of organizers.emails) {
      await ctx.db.insert("eventAdmins", { eventId: id, email });
    }
    for (const [i, block] of blocks.entries()) {
      // A lone block keeps the single-source behavior: the batch names it.
      const codeType = blocks.length === 2 ? blockNames[i] : block.name?.trim();
      if (block.generation) {
        await startBatch(ctx, block.generation, id, codeType || undefined);
      } else if (block.batchId) {
        const batch = await ctx.db.get(block.batchId);
        if (!batch) throw new ConvexError("Batch not found.");
        const error = await attachBatchToEvent(
          ctx,
          batch,
          id,
          creator,
          codeType || undefined
        );
        if (error) throw new ConvexError(error);
      } else {
        try {
          await addCodesToEvent(ctx, id, {
            codes: block.codes ?? [],
            codeType,
            value: block.value,
          });
        } catch (error) {
          throw new ConvexError(
            error instanceof Error ? error.message : "Could not add the codes."
          );
        }
      }
    }
    if (args.stripeGeneration) await startBatch(ctx, args.stripeGeneration, id);
    if (args.stripeBatchId) {
      const batch = await ctx.db.get(args.stripeBatchId);
      if (!batch) throw new ConvexError("Batch not found.");
      const error = await attachBatchToEvent(ctx, batch, id, creator);
      if (error) throw new ConvexError(error);
    }
    return { id, slug };
  },
});

export const update = mutation({
  args: {
    id: v.id("events"),
    name: v.string(),
    slug: v.string(),
    description: v.optional(v.string()),
    adminNote: v.optional(v.string()),
    eventDate: v.optional(v.string()),
    eventEndDate: v.optional(v.string()),
    claimInstructions: v.optional(v.string()),
    dynamic: v.optional(v.boolean()),
    allowedDomains: v.optional(v.array(v.string())),
    walkUpSkipsReview: v.optional(v.boolean()),
    identity: v.optional(identityValidator),
    signInMessage: v.optional(v.string()),
    claimMessage: v.optional(v.string()),
    contactEmail: v.optional(v.string()),
    hidden: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    await requireEventAdmin(ctx, args.id);
    const slug = slugify(args.slug);
    if (!slug) throw new Error("Slug must contain letters or numbers");
    if (RESERVED_SLUGS.has(slug)) {
      throw new Error(`Slug "${slug}" is reserved`);
    }
    const existing = await ctx.db
      .query("events")
      .withIndex("by_slug", (q) => q.eq("slug", slug))
      .unique();
    if (existing && existing._id !== args.id) {
      throw new Error(`Slug "${slug}" is already taken`);
    }
    const current = await ctx.db.get(args.id);
    if (!current) throw new Error("Event not found");
    // Participant, flagged, access-request and claim rows are keyed by the
    // identity in force when they were written, so the kind can only change
    // while there are none.
    if (args.identity !== undefined && args.identity !== eventIdentity(current)) {
      const [participant, flagged, request, claimed] = await Promise.all([
        ctx.db
          .query("emails")
          .withIndex("by_event", (q) => q.eq("eventId", args.id))
          .first(),
        ctx.db
          .query("flaggedEmails")
          .withIndex("by_event", (q) => q.eq("eventId", args.id))
          .first(),
        // Approved requests are dropped with their participant row and denied
        // ones are inert, so only pending ones still carry a live key.
        ctx.db
          .query("accessRequests")
          .withIndex("by_event_status", (q) =>
            q.eq("eventId", args.id).eq("status", "pending")
          )
          .first(),
        ctx.db
          .query("codes")
          .withIndex("by_event_claimedBy", (q) =>
            q.eq("eventId", args.id).gt("claimedBy", "")
          )
          .first(),
      ]);
      if (participant || flagged || request || claimed) {
        throw new ConvexError(
          "Remove the participant list, resolve flagged entries and access requests, and reset any claims before changing how attendees are identified."
        );
      }
    }
    const eventDate = normalizeEventDate(args.eventDate);
    const effectiveIdentity = args.identity ?? eventIdentity(current);
    const nextAllowedDomains =
      args.allowedDomains !== undefined
        ? resolveAllowedDomains(args.allowedDomains, effectiveIdentity)
        : args.dynamic
          ? undefined
          : resolveAllowedDomains(current.allowedDomains, effectiveIdentity);
    const nextDynamic =
      !nextAllowedDomains && args.dynamic ? true : undefined;
    if (current.countDuplicateEntries && (nextDynamic || nextAllowedDomains)) {
      throw new ConvexError("Events that count repeated entries require a participant list.");
    }
    await ctx.db.patch(args.id, {
      name: args.name.trim(),
      slug,
      description: args.description?.trim() || undefined,
      eventDate,
      // Older admin forms don't send `eventEndDate`; keep the stored end
      // date (dropped if it no longer falls after the start). "" clears it.
      eventEndDate: resolveEventEndDate(
        eventDate,
        args.eventEndDate ?? current.eventEndDate
      ),
      claimInstructions: args.claimInstructions?.trim() || undefined,
      dynamic: nextDynamic,
      ...(args.allowedDomains !== undefined || args.dynamic
        ? { allowedDomains: nextAllowedDomains }
        : {}),
      // Older admin forms don't send `identity`; leave the setting untouched
      // rather than resetting the event to email.
      ...(args.identity !== undefined
        ? { identity: args.identity === "x" ? ("x" as const) : undefined }
        : {}),
      // Same for `signInMessage`, `claimMessage`, and `adminNote`: absent means unchanged, "" clears it.
      ...(args.signInMessage !== undefined
        ? { signInMessage: args.signInMessage.trim() || undefined }
        : {}),
      ...(args.claimMessage !== undefined
        ? { claimMessage: args.claimMessage.trim() || undefined }
        : {}),
      ...(args.adminNote !== undefined
        ? { adminNote: args.adminNote.trim() || undefined }
        : {}),
      ...(args.contactEmail !== undefined
        ? { contactEmail: resolveContactEmail(args.contactEmail) }
        : {}),
    });
    return { slug };
  },
});

// Renames the event from the manage page's heading. The claim URL stays, so
// links and QR codes already shared keep working.
export const rename = mutation({
  args: { id: v.id("events"), name: v.string() },
  handler: async (ctx, args) => {
    await requireEventAdmin(ctx, args.id);
    const name = args.name.trim();
    if (!name) throw new ConvexError("Enter a name for the event.");
    const event = await ctx.db.get(args.id);
    if (!event) throw new ConvexError("Event not found");
    if (name !== event.name) await ctx.db.patch(args.id, { name });
    return { name };
  },
});

// Blank clears the address; anything else must be a single plain address,
// since it is dropped into a mailto: link (no ?cc=, #, or other URL syntax).
const CONTACT_EMAIL_PART = "[^\\s@?#&/%<>,;:\\\\\"()]+";
const CONTACT_EMAIL_RE = new RegExp(
  `^${CONTACT_EMAIL_PART}@${CONTACT_EMAIL_PART}\\.${CONTACT_EMAIL_PART}$`
);
function resolveContactEmail(raw: string | undefined): string | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  const email = normalizeEmail(raw);
  if (!email || !CONTACT_EMAIL_RE.test(email))
    throw new ConvexError("Enter a valid contact email address.");
  return email;
}

function resolveAllowedDomains(
  raw: readonly string[] | undefined,
  identity: "email" | "x"
): string[] | undefined {
  if (raw === undefined || raw.length === 0) return undefined;
  const { domains, invalid } = normalizeAllowedDomainsList(raw);
  if (invalid.length > 0) {
    throw new ConvexError(
      `Enter valid email domains (for example, acme.com): ${invalid.join(", ")}`
    );
  }
  if (domains.length === 0) return undefined;
  if (identity === "x") {
    throw new ConvexError(
      "Allowed email domains only apply to email-identified events."
    );
  }
  if (domains.length > MAX_ALLOWED_DOMAINS) {
    throw new ConvexError(
      `Add up to ${MAX_ALLOWED_DOMAINS} allowed email domains per event.`
    );
  }
  return domains;
}

// Publishes or unpublishes an event without deleting it or touching Stripe
// promotions. Event admins and system admins can toggle publish state.
export const setPublished = mutation({
  args: { id: v.id("events"), published: v.boolean() },
  handler: async (ctx, args) => {
    const { email: actorEmail } = await adminEmailStatus(ctx);
    await requireEventAdmin(ctx, args.id);
    const event = await ctx.db.get(args.id);
    if (!event) throw new Error("Event not found");
    const currentlyPublished = event.unpublishedAt === undefined;
    if (currentlyPublished === args.published) {
      return { published: args.published };
    }
    await ctx.db.patch(args.id, {
      unpublishedAt: args.published ? undefined : Date.now(),
    });
    await logAudit(ctx, {
      eventId: args.id,
      action: args.published ? "event_published" : "event_unpublished",
      actorEmail: actorEmail ?? undefined,
      details: args.published ? "Published event" : "Unpublished event",
    });
    return { published: args.published };
  },
});

// Archives or unarchives a whole event. Archiving also archives every code
// block on it (recorded in eventArchivedCodeTypes so unarchiving restores
// exactly those and leaves individually archived blocks alone), holding
// back all unclaimed codes until the event is unarchived. System admins only.
export const setArchived = mutation({
  args: { id: v.id("events"), archived: v.boolean() },
  handler: async (ctx, args) => {
    const { email: actorEmail } = await adminEmailStatus(ctx);
    await requireAdmin(ctx);
    const event = await ctx.db.get(args.id);
    if (!event) throw new Error("Event not found");
    if ((event.archivedAt !== undefined) === args.archived) {
      return { codeTypesChanged: 0, stripeCodes: 0 };
    }
    const codes = await ctx.db
      .query("codes")
      .withIndex("by_event", (q) => q.eq("eventId", args.id))
      .collect();
    const forType = (typeKey: string) =>
      codes.filter((c) => (c.codeType ?? "") === typeKey);
    let stripeCodes = 0;
    if (args.archived) {
      const current = event.archivedCodeTypes ?? [];
      const allTypes = activeCodeTypes(event, codes);
      const added = allTypes.filter((t) => !current.includes(t));
      await ctx.db.patch(args.id, {
        archivedAt: Date.now(),
        archivedCodeTypes: [...new Set([...current, ...allTypes])],
        eventArchivedCodeTypes: added,
      });
      for (const typeKey of added) {
        stripeCodes += await startStripeSync(
          ctx,
          (await ctx.db.get(args.id)) ?? event,
          typeKey || undefined,
          forType(typeKey),
          false
        );
      }
      await logAudit(ctx, {
        eventId: args.id,
        action: "event_archived",
        actorEmail: actorEmail ?? undefined,
        details: `Archived event: ${added.length} block(s) archived`,
      });
      return { codeTypesChanged: added.length, stripeCodes };
    }
    const restored = event.eventArchivedCodeTypes ?? [];
    await ctx.db.patch(args.id, {
      archivedAt: undefined,
      archivedCodeTypes: [
        ...new Set(
          (event.archivedCodeTypes ?? []).filter(
            (t) => !restored.includes(t)
          )
        ),
      ],
      eventArchivedCodeTypes: undefined,
    });
    for (const typeKey of restored) {
      stripeCodes += await startStripeSync(
        ctx,
        (await ctx.db.get(args.id)) ?? event,
        typeKey || undefined,
        forType(typeKey),
        true
      );
    }
    await logAudit(ctx, {
      eventId: args.id,
      action: "event_unarchived",
      actorEmail: actorEmail ?? undefined,
      details: `Unarchived event: ${restored.length} block(s) restored`,
    });
    return { codeTypesChanged: restored.length, stripeCodes };
  },
});

// Rows deleted per transaction when removing an event so large events stay
// well under Convex's per-mutation read/write limits.
export const EVENT_DELETE_BATCH_SIZE = 400;

const EVENT_CHILD_TABLES = [
  "emails",
  "flaggedEmails",
  "blacklistHits",
  "codes",
  "eventAdmins",
  "eventFavorites",
  "accessRequests",
  "auditLogs",
  "pickupTokens",
  "walkUpTokens",
] as const;

async function purgeEventBatch(
  ctx: MutationCtx,
  eventId: Id<"events">,
  limit: number
): Promise<boolean> {
  let remaining = limit;
  for (let i = 0; i < EVENT_CHILD_TABLES.length; i++) {
    const table = EVENT_CHILD_TABLES[i];
    if (remaining <= 0) {
      const next = await ctx.db
        .query(table)
        .withIndex("by_event", (q) => q.eq("eventId", eventId))
        .first();
      if (next) return true;
      continue;
    }
    const rows = await ctx.db
      .query(table)
      .withIndex("by_event", (q) => q.eq("eventId", eventId))
      .take(remaining + 1);
    const hasMoreInTable = rows.length > remaining;
    const toDelete = hasMoreInTable ? rows.slice(0, remaining) : rows;
    for (const row of toDelete) {
      await ctx.db.delete(row._id);
    }
    remaining -= toDelete.length;
    if (hasMoreInTable) return true;
  }
  return false;
}

export const purgeDeletedEvent = internalMutation({
  args: { eventId: v.id("events") },
  handler: async (ctx, args) => {
    const hasMore = await purgeEventBatch(
      ctx,
      args.eventId,
      EVENT_DELETE_BATCH_SIZE
    );
    if (hasMore) {
      await ctx.scheduler.runAfter(0, internal.events.purgeDeletedEvent, {
        eventId: args.eventId,
      });
    }
  },
});

export const remove = mutation({
  args: { id: v.id("events") },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    // Delete the event document first so claims and admin queries stop seeing
    // it immediately even if child rows finish purging in background batches.
    if (await ctx.db.get(args.id)) {
      await ctx.db.delete(args.id);
    }
    const hasMore = await purgeEventBatch(
      ctx,
      args.id,
      EVENT_DELETE_BATCH_SIZE
    );
    if (hasMore) {
      await ctx.scheduler.runAfter(0, internal.events.purgeDeletedEvent, {
        eventId: args.id,
      });
    }
  },
});
