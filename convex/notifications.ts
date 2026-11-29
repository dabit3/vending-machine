import { internalAction, internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import { logAudit } from "./auditLog";
import { codeValueSummary, type CodeTerms } from "../lib/block-value";
import { claimInstructionsCopyText } from "../lib/claim-instructions";

const MAX_ERROR_LENGTH = 300;
const RESEND_TIMEOUT_MS = 10_000;
const WEBHOOK_TIMEOUT_MS = 5_000;
const MAX_CLAIM_EMAIL_RETRIES = 4;
const CLAIM_EMAIL_BACKOFF_MS = [2_000, 6_000, 15_000, 30_000];

function retryDelayMs(attempt: number, retryAfterHeader: string | null): number {
  if (retryAfterHeader) {
    const seconds = Number(retryAfterHeader.trim());
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.min(60_000, Math.max(1_000, Math.round(seconds * 1_000)));
    }
  }
  return CLAIM_EMAIL_BACKOFF_MS[
    Math.min(attempt, CLAIM_EMAIL_BACKOFF_MS.length - 1)
  ];
}

function formatError(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .trim()
    .slice(0, MAX_ERROR_LENGTH);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function parseWebhookUrl(raw?: string): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.href;
  } catch {
    return null;
  }
}

async function sendFailureWebhook(details: {
  label: string;
  source: string;
  email: string;
  eventName: string;
  eventSlug: string;
  error: string;
}) {
  const webhookUrl = parseWebhookUrl(process.env.ERROR_ALERT_WEBHOOK_URL);
  if (!webhookUrl) return;
  try {
    const res = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: `[Try Devin] ${details.label} failed for ${details.email} (${details.eventName} /${details.eventSlug}): ${details.error}`,
        source: details.source,
        email: details.email,
        eventName: details.eventName,
        eventSlug: details.eventSlug,
        error: details.error,
      }),
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.error(
        `${details.label} alert webhook returned ${res.status} for ${details.email}`
      );
    }
  } catch (err) {
    console.error(`Failed to send ${details.label.toLowerCase()} alert webhook:`, err);
  }
}

export const recordApprovalEmailOutcome = internalMutation({
  args: {
    eventId: v.optional(v.id("events")),
    requestId: v.optional(v.id("accessRequests")),
    email: v.string(),
    status: v.union(v.literal("sent"), v.literal("failed")),
    error: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    if (args.requestId) {
      const request = await ctx.db.get(args.requestId);
      if (request) {
        await ctx.db.patch(request._id, {
          emailStatus: args.status,
          emailError: args.status === "failed" ? args.error : undefined,
        });
      }
    }
    if (args.status === "failed" && args.eventId) {
      await logAudit(ctx, {
        eventId: args.eventId,
        action: "approval_email_failed",
        subjectEmail: args.email,
        details: args.error,
      });
    }
  },
});

// Sends the approval email via Resend. Skips silently (with a console
// warning) when RESEND_API_KEY is not configured on the deployment, so
// approvals still work in environments without email set up. When Resend
// fails, records the failure in the audit log and on the access request,
// and posts to ERROR_ALERT_WEBHOOK_URL if configured.
export const sendApprovalEmail = internalAction({
  args: {
    eventId: v.optional(v.id("events")),
    requestId: v.optional(v.id("accessRequests")),
    email: v.string(),
    eventName: v.string(),
    eventSlug: v.string(),
    reserved: v.boolean(),
    alreadyClaimed: v.boolean(),
  },
  handler: async (ctx, args) => {
    const apiKey = process.env.RESEND_API_KEY;
    if (!apiKey) {
      console.warn(
        `RESEND_API_KEY not set, skipping approval email to ${args.email}`
      );
      return { sent: false as const, skipped: true as const };
    }
    const from = process.env.RESEND_FROM_EMAIL ?? "onboarding@resend.dev";
    const siteUrl = (process.env.SITE_URL ?? "http://localhost:3000").replace(
      /\/+$/,
      ""
    );
    const claimUrl = `${siteUrl}/${args.eventSlug}`;
    const getStartedUrl = `${siteUrl}/get-started`;

    let failureReason: string | null = null;
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from,
          to: [args.email],
          subject: `You're approved for ${args.eventName}`,
          text: args.reserved
            ? `Your access request for ${args.eventName} was approved. A credit code has been reserved for you.\n\nClaim it here: ${claimUrl}\n\nSign in with this email address (${args.email}) to dispense your code.\n\nGet started with Devin: ${getStartedUrl}`
            : args.alreadyClaimed
              ? `Your access request for ${args.eventName} was approved. You already have a credit code for this event.\n\nView it here: ${claimUrl}\n\nSign in with this email address (${args.email}) to see your code.\n\nGet started with Devin: ${getStartedUrl}`
              : `Your access request for ${args.eventName} was approved.\n\nVisit ${claimUrl} and sign in with this email address (${args.email}) to claim a code if one becomes available.\n\nGet started with Devin: ${getStartedUrl}`,
        }),
        signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        failureReason = formatError(
          body ? `HTTP ${res.status}: ${body}` : `HTTP ${res.status}`
        );
      }
    } catch (err) {
      failureReason = formatError(
        err instanceof Error ? err.message : String(err)
      );
    }

    if (failureReason) {
      console.error(
        JSON.stringify({
          event: "approval_email_failed",
          email: args.email,
          eventSlug: args.eventSlug,
          error: failureReason,
        })
      );
      await ctx.runMutation(internal.notifications.recordApprovalEmailOutcome, {
        eventId: args.eventId,
        requestId: args.requestId,
        email: args.email,
        status: "failed",
        error: failureReason,
      });
      await sendFailureWebhook({
        label: "Approval email",
        source: "convex:notifications.sendApprovalEmail",
        email: args.email,
        eventName: args.eventName,
        eventSlug: args.eventSlug,
        error: failureReason,
      });
      return { sent: false as const, error: failureReason };
    }

    await ctx.runMutation(internal.notifications.recordApprovalEmailOutcome, {
      eventId: args.eventId,
      requestId: args.requestId,
      email: args.email,
      status: "sent",
    });
    return { sent: true as const };
  },
});

export type ClaimEmailCode = {
  code: string;
  codeType?: string;
  creditAmount?: string;
  terms?: CodeTerms;
  expiresAt?: number;
};

// Server-generated emails cannot know the recipient's local timezone, so
// include the exact UTC time and timezone rather than a bare calendar date
// that could shift a day ahead for attendees west of UTC.
function formatEmailExpiry(expiresAt: number | undefined): string | null {
  if (expiresAt === undefined) return null;
  const formatted = new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
    timeZoneName: "short",
  }).format(new Date(expiresAt));
  return expiresAt <= Date.now()
    ? `Expired ${formatted}`
    : `Redeem by ${formatted}`;
}

export function formatClaimEmail(args: {
  eventName: string;
  eventSlug: string;
  codes: ClaimEmailCode[];
  instructions?: string;
  contactEmail?: string;
  siteUrl: string;
}): { subject: string; text: string; html: string } {
  const baseUrl = args.siteUrl.replace(/\/+$/, "");
  const eventUrl = `${baseUrl}/${args.eventSlug}`;
  const myCodesUrl = `${baseUrl}/my-codes`;
  const getStartedUrl = `${baseUrl}/get-started`;
  const multiple = args.codes.length > 1;
  const subject = multiple
    ? `Your ${args.eventName} credit codes`
    : `Your ${args.eventName} credit code`;

  const resolvedInstructions = args.instructions
    ? claimInstructionsCopyText(args.instructions)
    : "";

  const textBlocks = args.codes.map((item) => {
    const value = item.creditAmount
      ? codeValueSummary(item.creditAmount, item.terms)
      : null;
    const expiry = formatEmailExpiry(item.expiresAt);
    const lines: string[] = [];
    if (item.codeType) lines.push(item.codeType);
    if (value) {
      lines.push(
        value.detail ? `${value.headline} (${value.detail})` : value.headline
      );
    }
    lines.push(`Code: ${item.code}`);
    if (expiry) lines.push(expiry);
    return lines.join("\n");
  });

  const textSections: string[] = [
    multiple
      ? `Here are your credit codes for ${args.eventName}:`
      : `Here is your credit code for ${args.eventName}:`,
    textBlocks.join("\n\n"),
    `Get started with Devin: ${getStartedUrl}`,
  ];
  if (resolvedInstructions) {
    textSections.push(`How to redeem:\n${resolvedInstructions}`);
  }
  textSections.push(
    `View all your codes anytime: ${myCodesUrl}\nEvent page: ${eventUrl}`
  );
  if (args.contactEmail) {
    textSections.push(`Questions? Contact ${args.contactEmail}.`);
  }
  const text = textSections.join("\n\n");

  const htmlBlocks = args.codes
    .map((item) => {
      const value = item.creditAmount
        ? codeValueSummary(item.creditAmount, item.terms)
        : null;
      const expiry = formatEmailExpiry(item.expiresAt);
      const headerParts: string[] = [];
      if (item.codeType) {
        headerParts.push(
          `<div style="font-size:12px;font-weight:600;color:#52525b;text-transform:uppercase;letter-spacing:0.04em;margin-bottom:4px;">${escapeHtml(item.codeType)}</div>`
        );
      }
      if (value) {
        const valueLine = value.detail
          ? `${escapeHtml(value.headline)} &middot; ${escapeHtml(value.detail)}`
          : escapeHtml(value.headline);
        headerParts.push(
          `<div style="font-size:14px;color:#3f3f46;margin-bottom:8px;">${valueLine}</div>`
        );
      }
      const expiryHtml = expiry
        ? `<div style="font-size:13px;color:#52525b;margin-top:8px;">${escapeHtml(expiry)}</div>`
        : "";
      return `<div style="border:1px solid #e4e4e7;border-radius:10px;background:#fafafa;padding:16px 20px;margin:12px 0;">
        ${headerParts.join("")}
        <div style="font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:24px;font-weight:600;letter-spacing:0.06em;color:#09090b;word-break:break-all;">${escapeHtml(item.code)}</div>
        ${expiryHtml}
      </div>`;
    })
    .join("");

  const instructionsHtml = resolvedInstructions
    ? `<div style="margin-top:20px;padding-top:16px;border-top:1px solid #e4e4e7;">
        <div style="font-size:13px;font-weight:600;color:#09090b;margin-bottom:6px;">How to redeem</div>
        <div style="font-size:14px;line-height:1.55;color:#3f3f46;white-space:pre-line;">${escapeHtml(resolvedInstructions)}</div>
      </div>`
    : "";

  const contactHtml = args.contactEmail
    ? `<p style="font-size:13px;color:#71717a;margin:12px 0 0;">Questions? Contact <a href="mailto:${escapeHtml(args.contactEmail)}" style="color:#09090b;">${escapeHtml(args.contactEmail)}</a>.</p>`
    : "";

  const html = `<!doctype html>
<html>
  <body style="margin:0;padding:24px 16px;background:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#09090b;">
    <div style="max-width:520px;margin:0 auto;">
      <p style="font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.08em;color:#71717a;margin:0 0 8px;">Try Devin</p>
      <h1 style="font-size:22px;line-height:1.3;font-weight:600;margin:0 0 8px;">${escapeHtml(args.eventName)}</h1>
      <p style="font-size:14px;line-height:1.5;color:#3f3f46;margin:0 0 16px;">${
        multiple
          ? "Here are the credit codes you claimed. Keep this email handy so you can copy them anytime."
          : "Here is the credit code you claimed. Keep this email handy so you can copy it anytime."
      }</p>
      ${htmlBlocks}
      <div style="margin:20px 0 0;">
        <a href="${escapeHtml(getStartedUrl)}" style="display:inline-block;padding:12px 20px;border-radius:8px;background:#09090b;color:#ffffff;font-size:14px;font-weight:600;text-decoration:none;">Get started with Devin &rarr;</a>
      </div>
      ${instructionsHtml}
      <div style="margin-top:24px;padding-top:16px;border-top:1px solid #e4e4e7;font-size:13px;color:#52525b;">
        <a href="${escapeHtml(myCodesUrl)}" style="color:#09090b;font-weight:500;">View all your codes</a>
        &nbsp;&middot;&nbsp;
        <a href="${escapeHtml(eventUrl)}" style="color:#52525b;">Event page</a>
        ${contactHtml}
      </div>
    </div>
  </body>
</html>`;

  return { subject, text, html };
}

export const recordClaimEmailFailure = internalMutation({
  args: {
    eventId: v.id("events"),
    email: v.string(),
    error: v.string(),
  },
  handler: async (ctx, args) => {
    await logAudit(ctx, {
      eventId: args.eventId,
      action: "claim_email_failed",
      subjectEmail: args.email,
      details: args.error,
    });
  },
});

// Emails the attendee a copy of their newly claimed code(s) via Resend.
// Skips cleanly when RESEND_API_KEY is not configured. Retries transient
// failures (429 rate limits, 5xx, network errors) with backoff so bursts
// during live events don't drop emails. Final failures never undo the claim;
// they are logged to auditLogs and ERROR_ALERT_WEBHOOK_URL without including
// the credit code itself.
export const sendClaimEmail = internalAction({
  args: {
    eventId: v.id("events"),
    email: v.string(),
    eventName: v.string(),
    eventSlug: v.string(),
    instructions: v.optional(v.string()),
    contactEmail: v.optional(v.string()),
    attempt: v.optional(v.number()),
    idempotencyKey: v.optional(v.string()),
    codes: v.array(
      v.object({
        code: v.string(),
        codeType: v.optional(v.string()),
        creditAmount: v.optional(v.string()),
        terms: v.optional(
          v.object({
            redemptions: v.number(),
            months: v.number(),
          })
        ),
        expiresAt: v.optional(v.number()),
      })
    ),
  },
  handler: async (ctx, args) => {
    const apiKey = process.env.RESEND_API_KEY;
    if (!apiKey) {
      console.warn(
        `RESEND_API_KEY not set, skipping claim email to ${args.email}`
      );
      return { sent: false as const, skipped: true as const };
    }
    if (args.codes.length === 0) {
      return { sent: false as const, skipped: true as const };
    }
    const attempt = args.attempt ?? 0;
    const from = process.env.RESEND_FROM_EMAIL ?? "onboarding@resend.dev";
    const siteUrl = process.env.SITE_URL ?? "http://localhost:3000";
    const { subject, text, html } = formatClaimEmail({
      eventName: args.eventName,
      eventSlug: args.eventSlug,
      codes: args.codes,
      instructions: args.instructions,
      contactEmail: args.contactEmail,
      siteUrl,
    });
    const idempotencyKey =
      args.idempotencyKey ?? `claim-${args.eventId}-${crypto.randomUUID()}`;

    let failureReason: string | null = null;
    let retryable = false;
    let retryAfterHeader: string | null = null;
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify({
          from,
          to: [args.email],
          subject,
          text,
          html,
        }),
        signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        failureReason = formatError(
          body ? `HTTP ${res.status}: ${body}` : `HTTP ${res.status}`
        );
        retryable = res.status === 429 || res.status >= 500;
        retryAfterHeader = res.headers.get("retry-after");
      }
    } catch (err) {
      failureReason = formatError(
        err instanceof Error ? err.message : String(err)
      );
      retryable = true;
    }

    if (failureReason) {
      if (retryable && attempt < MAX_CLAIM_EMAIL_RETRIES) {
        const delayMs = retryDelayMs(attempt, retryAfterHeader);
        await ctx.scheduler.runAfter(
          delayMs,
          internal.notifications.sendClaimEmail,
          { ...args, attempt: attempt + 1, idempotencyKey }
        );
        return {
          sent: false as const,
          retrying: true as const,
          attempt: attempt + 1,
          error: failureReason,
        };
      }
      console.error(
        JSON.stringify({
          event: "claim_email_failed",
          email: args.email,
          eventSlug: args.eventSlug,
          attempt,
          error: failureReason,
        })
      );
      await ctx.runMutation(internal.notifications.recordClaimEmailFailure, {
        eventId: args.eventId,
        email: args.email,
        error: failureReason,
      });
      await sendFailureWebhook({
        label: "Claim email",
        source: "convex:notifications.sendClaimEmail",
        email: args.email,
        eventName: args.eventName,
        eventSlug: args.eventSlug,
        error: failureReason,
      });
      return { sent: false as const, error: failureReason };
    }

    return { sent: true as const };
  },
});
