"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  CalendarClock,
  Check,
  Copy,
  Link2Off,
  Mail,
  Share2,
} from "lucide-react";
import { toast } from "sonner";
import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import SiteHeader from "@/components/SiteHeader";
import SiteFooter from "@/components/SiteFooter";
import { RedemptionInstructions } from "@/components/RedemptionInstructions";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { codeValueSummary, type CodeTerms } from "@/lib/block-value";
import { copyText } from "@/lib/clipboard";
import { codeExpiry } from "@/lib/code-expiry";
import { formatShareCodeText, shareCode } from "@/lib/share-code";
import { cn } from "@/lib/utils";

export type PickupCode = {
  code: string;
  codeType?: string;
  creditAmount?: string;
  terms?: CodeTerms;
  expiresAt?: number;
};

export type PickupReceiptData = {
  eventName: string;
  eventSlug: string;
  instructions?: string;
  contactEmail?: string;
  email: string;
  identity: "email" | "x";
  codes: PickupCode[];
  emailedTo?: string;
};

type PickupResult =
  | ({
      ok: true;
    } & PickupReceiptData)
  | {
      ok: false;
      reason: "invalid" | "used" | "expired";
      eventName?: string;
      eventSlug?: string;
      identity?: "email" | "x";
    };

const SESSION_CACHE_PREFIX = "trydevin:pickup:v1:";

// Shares a single in-flight redemption per token across React StrictMode
// double-mounts so a one-time token is never consumed twice on first load.
const inflightRedemptions = new Map<string, Promise<PickupResult>>();

function readCachedPickup(token: string): PickupResult | null {
  try {
    const raw = window.sessionStorage.getItem(`${SESSION_CACHE_PREFIX}${token}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PickupResult;
    return parsed && parsed.ok === true ? parsed : null;
  } catch {
    return null;
  }
}

function writeCachedPickup(token: string, result: PickupResult) {
  if (!result.ok) return;
  try {
    window.sessionStorage.setItem(
      `${SESSION_CACHE_PREFIX}${token}`,
      JSON.stringify(result),
    );
  } catch {
    // Ignore storage quota / private-browsing errors.
  }
}

function CodeExpiry({ expiresAt }: { expiresAt?: number }) {
  const expiry = codeExpiry(expiresAt);
  return expiry ? (
    <div
      className={cn(
        "mt-4 flex items-center gap-2 text-lg font-medium",
        expiry.expired ? "text-destructive" : "text-foreground",
      )}
    >
      <CalendarClock className="size-5 shrink-0" aria-hidden />
      <span>{expiry.label}</span>
    </div>
  ) : null;
}

export default function PickupPage({ token }: { token: string }) {
  const redeemPickup = useMutation(api.claims.redeemPickup);
  const [result, setResult] = useState<PickupResult | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const cached = readCachedPickup(token);
    let pending = cached
      ? Promise.resolve(cached)
      : inflightRedemptions.get(token);
    if (!pending) {
      pending = redeemPickup({ token })
        .then((res) => {
          writeCachedPickup(token, res);
          return res;
        })
        .catch(() => ({ ok: false as const, reason: "invalid" as const }))
        .finally(() => {
          inflightRedemptions.delete(token);
        });
      inflightRedemptions.set(token, pending);
    }

    void pending.then((res) => {
      if (active) setResult(res);
    });

    return () => {
      active = false;
    };
  }, [token, redeemPickup]);

  async function handleCopy(code: string) {
    const ok = await copyText(code);
    if (ok) {
      setCopied(code);
      toast.success("Code copied");
      window.setTimeout(() => {
        setCopied((current) => (current === code ? null : current));
      }, 2000);
    } else {
      toast.error("Couldn't copy automatically — select the code to copy it.");
    }
  }

  async function handleShare(
    eventName: string,
    eventSlug: string,
    codes: PickupCode[],
  ) {
    const payload = formatShareCodeText({
      eventName,
      eventSlug,
      codes,
      origin: typeof window !== "undefined" ? window.location.origin : undefined,
    });
    const outcome = await shareCode(payload);
    if (outcome === "copied") {
      toast.success(
        codes.length === 1
          ? "Code copied to clipboard"
          : "Codes copied to clipboard",
      );
    } else if (outcome === "failed") {
      toast.error("Couldn't share or copy — select the code directly.");
    }
  }

  return (
    <div className="flex min-h-dvh flex-col">
      <SiteHeader width="card" showSignIn={false} />
      <main
        id="main-content"
        className="mx-auto flex w-full max-w-[30rem] flex-1 flex-col justify-center px-4 py-10 sm:max-w-[31rem] sm:px-6"
      >
        {result === null ? (
          <Skeleton className="h-96 rounded-xl" />
        ) : !result.ok ? (
          <Empty className="rounded-xl border border-dashed border-border-strong bg-surface py-12">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Link2Off />
              </EmptyMedia>
              <EmptyTitle>
                {result.reason === "used"
                  ? "This pickup link was already opened"
                  : result.reason === "expired"
                    ? "This pickup link has expired"
                    : "Pickup link not found"}
              </EmptyTitle>
              <EmptyDescription>
                {result.reason === "used" || result.reason === "expired"
                  ? result.identity === "x"
                    ? "Sign in with your X account to view your claimed code anytime."
                    : "Check your email for a copy of your code, or sign in to view all of your codes."
                  : "This one-time link is invalid or no longer available."}
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <div className="flex flex-wrap justify-center gap-2">
                {result.eventSlug ? (
                  <Button
                    variant="brand"
                    render={<Link href={`/${result.eventSlug}`} />}
                    nativeButton={false}
                  >
                    Open event page
                    <ArrowRight data-icon="inline-end" />
                  </Button>
                ) : null}
                <Button
                  variant="outline"
                  render={<Link href="/my-codes" />}
                  nativeButton={false}
                >
                  View my codes
                </Button>
              </div>
            </EmptyContent>
          </Empty>
        ) : (
          <PickupReceipt
            result={result}
            copied={copied}
            onCopy={handleCopy}
            onShare={(codes) =>
              handleShare(result.eventName, result.eventSlug, codes)
            }
          />
        )}
      </main>
      <SiteFooter width="card" />
    </div>
  );
}

export function PickupReceipt({
  result,
  copied,
  onCopy,
  onShare,
  oneTimeHint,
}: {
  result: PickupReceiptData;
  copied: string | null;
  onCopy: (code: string) => void;
  onShare: (codes: PickupCode[]) => void;
  oneTimeHint?: string;
}) {
  const { codes, eventName, instructions, contactEmail, email, identity } =
    result;
  const emailedAddress = result.emailedTo ?? (identity === "email" ? email : undefined);
  const single = codes.length === 1 ? codes[0] : null;
  const value = single?.creditAmount
    ? codeValueSummary(single.creditAmount, single.terms)
    : null;

  return (
    <div
      className="receipt-edge receipt-print rounded-t-xl border border-border bg-surface pb-10 motion-reduce:animate-none"
      role="status"
    >
      <div className="flex flex-col gap-6 p-6 sm:p-8">
        <div className="flex items-center justify-between">
          <span className="eyebrow text-muted-foreground">
            {single ? "Code dispensed" : `${codes.length} codes dispensed`}
          </span>
          <span className="relative flex size-2">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-brand opacity-60 motion-reduce:animate-none [animation-iteration-count:3]" />
            <span className="relative inline-flex size-2 rounded-full bg-brand" />
          </span>
        </div>

        <div>
          <h1 className="font-heading text-2xl font-semibold tracking-tight text-balance wrap-anywhere">
            {eventName}
          </h1>
          {value ? (
            <p
              className={cn(
                "mt-1 text-lg",
                value.detail
                  ? "font-medium text-foreground"
                  : "text-muted-foreground",
              )}
            >
              {value.headline}
            </p>
          ) : null}
          {value?.detail ? (
            <p className="text-sm text-muted-foreground">{value.detail}</p>
          ) : null}
        </div>

        {single ? (
          <div className="py-2">
            <div className="text-xs text-muted-dim">
              {single.codeType
                ? `Your “${single.codeType}” code`
                : "Your credit code"}
            </div>
            <div className="mt-2 font-mono text-3xl font-medium tracking-[0.06em] break-all select-all sm:text-4xl">
              {single.code}
            </div>
            <CodeExpiry expiresAt={single.expiresAt} />
          </div>
        ) : (
          <ol className="flex flex-col gap-4">
            {codes.map((item, index) => {
              const summary = item.creditAmount
                ? codeValueSummary(item.creditAmount, item.terms)
                : null;
              return (
                <li
                  key={`${index}-${item.code}`}
                  className="flex flex-col gap-4 rounded-lg border border-border bg-background p-4 sm:p-5"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="text-sm font-medium wrap-anywhere">
                        {item.codeType || `Code ${index + 1}`}
                      </span>
                      {summary ? (
                        <span className="text-sm text-muted-foreground">
                          {summary.headline}
                          {summary.detail ? ` · ${summary.detail}` : ""}
                        </span>
                      ) : null}
                    </div>
                    <span className="shrink-0 font-mono text-[10px] text-muted-dim">
                      {index + 1}/{codes.length}
                    </span>
                  </div>
                  <div>
                    <div className="font-mono text-2xl font-medium tracking-[0.06em] break-all select-all sm:text-3xl">
                      {item.code}
                    </div>
                    <CodeExpiry expiresAt={item.expiresAt} />
                  </div>
                  <Button
                    variant="brand"
                    size="lg"
                    onClick={() => onCopy(item.code)}
                  >
                    {copied === item.code ? (
                      <>
                        <Check data-icon="inline-start" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy data-icon="inline-start" />
                        {item.codeType
                          ? `Copy ${item.codeType} code`
                          : "Copy code"}
                      </>
                    )}
                  </Button>
                </li>
              );
            })}
          </ol>
        )}

        <div className="flex flex-col gap-1.5 text-xs text-muted-foreground">
          {emailedAddress ? (
            <p className="flex items-center gap-2">
              <Mail className="size-3.5 shrink-0" aria-hidden />
              <span>A copy was also emailed to {emailedAddress}</span>
            </p>
          ) : null}
          <p>
            {oneTimeHint ??
              `One-time pickup link — copy or save your ${single ? "code" : "codes"} before closing this page.`}
          </p>
        </div>

        <div className="flex flex-col gap-2">
          {single ? (
            <div className="flex flex-col gap-2 sm:flex-row">
              <Button
                variant="brand"
                size="lg"
                className="sm:flex-1"
                onClick={() => onCopy(single.code)}
              >
                {copied === single.code ? (
                  <>
                    <Check data-icon="inline-start" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy data-icon="inline-start" />
                    Copy code
                  </>
                )}
              </Button>
              <Button
                variant="outline"
                size="lg"
                onClick={() => onShare([single])}
              >
                <Share2 data-icon="inline-start" />
                Share
              </Button>
            </div>
          ) : (
            <Button
              variant="outline"
              size="lg"
              onClick={() => onShare(codes)}
            >
              <Share2 data-icon="inline-start" />
              Share codes
            </Button>
          )}
          <Button
            variant="secondary"
            size="lg"
            render={<Link href="/get-started" />}
            nativeButton={false}
          >
            Get started with Devin
            <ArrowRight data-icon="inline-end" />
          </Button>
        </div>

        {instructions ? (
          <div className="border-t border-border pt-5">
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              How to redeem
            </h2>
            <RedemptionInstructions value={instructions} />
          </div>
        ) : null}

        {contactEmail ? (
          <p className="text-xs text-muted-foreground">
            Questions? Contact{" "}
            <a
              href={`mailto:${contactEmail}`}
              className="font-medium text-foreground underline underline-offset-4"
            >
              {contactEmail}
            </a>
            .
          </p>
        ) : null}
      </div>
    </div>
  );
}
