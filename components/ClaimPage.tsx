"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  CalendarClock,
  CalendarDays,
  Check,
  Copy,
  Eye,
  Hourglass,
  LogIn,
  Mail,
  MailCheck,
  OctagonX,
  PackageOpen,
  QrCode,
  Share2,
  ShieldCheck,
  SearchX,
  Undo2,
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { toast } from "sonner";
import { useAction, useMutation, useQuery } from "convex/react";
import {
  SignInButton,
  SignUpButton,
  SignOutButton,
  useAuth,
  useUser,
} from "@clerk/nextjs";
import { api } from "@/convex/_generated/api";
import { blockKey } from "@/convex/blockValues";
import {
  MAX_CLAIMANT_NAME,
  cleanClaimantName,
  flattenClaimantName,
} from "@/lib/claimant-name";
import { codeValueSummary, type CodeTerms } from "@/lib/block-value";
import {
  eventCountdownLabel,
  formatEventDateRange,
  isEventLive,
} from "@/lib/event-date";
import { CLAIM_WINDOW_DAYS, formatClaimDate } from "@/lib/claim-cooldown";
import { copyText } from "@/lib/clipboard";
import { formatShareCodeText, shareCode } from "@/lib/share-code";
import SiteHeader from "@/components/SiteHeader";
import SiteFooter from "@/components/SiteFooter";
import { RedemptionInstructions } from "@/components/RedemptionInstructions";
import { MarkdownText } from "@/components/MarkdownText";
import { SignInHint } from "@/components/SignInHint";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { codeExpiry } from "@/lib/code-expiry";
import { withClaimRetry } from "@/lib/claim-retry";
import { stillHeld } from "@/lib/receipt";
import { useViewerAuth } from "@/lib/use-viewer-auth";
import {
  emailDomain,
  formatAllowedDomains,
  hasAllowedDomains,
  matchesAllowedDomain,
  shouldListAllowedDomains,
  wrongDomainError,
} from "@/lib/allowed-domains";
import {
  isValidEmailAddress,
  normalizeIdentityKey,
} from "@/lib/attendee-identity";

type ClaimedCode = {
  code: string;
  codeType?: string;
  creditAmount?: string;
  terms?: CodeTerms;
  expiresAt?: number;
};

type ClaimResult =
  | (ClaimedCode & {
      ok: true;
      alreadyClaimed: boolean;
      // Every code the attendee holds from the event: one, or one per block
      // when the event dispenses all of them.
      codes?: ClaimedCode[];
      emailedTo?: string;
    })
  | { ok: false; error: string };

type DomainClaimSent = {
  email: string;
  codeCount: number;
};

function subscribeNoop() {
  return () => {};
}

type XSyncState = "pending" | "done" | "not_configured" | "failed";

type ClaimPageProps = {
  slug: string;
  preview?: boolean;
};

// Remount on account change so a claimed code (and any other per-visit
// state) never carries over from one signed-in user to the next, or to a
// signed-out browser.
export default function ClaimPage(props: ClaimPageProps) {
  const { userId } = useAuth();
  return <ClaimPageForViewer key={userId ?? ""} {...props} />;
}

function ClaimPageForViewer({ slug, preview = false }: ClaimPageProps) {
  const event = useQuery(api.events.getBySlug, { slug });
  const claim = useMutation(api.claims.claim);
  const claimByDomainEmail = useMutation(api.claims.claimByDomainEmail);
  const markInstructionsRead = useMutation(api.claims.markInstructionsRead);
  const { authReady, signedIn, canQuery } = useViewerAuth();
  const eligibility = useQuery(
    api.claims.eligibility,
    canQuery ? { slug, preview: preview || undefined } : "skip",
  );
  const { user } = useUser();
  const syncX = useAction(api.xAccounts.sync);
  const [xSync, setXSync] = useState<XSyncState>("pending");
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<ClaimResult | null>(null);
  // The code whose Copy button was just pressed.
  const [copied, setCopied] = useState<string | null>(null);
  const [showQr, setShowQr] = useState(false);
  const [selectedType, setSelectedType] = useState<string | null>(null);
  // Dynamic events ask who is claiming; prefilled from the Clerk profile.
  const [claimantName, setClaimantName] = useState<string | null>(null);
  const [readOpen, setReadOpen] = useState(false);
  const [chooseReadOpen, setChooseReadOpen] = useState(false);
  const [confirmingRead, setConfirmingRead] = useState(false);
  const [previewRead, setPreviewRead] = useState(false);
  const [domainEmail, setDomainEmail] = useState("");
  const [domainError, setDomainError] = useState<string | null>(null);
  const [domainSubmitting, setDomainSubmitting] = useState(false);
  const [domainSent, setDomainSent] = useState<DomainClaimSent | null>(null);
  // Where Clerk sends the viewer after sign-in / sign-up; keeps the
  // admin preview flag so an admin does not land in the live claim flow.
  const returnUrl = preview ? `/${slug}?preview=1` : `/${slug}`;
  const qrTriggerRef = useRef<HTMLButtonElement>(null);
  const qrBackRef = useRef<HTMLButtonElement>(null);
  const wasShowingQr = useRef(false);
  const origin = useSyncExternalStore(
    subscribeNoop,
    () => window.location.origin,
    () => "",
  );

  useEffect(() => {
    if (showQr) {
      qrBackRef.current?.focus({ preventScroll: true });
    } else if (wasShowingQr.current) {
      qrTriggerRef.current?.focus({ preventScroll: true });
    }
    wasShowingQr.current = showQr;
  }, [showQr]);

  // Events keyed by X handle need the viewer's handle copied from Clerk into
  // Convex (a server-to-server lookup, never taken from the browser) before
  // eligibility can be judged; the claim UI waits for that round trip.
  const byHandle = event?.identity === "x";
  const needsXSync = byHandle && canQuery;
  useEffect(() => {
    if (!needsXSync) return;
    let cancelled = false;
    syncX({})
      .then((res) => {
        if (cancelled) return;
        setXSync(res.ok ? "done" : res.reason === "not_configured" ? "not_configured" : "failed");
      })
      .catch(() => {
        if (!cancelled) setXSync("failed");
      });
    return () => {
      cancelled = true;
    };
  }, [needsXSync, syncX]);
  const xPending = byHandle && xSync === "pending";

  const signedInEmail = user?.primaryEmailAddress?.emailAddress;
  // The identity the event knows the viewer by: their @handle on X events,
  // otherwise their email.
  const signedInAs = eligibility?.identity || signedInEmail;
  const identityNoun = byHandle ? "X account" : "email";

  // Admin preview simulates a fresh eligible attendee entirely client-side:
  // nothing is written, and no code leaves the pool.
  const previewMode =
    preview && eligibility?.eligible === true && "preview" in eligibility;

  // Events with redemption instructions open them on an attendee's first
  // claim (stored per attendee); return visits claim without the dialog.
  // When the attendee has to choose one of several code types, they read the
  // instructions first so the steps can guide their choice before any code
  // is dispensed.
  const mustReadInstructions =
    !!event?.claimInstructions &&
    eligibility?.eligible === true &&
    (previewMode ? !previewRead : !eligibility.instructionsViewed);

  // Two named pools means the user picks which one to draw from; a single
  // (possibly unnamed) pool claims without a choice.
  // Events set to dispense every block hand over one code from each instead.
  const codeTypes = (event?.codeTypes ?? []).filter((t) => t !== "");
  const getsAll =
    event?.claimMode === "all" && (event?.codeTypes.length ?? 0) > 1;
  const mustChoose = !getsAll && (event?.codeTypes.length ?? 0) > 1;
  const mustReadBeforeChoosing = mustChoose && mustReadInstructions;

  async function handleConfirmRead() {
    if (previewMode) {
      setPreviewRead(true);
      setChooseReadOpen(false);
      return;
    }
    setConfirmingRead(true);
    try {
      await markInstructionsRead({ slug });
      setChooseReadOpen(false);
    } catch {
      toast.error("Something went wrong. Please try again.");
    } finally {
      setConfirmingRead(false);
    }
  }
  const valueFor = (type: string) => {
    const value = event?.codeTypeValues?.[blockKey(type)] ?? event?.creditAmount;
    return value
      ? codeValueSummary(value, event?.codeTypeTerms?.[blockKey(type)])
      : null;
  };
  const singleValue =
    event && !mustChoose && !getsAll
      ? valueFor(event.codeTypes[0] ?? "")
      : null;
  // Blocks the attendee can still collect a code from after a partial claim.
  const pendingTypes =
    (eligibility?.eligible &&
      "pendingTypes" in eligibility &&
      eligibility.pendingTypes) ||
    [];
  // Codes the attendee holds right now, so a code an organizer releases
  // while the receipt is open leaves it.
  const heldCodes: ClaimedCode[] | undefined =
    previewMode || eligibility === undefined
      ? undefined
      : eligibility.eligible && eligibility.claimed
        ? ((eligibility.claimedCodes as ClaimedCode[] | undefined) ?? [
            eligibility.claimed,
          ])
        : [];
  const receiptCodes = result?.ok
    ? stillHeld(result.codes ?? [result], heldCodes)
    : [];
  const isDomainRestricted = Boolean(
    event?.domainRestricted || hasAllowedDomains(event),
  );
  const visibleDomains = shouldListAllowedDomains(event?.allowedDomains)
    ? event!.allowedDomains!
    : undefined;
  const selfEnrolling = event?.dynamic === true || isDomainRestricted;
  const isDomainEmailEvent = Boolean(event && !byHandle && isDomainRestricted);
  const nameValue = flattenClaimantName(
    claimantName ?? user?.fullName ?? ""
  ).slice(0, MAX_CLAIMANT_NAME);
  const needsName =
    selfEnrolling && cleanClaimantName(nameValue) === undefined;

  // `withInstructions` is the first claim on an event with redemption
  // instructions: one press dispenses the code and opens the steps.
  async function handleClaim(withInstructions = false) {
    if (previewMode && event) {
      if (withInstructions) {
        setPreviewRead(true);
        setReadOpen(true);
      }
      const type =
        (mustChoose && selectedType ? selectedType : event.codeTypes[0]) ||
        undefined;
      const previewCodes =
        (eligibility &&
          "previewCodes" in eligibility &&
          eligibility.previewCodes) ||
        [];
      const previewOf = (codeType: string | undefined): ClaimedCode => {
        const next =
          previewCodes.find((p) => p.codeType === codeType) ??
          (mustChoose || getsAll ? undefined : previewCodes[0]);
        return {
          code: "PREVIEW-CODE",
          codeType,
          creditAmount:
            event.codeTypeValues?.[blockKey(codeType)] ?? event.creditAmount,
          terms: next?.terms,
          expiresAt: next?.expiresAt,
        };
      };
      const codes = getsAll ? codeTypes.map(previewOf) : [previewOf(type)];
      setResult({ ok: true, ...codes[0], alreadyClaimed: false, codes });
      return;
    }
    setSubmitting(true);
    // Keep the receipt on screen while collecting a remaining code.
    setResult((current) => (current?.ok ? current : null));
    try {
      const res = await withClaimRetry(() =>
        claim({
          slug,
          codeType: mustChoose && selectedType ? selectedType : undefined,
          name: selfEnrolling ? nameValue.trim() : undefined,
          instructionsRead: withInstructions || undefined,
        }),
      );
      setResult(res);
      if (res.ok && withInstructions) setReadOpen(true);
    } catch {
      setResult({ ok: false, error: "Something went wrong. Please try again." });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDomainEmailClaim(e: React.FormEvent) {
    e.preventDefault();
    if (!event || !isDomainEmailEvent || domainSubmitting) return;
    const normalized = normalizeIdentityKey("email", domainEmail);
    if (!normalized || !isValidEmailAddress(normalized)) {
      setDomainError("Enter a valid email address.");
      return;
    }
    if (visibleDomains && !matchesAllowedDomain(normalized, visibleDomains)) {
      setDomainError(wrongDomainError(normalized, visibleDomains));
      return;
    }
    setDomainError(null);
    setDomainSubmitting(true);
    try {
      const res = await withClaimRetry(() =>
        claimByDomainEmail({
          slug,
          email: normalized,
          codeType: mustChoose && selectedType ? selectedType : undefined,
        }),
      );
      if (!res.ok) {
        setDomainError(res.error);
        return;
      }
      setDomainSent({
        email: res.email,
        codeCount: res.codeCount,
      });
      toast.success(`Code emailed to ${res.email}`);
    } catch {
      setDomainError("Something went wrong. Please try again.");
    } finally {
      setDomainSubmitting(false);
    }
  }

  // `slot` identifies the button, since preview codes share one placeholder.
  async function copyCode(code: string, slot: string) {
    const ok = await copyText(code);
    if (!ok) {
      toast.error("Couldn't copy automatically", {
        description: "Select the code and copy it manually.",
      });
      return;
    }
    setCopied(slot);
    toast.success("Code copied to clipboard");
    setTimeout(
      () => setCopied((current) => (current === slot ? null : current)),
      2000,
    );
  }

  async function handleShare(codes: ClaimedCode[]) {
    if (!event) return;
    const payload = formatShareCodeText({
      eventName: event.name,
      eventSlug: slug,
      codes,
      origin: origin || undefined,
    });
    const outcome = await shareCode(payload);
    if (outcome === "copied") {
      toast.success("Code details copied to clipboard");
    } else if (outcome === "failed") {
      toast.error("Couldn't share or copy automatically", {
        description: "Select the code and copy it manually.",
      });
    }
  }

  return (
    <div className="flex min-h-screen flex-col">
      <SiteHeader width="card" />
      <main
        id="main-content"
        className="relative flex flex-1 items-center justify-center px-4 py-10 sm:px-6 sm:py-16"
      >
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 bg-dotgrid [mask-image:radial-gradient(ellipse_60%_60%_at_50%_45%,black,transparent)]"
        />
        <div className="relative w-full max-w-md">
          {previewMode ? (
            <Alert className="mb-4">
              <Eye />
              <AlertTitle>
                {event?.unpublished
                  ? "Admin preview (unpublished): only admins can view this page. No code is dispensed."
                  : "Admin preview: you\u2019re seeing this as an eligible attendee. No code is dispensed."}
              </AlertTitle>
            </Alert>
          ) : event?.viewerIsAdmin ? (
            <Alert className="mb-4">
              <ShieldCheck />
              <AlertTitle className="flex items-center justify-between gap-3">
                <span>
                  {event.unpublished
                    ? "This event is unpublished — only admins can see this page"
                    : "You\u2019re an admin for this event"}
                </span>
                <Link
                  href={`/admin/events/${event._id}`}
                  className="shrink-0 font-medium underline underline-offset-4 hover:text-foreground"
                >
                  Manage
                </Link>
              </AlertTitle>
            </Alert>
          ) : null}
          {event === undefined ? (
            <Skeleton className="h-80 rounded-xl" />
          ) : event === null ? (
            <Empty className="border border-dashed border-border-strong py-16">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <SearchX />
                </EmptyMedia>
                <EmptyTitle>Event not found</EmptyTitle>
                <EmptyDescription>
                  There is no event at <span className="font-mono">/{slug}</span>.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : result?.ok && receiptCodes.length > 0 ? (
            <Receipt
              eventName={event.name}
              instructions={event.claimInstructions}
              contactEmail={event.contactEmail}
              codes={receiptCodes}
              alreadyClaimed={result.alreadyClaimed}
              emailedTo={result.emailedTo}
              pendingTypes={pendingTypes}
              collecting={submitting}
              onCollect={() => handleClaim()}
              copied={copied}
              onCopy={copyCode}
              onShare={handleShare}
            />
          ) : eligibility?.eligible && eligibility.claimed ? (
            <Receipt
              eventName={event.name}
              instructions={event.claimInstructions}
              contactEmail={event.contactEmail}
              codes={
                // Absent only while an older backend is still being replaced.
                (eligibility.claimedCodes as ClaimedCode[] | undefined) ?? [
                  eligibility.claimed,
                ]
              }
              alreadyClaimed
              pendingTypes={pendingTypes}
              collecting={submitting}
              onCollect={() => handleClaim()}
              copied={copied}
              onCopy={copyCode}
              onShare={handleShare}
            />
          ) : !signedIn && domainSent ? (
            <DomainEmailSentCard
              eventName={event.name}
              email={domainSent.email}
              codeCount={domainSent.codeCount}
              instructions={event.claimInstructions}
              contactEmail={event.contactEmail}
              returnUrl={returnUrl}
              onReset={() => {
                setDomainSent(null);
                setDomainEmail("");
                setDomainError(null);
              }}
            />
          ) : (
            <div className="perspective-distant">
              <div
                className={cn(
                  "grid transition-transform duration-700 ease-[cubic-bezier(0.32,0.72,0,1)] transform-3d motion-reduce:transition-none",
                  showQr && "rotate-y-180",
                )}
              >
            <Card
              inert={showQr || undefined}
              className="gap-0 py-0 backface-hidden [grid-area:1/1] [--card-spacing:--spacing(6)] sm:[--card-spacing:--spacing(8)]"
            >
              <CardHeader className="gap-4 pt-(--card-spacing)">
                <div className="flex items-start justify-between gap-3">
                  <CardTitle className="min-w-0 font-heading text-3xl font-semibold tracking-[-0.02em] text-balance wrap-anywhere">
                    {event.name}
                  </CardTitle>
                  <Button
                    ref={qrTriggerRef}
                    variant="ghost"
                    size="icon"
                    className="-mt-1 -mr-2 shrink-0 text-muted-foreground"
                    onClick={() => setShowQr(true)}
                    aria-label="Show event QR code"
                    title="Show event QR code"
                  >
                    <QrCode />
                  </Button>
                </div>
                {event.description ? (
                  <CardDescription>
                    <MarkdownText
                      value={event.description}
                      className="gap-2 text-muted-foreground"
                    />
                  </CardDescription>
                ) : null}
                {event.eventDate ? (
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
                    {event.eventDate ? (
                      <span className="flex items-center gap-1.5 tabular-nums">
                        <CalendarDays className="size-3.5" aria-hidden />
                        {formatEventDateRange(event.eventDate, event.eventEndDate)}
                        {isEventLive(event.eventDate, event.eventEndDate) ||
                        eventCountdownLabel(event.eventDate) ? (
                          isEventLive(event.eventDate, event.eventEndDate) ? (
                            <Badge variant="secondary" className="gap-1.5">
                              <span
                                className="size-1.5 animate-pulse rounded-full bg-brand motion-reduce:animate-none"
                                aria-hidden
                              />
                              Live now
                            </Badge>
                          ) : (
                            <Badge variant="secondary">
                              {eventCountdownLabel(event.eventDate)}
                            </Badge>
                          )
                        ) : null}
                      </span>
                    ) : null}
                  </div>
                ) : null}
              </CardHeader>
              <CardContent className="py-(--card-spacing)">
                {!authReady ? (
                  <div className="flex flex-col gap-3">
                    <Skeleton className="h-12 rounded-md" />
                    <Skeleton className="h-10 rounded-lg" />
                  </div>
                ) : !signedIn ? (
                  isDomainEmailEvent && !event.soldOut ? (
                    <div className="flex flex-col gap-5">
                      <SignInHint
                        identity="email"
                        domainRestricted={isDomainRestricted}
                        allowedDomains={visibleDomains}
                        message={event.signInMessage}
                      />
                      {singleValue ? <CodeValue summary={singleValue} /> : null}
                      {getsAll ? (
                        <IncludedCodes types={codeTypes} valueFor={valueFor} />
                      ) : null}
                      {mustChoose ? (
                        <fieldset className="flex flex-col gap-2">
                          <legend className="mb-2 text-xs font-medium text-muted-foreground">
                            Choose your code type
                          </legend>
                          <div className="grid grid-cols-2 gap-2">
                            {codeTypes.map((type) => {
                              const summary = valueFor(type);
                              return (
                                <Button
                                  key={type}
                                  type="button"
                                  variant="outline"
                                  aria-pressed={selectedType === type}
                                  onClick={() => setSelectedType(type)}
                                  className={cn(
                                    "h-auto min-h-10 flex-col gap-0.5 whitespace-normal py-2",
                                    selectedType === type &&
                                      "border-brand ring-1 ring-brand",
                                  )}
                                >
                                  <span>{type}</span>
                                  {summary ? (
                                    <span className="text-sm font-normal text-muted-foreground">
                                      {summary.headline}
                                    </span>
                                  ) : null}
                                  {summary?.detail ? (
                                    <span className="text-[11px] font-normal text-muted-dim">
                                      {summary.detail}
                                    </span>
                                  ) : null}
                                </Button>
                              );
                            })}
                          </div>
                        </fieldset>
                      ) : null}
                      <form
                        onSubmit={handleDomainEmailClaim}
                        className="flex flex-col gap-4"
                        noValidate
                      >
                        {domainError ? (
                          <Alert variant="destructive">
                            <OctagonX />
                            <AlertTitle>{domainError}</AlertTitle>
                          </Alert>
                        ) : null}
                        <div className="flex flex-col gap-1.5">
                          <label
                            htmlFor="domain-claim-email"
                            className="text-xs font-medium text-muted-foreground"
                          >
                            Work email
                          </label>
                          <Input
                            id="domain-claim-email"
                            type="email"
                            inputMode="email"
                            autoComplete="email"
                            required
                            value={domainEmail}
                            onChange={(e) => {
                              setDomainEmail(e.target.value);
                              if (domainError) setDomainError(null);
                            }}
                            placeholder={
                              visibleDomains
                                ? `you@${visibleDomains[0]}`
                                : "you@company.com"
                            }
                          />
                        </div>
                        <Button
                          type="submit"
                          variant="brand"
                          size="lg"
                          className="w-full"
                          disabled={
                            domainSubmitting ||
                            domainEmail.trim() === "" ||
                            (mustChoose && !selectedType)
                          }
                          aria-busy={domainSubmitting}
                        >
                          {domainSubmitting ? (
                            <>
                              <Spinner data-icon="inline-start" />
                              <span>
                                Sending your {getsAll ? "codes" : "code"}...
                              </span>
                            </>
                          ) : (
                            <>
                              <Mail data-icon="inline-start" />
                              <span>
                                {getsAll ? "Email my codes" : "Email my code"}
                              </span>
                            </>
                          )}
                        </Button>
                      </form>
                      <div className="border-t border-border pt-4 text-center">
                        <p className="text-sm text-muted-foreground">
                          Want to view your {getsAll ? "codes" : "code"} right
                          here?{" "}
                          <SignInButton
                            mode="redirect"
                            forceRedirectUrl={returnUrl}
                            signUpForceRedirectUrl={returnUrl}
                            withSignUp
                          >
                            <button
                              type="button"
                              className="font-medium text-foreground underline-offset-4 hover:underline"
                            >
                              {visibleDomains
                                ? `Sign in with your ${formatAllowedDomains(visibleDomains)} email`
                                : "Sign in with your work email"}
                            </button>
                          </SignInButton>
                        </p>
                      </div>
                      {event.contactEmail ? (
                        <GetInTouch
                          email={event.contactEmail}
                          eventName={event.name}
                          variant="ghost"
                          size="sm"
                          className="self-center text-muted-foreground"
                        />
                      ) : null}
                    </div>
                  ) : (
                    <div className="flex flex-col gap-4">
                      {event.soldOut ? (
                        <SoldOutNotice
                          eventName={event.name}
                          identityNoun={identityNoun}
                          signedOut
                        />
                      ) : null}
                      {!isDomainEmailEvent ? (
                        <SignInHint
                          identity={byHandle ? "x" : "email"}
                          dynamic={event.dynamic}
                          domainRestricted={isDomainRestricted}
                          allowedDomains={visibleDomains}
                          message={event.signInMessage}
                        />
                      ) : null}
                      <SignInButton
                        mode="redirect"
                        forceRedirectUrl={returnUrl}
                        signUpForceRedirectUrl={returnUrl}
                        withSignUp
                      >
                        <Button variant="brand" size="lg" className="w-full">
                          <LogIn data-icon="inline-start" />
                          {event.soldOut
                            ? "Sign in to see your code"
                            : byHandle
                              ? "Sign in with X to claim"
                              : "Sign in to claim"}
                        </Button>
                      </SignInButton>
                      <p className="text-center text-sm text-muted-foreground">
                        New here?{" "}
                        <SignUpButton
                          mode="redirect"
                          forceRedirectUrl={returnUrl}
                          signInForceRedirectUrl={returnUrl}
                        >
                          <button
                            type="button"
                            className="font-medium text-foreground underline-offset-4 hover:underline"
                          >
                            Create an account
                          </button>
                        </SignUpButton>
                      </p>
                      {event.contactEmail ? (
                        <GetInTouch
                          email={event.contactEmail}
                          eventName={event.name}
                          variant="ghost"
                          size="sm"
                          className="self-center text-muted-foreground"
                        />
                      ) : null}
                    </div>
                  )
                ) : eligibility === undefined || xPending ? (
                  <div className="flex flex-col gap-3">
                    <Skeleton className="h-12 rounded-md" />
                    <Skeleton className="h-10 rounded-lg" />
                  </div>
                ) : !eligibility.eligible ? (
                  <div className="flex flex-col gap-5">
                    <Alert variant="destructive">
                      <OctagonX />
                      <AlertTitle>
                        {eligibility.reason === "unverified"
                          ? "No verified email on your account"
                          : eligibility.reason === "no_x_account"
                            ? xSync === "done"
                              ? "No X account on your sign-in"
                              : "Couldn't check your X account"
                            : eligibility.reason === "wrong_domain"
                              ? visibleDomains
                                ? `Sign in with your ${formatAllowedDomains(visibleDomains)} email`
                                : "Use your work email"
                              : selfEnrolling
                                ? "You can't claim a code for this event"
                                : "You're not on the list for this event"}
                      </AlertTitle>
                      <AlertDescription>
                        {eligibility.reason === "unverified" ? (
                          "Sign in with the email you registered with."
                        ) : eligibility.reason === "no_x_account" ? (
                          xSync === "done"
                            ? "This event dispenses codes by X handle. Switch accounts and choose \u201cContinue with X\u201d when signing in."
                            : xSync === "not_configured"
                              ? "X sign-in isn't set up for this site yet. Ask your organizer."
                              : "Something went wrong looking up your X handle. Reload to try again."
                        ) : eligibility.reason === "wrong_domain" ? (
                          visibleDomains ? (
                            <>
                              <span className="font-medium text-foreground">
                                {eligibility.identity ?? `This ${identityNoun}`}
                              </span>{" "}
                              isn&apos;t from an allowed company domain. Switch
                              accounts and sign in with a verified{" "}
                              {formatAllowedDomains(visibleDomains)} email
                              address.
                            </>
                          ) : (
                            <>
                              <span className="font-medium text-foreground">
                                {(() => {
                                  const d = eligibility.identity
                                    ? emailDomain(eligibility.identity)
                                    : null;
                                  return d
                                    ? `@${d}`
                                    : (eligibility.identity ??
                                      "This email domain");
                                })()}
                              </span>{" "}
                              isn&apos;t on the list for this event. Switch
                              accounts and sign in with your work email.
                            </>
                          )
                        ) : selfEnrolling ? (
                          <>
                            <span className="font-medium text-foreground">
                              {eligibility.identity ?? `This ${identityNoun}`}
                            </span>{" "}
                            isn&apos;t eligible for this event.
                          </>
                        ) : (
                          <>
                            <span className="font-medium text-foreground">
                              {eligibility.identity ?? `This ${identityNoun}`}
                            </span>{" "}
                            isn&apos;t on the participant list. Sign in with
                            the {identityNoun} you registered with.
                          </>
                        )}
                      </AlertDescription>
                    </Alert>
                    {event.contactEmail ? (
                      <GetInTouch
                        email={event.contactEmail}
                        eventName={event.name}
                        variant="outline"
                        className="self-start"
                      />
                    ) : null}
                    <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
                      <span className="min-w-0 truncate">
                        Signed in as{" "}
                        <span className="text-foreground">
                          {signedInAs ?? "verified user"}
                        </span>
                      </span>
                      <SignOutButton redirectUrl={returnUrl}>
                        <Button
                          variant="ghost"
                          size="xs"
                          className="shrink-0 text-muted-foreground"
                        >
                          Switch
                        </Button>
                      </SignOutButton>
                    </div>
                  </div>
                ) : event.soldOut ? (
                  <div className="flex flex-col gap-5">
                    <SoldOutNotice
                      eventName={event.name}
                      identityNoun={identityNoun}
                    />
                    {event.contactEmail ? (
                      <GetInTouch
                        email={event.contactEmail}
                        eventName={event.name}
                        variant="outline"
                        className="self-start"
                      />
                    ) : null}
                    <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
                      <span className="min-w-0 truncate">
                        Signed in as{" "}
                        <span className="text-foreground">
                          {signedInAs ?? "verified user"}
                        </span>
                      </span>
                      <SignOutButton redirectUrl={returnUrl}>
                        <Button
                          variant="ghost"
                          size="xs"
                          className="shrink-0 text-muted-foreground"
                        >
                          Switch
                        </Button>
                      </SignOutButton>
                    </div>
                  </div>
                ) : "cooldown" in eligibility && eligibility.cooldown ? (
                  <div className="flex flex-col gap-5">
                    <Alert>
                      <Hourglass />
                      <AlertTitle>You already have credits</AlertTitle>
                      <AlertDescription>
                        You claimed codes at {eligibility.cooldown.recent}{" "}
                        events in the past {CLAIM_WINDOW_DAYS} days, so those
                        credits should already be in your Devin account.
                        Attendees can claim at up to 2 events every{" "}
                        {CLAIM_WINDOW_DAYS} days; your limit lifts on{" "}
                        {formatClaimDate(eligibility.cooldown.eligibleAt)}.
                      </AlertDescription>
                    </Alert>
                    {event.contactEmail ? (
                      <GetInTouch
                        email={event.contactEmail}
                        eventName={event.name}
                        variant="outline"
                        className="self-start"
                      />
                    ) : null}
                    <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
                      <span className="min-w-0 truncate">
                        Signed in as{" "}
                        <span className="text-foreground">
                          {signedInAs ?? "verified user"}
                        </span>
                      </span>
                      <SignOutButton redirectUrl={returnUrl}>
                        <Button
                          variant="ghost"
                          size="xs"
                          className="shrink-0 text-muted-foreground"
                        >
                          Switch
                        </Button>
                      </SignOutButton>
                    </div>
                  </div>
                ) : mustReadBeforeChoosing ? (
                  <div className="flex flex-col gap-5">
                    {codeTypes.some((type) => valueFor(type)) ? (
                      <ul className="flex flex-col gap-3">
                        {codeTypes.map((type) => {
                          const summary = valueFor(type);
                          return summary ? (
                            <li key={type}>
                              <CodeValue label={type} summary={summary} />
                            </li>
                          ) : null;
                        })}
                      </ul>
                    ) : null}
                    {event.claimMessage ? (
                      <MarkdownText
                        value={event.claimMessage}
                        className="text-base leading-relaxed text-muted-foreground"
                      />
                    ) : (
                      <p className="text-base leading-relaxed text-muted-foreground">
                        {selfEnrolling ? "You're in." : "You're on the list."}{" "}
                        Before choosing your code, take a moment to read how to
                        redeem it.
                      </p>
                    )}
                    <Dialog
                      open={chooseReadOpen}
                      onOpenChange={setChooseReadOpen}
                    >
                      <DialogTrigger
                        render={
                          <Button
                            variant="brand"
                            size="lg"
                            className="w-full"
                          />
                        }
                      >
                        <BookOpen data-icon="inline-start" />
                        Read how to redeem
                      </DialogTrigger>
                      <DialogContent className="sm:max-w-md">
                        <DialogHeader>
                          <DialogTitle className="font-heading tracking-tight">
                            How to redeem your code
                          </DialogTitle>
                          <DialogDescription>
                            Read these before choosing your code. You can copy
                            them to keep for later.
                          </DialogDescription>
                        </DialogHeader>
                        <RedemptionInstructions
                          value={event.claimInstructions ?? ""}
                        />
                        <Button
                          variant="brand"
                          size="lg"
                          className="w-full"
                          disabled={confirmingRead}
                          aria-busy={confirmingRead}
                          onClick={handleConfirmRead}
                        >
                          {confirmingRead ? (
                            <Spinner data-icon="inline-start" />
                          ) : (
                            <Check data-icon="inline-start" />
                          )}
                          Got it, choose my code
                        </Button>
                      </DialogContent>
                    </Dialog>
                    {event.contactEmail ? (
                      <GetInTouch
                        email={event.contactEmail}
                        eventName={event.name}
                        variant="ghost"
                        size="sm"
                        className="self-center text-muted-foreground"
                      />
                    ) : null}
                    <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
                      <span className="min-w-0 truncate">
                        Signed in as{" "}
                        <span className="text-foreground">
                          {signedInAs ?? "verified user"}
                        </span>
                      </span>
                      <SignOutButton redirectUrl={returnUrl}>
                        <Button
                          variant="ghost"
                          size="xs"
                          className="shrink-0 text-muted-foreground"
                        >
                          Switch
                        </Button>
                      </SignOutButton>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col gap-5">
                    {result && !result.ok ? (
                      <Alert variant="destructive">
                        <OctagonX />
                        <AlertTitle>{result.error}</AlertTitle>
                      </Alert>
                    ) : null}
                    {singleValue ? <CodeValue summary={singleValue} /> : null}
                    {getsAll ? (
                      <IncludedCodes types={codeTypes} valueFor={valueFor} />
                    ) : null}
                    {mustReadInstructions ? (
                      event.claimMessage ? (
                        <MarkdownText
                          value={event.claimMessage}
                          className="text-base leading-relaxed text-muted-foreground"
                        />
                      ) : (
                        <p className="text-base leading-relaxed text-muted-foreground">
                          {selfEnrolling ? "You're in." : "You're on the list."}{" "}
                          Your {getsAll ? "codes are" : "code is"} dispensed as
                          soon as you open the redemption steps.
                        </p>
                      )
                    ) : event.claimMessage && !event.claimInstructions ? (
                      <MarkdownText
                        value={event.claimMessage}
                        className="text-base leading-relaxed text-muted-foreground"
                      />
                    ) : null}
                    {mustChoose ? (
                      <fieldset className="flex flex-col gap-2">
                        <legend className="mb-2 text-xs font-medium text-muted-foreground">
                          Choose your code type
                        </legend>
                        <div className="grid grid-cols-2 gap-2">
                          {codeTypes.map((type) => {
                            const summary = valueFor(type);
                            return (
                              <Button
                                key={type}
                                type="button"
                                variant="outline"
                                aria-pressed={selectedType === type}
                                onClick={() => setSelectedType(type)}
                                className={cn(
                                  "h-auto min-h-10 flex-col gap-0.5 whitespace-normal py-2",
                                  selectedType === type &&
                                    "border-brand ring-1 ring-brand",
                                )}
                              >
                                <span>{type}</span>
                                {summary ? (
                                  <span className="text-sm font-normal text-muted-foreground">
                                    {summary.headline}
                                  </span>
                                ) : null}
                                {summary?.detail ? (
                                  <span className="text-[11px] font-normal text-muted-dim">
                                    {summary.detail}
                                  </span>
                                ) : null}
                              </Button>
                            );
                          })}
                        </div>
                      </fieldset>
                    ) : null}
                    {selfEnrolling ? (
                      <div className="flex flex-col gap-1.5">
                        <label
                          htmlFor="claimant-name"
                          className="text-xs font-medium text-muted-foreground"
                        >
                          Your name
                        </label>
                        <Input
                          id="claimant-name"
                          autoComplete="name"
                          required
                          maxLength={MAX_CLAIMANT_NAME}
                          value={nameValue}
                          onChange={(e) => setClaimantName(e.target.value)}
                          placeholder="First and last name"
                        />
                        <p className="text-xs text-muted-foreground">
                          Required so the organizers know who claimed each
                          code.
                        </p>
                      </div>
                    ) : null}
                    <Button
                      variant="brand"
                      size="lg"
                      disabled={
                        submitting || (mustChoose && !selectedType) || needsName
                      }
                      className="w-full"
                      onClick={() => handleClaim(mustReadInstructions)}
                      aria-busy={submitting}
                      aria-live="polite"
                    >
                      {submitting ? (
                        <>
                          <Spinner data-icon="inline-start" />
                          <span>Checking the list...</span>
                        </>
                      ) : mustReadInstructions ? (
                        <>
                          <BookOpen data-icon="inline-start" />
                          <span>Read how to redeem</span>
                        </>
                      ) : getsAll ? (
                        <span>Dispense my codes</span>
                      ) : (
                        <span>Dispense my code</span>
                      )}
                    </Button>
                    <div className="flex flex-col gap-2">
                      {event.claimInstructions && !mustReadInstructions ? (
                        <RedeemInstructionsDialog
                          eventName={event.name}
                          instructions={event.claimInstructions}
                        />
                      ) : null}
                      {mustReadInstructions ? null : (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="self-center text-muted-foreground"
                          render={<Link href="/get-started" />}
                          nativeButton={false}
                        >
                          Get started with Devin
                          <ArrowRight data-icon="inline-end" aria-hidden />
                        </Button>
                      )}
                      {event.contactEmail ? (
                        <GetInTouch
                          email={event.contactEmail}
                          eventName={event.name}
                          variant="ghost"
                          size="sm"
                          className="self-center text-muted-foreground"
                        />
                      ) : null}
                    </div>
                    <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
                      <span className="min-w-0 truncate">
                        Signed in as{" "}
                        <span className="text-foreground">
                          {signedInAs ?? "verified user"}
                        </span>
                      </span>
                      <SignOutButton redirectUrl={returnUrl}>
                        <Button
                          variant="ghost"
                          size="xs"
                          className="shrink-0 text-muted-foreground"
                        >
                          Switch
                        </Button>
                      </SignOutButton>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
            <QrPanel
              eventName={event.name}
              url={origin ? `${origin}/${slug}` : ""}
              onBack={() => setShowQr(false)}
              backButtonRef={qrBackRef}
              hidden={!showQr}
            />
              </div>
            </div>
          )}
          {event?.claimInstructions ? (
            <Dialog open={readOpen} onOpenChange={setReadOpen}>
              <DialogContent className="sm:max-w-md">
                <DialogHeader>
                  <DialogTitle className="font-heading tracking-tight">
                    How to redeem your{" "}
                    {receiptCodes.length > 1 ? "codes" : "code"}
                  </DialogTitle>
                  <DialogDescription>
                    Your {receiptCodes.length > 1 ? "codes are" : "code is"}{" "}
                    dispensed. Follow these steps to use{" "}
                    {receiptCodes.length > 1 ? "them" : "it"}; you can copy
                    them to keep for later.
                  </DialogDescription>
                </DialogHeader>
                <RedemptionInstructions value={event.claimInstructions} />
                <Button
                  variant="brand"
                  size="lg"
                  className="w-full"
                  onClick={() => setReadOpen(false)}
                >
                  <Check data-icon="inline-start" />
                  Got it, show my{" "}
                  {receiptCodes.length > 1 ? "codes" : "code"}
                </Button>
              </DialogContent>
            </Dialog>
          ) : null}
        </div>
      </main>
      <SiteFooter width="card" />
    </div>
  );
}

export function DomainEmailSentCard({
  eventName,
  email,
  codeCount,
  instructions,
  contactEmail,
  returnUrl,
  onReset,
}: {
  eventName: string;
  email: string;
  codeCount: number;
  instructions?: string;
  contactEmail?: string;
  returnUrl: string;
  onReset: () => void;
}) {
  const plural = codeCount > 1;
  return (
    <Card
      className="gap-0 py-0 [--card-spacing:--spacing(6)] sm:[--card-spacing:--spacing(8)]"
      role="status"
    >
      <CardHeader className="gap-3 pt-(--card-spacing)">
        <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-brand">
          <MailCheck className="size-4 shrink-0" aria-hidden />
          <span>Code sent</span>
        </div>
        <CardTitle className="font-heading text-3xl font-semibold tracking-[-0.02em]">
          Check your inbox
        </CardTitle>
        <CardDescription className="text-base leading-relaxed text-muted-foreground">
          We sent your {plural ? "codes" : "code"} to{" "}
          <span className="font-medium text-foreground">{email}</span>. Sign in
          with this email anytime to view {plural ? "them" : "it"} here now or
          revisit {plural ? "them" : "it"} later.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 py-(--card-spacing)">
        <SignInButton
          mode="redirect"
          forceRedirectUrl={returnUrl}
          signUpForceRedirectUrl={returnUrl}
          withSignUp
        >
          <Button variant="brand" size="lg" className="w-full">
            <LogIn data-icon="inline-start" />
            Sign in to view your {plural ? "codes" : "code"}
          </Button>
        </SignInButton>
        {instructions ? (
          <RedeemInstructionsDialog
            eventName={eventName}
            instructions={instructions}
          />
        ) : null}
        <Button
          variant="outline"
          size="lg"
          className="w-full"
          render={<Link href="/get-started" />}
          nativeButton={false}
        >
          Get started with Devin
          <ArrowRight data-icon="inline-end" aria-hidden />
        </Button>
        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-muted-foreground"
            onClick={onReset}
          >
            Use a different email
          </Button>
          {contactEmail ? (
            <GetInTouch
              email={contactEmail}
              eventName={eventName}
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
            />
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

function SoldOutNotice({
  eventName,
  identityNoun,
  signedOut = false,
}: {
  eventName: string;
  identityNoun: string;
  signedOut?: boolean;
}) {
  return (
    <Alert>
      <PackageOpen />
      <AlertTitle>All codes for this event have been claimed</AlertTitle>
      <AlertDescription>
        Sorry, every code for {eventName} has already been picked up.{" "}
        {signedOut
          ? `If you already claimed one, sign in with the same ${identityNoun} and it will still be here.`
          : `If you already claimed one with a different ${identityNoun}, switch accounts and it will still be here.`}
      </AlertDescription>
    </Alert>
  );
}

function GetInTouch({
  email,
  eventName,
  variant,
  size,
  className,
}: {
  email: string;
  eventName: string;
  variant: "outline" | "ghost";
  size?: "sm" | "lg";
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const mailto = `mailto:${email}?subject=${encodeURIComponent(
    `${eventName}: question about my code`
  )}`;
  async function copy() {
    if (await copyText(email)) {
      setCopied(true);
      toast.success("Email address copied");
      setTimeout(() => setCopied(false), 2000);
    } else {
      toast.error("Couldn't copy the address");
    }
  }
  return (
    <Dialog>
      <DialogTrigger
        render={<Button variant={variant} size={size} className={className} />}
      >
        <Mail data-icon="inline-start" aria-hidden />
        Get in touch
      </DialogTrigger>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="font-heading tracking-tight">
            Get in touch
          </DialogTitle>
          <DialogDescription>
            Questions about {eventName} or your code? Email the organizers.
          </DialogDescription>
        </DialogHeader>
        <div className="rounded-lg border border-border bg-surface px-4 py-3 font-mono text-sm break-all select-all">
          {email}
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button
            variant="brand"
            className="flex-1"
            render={<a href={mailto} />}
            nativeButton={false}
          >
            <Mail data-icon="inline-start" aria-hidden />
            Open email app
          </Button>
          <Button variant="outline" className="flex-1" onClick={copy}>
            {copied ? (
              <>
                <Check data-icon="inline-start" aria-hidden />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy data-icon="inline-start" aria-hidden />
                <span>Copy address</span>
              </>
            )}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function RedeemInstructionsDialog({
  eventName,
  instructions,
}: {
  eventName: string;
  instructions: string;
}) {
  return (
    <Dialog>
      <DialogTrigger render={<Button variant="outline" size="lg" />}>
        <BookOpen data-icon="inline-start" />
        Redemption steps
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="font-heading tracking-tight">
            How to redeem your code
          </DialogTitle>
          <DialogDescription>
            Follow these steps to use your code for {eventName}.
          </DialogDescription>
        </DialogHeader>
        <RedemptionInstructions value={instructions} />
      </DialogContent>
    </Dialog>
  );
}

function QrPanel({
  eventName,
  url,
  onBack,
  backButtonRef,
  hidden,
}: {
  eventName: string;
  url: string;
  onBack: () => void;
  backButtonRef: React.Ref<HTMLButtonElement>;
  hidden: boolean;
}) {
  return (
    <Card
      inert={hidden || undefined}
      className="gap-0 rotate-y-180 py-0 backface-hidden [grid-area:1/1] [--card-spacing:--spacing(6)] sm:[--card-spacing:--spacing(8)]"
    >
      <CardHeader className="gap-2 pt-(--card-spacing)">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-2">
            <span className="eyebrow text-muted-foreground">Scan to claim</span>
            <CardTitle className="font-heading text-2xl font-semibold tracking-[-0.02em] text-balance wrap-anywhere">
              {eventName}
            </CardTitle>
          </div>
          <Button
            ref={backButtonRef}
            variant="ghost"
            size="icon"
            className="-mt-1 -mr-2 shrink-0 text-muted-foreground"
            onClick={onBack}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                onBack();
              }
            }}
            aria-label="Back to claim form"
            title="Back to claim form"
          >
            <Undo2 />
          </Button>
        </div>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col items-center justify-center gap-5 py-(--card-spacing)">
        <div className="rounded-lg border border-border bg-background p-4 text-foreground">
          {url ? (
            <QRCodeSVG
              value={url}
              size={208}
              marginSize={0}
              fgColor="currentColor"
              bgColor="transparent"
              aria-label={`QR code linking to ${url}`}
            />
          ) : (
            <Skeleton className="size-[208px]" />
          )}
        </div>
        <span className="max-w-full truncate text-xs text-muted-foreground">
          {url ? url.replace(/^https?:\/\//, "") : "\u00A0"}
        </span>
      </CardContent>
    </Card>
  );
}

function CodeValue({
  label,
  summary,
}: {
  label?: string;
  summary: { headline: string; detail?: string };
}) {
  return (
    <div className="flex flex-col gap-0.5">
      {label ? (
        <span className="text-xs font-medium text-muted-foreground">{label}</span>
      ) : null}
      <span className="font-heading text-2xl font-semibold tracking-tight tabular-nums">
        {summary.headline}
      </span>
      {summary.detail ? (
        <span className="text-sm text-muted-foreground">{summary.detail}</span>
      ) : null}
    </div>
  );
}

// What an attendee is about to receive when the event dispenses one code
// from every block.
function IncludedCodes({
  types,
  valueFor,
}: {
  types: string[];
  valueFor: (type: string) => { headline: string; detail?: string } | null;
}) {
  return (
    <div className="flex flex-col gap-2">
      <span className="text-xs font-medium text-muted-foreground">
        You get {types.length === 2 ? "both codes" : `${types.length} codes`}
      </span>
      <ul className="flex flex-col divide-y divide-border rounded-lg border border-border bg-surface">
        {types.map((type) => {
          const summary = valueFor(type);
          return (
            <li key={type} className="flex flex-col gap-0.5 px-4 py-3">
              <span className="text-xs font-medium text-muted-foreground">
                {type}
              </span>
              {summary ? (
                <span className="font-heading text-xl font-semibold tracking-tight tabular-nums">
                  {summary.headline}
                </span>
              ) : null}
              {summary?.detail ? (
                <span className="text-sm text-muted-foreground">
                  {summary.detail}
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function CopyCodeButton({
  code,
  slot,
  copied,
  onCopy,
  label = "Copy code",
  className,
}: {
  code: string;
  slot: string;
  copied: string | null;
  onCopy: (code: string, slot: string) => void;
  label?: string;
  className?: string;
}) {
  return (
    <Button
      variant="brand"
      size="lg"
      className={className}
      onClick={() => onCopy(code, slot)}
    >
      {copied === slot ? (
        <>
          <Check
            data-icon="inline-start"
            className="animate-in zoom-in-50 duration-200 motion-reduce:animate-none"
          />
          <span>Copied</span>
        </>
      ) : (
        <>
          <Copy data-icon="inline-start" />
          <span>{label}</span>
        </>
      )}
    </Button>
  );
}

function CodeExpiry({ expiresAt }: { expiresAt?: number }) {
  const expiry = codeExpiry(expiresAt);
  return expiry ? (
    <div
      className={cn(
        "mt-4 flex items-center gap-2 text-lg font-medium",
        expiry.expired ? "text-destructive" : "text-foreground"
      )}
    >
      <CalendarClock className="size-5 shrink-0" aria-hidden />
      <span>{expiry.label}</span>
    </div>
  ) : null;
}

function Receipt({
  eventName,
  instructions,
  contactEmail,
  codes,
  alreadyClaimed,
  emailedTo,
  pendingTypes,
  collecting,
  onCollect,
  copied,
  onCopy,
  onShare,
}: {
  eventName: string;
  instructions?: string;
  contactEmail?: string;
  // One code, or one per block when the event dispenses all of them.
  codes: ClaimedCode[];
  alreadyClaimed: boolean;
  emailedTo?: string;
  // Blocks the attendee has no code from yet that can dispense one now.
  pendingTypes: string[];
  collecting: boolean;
  onCollect: () => void;
  copied: string | null;
  onCopy: (code: string, slot: string) => void;
  onShare: (codes: ClaimedCode[]) => void;
}) {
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

        {alreadyClaimed ? (
          <Badge
            variant="secondary"
            className="animate-in fade-in fill-mode-both duration-500 delay-200 self-start motion-reduce:animate-none"
          >
            {single
              ? "Already claimed, here it is again"
              : "Already claimed, here they are again"}
          </Badge>
        ) : null}

        {single ? (
          <div className="animate-in fade-in slide-in-from-bottom-2 fill-mode-both duration-500 delay-300 py-2 motion-reduce:animate-none">
            <div className="text-xs text-muted-dim">
              {single.codeType
                ? `Your “${single.codeType}” code`
                : "Your credit code"}
            </div>
            <div
              translate="no"
              className="notranslate mt-2 font-mono text-3xl font-medium tracking-[0.06em] break-all select-all sm:text-4xl"
            >
              {single.code}
            </div>
            <CodeExpiry expiresAt={single.expiresAt} />
          </div>
        ) : (
          <ol className="animate-in fade-in slide-in-from-bottom-2 fill-mode-both duration-500 delay-300 flex flex-col gap-4 motion-reduce:animate-none">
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
                    <div
                      translate="no"
                      className="notranslate font-mono text-2xl font-medium tracking-[0.06em] break-all select-all sm:text-3xl"
                    >
                      {item.code}
                    </div>
                    <CodeExpiry expiresAt={item.expiresAt} />
                  </div>
                  <CopyCodeButton
                    code={item.code}
                    slot={`${index}-${item.code}`}
                    copied={copied}
                    onCopy={onCopy}
                    label={
                      item.codeType ? `Copy ${item.codeType} code` : "Copy code"
                    }
                  />
                </li>
              );
            })}
          </ol>
        )}

        {pendingTypes.length > 0 ? (
          <Alert>
            <PackageOpen />
            <AlertTitle>
              {pendingTypes.length === 1 && pendingTypes[0]
                ? `Your “${pendingTypes[0]}” code is ready`
                : "More codes are ready for you"}
            </AlertTitle>
            <AlertDescription className="flex flex-col items-start gap-3">
              <span>
                This event gives you a code from each set, and one was not
                available when you claimed.
              </span>
              <Button
                variant="brand"
                size="sm"
                onClick={onCollect}
                disabled={collecting}
                aria-busy={collecting}
              >
                {collecting ? <Spinner data-icon="inline-start" /> : null}
                <span>Dispense it now</span>
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}

        {emailedTo ? (
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <Mail className="size-3.5 shrink-0" aria-hidden />
            <span>Sent a copy to {emailedTo}</span>
          </p>
        ) : null}

        <div className="animate-in fade-in slide-in-from-bottom-2 fill-mode-both duration-500 delay-[450ms] flex flex-col gap-2 motion-reduce:animate-none">
          {single ? (
            <div className="flex flex-col gap-2 sm:flex-row">
              <CopyCodeButton
                code={single.code}
                slot={`single-${single.code}`}
                copied={copied}
                onCopy={onCopy}
                className="sm:flex-1"
              />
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
          {instructions ? (
            <RedeemInstructionsDialog
              eventName={eventName}
              instructions={instructions}
            />
          ) : null}
          <Button
            variant="outline"
            render={<Link href="/get-started" />}
            nativeButton={false}
          >
            Get started with Devin
            <ArrowRight data-icon="inline-end" aria-hidden />
          </Button>
          {contactEmail ? (
            <GetInTouch
              email={contactEmail}
              eventName={eventName}
              variant="ghost"
              size="sm"
              className="self-center text-muted-foreground"
            />
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            className="self-center text-muted-foreground"
            render={<Link href="/my-codes" />}
            nativeButton={false}
          >
            View all my codes
            <ArrowUpRight data-icon="inline-end" aria-hidden />
          </Button>
        </div>

        <div
          aria-hidden
          className="animate-in fade-in fill-mode-both duration-500 delay-[550ms] flex items-center gap-4 pt-2 motion-reduce:animate-none"
        >
          <div className="h-6 flex-1 bg-[repeating-linear-gradient(90deg,var(--color-border-strong)_0_2px,transparent_2px_5px,var(--color-border-strong)_5px_6px,transparent_6px_11px)]" />
          <span className="shrink-0 font-mono text-[10px] text-muted-dim">
            NO.{codes[0].code.slice(-4).toUpperCase().padStart(4, "0")}
          </span>
        </div>
      </div>
    </div>
  );
}
