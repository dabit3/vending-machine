import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({
  admins: defineTable({
    email: v.string(),
  }).index("by_email", ["email"]),

  stripeBatches: defineTable({
    name: v.string(),
    prefix: v.string(),
    amountCents: v.number(),
    quantity: v.number(),
    redemptionsPerCode: v.optional(v.union(v.literal(1), v.literal(2))),
    // Months the discount repeats on a subscription; missing means once.
    durationMonths: v.optional(v.number()),
    expiresAt: v.optional(v.number()),
    live: v.boolean(),
    createdBy: v.string(),
    requestId: v.string(),
    requestFingerprint: v.string(),
    status: v.union(v.literal("queued"), v.literal("running"), v.literal("failed"), v.literal("complete")),
    version: v.number(),
    seed: v.optional(v.string()),
    keyFingerprint: v.optional(v.string()),
    startedAt: v.optional(v.number()),
    couponId: v.optional(v.string()),
    codes: v.array(v.object({ id: v.string(), code: v.string() })),
    error: v.optional(v.string()),
    targetEventId: v.optional(v.id("events")),
    eventId: v.optional(v.id("events")),
    codeType: v.optional(v.string()),
    attachedBy: v.optional(v.string()),
    attachedAt: v.optional(v.number()),
  })
    .index("by_creator_request", ["createdBy", "requestId"])
    .index("by_creator", ["createdBy"])
    .index("by_status", ["status"])
    .index("by_target_event", ["targetEventId"]),

  // Events a signed-in account has starred, keyed by the Clerk user id.
  eventFavorites: defineTable({
    user: v.string(),
    eventId: v.id("events"),
  })
    .index("by_user_event", ["user", "eventId"])
    .index("by_event", ["eventId"]),

  eventAdmins: defineTable({
    eventId: v.id("events"),
    email: v.string(),
  })
    .index("by_event", ["eventId"])
    .index("by_email", ["email"])
    .index("by_event_email", ["eventId", "email"]),

  events: defineTable({
    name: v.string(),
    slug: v.string(),
    description: v.optional(v.string()),
    // Internal note visible only to admins in the admin panel (e.g. why and
    // how the event was created). Never returned by public queries.
    adminNote: v.optional(v.string()),
    // Legacy event-wide value; superseded by per-block codeTypeValues.
    creditAmount: v.optional(v.string()),
    eventDate: v.optional(v.string()),
    // Last day of a multi-day event (YYYY-MM-DD, after eventDate). Absent
    // for single-day and undated events.
    eventEndDate: v.optional(v.string()),
    // Optional post-claim redemption instructions shown to attendees.
    claimInstructions: v.optional(v.string()),
    // Legacy: events used to be listed on the home page unless hidden. No
    // event is listed publicly anymore, so this flag is no longer read.
    hidden: v.optional(v.boolean()),
    // Dynamic events skip the participant list: any signed-in verified email
    // can claim, and is recorded in `emails` on first contact so it can only
    // claim once.
    dynamic: v.optional(v.boolean()),
    // Optional company email domains (lowercased, e.g. ["acme.com"]) that can
    // claim without a participant list. Only applies to email-identified
    // events: any verified email on one of these domains is enrolled on first
    // contact, while emails from other domains are rejected.
    allowedDomains: v.optional(v.array(v.string())),
    // Legacy: walk-up additions used to require opting in per event to skip
    // duplicate review. Walk-up additions now always skip review, so this
    // flag is no longer read.
    walkUpSkipsReview: v.optional(v.boolean()),
    // How attendees are identified: verified email (default when absent) or
    // the X handle linked to their account. Participant and claim rows for
    // "x" events store "@handle" keys in the same fields emails use.
    identity: v.optional(v.union(v.literal("email"), v.literal("x"))),
    // Organizer-written Markdown shown to signed-out visitors on the claim
    // page in place of the default sign-in hint.
    signInMessage: v.optional(v.string()),
    // Organizer-written Markdown shown to eligible attendees before claiming
    // their code, in place of the default "You're in..." message.
    claimMessage: v.optional(v.string()),
    // Organizer address behind the optional "Get in touch" button on the
    // claim page; lowercased.
    contactEmail: v.optional(v.string()),
    // Normalized email of the admin who created the event; absent on events
    // created before it was recorded.
    createdBy: v.optional(v.string()),
    // How many codes an attendee receives when the event has more than one
    // code block: "all" dispenses one code from every open block in a single
    // claim; absent means the attendee picks one block and gets one code.
    claimMode: v.optional(v.literal("all")),
    // List giveaways: one code per uploaded entry, not per unique attendee.
    countDuplicateEntries: v.optional(v.boolean()),
    // Distinct code types in this event's pool ("" = unnamed), maintained by
    // codes.add/remove so availability checks don't scan the pool.
    codeTypes: v.optional(v.array(v.string())),
    // Optional free-text value per code block, keyed by type ("" = unnamed),
    // e.g. "100" or "Team plan". Rendered with a "$" prefix only when numeric.
    codeTypeValues: v.optional(v.record(v.string(), v.string())),
    // Code blocks (by type key, "" = unnamed) that no longer dispense codes,
    // e.g. after the event ended. Their codes stay for records and receipts.
    archivedCodeTypes: v.optional(v.array(v.string())),
    // When set, the event is unpublished: its public claim page is hidden from
    // non-admins and new claims/waitlist requests are blocked, without deleting
    // the event, attendees, codes, or Stripe promotions.
    unpublishedAt: v.optional(v.number()),
    // When set, the event itself is archived: it leaves the admin dashboard's
    // active/past groups for the Archived section. Archiving an event
    // archives every code block on it.
    archivedAt: v.optional(v.number()),
    // The block keys the event-level archive added to archivedCodeTypes, so
    // unarchiving the event restores exactly those and leaves blocks an
    // admin archived individually alone.
    eventArchivedCodeTypes: v.optional(v.array(v.string())),
    // Progress of mirroring a block's archive state onto its Stripe
    // promotion codes, keyed by blockKey.
    stripeArchiveSync: v.optional(
      v.record(
        v.string(),
        v.object({
          version: v.number(),
          active: v.boolean(),
          status: v.union(
            v.literal("pending"),
            v.literal("done"),
            v.literal("failed")
          ),
          total: v.number(),
          updated: v.number(),
          failed: v.number(),
          error: v.optional(v.string()),
          at: v.number(),
        })
      )
    ),
    // Progress and summary of the latest Stripe promotion-code redemption
    // sync for this event's claimed Stripe codes.
    stripeRedemptionSync: v.optional(
      v.object({
        version: v.number(),
        status: v.union(
          v.literal("pending"),
          v.literal("done"),
          v.literal("failed")
        ),
        total: v.number(),
        checked: v.number(),
        redeemed: v.number(),
        failed: v.number(),
        error: v.optional(v.string()),
        at: v.number(),
      })
    ),
  }).index("by_slug", ["slug"]),

  // The X handle Clerk reports for a user, copied server-side from Clerk's
  // Backend API so a claim can never rely on a handle typed in the browser.
  xAccounts: defineTable({
    clerkUserId: v.string(),
    handle: v.string(),
    syncedAt: v.number(),
  })
    .index("by_clerkUserId", ["clerkUserId"])
    .index("by_handle", ["handle"]),

  emails: defineTable({
    eventId: v.id("events"),
    email: v.string(),
    // Number of list entries for this identity. Non-list approvals get one.
    entryCount: v.optional(v.number()),
    // Canonical identity key (strips +tag / Gmail dots) for alias-aware
    // blacklist, duplicate-review, and reservation cleanup lookups.
    canonicalEmail: v.optional(v.string()),
    // When the attendee confirmed reading the redemption instructions,
    // required once (per event) before claiming when instructions exist.
    instructionsViewedAt: v.optional(v.number()),
    // Name the attendee typed when claiming; required on dynamic events,
    // where organizers have no list to recognize people by.
    name: v.optional(v.string()),
    // Set by an organizer to stop this attendee from claiming while keeping
    // them on the list; only system admins can delete participant rows.
    blockedAt: v.optional(v.number()),
    blockedBy: v.optional(v.string()),
    // Set by an organizer to let this attendee claim here even though they
    // hit the cross-event limit of 2 codes every 60 days.
    cooldownWaivedAt: v.optional(v.number()),
    cooldownWaivedBy: v.optional(v.string()),
    // Last time an unauthenticated domain-email claim sent or resent a code
    // email, used to throttle repeat resends.
    lastClaimEmailSentAt: v.optional(v.number()),
  })
    .index("by_event", ["eventId"])
    .index("by_event_email", ["eventId", "email"])
    .index("by_event_canonicalEmail", ["eventId", "canonicalEmail"])
    .index("by_event_cooldownWaivedAt", ["eventId", "cooldownWaivedAt"])
    .index("by_email", ["email"])
    .index("by_canonicalEmail", ["canonicalEmail"]),

  blacklistedEmails: defineTable({
    email: v.string(),
    canonicalEmail: v.optional(v.string()),
    addedBy: v.optional(v.string()),
  })
    .index("by_email", ["email"])
    .index("by_canonicalEmail", ["canonicalEmail"]),

  blacklistHits: defineTable({
    eventId: v.id("events"),
    email: v.string(),
  })
    .index("by_event", ["eventId"])
    .index("by_event_email", ["eventId", "email"])
    .index("by_email", ["email"]),

  flaggedEmails: defineTable({
    eventId: v.id("events"),
    email: v.string(),
    entryCount: v.optional(v.number()),
    canonicalEmail: v.optional(v.string()),
    matchedEventIds: v.array(v.id("events")),
  })
    .index("by_event", ["eventId"])
    .index("by_event_email", ["eventId", "email"])
    .index("by_email", ["email"])
    .index("by_canonicalEmail", ["canonicalEmail"]),

  codes: defineTable({
    eventId: v.id("events"),
    code: v.string(),
    expiresAt: v.optional(v.number()),
    codeType: v.optional(v.string()),
    claimedBy: v.optional(v.string()),
    // Canonical identity key and Clerk subject of the claimant, used to
    // enforce cooldowns and dynamic-event limits across email aliases and
    // linked identities.
    claimedByCanonical: v.optional(v.string()),
    claimedByUserId: v.optional(v.string()),
    claimedAt: v.optional(v.number()),
    reservedFor: v.optional(v.string()),
    // Stripe batch the code came from; missing on manual and older codes.
    stripeBatchId: v.optional(v.id("stripeBatches")),
    // Number of times this Stripe promotion code has been redeemed in Stripe,
    // updated when a system admin syncs Stripe redemptions for the event.
    stripeTimesRedeemed: v.optional(v.number()),
    stripeRedemptionSyncedAt: v.optional(v.number()),
    // Uniform random key in [0, 1) so concurrent claims seek to disjoint
    // positions instead of colliding on the first unclaimed row.
    claimKey: v.optional(v.number()),
  })
    .index("by_event", ["eventId"])
    .index("by_event_code", ["eventId", "code"])
    .index("by_event_claimedBy", ["eventId", "claimedBy"])
    .index("by_event_claimedByCanonical", ["eventId", "claimedByCanonical"])
    .index("by_event_claimedByUserId", ["eventId", "claimedByUserId"])
    .index("by_event_claimedBy_claimKey", ["eventId", "claimedBy", "claimKey"])
    .index("by_event_codeType_claimedBy", ["eventId", "codeType", "claimedBy"])
    .index("by_event_codeType_claimedBy_claimKey", [
      "eventId",
      "codeType",
      "claimedBy",
      "claimKey",
    ])
    .index("by_event_reservedFor", ["eventId", "reservedFor"])
    .index("by_claimedBy", ["claimedBy"])
    .index("by_claimedByCanonical", ["claimedByCanonical"])
    .index("by_claimedByUserId", ["claimedByUserId"]),

  accessRequests: defineTable({
    eventId: v.id("events"),
    email: v.string(),
    status: v.union(
      v.literal("pending"),
      v.literal("approved"),
      v.literal("denied")
    ),
    note: v.optional(v.string()),
    decidedBy: v.optional(v.string()),
    decidedAt: v.optional(v.number()),
    emailStatus: v.optional(v.union(v.literal("sent"), v.literal("failed"))),
    emailError: v.optional(v.string()),
  })
    .index("by_event", ["eventId"])
    .index("by_event_status", ["eventId", "status"])
    .index("by_event_email", ["eventId", "email"])
    .index("by_email", ["email"]),

  auditLogs: defineTable({
    eventId: v.id("events"),
    action: v.string(),
    actorEmail: v.optional(v.string()),
    subjectEmail: v.optional(v.string()),
    details: v.optional(v.string()),
  }).index("by_event", ["eventId"]),

  // One-time tokens issued by walk-up claims so the attendee can scan a QR
  // code on their phone and view their dispensed code(s) without signing in.
  pickupTokens: defineTable({
    token: v.string(),
    eventId: v.id("events"),
    email: v.string(),
    expiresAt: v.number(),
    consumedAt: v.optional(v.number()),
    createdBy: v.optional(v.string()),
  })
    .index("by_token", ["token"])
    .index("by_event", ["eventId"])
    .index("by_event_email", ["eventId", "email"]),

  // One-time self-claim tokens generated by an event admin on /wu/[slug].
  // Scanning the QR opens /claim/[token] where the attendee enters their own
  // email (or X handle) to claim a code. Consumed atomically on claim and
  // expires after 10 minutes if unused.
  walkUpTokens: defineTable({
    token: v.string(),
    eventId: v.id("events"),
    codeType: v.optional(v.string()),
    expiresAt: v.number(),
    consumedAt: v.optional(v.number()),
    claimedBy: v.optional(v.string()),
    revokedAt: v.optional(v.number()),
    createdBy: v.optional(v.string()),
  })
    .index("by_token", ["token"])
    .index("by_event", ["eventId"]),
});
