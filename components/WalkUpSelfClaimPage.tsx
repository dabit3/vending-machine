"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { ArrowRight, Link2Off, Ticket } from "lucide-react";
import { toast } from "sonner";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import SiteHeader from "@/components/SiteHeader";
import SiteFooter from "@/components/SiteFooter";
import {
  PickupReceipt,
  type PickupCode,
  type PickupReceiptData,
} from "@/components/PickupPage";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import {
  formatAllowedDomains,
  shouldListAllowedDomains,
} from "@/lib/allowed-domains";
import { identityLabels, normalizeIdentityKey } from "@/lib/attendee-identity";
import { formatBlockValue } from "@/lib/block-value";
import { copyText } from "@/lib/clipboard";
import { formatShareCodeText, shareCode } from "@/lib/share-code";

const SESSION_CACHE_PREFIX = "trydevin:walkup-claim:v1:";

function subscribeNoop() {
  return () => {};
}

function readCachedClaimRaw(token: string): string | null {
  try {
    return window.sessionStorage.getItem(`${SESSION_CACHE_PREFIX}${token}`);
  } catch {
    return null;
  }
}

function parseCachedClaim(raw: string | null): PickupReceiptData | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as PickupReceiptData;
    return parsed && Array.isArray(parsed.codes) && parsed.codes.length > 0
      ? parsed
      : null;
  } catch {
    return null;
  }
}

function writeCachedClaim(token: string, receipt: PickupReceiptData) {
  try {
    window.sessionStorage.setItem(
      `${SESSION_CACHE_PREFIX}${token}`,
      JSON.stringify(receipt),
    );
  } catch {
    // Ignore storage quota / private-browsing errors.
  }
}

type TerminalState = {
  reason: "invalid" | "used" | "expired" | "revoked" | "out_of_stock";
  eventName?: string;
  eventSlug?: string;
  identity?: "email" | "x";
};

export default function WalkUpSelfClaimPage({ token }: { token: string }) {
  const redeemWalkUpToken = useMutation(api.claims.redeemWalkUpToken);
  const cachedRaw = useSyncExternalStore(
    subscribeNoop,
    () => readCachedClaimRaw(token),
    () => null,
  );
  const cachedReceipt = useMemo(() => parseCachedClaim(cachedRaw), [cachedRaw]);
  const [claimedReceipt, setClaimedReceipt] =
    useState<PickupReceiptData | null>(null);
  const receipt = claimedReceipt ?? cachedReceipt;
  const [terminal, setTerminal] = useState<TerminalState | null>(null);
  const [email, setEmail] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const tokenInfo = useQuery(
    api.claims.getWalkUpToken,
    !receipt && !terminal ? { token } : "skip",
  );

  useEffect(() => {
    if (tokenInfo?.status === "ready") {
      inputRef.current?.focus({ preventScroll: true });
    }
  }, [tokenInfo?.status]);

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

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!tokenInfo || tokenInfo.status !== "ready" || submitting) return;

    const identity = tokenInfo.identity;
    const labels = identityLabels(identity);
    const trimmed = normalizeIdentityKey(identity, email);
    if (!trimmed) {
      setErrorMessage(`Enter a valid ${labels.addressNoun}.`);
      return;
    }

    setErrorMessage(null);
    setSubmitting(true);
    try {
      const result = await redeemWalkUpToken({ token, email: trimmed });
      if (!result.ok) {
        if (
          result.reason === "invalid" ||
          result.reason === "used" ||
          result.reason === "expired" ||
          result.reason === "revoked"
        ) {
          setTerminal({
            reason: result.reason,
            eventName: "eventName" in result ? result.eventName : undefined,
            eventSlug: "eventSlug" in result ? result.eventSlug : undefined,
            identity: "identity" in result ? result.identity : undefined,
          });
          return;
        }
        setErrorMessage(result.error);
        return;
      }

      const nextReceipt: PickupReceiptData = {
        eventName: result.eventName,
        eventSlug: result.eventSlug,
        instructions: result.instructions,
        contactEmail: result.contactEmail,
        email: result.email,
        identity: result.identity,
        codes: result.codes,
        emailedTo: result.emailedTo,
      };
      writeCachedClaim(token, nextReceipt);
      setClaimedReceipt(nextReceipt);
      if (result.emailedTo) {
        toast.success(`Code emailed to ${result.emailedTo}`);
      } else {
        toast.success("Code claimed");
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to claim code.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  const effectiveTerminal: TerminalState | null =
    terminal ??
    (tokenInfo && tokenInfo.status !== "ready"
      ? {
          reason: tokenInfo.status,
          eventName: "eventName" in tokenInfo ? tokenInfo.eventName : undefined,
          eventSlug: "eventSlug" in tokenInfo ? tokenInfo.eventSlug : undefined,
          identity: "identity" in tokenInfo ? tokenInfo.identity : undefined,
        }
      : null);

  return (
    <div className="flex min-h-dvh flex-col">
      <SiteHeader width="card" showSignIn={false} />
      <main
        id="main-content"
        className="mx-auto flex w-full max-w-[30rem] flex-1 flex-col justify-center px-4 py-10 sm:max-w-[31rem] sm:px-6"
      >
        {!receipt && !effectiveTerminal && !tokenInfo ? (
          <Skeleton className="h-96 rounded-xl" />
        ) : receipt ? (
          <PickupReceipt
            result={receipt}
            copied={copied}
            onCopy={handleCopy}
            onShare={(codes) =>
              handleShare(receipt.eventName, receipt.eventSlug, codes)
            }
            oneTimeHint={`This one-time link has been used — copy or save your ${receipt.codes.length === 1 ? "code" : "codes"} before closing this page.`}
          />
        ) : effectiveTerminal ? (
          <Empty className="rounded-xl border border-dashed border-border-strong bg-surface py-12">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Link2Off />
              </EmptyMedia>
              <EmptyTitle>
                {effectiveTerminal.reason === "used"
                  ? "This claim link was already used"
                  : effectiveTerminal.reason === "expired"
                    ? "This claim link has expired"
                    : effectiveTerminal.reason === "revoked"
                      ? "This claim link is no longer active"
                      : effectiveTerminal.reason === "out_of_stock"
                        ? "All codes have been claimed"
                        : "Claim link not found"}
              </EmptyTitle>
              <EmptyDescription>
                {effectiveTerminal.reason === "used"
                  ? effectiveTerminal.identity === "x"
                    ? "Each walk-up QR code can only be used once. If you already claimed, sign in with your X account to view your code."
                    : "Each walk-up QR code can only be used once. If you already claimed, check your email or sign in to view your codes."
                  : effectiveTerminal.reason === "expired" ||
                      effectiveTerminal.reason === "revoked"
                    ? "Ask the organizer at the booth for a fresh one-time QR code."
                    : effectiveTerminal.reason === "out_of_stock"
                      ? "No open codes remain for this event."
                      : "This one-time link is invalid or no longer available."}
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <div className="flex flex-wrap justify-center gap-2">
                {effectiveTerminal.eventSlug ? (
                  <Button
                    variant="brand"
                    render={<Link href={`/${effectiveTerminal.eventSlug}`} />}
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
        ) : tokenInfo && tokenInfo.status === "ready" ? (
          <Card className="gap-0 py-0 [--card-spacing:--spacing(6)] sm:[--card-spacing:--spacing(8)]">
            <CardHeader className="gap-2 pt-(--card-spacing)">
              <span className="eyebrow text-muted-foreground">
                One-time walk-up claim
              </span>
              <CardTitle className="font-heading text-2xl font-semibold tracking-tight text-balance wrap-anywhere sm:text-3xl">
                {tokenInfo.eventName}
              </CardTitle>
              <CardDescription className="text-sm leading-relaxed sm:text-base">
                {tokenInfo.identity === "x"
                  ? "Enter your X handle to claim your credit code."
                  : "Enter your email address to claim your credit code. We'll also email you a copy."}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-5 py-(--card-spacing)">
              {tokenInfo.codeType || tokenInfo.codeTypeValue ? (
                <div className="rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm">
                  <span className="text-muted-foreground">Code set: </span>
                  <span className="font-medium text-foreground">
                    {tokenInfo.codeType || "General"}
                  </span>
                  {tokenInfo.codeTypeValue ? (
                    <span className="text-muted-foreground">
                      {" "}
                      · {formatBlockValue(tokenInfo.codeTypeValue)}
                    </span>
                  ) : null}
                </div>
              ) : null}

              {shouldListAllowedDomains(tokenInfo.allowedDomains) ? (
                <p className="text-xs text-muted-foreground">
                  Requires a {formatAllowedDomains(tokenInfo.allowedDomains!)}{" "}
                  email address.
                </p>
              ) : tokenInfo.domainRestricted ||
                (tokenInfo.allowedDomains &&
                  tokenInfo.allowedDomains.length > 0) ? (
                <p className="text-xs text-muted-foreground">
                  Requires your work email address.
                </p>
              ) : null}

              {errorMessage ? (
                <Alert variant="destructive">
                  <AlertDescription>{errorMessage}</AlertDescription>
                </Alert>
              ) : null}

              <form onSubmit={handleSubmit} className="flex flex-col gap-4">
                <Input
                  ref={inputRef}
                  type={tokenInfo.identity === "x" ? "text" : "email"}
                  required
                  aria-label={
                    tokenInfo.identity === "x" ? "X handle" : "Email address"
                  }
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (errorMessage) setErrorMessage(null);
                  }}
                  placeholder={identityLabels(tokenInfo.identity).inputPlaceholder}
                  className="h-12 px-3.5 text-base"
                  autoComplete={tokenInfo.identity === "x" ? "off" : "email"}
                  autoCapitalize="none"
                  spellCheck={false}
                  disabled={submitting}
                />
                <Button
                  type="submit"
                  variant="brand"
                  size="lg"
                  className="h-12 w-full text-base"
                  disabled={!email.trim() || submitting}
                  aria-busy={submitting}
                >
                  {submitting ? (
                    <>
                      <Spinner data-icon="inline-start" />
                      Claiming...
                    </>
                  ) : (
                    <>
                      <Ticket data-icon="inline-start" />
                      Claim code
                    </>
                  )}
                </Button>
              </form>

              <p className="text-xs text-muted-foreground">
                This one-time QR link can only be used once and expires if
                unused.
              </p>

              {tokenInfo.contactEmail ? (
                <p className="text-xs text-muted-foreground">
                  Questions? Contact{" "}
                  <a
                    href={`mailto:${tokenInfo.contactEmail}`}
                    className="font-medium text-foreground underline underline-offset-4"
                  >
                    {tokenInfo.contactEmail}
                  </a>
                  .
                </p>
              ) : null}
            </CardContent>
          </Card>
        ) : null}
      </main>
      <SiteFooter width="card" />
    </div>
  );
}
