import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { v } from "convex/values";
import { EMAIL_SHAPE, MAX_BULK_ADMINS } from "../lib/organizer-emails";

export async function adminEmailStatus(ctx: QueryCtx | MutationCtx) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity || identity.emailVerified !== true) {
    return { email: null, isAdmin: false };
  }
  const email = identity.email?.trim().toLowerCase();
  if (!email) return { email: null, isAdmin: false };
  const match = await ctx.db
    .query("admins")
    .withIndex("by_email", (q) => q.eq("email", email))
    .first();
  return { email, isAdmin: match !== null };
}

export async function requireAdmin(ctx: QueryCtx | MutationCtx) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) {
    throw new Error("Not authenticated");
  }
  const { isAdmin } = await adminEmailStatus(ctx);
  if (!isAdmin) {
    throw new Error("Not an admin");
  }
  return identity;
}

// Global admins pass for any event; otherwise the caller's email must be on
// the event's admin list.
export async function isEventAdmin(
  ctx: QueryCtx | MutationCtx,
  eventId: Id<"events">
) {
  const { email, isAdmin } = await adminEmailStatus(ctx);
  if (isAdmin) return true;
  if (!email) return false;
  const match = await ctx.db
    .query("eventAdmins")
    .withIndex("by_event_email", (q) =>
      q.eq("eventId", eventId).eq("email", email)
    )
    .first();
  return match !== null;
}

// Global admins pass for any event; otherwise the caller's email must be on
// the event's admin list. Returns the caller's email.
export async function requireEventAdmin(
  ctx: QueryCtx | MutationCtx,
  eventId: Id<"events">
) {
  const { email, isAdmin } = await adminEmailStatus(ctx);
  if (isAdmin) return email;
  if (!email) throw new Error("Not authenticated");
  if (!(await isEventAdmin(ctx, eventId))) {
    throw new Error("Not an admin for this event");
  }
  return email;
}

export const isAdmin = query({
  args: {},
  handler: async (ctx) => {
    const { isAdmin } = await adminEmailStatus(ctx);
    return isAdmin;
  },
});

// Two-tier access summary for the admin UI: global admins see everything,
// event admins only get the dashboard scoped to their events.
export const accessLevel = query({
  args: {},
  handler: async (ctx) => {
    const { email, isAdmin } = await adminEmailStatus(ctx);
    if (isAdmin) return { isGlobalAdmin: true, hasEventAccess: true };
    if (!email) return { isGlobalAdmin: false, hasEventAccess: false };
    const anyEventAdmin = await ctx.db
      .query("eventAdmins")
      .withIndex("by_email", (q) => q.eq("email", email))
      .first();
    return { isGlobalAdmin: false, hasEventAccess: anyEventAdmin !== null };
  },
});

// Per-event access check used by /admin/events/[id] before subscribing to
// event-scoped queries, so organizers who follow a link to another event (or
// a malformed/stale URL) get a clean empty state instead of Server Error crashes.
export const canManageEvent = query({
  args: { eventId: v.string() },
  handler: async (ctx, args) => {
    const id = ctx.db.normalizeId("events", args.eventId);
    if (!id) return { allowed: false, invalidId: true };
    const allowed = await isEventAdmin(ctx, id);
    return { allowed, invalidId: false };
  },
});

// Per-event access check by slug used by /wu/[slug] before subscribing to
// events.getBySlugForAdmin, so organizers who follow a link to another event
// (or an unknown slug) get a clean empty state instead of Server Error crashes.
// Only global admins distinguish missing slugs from unauthorized ones, matching
// events.getBySlugForAdmin so non-admins cannot probe private event slugs.
export const canManageEventBySlug = query({
  args: { slug: v.string() },
  handler: async (ctx, args) => {
    const { isAdmin } = await adminEmailStatus(ctx);
    const event = await ctx.db
      .query("events")
      .withIndex("by_slug", (q) => q.eq("slug", args.slug))
      .unique();
    if (!event) {
      return { allowed: false, notFound: isAdmin };
    }
    const allowed = isAdmin || (await isEventAdmin(ctx, event._id));
    return { allowed, notFound: false };
  },
});

export const list = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const { email } = await adminEmailStatus(ctx);
    const admins = await ctx.db.query("admins").collect();
    return admins.map((admin) => ({
      _id: admin._id,
      email: admin.email,
      isSelf: admin.email === email,
    }));
  },
});

export const add = mutation({
  args: { email: v.string() },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const email = args.email.trim().toLowerCase();
    if (!email || !email.includes("@")) {
      throw new Error("Enter a valid email address");
    }
    const existing = await ctx.db
      .query("admins")
      .withIndex("by_email", (q) => q.eq("email", email))
      .first();
    if (existing) throw new Error(`${email} is already an admin`);
    await ctx.db.insert("admins", { email });
  },
});

// Bulk add: invalid entries and existing admins are skipped, not errors.
export const addMany = mutation({
  args: { emails: v.array(v.string()) },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    if (args.emails.length > MAX_BULK_ADMINS) {
      throw new Error(
        `Add at most ${MAX_BULK_ADMINS} admins per request (got ${args.emails.length}).`
      );
    }
    let added = 0;
    let skipped = 0;
    const seen = new Set<string>();
    for (const raw of args.emails) {
      const email = raw.trim().toLowerCase();
      if (!EMAIL_SHAPE.test(email) || seen.has(email)) {
        skipped++;
        continue;
      }
      seen.add(email);
      const existing = await ctx.db
        .query("admins")
        .withIndex("by_email", (q) => q.eq("email", email))
        .first();
      if (existing) {
        skipped++;
        continue;
      }
      await ctx.db.insert("admins", { email });
      added++;
    }
    return { added, skipped };
  },
});

export const remove = mutation({
  args: { id: v.id("admins") },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const admin = await ctx.db.get(args.id);
    if (!admin) return;
    const admins = await ctx.db.query("admins").collect();
    const distinctEmails = new Set(admins.map((a) => a.email));
    if (distinctEmails.size === 1) {
      throw new Error(
        "Cannot remove the last admin. Add another system admin first"
      );
    }
    const matching = admins.filter((a) => a.email === admin.email);
    await Promise.all(matching.map((row) => ctx.db.delete(row._id)));
  },
});
