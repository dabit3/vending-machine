import { mutation, query } from "./_generated/server";
import { paginationOptsValidator } from "convex/server";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import { notExpired } from "./codeExpiry";
import { requireEventAdmin } from "./admins";
import { isBlacklisted } from "./blacklist";
import { logAudit } from "./auditLog";
import { eventIdentity, resolveViewer } from "./identity";
import { nextAvailable } from "./claims";
import { claimHistory } from "./claimCooldown";
import { canonicalIdentityKey, isXHandleKey } from "../lib/attendee-identity";
import {
  hasAllowedDomains,
  matchesAllowedDomain,
  wrongDomainError,
} from "../lib/allowed-domains";

// Attendees not on an event's whitelist can request access. Requests are
// keyed on the signed-in user's identity for the event (verified email, or
// X handle for X events), mirroring claims.claim.
export const requestAccess = mutation({
  args: { slug: v.string(), note: v.optional(v.string()) },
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
    const viewer = await resolveViewer(ctx, event);
    if (!viewer.ok) {
      return {
        ok: false as const,
        error:
          viewer.reason === "unauthenticated"
            ? "Sign in to request access."
            : viewer.reason === "no_x_account"
              ? "This event identifies attendees by X handle. Sign in with X to request access."
              : "Your account has no verified email address. Sign in with a verified email to request access.",
      };
    }
    const email = viewer.key;

    if (
      hasAllowedDomains(event) &&
      !matchesAllowedDomain(email, event.allowedDomains)
    ) {
      return {
        ok: false as const,
        error: wrongDomainError(email, event.allowedDomains, { signIn: true }),
      };
    }

    if (await isBlacklisted(ctx, email)) {
      return {
        ok: false as const,
        error: "You are not eligible to request access for this event.",
      };
    }
    const whitelisted = await ctx.db
      .query("emails")
      .withIndex("by_event_email", (q) =>
        q.eq("eventId", event._id).eq("email", email)
      )
      .unique();
    if (whitelisted) {
      return {
        ok: false as const,
        error:
          whitelisted.blockedAt !== undefined
            ? "The organizer has turned off claiming for your account on this event."
            : "You're already on the list for this event. Claim your code.",
      };
    }

    const existing = await ctx.db
      .query("accessRequests")
      .withIndex("by_event_email", (q) =>
        q.eq("eventId", event._id).eq("email", email)
      )
      .unique();
    if (existing) {
      return { ok: true as const, status: existing.status, alreadyRequested: true };
    }

    const note = args.note?.trim().slice(0, 500) || undefined;
    await ctx.db.insert("accessRequests", {
      eventId: event._id,
      email,
      status: "pending",
      note,
    });
    await logAudit(ctx, {
      eventId: event._id,
      action: "request_submitted",
      actorEmail: email,
      subjectEmail: email,
      details: note,
    });
    return { ok: true as const, status: "pending" as const, alreadyRequested: false };
  },
});

// Lets a signed-in attendee check where their request stands for an event.
export const myRequest = query({
  args: { slug: v.string() },
  handler: async (ctx, args) => {
    const event = await ctx.db
      .query("events")
      .withIndex("by_slug", (q) => q.eq("slug", args.slug))
      .unique();
    if (!event) return null;
    const viewer = await resolveViewer(ctx, event);
    if (!viewer.ok) return null;
    const email = viewer.key;
    const request = await ctx.db
      .query("accessRequests")
      .withIndex("by_event_email", (q) =>
        q.eq("eventId", event._id).eq("email", email)
      )
      .unique();
    if (!request) return null;
    return {
      status: request.status,
      requestedAt: request._creationTime,
      decidedAt: request.decidedAt,
    };
  },
});

export const REQUESTS_PAGE_SIZE = 100;
const FLAGGED_LOOKUP_LIMIT = 500;

export const listRequests = query({
  args: {
    eventId: v.id("events"),
    status: v.optional(
      v.union(v.literal("pending"), v.literal("approved"), v.literal("denied"))
    ),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    await requireEventAdmin(ctx, args.eventId);
    const paginationOpts = {
      ...args.paginationOpts,
      numItems: Math.min(args.paginationOpts.numItems, REQUESTS_PAGE_SIZE),
    };
    const status = args.status;
    const result =
      status !== undefined
        ? await ctx.db
            .query("accessRequests")
            .withIndex("by_event_status", (q) =>
              q.eq("eventId", args.eventId).eq("status", status)
            )
            .order("desc")
            .paginate(paginationOpts)
        : await ctx.db
            .query("accessRequests")
            .withIndex("by_event", (q) => q.eq("eventId", args.eventId))
            .order("desc")
            .paginate(paginationOpts);
    if (result.page.length === 0) {
      return { ...result, page: [] };
    }
    // Load the event's pending duplicate-review flags once into a Set instead
    // of running an N+1 flaggedEmails lookup per access request; fall back to
    // per-page-row lookups only when pending flags exceed the single-query cap.
    const flaggedRows = await ctx.db
      .query("flaggedEmails")
      .withIndex("by_event", (q) => q.eq("eventId", args.eventId))
      .take(FLAGGED_LOOKUP_LIMIT + 1);
    const page =
      flaggedRows.length <= FLAGGED_LOOKUP_LIMIT
        ? (() => {
            const flaggedSet = new Set(flaggedRows.map((f) => f.email));
            return result.page.map((r) => ({
              ...r,
              flaggedForReview: flaggedSet.has(r.email),
            }));
          })()
        : await Promise.all(
            result.page.map(async (r) => {
              const pendingFlag = await ctx.db
                .query("flaggedEmails")
                .withIndex("by_event_email", (q) =>
                  q.eq("eventId", args.eventId).eq("email", r.email)
                )
                .unique();
              return { ...r, flaggedForReview: pendingFlag !== null };
            })
          );
    return { ...result, page };
  },
});

// Approval whitelists the requester and reserves an unclaimed code for them,
// then schedules the notification email. Denied requests can be approved too,
// so a denial is never a dead end.
export const approve = mutation({
  args: { requestId: v.id("accessRequests") },
  handler: async (ctx, args) => {
    const request = await ctx.db.get(args.requestId);
    if (!request) throw new Error("Request not found");
    const adminEmail = await requireEventAdmin(ctx, request.eventId);
    const event = await ctx.db.get(request.eventId);
    if (!event) throw new Error("Event not found");

    const priorClaim = await ctx.db
      .query("codes")
      .withIndex("by_event_claimedBy", (q) =>
        q.eq("eventId", request.eventId).eq("claimedBy", request.email)
      )
      .first();
    const priorReservation = await ctx.db
      .query("codes")
      .withIndex("by_event_reservedFor", (q) =>
        q.eq("eventId", request.eventId).eq("reservedFor", request.email)
      )
      .filter(notExpired)
      .filter((q) => q.eq(q.field("claimedBy"), undefined))
      .first();

    // Retried approvals are no-ops: the request is already approved, so
    // report the existing state without reserving another code, re-logging,
    // or re-sending the email.
    if (request.status === "approved") {
      return {
        reserved: priorReservation !== null,
        alreadyClaimed: priorClaim !== null,
      };
    }

    // A request left over from before the event switched identity mode
    // carries a key of the wrong kind; approving it would whitelist an
    // identity nobody can sign in with.
    if (isXHandleKey(request.email) !== (eventIdentity(event) === "x")) {
      throw new Error(
        `${request.email} was requested before this event changed how attendees are identified and cannot be approved`
      );
    }

    if (await isBlacklisted(ctx, request.email)) {
      throw new Error(
        `${request.email} is blacklisted and cannot be approved`
      );
    }

    const history = priorClaim ? null : await claimHistory(ctx, request.email);
    const waiveCooldown = history !== null && history.eligibleAt !== undefined;
    const now = Date.now();
    const whitelisted = await ctx.db
      .query("emails")
      .withIndex("by_event_email", (q) =>
        q.eq("eventId", request.eventId).eq("email", request.email)
      )
      .unique();
    const pendingFlag = await ctx.db
      .query("flaggedEmails")
      .withIndex("by_event_email", (q) =>
        q.eq("eventId", request.eventId).eq("email", request.email)
      )
      .unique();
    if (!whitelisted) {
      await ctx.db.insert("emails", {
        eventId: request.eventId,
        email: request.email,
        entryCount: pendingFlag?.entryCount,
        canonicalEmail: canonicalIdentityKey(request.email),
        ...(waiveCooldown
          ? {
              cooldownWaivedAt: now,
              cooldownWaivedBy: adminEmail ?? undefined,
            }
          : {}),
      });
    } else if (waiveCooldown && whitelisted.cooldownWaivedAt === undefined) {
      await ctx.db.patch(whitelisted._id, {
        cooldownWaivedAt: now,
        cooldownWaivedBy: adminEmail ?? undefined,
      });
    }
    // Approving an access request resolves any pending duplicate-review flag
    // for the same address, so it doesn't sit both eligible and flagged.
    if (pendingFlag) {
      await ctx.db.delete(pendingFlag._id);
      await logAudit(ctx, {
        eventId: request.eventId,
        action: "flagged_email_approved",
        actorEmail: adminEmail ?? undefined,
        subjectEmail: request.email,
        details: "Resolved via access request approval",
      });
    }

    // Reserve the first unclaimed, unreserved code so the pool can't be
    // exhausted before the approved attendee gets a chance to claim. Skip
    // when the email already claimed a code (e.g. whitelisted manually while
    // the request was pending) so a code isn't locked away unused, and skip
    // when a code is already reserved for them so at most one code is ever
    // held per email.
    let reservedCode = priorReservation?.code;
    if (!priorClaim && !priorReservation) {
      const available = event
        ? await nextAvailable(ctx, event, undefined)
        : null;
      if (available) {
        await ctx.db.patch(available._id, { reservedFor: request.email });
        reservedCode = available.code;
      }
    }

    await ctx.db.patch(request._id, {
      status: "approved",
      decidedBy: adminEmail ?? undefined,
      decidedAt: Date.now(),
    });
    await logAudit(ctx, {
      eventId: request.eventId,
      action: "request_approved",
      actorEmail: adminEmail ?? undefined,
      subjectEmail: request.email,
      details: `${
        reservedCode
          ? "Whitelisted and reserved a code"
          : priorClaim
            ? "Whitelisted, already claimed a code"
            : "Whitelisted, no unreserved codes left to reserve"
      }${waiveCooldown ? "; waived 60-day claim limit" : ""}`,
    });

    // Requests keyed by X handle have no address to notify; the attendee sees
    // the approval on the claim page instead.
    if (!isXHandleKey(request.email)) {
      await ctx.scheduler.runAfter(0, internal.notifications.sendApprovalEmail, {
        eventId: request.eventId,
        requestId: request._id,
        email: request.email,
        eventName: event.name,
        eventSlug: event.slug,
        reserved: reservedCode !== undefined,
        alreadyClaimed: priorClaim !== null,
      });
    }

    return {
      reserved: reservedCode !== undefined,
      alreadyClaimed: priorClaim !== null,
    };
  },
});

export const deny = mutation({
  args: { requestId: v.id("accessRequests") },
  handler: async (ctx, args) => {
    const request = await ctx.db.get(args.requestId);
    if (!request) throw new Error("Request not found");
    const adminEmail = await requireEventAdmin(ctx, request.eventId);
    if (request.status !== "pending") {
      throw new Error(`Request is already ${request.status}`);
    }
    await ctx.db.patch(request._id, {
      status: "denied",
      decidedBy: adminEmail ?? undefined,
      decidedAt: Date.now(),
    });
    await logAudit(ctx, {
      eventId: request.eventId,
      action: "request_denied",
      actorEmail: adminEmail ?? undefined,
      subjectEmail: request.email,
    });
    return null;
  },
});
