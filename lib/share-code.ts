import { APP_URL } from "@/lib/app-name";
import { codeValueSummary, type CodeTerms } from "@/lib/block-value";
import { codeExpiry } from "@/lib/code-expiry";
import { copyText } from "@/lib/clipboard";

export type ShareableCode = {
  code: string;
  codeType?: string;
  creditAmount?: string;
  terms?: CodeTerms;
  expiresAt?: number;
};

export function formatShareCodeText(args: {
  eventName: string;
  eventSlug?: string;
  codes: ShareableCode[];
  origin?: string;
}): { title: string; text: string } {
  const multiple = args.codes.length > 1;
  const title = multiple
    ? `${args.eventName} credit codes`
    : `${args.eventName} credit code`;
  const baseUrl = (args.origin || APP_URL).replace(/\/+$/, "");
  const link = args.eventSlug ? `${baseUrl}/${args.eventSlug}` : `${baseUrl}/my-codes`;

  const blocks = args.codes.map((item) => {
    const value = item.creditAmount
      ? codeValueSummary(item.creditAmount, item.terms)
      : null;
    const expiry = codeExpiry(item.expiresAt);
    const lines: string[] = [];
    const header = [
      item.codeType,
      value ? (value.detail ? `${value.headline} (${value.detail})` : value.headline) : null,
    ]
      .filter(Boolean)
      .join(" — ");
    if (header) lines.push(header);
    lines.push(`Code: ${item.code}`);
    if (expiry) lines.push(expiry.label);
    return lines.join("\n");
  });

  const text = [title, "", ...blocks.flatMap((block, i) => (i > 0 ? ["", block] : [block])), "", link].join(
    "\n"
  );
  return { title, text };
}

export type ShareOutcome = "shared" | "copied" | "cancelled" | "failed";

// Uses the native Web Share Sheet (Apple Notes, Messages, Mail, Keep, etc.)
// when available, falling back to copying the formatted code details on
// desktop browsers without navigator.share.
export async function shareCode(payload: {
  title: string;
  text: string;
}): Promise<ShareOutcome> {
  if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
    try {
      await navigator.share(payload);
      return "shared";
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        return "cancelled";
      }
      if (
        typeof err === "object" &&
        err !== null &&
        "name" in err &&
        (err as { name?: unknown }).name === "AbortError"
      ) {
        return "cancelled";
      }
      // Fall through to clipboard copy when share fails unexpectedly.
    }
  }
  const ok = await copyText(payload.text);
  return ok ? "copied" : "failed";
}
