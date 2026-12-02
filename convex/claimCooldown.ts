import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { canonicalIdentityKey, isXHandleKey } from "../lib/attendee-identity";
import {
  claimCooldown,
  claimsByEvent,
  type ClaimCooldown,
} from "../lib/claim-cooldown";

// An identity's claim history across all events, matching exact keys,
// canonical email aliases (+tag / Gmail dots), and the Clerk user ID (both
// passed directly and discovered from prior claims or linked X accounts) so
// switching emails or mixing email + X events cannot reset the 60-day limit
// and organizers can see and waive account-linked cooldowns in listCooldowns.
// The cooldown counts events, not codes; `total` stays the number of codes.
export async function claimHistory(
  ctx: QueryCtx | MutationCtx,
  key: string,
  userId?: string
): Promise<ClaimCooldown> {
  const result = await loadClaimHistory(ctx, key, userId);
  return result!;
}

// Variant for emails:listCooldowns that detects whether the attendee already
// claimed in `eventId` from the same `by_claimedBy` read, avoiding a separate
// `by_event_claimedBy` query per participant and skipping `by_claimedByUserId`
// lookups for already-claimed rows.
export async function claimHistoryUnlessClaimedInEvent(
  ctx: QueryCtx,
  eventId: Id<"events">,
  key: string
): Promise<ClaimCooldown | null> {
  return loadClaimHistory(ctx, key, undefined, eventId);
}

async function loadClaimHistory(
  ctx: QueryCtx | MutationCtx,
  key: string,
  userId?: string,
  skipIfClaimedInEvent?: Id<"events">
): Promise<ClaimCooldown | null> {
  const byId = new Map<Id<"codes">, Doc<"codes">>();
  const add = (rows: Doc<"codes">[]) => {
    for (const row of rows) byId.set(row._id, row);
  };

  const canonical = canonicalIdentityKey(key);
  const initialLookups: Promise<Doc<"codes">[]>[] = [
    ctx.db
      .query("codes")
      .withIndex("by_claimedBy", (q) => q.eq("claimedBy", key))
      .collect(),
    ctx.db
      .query("codes")
      .withIndex("by_claimedByCanonical", (q) =>
        q.eq("claimedByCanonical", canonical)
      )
      .collect(),
  ];
  if (canonical !== key) {
    initialLookups.push(
      ctx.db
        .query("codes")
        .withIndex("by_claimedBy", (q) => q.eq("claimedBy", canonical))
        .collect()
    );
  }
  const xAccountLookup =
    isXHandleKey(key) && !userId
      ? ctx.db
          .query("xAccounts")
          .withIndex("by_handle", (q) => q.eq("handle", key))
          .first()
      : Promise.resolve(null);

  const [initialResults, xAccount] = await Promise.all([
    Promise.all(initialLookups),
    xAccountLookup,
  ]);
  if (
    skipIfClaimedInEvent &&
    initialResults[0].some((row) => row.eventId === skipIfClaimedInEvent)
  ) {
    return null;
  }
  for (const rows of initialResults) add(rows);

  const userIds = new Set<string>();
  if (userId) userIds.add(userId);
  if (isXHandleKey(key)) {
    // Only resolve the handle's current owner when no signed-in userId was
    // passed; a reassigned X handle must not inherit a former owner's claims.
    if (xAccount) userIds.add(xAccount.clerkUserId);
  } else {
    // Verified email aliases belong to the same mailbox, so also include any
    // Clerk account that previously claimed under this canonical email.
    for (const row of byId.values()) {
      if (row.claimedByUserId) userIds.add(row.claimedByUserId);
    }
  }

  if (userIds.size > 0) {
    const byUserResults = await Promise.all(
      [...userIds].map((uid) =>
        ctx.db
          .query("codes")
          .withIndex("by_claimedByUserId", (q) => q.eq("claimedByUserId", uid))
          .collect()
      )
    );
    for (const rows of byUserResults) add(rows);
  }

  const claims = [...byId.values()];
  return { ...claimCooldown(claimsByEvent(claims)), total: claims.length };
}
