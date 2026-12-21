import {
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { internal } from "./_generated/api";
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { isEventAdmin, requireEventAdmin } from "./admins";
import { logAudit } from "./auditLog";
import { isBlacklisted, recordBlacklistHit } from "./blacklist";
import { blockValue, isArchivedType } from "./blockValues";
import { codeTerms } from "./codeTerms";
import { claimHistory } from "./claimCooldown";
import { dropTypeIfEmpty } from "./codes";
import { notExpired } from "./codeExpiry";
import { eventIdentity, resolveViewer, viewerEmail } from "./identity";
import {
  canonicalIdentityKey,
  isValidEmailAddress,
  normalizeIdentityKey,
} from "../lib/attendee-identity";
import { cleanClaimantName } from "../lib/claimant-name";
import {
  CLAIM_LIMIT,
  CLAIM_WINDOW_DAYS,
  formatClaimDate,
} from "../lib/claim-cooldown";
import {
  hasAllowedDomains,
  matchesAllowedDomain,
  publicAllowedDomains,
  wrongDomainError,
} from "../lib/allowed-domains";

// Participant rows are keyed by the event's identity kind: a lowercased email
// or an "@handle" (see lib/attendee-identity.ts). Includes blocked rows.
async function findParticipantRow(
  ctx: QueryCtx | MutationCtx,
  event: Doc<"events">,
  key: string
) {
  return await ctx.db
    .query("emails")
    .withIndex("by_event_email", (q) =>
      q.eq("eventId", event._id).eq("email", key)
    )
    .unique();
}

// "all" mode: each attendee is owed one code from every open block.
function dispensesAll(event: Doc<"events">) {
  return event.claimMode === "all";
}

// The open blocks of an event (undefined = the unnamed pool), in the order
// the blocks were created. Legacy events without a stored list have one pool.
function openBlocks(event: Doc<"events">): (string | undefined)[] {
  if (event.archivedAt !== undefined) return [];
  return (event.codeTypes ?? [""])
    .filter((t) => !isArchivedType(event, t))
    .map((t) => t || undefined);
}

function entryCount(event: Doc<"events">, row: Doc<"emails"> | null) {
  return event.countDuplicateEntries ? (row?.entryCount ?? 1) : 1;
}

// Every code the attendee holds from this event, in stable receipt order.
async function claimedHere(
  ctx: QueryCtx | MutationCtx,
  event: Doc<"events">,
  key: string
) {
  const rows = await ctx.db
    .query("codes")
    .withIndex("by_event_claimedBy", (q) =>
      q.eq("eventId", event._id).eq("claimedBy", key)
    )
    .collect();
  const order = event.codeTypes ?? [];
  const rank = (c: Doc<"codes">) => {
    const i = order.indexOf(c.codeType ?? "");
    return i === -1 ? order.length : i;
  };
  return rows.sort(
    (a, b) => rank(a) - rank(b) || a._creationTime - b._creationTime
  );
}

// Unclaimed codes held for the attendee by a waitlist approval.
async function reservedFor(
  ctx: QueryCtx | MutationCtx,
  event: Doc<"events">,
  key: string
) {
  const rows = await ctx.db
    .query("codes")
    .withIndex("by_event_reservedFor", (q) =>
      q.eq("eventId", event._id).eq("reservedFor", key)
    )
    .filter(notExpired)
    .filter((q) => q.eq(q.field("claimedBy"), undefined))
    .collect();
  if (event.archivedAt !== undefined) return [];
  return rows.filter((c) => !isArchivedType(event, c.codeType));
}

// "all" mode: the code the attendee would get from one block, preferring
// one reserved for them.
async function nextForBlock(
  ctx: QueryCtx | MutationCtx,
  event: Doc<"events">,
  block: string | undefined,
  reserved: Doc<"codes">[]
) {
  return (
    reserved.find((c) => block === undefined || c.codeType === block) ??
    (await nextAvailable(ctx, event, block))
  );
}

// Read-only counterpart of nextForBlock for queries, using the sentinel probe.
async function probeForBlock(
  ctx: QueryCtx | MutationCtx,
  event: Doc<"events">,
  block: string | undefined,
  reserved: Doc<"codes">[]
) {
  return (
    reserved.find((c) => block === undefined || c.codeType === block) ??
    (await probeAvailable(ctx, event, block))
  );
}

async function describeCode(
  ctx: QueryCtx | MutationCtx,
  event: Doc<"events">,
  code: Doc<"codes">
) {
  return {
    code: code.code,
    codeType: code.codeType,
    creditAmount: blockValue(event, code.codeType),
    terms: await codeTerms(ctx, code),
    expiresAt: code.expiresAt,
  };
}

// Select a complete prize from a single block before writing anything.
export async function selectEntryCodes(
  ctx: MutationCtx,
  event: Doc<"events">,
  count: number,
  requestedType?: string,
  reserved: Doc<"codes">[] = []
) {
  for (const block of openBlocks(event)) {
    if (requestedType !== undefined && block !== requestedType) continue;
    const held = reserved.filter((code) => code.codeType === block);
    if (held.length >= count) return held.slice(0, count);
    const available = await pickBlockCodes(
      ctx,
      event._id,
      block,
      Math.random(),
      count - held.length
    );
    if (available.length + held.length === count) return [...held, ...available];
  }
  return [];
}

// Both signed-in and staff-assisted claims use the participant's stored
// entitlement. The client chooses a block, never the number of codes.
async function dispenseCodes(
  ctx: MutationCtx,
  event: Doc<"events">,
  key: string,
  claimedRows: Doc<"codes">[],
  entries: number,
  requestedType?: string,
  userId?: string
) {
  const reserved = await reservedFor(ctx, event, key);
  const dispensed: Doc<"codes">[] = [];
  if (dispensesAll(event)) {
    // Each open block pays independently; a sold-out block can be collected later.
    const have = new Set(claimedRows.map((c) => c.codeType ?? ""));
    for (const block of openBlocks(event)) {
      if (have.has(block ?? "")) continue;
      const next = await nextForBlock(ctx, event, block, reserved);
      if (!next) continue;
      have.add(next.codeType ?? "");
      dispensed.push(next);
    }
  } else if (entries > 1) {
    const outstanding = entries - claimedRows.length;
    const block = claimedRows.length ? claimedRows[0].codeType : requestedType;
    if (requestedType !== undefined && block !== requestedType) {
      return {
        ok: false as const,
        reason: "wrong_block" as const,
        error: `Remaining entries must use the original ${block ? `“${block}” ` : ""}code block. No codes were dispensed.`,
      };
    }
    const selection = await selectEntryCodes(
      ctx, event, outstanding, block, reserved
    );
    if (!selection.length) {
      return {
        ok: false as const,
        reason: "out_of_stock" as const,
        error: `Not enough${block ? ` “${block}”` : ""} codes to dispense your full prize. No new codes were claimed.`,
      };
    }
    dispensed.push(...selection);
    // A waitlist reservation in a different block is no longer needed.
    for (const code of reserved) {
      if (!selection.includes(code)) {
        await ctx.db.patch(code._id, { reservedFor: undefined });
      }
    }
  } else {
    const next = reserved[0] ?? (await nextAvailable(ctx, event, requestedType));
    if (next) dispensed.push(next);
  }
  if (!dispensed.length && !claimedRows.length) {
    return {
      ok: false as const,
      reason: "out_of_stock" as const,
      error:
        requestedType !== undefined && !dispensesAll(event)
          ? `All "${requestedType}" codes for this event have been claimed.`
          : "All codes for this event have been claimed.",
    };
  }
  const patch = {
    claimedBy: key,
    claimedByCanonical: canonicalIdentityKey(key),
    claimedByUserId: userId,
    claimedAt: Date.now(),
    reservedFor: undefined,
  };
  for (const code of dispensed) await ctx.db.patch(code._id, patch);
  const rows =
    dispensed.length === 1 && !claimedRows.length
      ? dispensed
      : await claimedHere(ctx, event, key);
  const codes = await Promise.all(rows.map((c) => describeCode(ctx, event, c)));
  const newIds = new Set(dispensed.map((c) => c._id));
  const newCodes = codes.filter((_, i) => newIds.has(rows[i]._id));
  return { ok: true as const, codes, newCodes };
}

// Schedules a Resend copy of newly dispensed codes when email delivery is
// configured and the attendee has a verified email address. Never throws or
// delays the claim itself.
async function scheduleClaimEmail(
  ctx: MutationCtx,
  event: Doc<"events">,
  recipientEmail: string | null,
  codes: Awaited<ReturnType<typeof describeCode>>[]
): Promise<string | undefined> {
  if (!recipientEmail || codes.length === 0 || !process.env.RESEND_API_KEY) {
    return undefined;
  }
  await ctx.scheduler.runAfter(0, internal.notifications.sendClaimEmail, {
    eventId: event._id,
    email: recipientEmail,
    eventName: event.name,
    eventSlug: event.slug,
    instructions: event.claimInstructions,
    contactEmail: event.contactEmail,
    codes,
  });
  return recipientEmail;
}

// Highest-claimKey open code in one block (the "sentinel" subscribed to by
// read-only queries like events.getBySlug and claims.eligibility). Because
// mutations avoid claiming the sentinel until it is the last open code left,
// live viewers do not re-run their event subscription on every claim.
export async function probeBlockCode(
  ctx: QueryCtx | MutationCtx,
  eventId: Id<"events">,
  codeType: string | undefined
): Promise<Doc<"codes"> | null> {
  return await ctx.db
    .query("codes")
    .withIndex("by_event_codeType_claimedBy_claimKey", (q) =>
      q
        .eq("eventId", eventId)
        .eq("codeType", codeType)
        .eq("claimedBy", undefined)
    )
    .order("desc")
    .filter(notExpired)
    .filter((q) => q.eq(q.field("reservedFor"), undefined))
    .first();
}

async function probeAnyCode(
  ctx: QueryCtx | MutationCtx,
  eventId: Id<"events">,
  excludedTypes: string[]
): Promise<Doc<"codes"> | null> {
  return await ctx.db
    .query("codes")
    .withIndex("by_event_claimedBy_claimKey", (q) =>
      q.eq("eventId", eventId).eq("claimedBy", undefined)
    )
    .order("desc")
    .filter(notExpired)
    .filter((q) => q.eq(q.field("reservedFor"), undefined))
    .filter((q) =>
      q.and(
        ...excludedTypes.map((t) =>
          q.neq(q.field("codeType"), t === "" ? undefined : t)
        )
      )
    )
    .first();
}

// Detects when the same person has already claimed on a self-enrolling event
// (dynamic or company-domain) under a different raw key: either the same Clerk
// account (`userId`) with a changed email/handle, or an email alias with the
// same canonical address (+tag / Gmail dots). List events defer to the
// organizer's explicit participant list.
async function otherIdentityClaimedHere(
  ctx: QueryCtx | MutationCtx,
  event: Doc<"events">,
  key: string,
  userId?: string
): Promise<"account" | "alias" | null> {
  if (!event.dynamic && !hasAllowedDomains(event)) return null;
  if (userId) {
    const byAccount = await ctx.db
      .query("codes")
      .withIndex("by_event_claimedByUserId", (q) =>
        q.eq("eventId", event._id).eq("claimedByUserId", userId)
      )
      .collect();
    if (byAccount.some((c) => c.claimedBy !== key)) {
      return "account";
    }
  }
  const canonical = canonicalIdentityKey(key);
  const byCanonical = await ctx.db
    .query("codes")
    .withIndex("by_event_claimedByCanonical", (q) =>
      q.eq("eventId", event._id).eq("claimedByCanonical", canonical)
    )
    .collect();
  if (byCanonical.some((c) => c.claimedBy !== key)) {
    return "alias";
  }
  if (canonical !== key) {
    const legacyBase = await ctx.db
      .query("codes")
      .withIndex("by_event_claimedBy", (q) =>
        q.eq("eventId", event._id).eq("claimedBy", canonical)
      )
      .first();
    if (legacyBase) {
      return "alias";
    }
  }
  return null;
}

// Read-only availability probe for queries (eligibility preview and pending
// blocks), reading the sentinel rather than competing with live claims.
export async function probeAvailable(
  ctx: QueryCtx | MutationCtx,
  event: Doc<"events">,
  requestedType: string | undefined
): Promise<Doc<"codes"> | null> {
  if (event.archivedAt !== undefined) return null;
  if (requestedType !== undefined) {
    if (isArchivedType(event, requestedType)) return null;
    return await probeBlockCode(ctx, event._id, requestedType);
  }
  const archived = event.archivedCodeTypes ?? [];
  if (event.codeTypes) {
    for (const typeKey of event.codeTypes) {
      if (archived.includes(typeKey)) continue;
      const hit = await probeBlockCode(ctx, event._id, typeKey || undefined);
      if (hit) return hit;
    }
    return null;
  }
  return await probeAnyCode(ctx, event._id, archived);
}

// The unclaimed, unreserved, unexpired code a mutation will dispense next,
// optionally restricted to one block. Seeks from a random claimKey cursor so
// concurrent claims read disjoint index ranges and avoid write conflicts, and
// leaves the highest-claimKey sentinel untouched until it is the last open
// code in the block.
export async function nextAvailable(
  ctx: QueryCtx | MutationCtx,
  event: Doc<"events">,
  requestedType: string | undefined,
  cursor: number = Math.random()
): Promise<Doc<"codes"> | null> {
  if (event.archivedAt !== undefined) return null;
  if (requestedType !== undefined) {
    if (isArchivedType(event, requestedType)) return null;
    const [hit] = await pickBlockCodes(ctx, event._id, requestedType, cursor, 1);
    return hit ?? null;
  }
  const archived = event.archivedCodeTypes ?? [];
  if (event.codeTypes) {
    for (const typeKey of event.codeTypes) {
      if (archived.includes(typeKey)) continue;
      const [hit] = await pickBlockCodes(
        ctx,
        event._id,
        typeKey || undefined,
        cursor,
        1
      );
      if (hit) return hit;
    }
    return null;
  }
  return await pickAnyCode(ctx, event._id, archived, cursor);
}

async function pickBlockCodes(
  ctx: QueryCtx | MutationCtx,
  eventId: Id<"events">,
  codeType: string | undefined,
  cursor: number,
  count: number
): Promise<Doc<"codes">[]> {
  // Read one extra so the highest claimKey (the availability sentinel)
  // is never dispensed while other open codes remain.
  const forward = await ctx.db
    .query("codes")
    .withIndex("by_event_codeType_claimedBy_claimKey", (q) =>
      q
        .eq("eventId", eventId)
        .eq("codeType", codeType)
        .eq("claimedBy", undefined)
        .gte("claimKey", cursor)
    )
    .filter(notExpired)
    .filter((q) => q.eq(q.field("reservedFor"), undefined))
    .take(count + 1);
  if (forward.length > count) return forward.slice(0, count);
  const wrapped = await ctx.db
    .query("codes")
    .withIndex("by_event_codeType_claimedBy_claimKey", (q) =>
      q
        .eq("eventId", eventId)
        .eq("codeType", codeType)
        .eq("claimedBy", undefined)
        .lt("claimKey", cursor)
    )
    .filter(notExpired)
    .filter((q) => q.eq(q.field("reservedFor"), undefined))
    .take(count - Math.max(0, forward.length - 1));
  return [...wrapped, ...forward].slice(0, count);
}

async function pickAnyCode(
  ctx: QueryCtx | MutationCtx,
  eventId: Id<"events">,
  excludedTypes: string[],
  cursor: number
): Promise<Doc<"codes"> | null> {
  const notExcluded = (
    q: Parameters<
      Parameters<
        ReturnType<typeof ctx.db.query<"codes">>["filter"]
      >[0]
    >[0]
  ) =>
    q.and(
      ...excludedTypes.map((t) =>
        q.neq(q.field("codeType"), t === "" ? undefined : t)
      )
    );
  const forward = await ctx.db
    .query("codes")
    .withIndex("by_event_claimedBy_claimKey", (q) =>
      q.eq("eventId", eventId).eq("claimedBy", undefined).gte("claimKey", cursor)
    )
    .filter(notExpired)
    .filter((q) => q.eq(q.field("reservedFor"), undefined))
    .filter(notExcluded)
    .take(2);
  if (forward.length >= 2) return forward[0];
  const wrapped = await ctx.db
    .query("codes")
    .withIndex("by_event_claimedBy_claimKey", (q) =>
      q.eq("eventId", eventId).eq("claimedBy", undefined).lt("claimKey", cursor)
    )
    .filter(notExpired)
    .filter((q) => q.eq(q.field("reservedFor"), undefined))
    .filter(notExcluded)
    .first();
  return wrapped ?? forward[0] ?? null;
}

// Dynamic and domain-restricted events have no pre-uploaded participant list:
// the first time an eligible signed-in verified identity interacts with the
// event it is enrolled on the spot, so the usual per-attendee claim and
// instructions tracking applies. Blacklisted addresses are never eligible,
// even if already listed.
async function findOrEnrollParticipant(
  ctx: MutationCtx,
  event: Doc<"events">,
  key: string
) {
  if (await isBlacklisted(ctx, key)) return null;
  const domainRestricted = hasAllowedDomains(event);
  if (domainRestricted && !matchesAllowedDomain(key, event.allowedDomains)) {
    return null;
  }
  const existing = await findParticipantRow(ctx, event, key);
  if (existing) return existing.blockedAt === undefined ? existing : null;
  if (!event.dynamic && !domainRestricted) return null;
  const id = await ctx.db.insert("emails", {
    eventId: event._id,
    email: key,
    canonicalEmail: canonicalIdentityKey(key),
  });
  return await ctx.db.get(id);
}

// Organizers can waive the cross-event claim limit for a listed attendee.
function cooldownWaived(row: Doc<"emails"> | null) {
  return row?.cooldownWaivedAt !== undefined;
}

// Whether the signed-in viewer is on the participant list for the event,
// so the claim UI can hold back code options until eligibility is confirmed.
// With `preview`, event admins see the flow as a fresh eligible attendee
// (no claim on record, instructions unread); non-admins get normal behavior.
export const eligibility = query({
  args: { slug: v.string(), preview: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      return { eligible: false as const, reason: "unauthenticated" as const };
    }
    const event = await ctx.db
      .query("events")
      .withIndex("by_slug", (q) => q.eq("slug", args.slug))
      .unique();
    if (!event) {
      return { eligible: false as const, reason: "not_found" as const };
    }
    const previewing =
      args.preview === true && (await isEventAdmin(ctx, event._id));
    if (event.unpublishedAt !== undefined && !previewing) {
      return { eligible: false as const, reason: "not_found" as const };
    }
    const viewer = await resolveViewer(ctx, event);
    // Admins can preview an X event without an X account of their own.
    if (!viewer.ok && !previewing) {
      return { eligible: false as const, reason: viewer.reason };
    }
    const key = viewer.ok ? viewer.key : "";
    const row = key ? await findParticipantRow(ctx, event, key) : null;
    const blocked = row?.blockedAt !== undefined;
    const allowed = row && !blocked ? row : null;
    if (previewing) {
      const codeTypes = (event.codeTypes ?? []).filter(
        (t) => !isArchivedType(event, t)
      );
      const options = codeTypes.length > 1 ? codeTypes : [undefined];
      const previewCodes = await Promise.all(
        options.map(async (codeType) => {
          const next = await probeAvailable(ctx, event, codeType);
          return {
            codeType,
            expiresAt: next?.expiresAt,
            terms: next ? await codeTerms(ctx, next) : undefined,
          };
        })
      );
      return {
        eligible: true as const,
        identity: key,
        instructionsViewed: false,
        preview: true as const,
        previewCodes,
      };
    }
    const domainRestricted = hasAllowedDomains(event);
    if (domainRestricted && !matchesAllowedDomain(key, event.allowedDomains)) {
      return {
        eligible: false as const,
        reason: "wrong_domain" as const,
        identity: key,
        allowedDomains: publicAllowedDomains(event.allowedDomains),
      };
    }
    if (await isBlacklisted(ctx, key)) {
      return { eligible: false as const, reason: "not_listed" as const, identity: key };
    }
    const walkUpEligible = (event.dynamic || domainRestricted) && !row;
    if (!allowed && !walkUpEligible) {
      return { eligible: false as const, reason: "not_listed" as const, identity: key };
    }
    const userId = viewer.ok ? viewer.userId : undefined;
    const claimedRows = await claimedHere(ctx, event, key);
    const instructionsViewed = allowed?.instructionsViewedAt !== undefined;
    const entries = entryCount(event, allowed);
    if (claimedRows.length > 0) {
      const claimedCodes = await Promise.all(
        claimedRows.map((c) => describeCode(ctx, event, c))
      );
      // "all" mode: blocks the attendee has no code from yet that can
      // dispense one now (restocked, or added after they claimed).
      const pendingTypes: string[] = [];
      if (dispensesAll(event)) {
        const have = new Set(claimedRows.map((c) => c.codeType ?? ""));
        const reserved = await reservedFor(ctx, event, key);
        for (const block of openBlocks(event)) {
          if (have.has(block ?? "")) continue;
          if (await probeForBlock(ctx, event, block, reserved)) {
            pendingTypes.push(block ?? "");
          }
        }
      }
      return {
        eligible: true as const,
        identity: key,
        instructionsViewed,
        // First code, for claim pages loaded before events could dispense
        // several codes.
        claimed: claimedCodes[0],
        claimedCodes,
        pendingTypes,
        pendingEntries:
          entries > claimedRows.length ? entries - claimedRows.length : undefined,
      };
    }
    if (await otherIdentityClaimedHere(ctx, event, key, userId)) {
      return {
        eligible: false as const,
        reason: "not_listed" as const,
        identity: key,
      };
    }
    const cooldown = cooldownWaived(allowed)
      ? undefined
      : await claimHistory(ctx, key, userId);
    return {
      eligible: true as const,
      identity: key,
      instructionsViewed,
      entryCount: entries > 1 ? entries : undefined,
      cooldown:
        cooldown?.eligibleAt !== undefined
          ? { recent: cooldown.recent, eligibleAt: cooldown.eligibleAt }
          : undefined,
    };
  },
});

// Records that the signed-in attendee confirmed reading the redemption
// instructions, unlocking the claim UI for events that have instructions.
export const markInstructionsRead = mutation({
  args: { slug: v.string() },
  handler: async (ctx, args) => {
    const event = await ctx.db
      .query("events")
      .withIndex("by_slug", (q) => q.eq("slug", args.slug))
      .unique();
    if (!event || event.unpublishedAt !== undefined) return;
    const viewer = await resolveViewer(ctx, event);
    if (!viewer.ok) return;
    const claimedRows = await claimedHere(ctx, event, viewer.key);
    if (
      claimedRows.length === 0 &&
      (await otherIdentityClaimedHere(ctx, event, viewer.key, viewer.userId))
    ) {
      return;
    }
    const allowed = await findOrEnrollParticipant(ctx, event, viewer.key);
    if (!allowed || allowed.instructionsViewedAt !== undefined) return;
    await ctx.db.patch(allowed._id, { instructionsViewedAt: Date.now() });
  },
});

const reclaimTarget = { eventId: v.id("events"), email: v.string() };
const reclaimSnapshot = v.object({
  codes: v.array(
    v.object({
      id: v.id("codes"),
      code: v.string(),
      codeType: v.optional(v.string()),
      claimedAt: v.optional(v.number()),
    })
  ),
  pickupIds: v.array(v.id("pickupTokens")),
});

async function reclaimRows(
  ctx: QueryCtx | MutationCtx,
  args: { eventId: Id<"events">; email: string }
) {
  const actorEmail = await requireEventAdmin(ctx, args.eventId);
  const email = args.email.trim().toLowerCase();
  const claimed = await ctx.db
    .query("codes")
    .withIndex("by_event_claimedBy", (q) =>
      q.eq("eventId", args.eventId).eq("claimedBy", email)
    )
    .collect();
  if (!claimed.length) {
    throw new ConvexError(
      `${email} has no claimed codes for this event. Nothing was deleted.`
    );
  }
  const pickupRows = await ctx.db
    .query("pickupTokens")
    .withIndex("by_event_email", (q) =>
      q.eq("eventId", args.eventId).eq("email", email)
    )
    .collect();
  return { actorEmail, email, claimed, pickupRows };
}

// Read the full reset once, independent of pagination. Never send pickup secrets.
export const reclaimPreview = query({
  args: reclaimTarget,
  returns: reclaimSnapshot,
  handler: async (ctx, args) => {
    const { claimed, pickupRows } = await reclaimRows(ctx, args);
    return {
      codes: claimed.map(({ _id, code, codeType, claimedAt }) => ({
        id: _id,
        code,
        codeType,
        claimedAt,
      })),
      pickupIds: pickupRows.map((row) => row._id),
    };
  },
});

// Reset all claims or none. A released code can be claimed again with the
// same ID, so compare the claim time too, inside the deleting transaction.
export const allowReclaim = mutation({
  args: { ...reclaimTarget, reviewed: reclaimSnapshot },
  handler: async (ctx, args) => {
    const { actorEmail, email, claimed, pickupRows } = await reclaimRows(ctx, args);
    const { codes, pickupIds } = args.reviewed;
    const reviewedCodes = new Map(codes.map((code) => [code.id, code]));
    const reviewedPickups = new Set(pickupIds);
    if (
      claimed.length !== codes.length ||
      claimed.some((row) => {
        const seen = reviewedCodes.get(row._id);
        return (
          !seen ||
          seen.code !== row.code ||
          seen.codeType !== row.codeType ||
          seen.claimedAt !== row.claimedAt
        );
      }) ||
      pickupRows.length !== pickupIds.length ||
      pickupRows.some((row) => !reviewedPickups.has(row._id))
    ) {
      throw new ConvexError(
        "Claims or pickup links changed. Nothing was deleted. Reopen Allow re-claim to review them again."
      );
    }
    for (const code of claimed) {
      await ctx.db.delete(code._id);
      await logAudit(ctx, {
        eventId: args.eventId,
        action: "allow_reclaim",
        actorEmail: actorEmail ?? undefined,
        subjectEmail: email,
        details: `Deleted claimed code ${code.code} so ${email} can claim again`,
      });
    }
    for (const row of pickupRows) {
      await ctx.db.delete(row._id);
    }
    for (const codeType of new Set(claimed.map((c) => c.codeType))) {
      await dropTypeIfEmpty(ctx, args.eventId, codeType);
    }
    return { removed: claimed.length };
  },
});

export const claim = mutation({
  args: {
    slug: v.string(),
    codeType: v.optional(v.string()),
    name: v.optional(v.string()),
    // The attendee opened the redemption instructions with this claim.
    instructionsRead: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    // Codes are only dispensed to the signed-in user's verified identity
    // (their email, or for X events the handle Clerk reports for them), so
    // knowing someone else's registered email or handle is not enough to take
    // their code.
    const event = await ctx.db
      .query("events")
      .withIndex("by_slug", (q) => q.eq("slug", args.slug))
      .unique();
    if (!event) {
      return { ok: false as const, error: "Event not found." };
    }
    if (event.unpublishedAt !== undefined) {
      return { ok: false as const, error: "This event is currently unpublished." };
    }

    const viewer = await resolveViewer(ctx, event);
    if (!viewer.ok) {
      return {
        ok: false as const,
        error:
          viewer.reason === "unauthenticated"
            ? "Sign in to claim your code."
            : viewer.reason === "no_x_account"
              ? "This event dispenses codes by X handle. Sign in with X to claim."
              : "Your account has no verified email address. Sign in with the email you registered with.",
      };
    }
    const key = viewer.key;
    const userId = viewer.userId;
    const domainRestricted = hasAllowedDomains(event);
    const notEligibleError =
      domainRestricted && !matchesAllowedDomain(key, event.allowedDomains)
        ? wrongDomainError(key, event.allowedDomains, { signIn: true })
        : event.dynamic || domainRestricted
          ? `${key} is not eligible to claim a code for this event.`
          : viewer.kind === "x"
            ? `${key} is not on the participant list for this event. Sign in with the X account you registered with.`
            : `${key} is not on the participant list for this event. Sign in with the email you registered with.`;

    if (domainRestricted && !matchesAllowedDomain(key, event.allowedDomains)) {
      return { ok: false as const, error: notEligibleError };
    }
    if (await isBlacklisted(ctx, key)) {
      return { ok: false as const, error: notEligibleError };
    }

    const all = dispensesAll(event);
    const claimedRows = await claimedHere(ctx, event, key);
    if (claimedRows.length === 0) {
      const duplicateKind = await otherIdentityClaimedHere(
        ctx,
        event,
        key,
        userId
      );
      if (duplicateKind === "account") {
        return {
          ok: false as const,
          error: "Your account has already claimed a code for this event.",
        };
      }
      if (duplicateKind === "alias") {
        return {
          ok: false as const,
          error:
            "A code for this event has already been claimed with this email address.",
        };
      }
    }

    const allowed = await findOrEnrollParticipant(ctx, event, key);
    if (!allowed) {
      return { ok: false as const, error: notEligibleError };
    }

    const entries = entryCount(event, allowed);
    if (claimedRows.length >= entries && !all) {
      const codes = await Promise.all(
        claimedRows.map((c) => describeCode(ctx, event, c))
      );
      return { ok: true as const, ...codes[0], alreadyClaimed: true, codes };
    }

    // Collecting the rest of an event's codes is part of the same claim, so
    // the cross-event limit only applies to a first claim here.
    const cooldown =
      cooldownWaived(allowed) || claimedRows.length > 0
        ? undefined
        : await claimHistory(ctx, key, userId);
    if (cooldown?.eligibleAt !== undefined) {
      return {
        ok: false as const,
        error: `You already claimed codes at ${cooldown.recent} events in the past ${CLAIM_WINDOW_DAYS} days, so those credits should already be in your account. Your limit lifts on ${formatClaimDate(cooldown.eligibleAt)}.`,
      };
    }

    const firstRead =
      claimedRows.length === 0 &&
      !!event.claimInstructions &&
      allowed.instructionsViewedAt === undefined;
    if (firstRead && !args.instructionsRead) {
      return {
        ok: false as const,
        error: "Read the redemption instructions before claiming your code.",
      };
    }

    // Only dynamic and domain-restricted events ask for a name; list events
    // never show the field, so a name sent there is ignored rather than
    // written onto the list. Collecting remaining blocks on an already-started
    // "all"-mode claim (e.g. after an unauthenticated domain-email claim) skips
    // the initial name prompt because the Receipt screen doesn't show one.
    const selfEnrolling = Boolean(event.dynamic || domainRestricted);
    const name = selfEnrolling ? cleanClaimantName(args.name) : undefined;
    if (selfEnrolling && claimedRows.length === 0 && !name && !allowed.name) {
      return {
        ok: false as const,
        error: "Enter your name to claim your code.",
      };
    }
    // Written only with a dispensed code: a claim refused for lack of stock
    // never opened the instructions, so they stay unread for the retry.
    const participantPatch = {
      ...(name && name !== allowed.name ? { name } : {}),
      ...(firstRead ? { instructionsViewedAt: Date.now() } : {}),
    };
    const result = await dispenseCodes(
      ctx,
      event,
      key,
      claimedRows,
      entries,
      args.codeType?.trim() || undefined,
      userId
    );
    if (!result.ok) return { ok: false as const, error: result.error };
    if (Object.keys(participantPatch).length > 0) {
      await ctx.db.patch(allowed._id, participantPatch);
    }
    const { codes, newCodes } = result;
    const emailedTo = await scheduleClaimEmail(
      ctx,
      event,
      viewer.kind === "email" ? viewer.key : await viewerEmail(ctx),
      newCodes
    );
    return {
      ok: true as const,
      ...codes[0],
      alreadyClaimed: newCodes.length === 0,
      codes,
      ...(emailedTo ? { emailedTo } : {}),
    };
  },
});

export const PICKUP_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

function generatePickupToken(): string {
  return crypto.randomUUID().replace(/-/g, "");
}

async function createPickupToken(
  ctx: MutationCtx,
  args: { eventId: Id<"events">; email: string; createdBy?: string }
): Promise<string> {
  const token = generatePickupToken();
  await ctx.db.insert("pickupTokens", {
    token,
    eventId: args.eventId,
    email: args.email,
    expiresAt: Date.now() + PICKUP_TOKEN_TTL_MS,
    createdBy: args.createdBy,
  });
  return token;
}

// Admin walk-up action: enrolls the attendee, immediately dispenses their
// code(s), emails them via Resend (for email-identified events), and issues a
// one-time pickup token so they can also scan a QR code on their phone without
// signing in.
export const walkUpDispense = mutation({
  args: {
    eventId: v.id("events"),
    email: v.string(),
    codeType: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const actorEmail = await requireEventAdmin(ctx, args.eventId);
    const event = await ctx.db.get(args.eventId);
    if (!event) throw new Error("Event not found");

    const identity = eventIdentity(event);
    const key = normalizeIdentityKey(identity, args.email);
    if (!key) {
      return {
        ok: false as const,
        reason: "invalid" as const,
        error:
          identity === "x"
            ? "Enter a valid X handle."
            : "Enter a valid email address.",
      };
    }

    if (
      hasAllowedDomains(event) &&
      !matchesAllowedDomain(key, event.allowedDomains)
    ) {
      return {
        ok: false as const,
        reason: "wrong_domain" as const,
        error: wrongDomainError(key, event.allowedDomains),
      };
    }

    if (await isBlacklisted(ctx, key)) {
      await recordBlacklistHit(ctx, args.eventId, key);
      const pendingFlag = await ctx.db
        .query("flaggedEmails")
        .withIndex("by_event_email", (q) =>
          q.eq("eventId", args.eventId).eq("email", key)
        )
        .unique();
      if (pendingFlag) {
        await ctx.db.delete(pendingFlag._id);
      }
      return {
        ok: false as const,
        reason: "blacklisted" as const,
        email: key,
      };
    }

    const existing = await findParticipantRow(ctx, event, key);
    if (existing && existing.blockedAt !== undefined) {
      return {
        ok: false as const,
        reason: "blocked" as const,
        email: key,
      };
    }

    const all = dispensesAll(event);
    const claimedRows = await claimedHere(ctx, event, key);
    if (
      claimedRows.length === 0 &&
      (await otherIdentityClaimedHere(ctx, event, key))
    ) {
      return {
        ok: false as const,
        reason: "duplicate_alias" as const,
        error:
          "A code for this event has already been claimed with this email address.",
      };
    }

    let participant = existing;
    const added = !existing;
    if (!participant) {
      const canonical = canonicalIdentityKey(key);
      const staleFlag = await ctx.db
        .query("flaggedEmails")
        .withIndex("by_event_email", (q) =>
          q.eq("eventId", args.eventId).eq("email", key)
        )
        .unique();
      const id = await ctx.db.insert("emails", {
        eventId: args.eventId,
        email: key,
        entryCount: staleFlag?.entryCount,
        canonicalEmail: canonical,
      });
      if (staleFlag) {
        await ctx.db.delete(staleFlag._id);
      }
      participant = await ctx.db.get(id);
    }

    if (claimedRows.length === 0 && !cooldownWaived(participant)) {
      const cooldown = await claimHistory(ctx, key);
      if (cooldown.eligibleAt !== undefined) {
        return {
          ok: false as const,
          reason: "cooldown" as const,
          email: key,
          added,
          cooldownEligibleAt: cooldown.eligibleAt,
        };
      }
    }

    const entries = entryCount(event, participant);
    if (claimedRows.length >= entries && !all) {
      const codes = await Promise.all(
        claimedRows.map((c) => describeCode(ctx, event, c))
      );
      const pickupToken = await createPickupToken(ctx, {
        eventId: event._id,
        email: key,
        createdBy: actorEmail ?? undefined,
      });
      return {
        ok: true as const,
        email: key,
        alreadyClaimed: true,
        codes,
        pickupToken,
      };
    }

    const result = await dispenseCodes(
      ctx,
      event,
      key,
      claimedRows,
      entries,
      args.codeType?.trim() || undefined
    );
    if (!result.ok) return result;
    const { codes, newCodes } = result;
    const recipientEmail = identity === "email" ? key : null;
    const emailedTo = await scheduleClaimEmail(
      ctx,
      event,
      recipientEmail,
      newCodes
    );
    const pickupToken = await createPickupToken(ctx, {
      eventId: event._id,
      email: key,
      createdBy: actorEmail ?? undefined,
    });
    if (newCodes.length > 0) {
      await logAudit(ctx, {
        eventId: event._id,
        action: "walkup_dispense",
        actorEmail: actorEmail ?? undefined,
        subjectEmail: key,
        details: `Dispensed ${newCodes.length} walk-up ${newCodes.length === 1 ? "code" : "codes"}${emailedTo ? " and emailed attendee" : ""}`,
      });
    }
    return {
      ok: true as const,
      email: key,
      alreadyClaimed: newCodes.length === 0,
      codes,
      pickupToken,
      ...(emailedTo ? { emailedTo } : {}),
    };
  },
});

// Redeems a one-time walk-up pickup token without requiring sign-in. Marks the
// token as consumed on first successful redemption so the link only opens once.
export const redeemPickup = mutation({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    const token = args.token.trim();
    if (!token) {
      return { ok: false as const, reason: "invalid" as const };
    }
    const row = await ctx.db
      .query("pickupTokens")
      .withIndex("by_token", (q) => q.eq("token", token))
      .unique();
    if (!row) {
      return { ok: false as const, reason: "invalid" as const };
    }
    const event = await ctx.db.get(row.eventId);
    if (!event) {
      return { ok: false as const, reason: "invalid" as const };
    }
    const identity = eventIdentity(event);
    if (row.consumedAt !== undefined) {
      return {
        ok: false as const,
        reason: "used" as const,
        eventName: event.name,
        eventSlug: event.slug,
        identity,
      };
    }
    if (row.expiresAt <= Date.now()) {
      return {
        ok: false as const,
        reason: "expired" as const,
        eventName: event.name,
        eventSlug: event.slug,
        identity,
      };
    }
    const claimedRows = await claimedHere(ctx, event, row.email);
    if (claimedRows.length === 0) {
      return { ok: false as const, reason: "invalid" as const };
    }
    await ctx.db.patch(row._id, { consumedAt: Date.now() });
    const codes = await Promise.all(
      claimedRows.map((c) => describeCode(ctx, event, c))
    );
    return {
      ok: true as const,
      eventName: event.name,
      eventSlug: event.slug,
      instructions: event.claimInstructions,
      contactEmail: event.contactEmail,
      email: row.email,
      identity,
      codes,
    };
  },
});

export const WALKUP_TOKEN_TTL_MS = 10 * 60 * 1000;

async function hasOpenStock(
  ctx: QueryCtx | MutationCtx,
  event: Doc<"events">,
  codeType: string | undefined
): Promise<boolean> {
  if (codeType === undefined && dispensesAll(event)) {
    for (const block of openBlocks(event)) {
      if (await probeAvailable(ctx, event, block)) return true;
    }
    return false;
  }
  return (await probeAvailable(ctx, event, codeType)) !== null;
}

async function canonicalClaimedHere(
  ctx: QueryCtx | MutationCtx,
  event: Doc<"events">,
  key: string
): Promise<boolean> {
  const canonical = canonicalIdentityKey(key);
  const byCanonical = await ctx.db
    .query("codes")
    .withIndex("by_event_claimedByCanonical", (q) =>
      q.eq("eventId", event._id).eq("claimedByCanonical", canonical)
    )
    .collect();
  if (byCanonical.some((c) => c.claimedBy !== key)) {
    return true;
  }
  if (canonical !== key) {
    const legacyBase = await ctx.db
      .query("codes")
      .withIndex("by_event_claimedBy", (q) =>
        q.eq("eventId", event._id).eq("claimedBy", canonical)
      )
      .first();
    if (legacyBase) {
      return true;
    }
  }
  return false;
}

// Event-admin action: generates a unique one-time self-claim QR token valid
// for 10 minutes. Scanning it lets a single walk-up attendee enter their email
// (or X handle) and receive a code without the admin typing it.
export const createWalkUpToken = mutation({
  args: {
    eventId: v.id("events"),
    codeType: v.optional(v.string()),
    replaceToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const actorEmail = await requireEventAdmin(ctx, args.eventId);
    const event = await ctx.db.get(args.eventId);
    if (!event) throw new Error("Event not found");
    if (event.unpublishedAt !== undefined) {
      return {
        ok: false as const,
        reason: "unpublished" as const,
        error:
          "This event is currently unpublished. Publish it to issue walk-up QR codes.",
      };
    }

    const requestedType = dispensesAll(event)
      ? undefined
      : args.codeType?.trim() || undefined;

    if (!(await hasOpenStock(ctx, event, requestedType))) {
      return {
        ok: false as const,
        reason: "out_of_stock" as const,
        error:
          requestedType !== undefined
            ? `All "${requestedType}" codes for this event have been claimed.`
            : "All codes for this event have been claimed.",
      };
    }

    const now = Date.now();
    const prevToken = args.replaceToken?.trim();
    if (prevToken) {
      const prevRow = await ctx.db
        .query("walkUpTokens")
        .withIndex("by_token", (q) => q.eq("token", prevToken))
        .unique();
      if (
        prevRow &&
        prevRow.eventId === event._id &&
        prevRow.consumedAt === undefined &&
        prevRow.revokedAt === undefined
      ) {
        await ctx.db.patch(prevRow._id, { revokedAt: now });
      }
    }

    const token = generatePickupToken();
    const expiresAt = now + WALKUP_TOKEN_TTL_MS;
    await ctx.db.insert("walkUpTokens", {
      token,
      eventId: event._id,
      codeType: requestedType,
      expiresAt,
      createdBy: actorEmail ?? undefined,
    });
    return {
      ok: true as const,
      token,
      expiresAt,
      codeType: requestedType,
    };
  },
});

// Event-admin action: cancels an unused walk-up self-claim QR token early.
export const revokeWalkUpToken = mutation({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Not authenticated");
    const token = args.token.trim();
    if (!token) {
      return { ok: false as const, reason: "not_found" as const };
    }
    const row = await ctx.db
      .query("walkUpTokens")
      .withIndex("by_token", (q) => q.eq("token", token))
      .unique();
    if (!row) {
      return { ok: false as const, reason: "not_found" as const };
    }
    await requireEventAdmin(ctx, row.eventId);
    if (row.consumedAt !== undefined) {
      return { ok: false as const, reason: "already_used" as const };
    }
    if (row.revokedAt === undefined) {
      await ctx.db.patch(row._id, { revokedAt: Date.now() });
    }
    return { ok: true as const };
  },
});

// Event-admin live status query for a displayed walk-up self-claim QR so the
// walk-up screen updates the moment an attendee claims it.
export const getWalkUpTokenStatus = query({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Not authenticated");
    const token = args.token.trim();
    if (!token) return null;
    const row = await ctx.db
      .query("walkUpTokens")
      .withIndex("by_token", (q) => q.eq("token", token))
      .unique();
    if (!row) return null;
    await requireEventAdmin(ctx, row.eventId);
    const event = await ctx.db.get(row.eventId);
    const status =
      row.revokedAt !== undefined || event?.unpublishedAt !== undefined
        ? ("revoked" as const)
        : row.consumedAt !== undefined
          ? ("used" as const)
          : row.expiresAt <= Date.now()
            ? ("expired" as const)
            : ("active" as const);
    return {
      status,
      expiresAt: row.expiresAt,
      consumedAt: row.consumedAt,
      claimedBy: row.claimedBy,
      codeType: row.codeType,
    };
  },
});

// Public read-only query for /claim/[token]. Does not consume the token so
// link previews, refreshes, and StrictMode mounts never burn a one-time QR.
export const getWalkUpToken = query({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    const token = args.token.trim();
    if (!token) {
      return { status: "invalid" as const };
    }
    const row = await ctx.db
      .query("walkUpTokens")
      .withIndex("by_token", (q) => q.eq("token", token))
      .unique();
    if (!row) {
      return { status: "invalid" as const };
    }
    const event = await ctx.db.get(row.eventId);
    if (!event) {
      return { status: "invalid" as const };
    }
    const identity = eventIdentity(event);
    if (row.revokedAt !== undefined || event.unpublishedAt !== undefined) {
      return {
        status: "revoked" as const,
        eventName: event.name,
        eventSlug: event.slug,
        identity,
      };
    }
    if (row.consumedAt !== undefined) {
      return {
        status: "used" as const,
        eventName: event.name,
        eventSlug: event.slug,
        identity,
      };
    }
    if (row.expiresAt <= Date.now()) {
      return {
        status: "expired" as const,
        eventName: event.name,
        eventSlug: event.slug,
        identity,
      };
    }
    if (!(await hasOpenStock(ctx, event, row.codeType))) {
      return {
        status: "out_of_stock" as const,
        eventName: event.name,
        eventSlug: event.slug,
        identity,
      };
    }
    return {
      status: "ready" as const,
      eventName: event.name,
      eventSlug: event.slug,
      identity,
      codeType: row.codeType,
      codeTypeValue:
        row.codeType !== undefined
          ? blockValue(event, row.codeType)
          : undefined,
      domainRestricted: hasAllowedDomains(event),
      allowedDomains: publicAllowedDomains(event.allowedDomains),
      contactEmail: event.contactEmail,
      expiresAt: row.expiresAt,
    };
  },
});

// Public one-time claim mutation for /claim/[token]. Validates the attendee's
// email (or X handle), dispenses their code(s), emails a copy via Resend, and
// atomically marks the token consumed so the QR can never be reused.
export const redeemWalkUpToken = mutation({
  args: {
    token: v.string(),
    email: v.string(),
  },
  handler: async (ctx, args) => {
    const token = args.token.trim();
    if (!token) {
      return { ok: false as const, reason: "invalid" as const };
    }
    const row = await ctx.db
      .query("walkUpTokens")
      .withIndex("by_token", (q) => q.eq("token", token))
      .unique();
    if (!row) {
      return { ok: false as const, reason: "invalid" as const };
    }
    const event = await ctx.db.get(row.eventId);
    if (!event) {
      return { ok: false as const, reason: "invalid" as const };
    }
    const identity = eventIdentity(event);
    if (row.revokedAt !== undefined || event.unpublishedAt !== undefined) {
      return {
        ok: false as const,
        reason: "revoked" as const,
        eventName: event.name,
        eventSlug: event.slug,
        identity,
      };
    }
    if (row.consumedAt !== undefined) {
      return {
        ok: false as const,
        reason: "used" as const,
        eventName: event.name,
        eventSlug: event.slug,
        identity,
      };
    }
    if (row.expiresAt <= Date.now()) {
      return {
        ok: false as const,
        reason: "expired" as const,
        eventName: event.name,
        eventSlug: event.slug,
        identity,
      };
    }

    const key = normalizeIdentityKey(identity, args.email);
    if (!key) {
      return {
        ok: false as const,
        reason: "invalid_email" as const,
        error:
          identity === "x"
            ? "Enter a valid X handle."
            : "Enter a valid email address.",
      };
    }

    if (
      hasAllowedDomains(event) &&
      !matchesAllowedDomain(key, event.allowedDomains)
    ) {
      return {
        ok: false as const,
        reason: "wrong_domain" as const,
        error: wrongDomainError(key, event.allowedDomains),
      };
    }

    if (await isBlacklisted(ctx, key)) {
      await recordBlacklistHit(ctx, event._id, key);
      const pendingFlag = await ctx.db
        .query("flaggedEmails")
        .withIndex("by_event_email", (q) =>
          q.eq("eventId", event._id).eq("email", key)
        )
        .unique();
      if (pendingFlag) {
        await ctx.db.delete(pendingFlag._id);
      }
      return {
        ok: false as const,
        reason: "blacklisted" as const,
        error:
          identity === "x"
            ? "This X handle isn't eligible to claim a code."
            : "This email address isn't eligible to claim a code.",
      };
    }

    const existing = await findParticipantRow(ctx, event, key);
    if (existing && existing.blockedAt !== undefined) {
      return {
        ok: false as const,
        reason: "blocked" as const,
        error:
          identity === "x"
            ? "This X handle isn't eligible to claim a code for this event."
            : "This email address isn't eligible to claim a code for this event.",
      };
    }

    // A self-service booth QR verifies possession of the token, not ownership
    // of the typed email or handle. Never pay out a list prize this way.
    const pendingFlag = existing
      ? null
      : await ctx.db
          .query("flaggedEmails")
          .withIndex("by_event_email", (q) =>
            q.eq("eventId", event._id).eq("email", key)
          )
          .unique();
    if (
      event.countDuplicateEntries &&
      (existing?.entryCount ?? pendingFlag?.entryCount ?? 1) > 1
    ) {
      return {
        ok: false as const,
        reason: "sign_in_required" as const,
        error: "Sign in on the event page or ask the organizer to claim your codes.",
      };
    }

    const eventDispensesAll = dispensesAll(event);
    const dispenseAllSets = row.codeType === undefined && eventDispensesAll;
    const claimedRows = await claimedHere(ctx, event, key);
    const alreadyHasLockedType =
      row.codeType !== undefined &&
      claimedRows.some((c) => (c.codeType ?? "") === row.codeType);
    // Never reveal already-claimed codes on an unauthenticated self-claim page.
    if (
      (claimedRows.length > 0 && (!eventDispensesAll || alreadyHasLockedType)) ||
      (claimedRows.length === 0 && (await canonicalClaimedHere(ctx, event, key)))
    ) {
      return {
        ok: false as const,
        reason: "already_claimed" as const,
        eventName: event.name,
        eventSlug: event.slug,
        identity,
        error:
          identity === "x"
            ? "A code for this event has already been claimed with this X handle. Sign in to view your codes."
            : "A code for this event has already been claimed with this email address. Check your email or sign in to view your codes.",
      };
    }

    if (claimedRows.length === 0 && !cooldownWaived(existing)) {
      const cooldown = await claimHistory(ctx, key);
      if (cooldown.eligibleAt !== undefined) {
        return {
          ok: false as const,
          reason: "cooldown" as const,
          cooldownEligibleAt: cooldown.eligibleAt,
          error: `You've already claimed codes at ${CLAIM_LIMIT} events in the past ${CLAIM_WINDOW_DAYS} days. You can claim again on ${formatClaimDate(cooldown.eligibleAt)}.`,
        };
      }
    }

    const reserved = await reservedFor(ctx, event, key);
    const toDispense: Doc<"codes">[] = [];
    if (dispenseAllSets) {
      const have = new Set(claimedRows.map((c) => c.codeType ?? ""));
      for (const block of openBlocks(event)) {
        if (have.has(block ?? "")) continue;
        const next = await nextForBlock(ctx, event, block, reserved);
        if (!next) continue;
        have.add(next.codeType ?? "");
        toDispense.push(next);
      }
      if (toDispense.length === 0) {
        if (claimedRows.length > 0) {
          return {
            ok: false as const,
            reason: "already_claimed" as const,
            eventName: event.name,
            eventSlug: event.slug,
            identity,
            error:
              identity === "x"
                ? "All codes for this event have already been claimed with this X handle. Sign in to view your codes."
                : "All codes for this event have already been claimed with this email address. Check your email or sign in to view your codes.",
          };
        }
        return {
          ok: false as const,
          reason: "out_of_stock" as const,
          error: "All codes for this event have been claimed.",
        };
      }
    } else {
      const requestedType = row.codeType;
      const reservedMatch =
        requestedType !== undefined
          ? reserved.find((c) => (c.codeType ?? "") === requestedType)
          : reserved[0];
      const available =
        reservedMatch ?? (await nextAvailable(ctx, event, requestedType));
      if (!available) {
        return {
          ok: false as const,
          reason: "out_of_stock" as const,
          error:
            requestedType !== undefined
              ? `All "${requestedType}" codes for this event have been claimed.`
              : "All codes for this event have been claimed.",
        };
      }
      toDispense.push(available);
    }

    const now = Date.now();
    const canonical = canonicalIdentityKey(key);
    if (!existing) {
      await ctx.db.insert("emails", {
        eventId: event._id,
        email: key,
        canonicalEmail: canonical,
      });
      if (pendingFlag) await ctx.db.delete(pendingFlag._id);
    }

    for (const code of toDispense) {
      await ctx.db.patch(code._id, {
        claimedBy: key,
        claimedByCanonical: canonical,
        claimedAt: now,
        reservedFor: undefined,
      });
    }

    await ctx.db.patch(row._id, {
      consumedAt: now,
      claimedBy: key,
    });

    const dispensedCodes = await Promise.all(
      toDispense.map((c) => describeCode(ctx, event, c))
    );
    const recipientEmail = identity === "email" ? key : null;
    const emailedTo = await scheduleClaimEmail(
      ctx,
      event,
      recipientEmail,
      dispensedCodes
    );
    await logAudit(ctx, {
      eventId: event._id,
      action: "walkup_qr_claim",
      actorEmail: row.createdBy,
      subjectEmail: key,
      details: `Self-claimed ${toDispense.length} walk-up ${toDispense.length === 1 ? "code" : "codes"} via one-time QR${emailedTo ? " and emailed attendee" : ""}`,
    });
    return {
      ok: true as const,
      eventName: event.name,
      eventSlug: event.slug,
      instructions: event.claimInstructions,
      contactEmail: event.contactEmail,
      email: key,
      identity,
      codes: dispensedCodes,
      ...(emailedTo ? { emailedTo } : {}),
    };
  },
});

const DOMAIN_EMAIL_RESEND_COOLDOWN_MS = 2 * 60 * 1000;

// Public unauthenticated claim mutation for company-domain events. Validates
// that the email matches an allowed domain, dispenses (or reuses) the
// attendee's code(s), records the claim on the backend, and emails the code(s)
// via Resend. Never returns the code value(s) to the browser so knowing
// someone else's work email cannot reveal their code; signing in with that
// verified email later shows the claimed code(s) on the event page and /my-codes.
export const claimByDomainEmail = mutation({
  args: {
    slug: v.string(),
    email: v.string(),
    codeType: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const event = await ctx.db
      .query("events")
      .withIndex("by_slug", (q) => q.eq("slug", args.slug))
      .unique();
    if (!event) {
      return { ok: false as const, error: "Event not found." };
    }
    if (event.unpublishedAt !== undefined) {
      return { ok: false as const, error: "This event is currently unpublished." };
    }
    if (!hasAllowedDomains(event) || eventIdentity(event) !== "email") {
      return { ok: false as const, error: "Sign in to claim your code." };
    }

    const key = normalizeIdentityKey("email", args.email);
    if (!key || !isValidEmailAddress(key)) {
      return { ok: false as const, error: "Enter a valid email address." };
    }

    if (!matchesAllowedDomain(key, event.allowedDomains)) {
      return {
        ok: false as const,
        error: wrongDomainError(key, event.allowedDomains),
      };
    }

    if (!process.env.RESEND_API_KEY) {
      return {
        ok: false as const,
        error:
          "Email delivery isn't configured right now. Sign in with your work email to claim your code directly.",
      };
    }

    if (await isBlacklisted(ctx, key)) {
      await recordBlacklistHit(ctx, event._id, key);
      const pendingFlag = await ctx.db
        .query("flaggedEmails")
        .withIndex("by_event_email", (q) =>
          q.eq("eventId", event._id).eq("email", key)
        )
        .unique();
      if (pendingFlag) {
        await ctx.db.delete(pendingFlag._id);
      }
      return {
        ok: false as const,
        error: `${key} is not eligible to claim a code for this event.`,
      };
    }

    const existing = await findParticipantRow(ctx, event, key);
    if (existing && existing.blockedAt !== undefined) {
      return {
        ok: false as const,
        error: `${key} is not eligible to claim a code for this event.`,
      };
    }

    const claimedRows = await claimedHere(ctx, event, key);
    if (claimedRows.length === 0 && (await canonicalClaimedHere(ctx, event, key))) {
      return {
        ok: false as const,
        error:
          "This email address isn't eligible to claim a code for this event right now. Sign in with this email for details.",
      };
    }

    const now = Date.now();
    const resendExistingCodes = async () => {
      const existingCodes = await Promise.all(
        claimedRows.map((c) => describeCode(ctx, event, c))
      );
      const lastSent =
        existing?.lastClaimEmailSentAt ??
        claimedRows.reduce((max, c) => Math.max(max, c.claimedAt ?? 0), 0);
      if (now - lastSent >= DOMAIN_EMAIL_RESEND_COOLDOWN_MS) {
        if (existing) {
          await ctx.db.patch(existing._id, { lastClaimEmailSentAt: now });
        }
        await scheduleClaimEmail(ctx, event, key, existingCodes);
        await logAudit(ctx, {
          eventId: event._id,
          action: "domain_email_resend",
          subjectEmail: key,
          details: `Resent ${existingCodes.length} claimed ${existingCodes.length === 1 ? "code" : "codes"} via domain email`,
        });
      }
      return {
        ok: true as const,
        email: key,
        codeCount: existingCodes.length,
      };
    };

    const all = dispensesAll(event);
    if (claimedRows.length > 0 && !all) {
      return await resendExistingCodes();
    }

    if (claimedRows.length === 0 && !cooldownWaived(existing)) {
      const cooldown = await claimHistory(ctx, key);
      if (cooldown.eligibleAt !== undefined) {
        return {
          ok: false as const,
          error:
            "This email address isn't eligible to claim a code for this event right now. Sign in with this email for details.",
        };
      }
    }

    const reserved = await reservedFor(ctx, event, key);
    const toDispense: Doc<"codes">[] = [];
    if (all) {
      const have = new Set(claimedRows.map((c) => c.codeType ?? ""));
      for (const block of openBlocks(event)) {
        if (have.has(block ?? "")) continue;
        const next = await nextForBlock(ctx, event, block, reserved);
        if (!next) continue;
        have.add(next.codeType ?? "");
        toDispense.push(next);
      }
      if (toDispense.length === 0) {
        if (claimedRows.length > 0) {
          return await resendExistingCodes();
        }
        return {
          ok: false as const,
          error: "All codes for this event have been claimed.",
        };
      }
    } else {
      const requestedType = args.codeType?.trim() || undefined;
      const reservedMatch =
        requestedType !== undefined
          ? reserved.find((c) => (c.codeType ?? "") === requestedType)
          : reserved[0];
      const available =
        reservedMatch ?? (await nextAvailable(ctx, event, requestedType));
      if (!available) {
        return {
          ok: false as const,
          error:
            requestedType !== undefined
              ? `All "${requestedType}" codes for this event have been claimed.`
              : "All codes for this event have been claimed.",
        };
      }
      toDispense.push(available);
    }

    const canonical = canonicalIdentityKey(key);
    if (!existing) {
      await ctx.db.insert("emails", {
        eventId: event._id,
        email: key,
        canonicalEmail: canonical,
        lastClaimEmailSentAt: now,
      });
      const staleFlag = await ctx.db
        .query("flaggedEmails")
        .withIndex("by_event_email", (q) =>
          q.eq("eventId", event._id).eq("email", key)
        )
        .unique();
      if (staleFlag) {
        await ctx.db.delete(staleFlag._id);
      }
    } else {
      await ctx.db.patch(existing._id, { lastClaimEmailSentAt: now });
    }

    for (const code of toDispense) {
      await ctx.db.patch(code._id, {
        claimedBy: key,
        claimedByCanonical: canonical,
        claimedAt: now,
        reservedFor: undefined,
      });
    }

    const allCodes = await Promise.all(
      (await claimedHere(ctx, event, key)).map((c) =>
        describeCode(ctx, event, c)
      )
    );
    await scheduleClaimEmail(ctx, event, key, allCodes);
    await logAudit(ctx, {
      eventId: event._id,
      action: "domain_email_claim",
      subjectEmail: key,
      details: `Dispensed ${toDispense.length} ${toDispense.length === 1 ? "code" : "codes"} via domain email without sign-in`,
    });
    return {
      ok: true as const,
      email: key,
      codeCount: allCodes.length,
    };
  },
});
