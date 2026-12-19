"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Ban,
  CheckCircle2,
  Clock,
  Mail,
  Pencil,
  QrCode,
  RefreshCw,
  Send,
  ShieldX,
  UserPlus,
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { toast } from "sonner";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { blockKey } from "@/convex/blockValues";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { identityLabels, normalizeIdentityKey } from "@/lib/attendee-identity";
import { formatBlockValue } from "@/lib/block-value";
import {
  CLAIM_LIMIT,
  CLAIM_WINDOW_DAYS,
  formatClaimDate,
} from "@/lib/claim-cooldown";
import { cn } from "@/lib/utils";

function subscribeNoop() {
  return () => {};
}

type DispensedSummary = {
  email: string;
  pickupToken: string;
  emailedTo?: string;
  alreadyClaimed: boolean;
  codeCount: number;
};

type PendingDispense = {
  email: string;
  codeType?: string;
};

type SelfClaimQr = {
  token: string;
  expiresAt: number;
  codeType?: string;
};

function formatCountdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export default function WalkUpClaim({ slug }: { slug: string }) {
  const { isAuthenticated } = useConvexAuth();
  const eventAccess = useQuery(
    api.admins.canManageEventBySlug,
    isAuthenticated ? { slug } : "skip",
  );
  const canManage = isAuthenticated && eventAccess?.allowed === true;
  const event = useQuery(
    api.events.getBySlugForAdmin,
    canManage ? { slug } : "skip",
  );
  const walkUpDispense = useMutation(api.claims.walkUpDispense);
  const createWalkUpToken = useMutation(api.claims.createWalkUpToken);
  const revokeWalkUpToken = useMutation(api.claims.revokeWalkUpToken);

  const [email, setEmail] = useState("");
  const [selectedType, setSelectedType] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingDispense | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [generatingQr, setGeneratingQr] = useState(false);
  const [revokingQr, setRevokingQr] = useState(false);
  const [showQr, setShowQr] = useState(false);
  const [lastDispensed, setLastDispensed] = useState<DispensedSummary | null>(
    null,
  );
  const [selfClaimQr, setSelfClaimQr] = useState<SelfClaimQr | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const selfClaimStatus = useQuery(
    api.claims.getWalkUpTokenStatus,
    canManage && showQr && selfClaimQr ? { token: selfClaimQr.token } : "skip",
  );
  const emailRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const addAnotherRef = useRef<HTMLButtonElement>(null);
  const wasShowingQr = useRef(false);
  const wasConfirming = useRef(false);
  const origin = useSyncExternalStore(
    subscribeNoop,
    () => window.location.origin,
    () => "",
  );

  useEffect(() => {
    if (!showQr || !selfClaimQr) return;
    if (
      selfClaimStatus?.status === "used" ||
      selfClaimStatus?.status === "revoked" ||
      selfClaimStatus?.status === "expired"
    ) {
      return;
    }
    const id = window.setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [showQr, selfClaimQr, selfClaimStatus?.status]);

  useEffect(() => {
    if (showQr) {
      addAnotherRef.current?.focus({ preventScroll: true });
    } else if (pending) {
      confirmRef.current?.focus({ preventScroll: true });
    } else if (wasShowingQr.current || wasConfirming.current) {
      emailRef.current?.focus({ preventScroll: true });
    }
    wasShowingQr.current = showQr;
    wasConfirming.current = pending !== null;
  }, [showQr, pending]);

  if (eventAccess?.notFound) {
    return (
      <Empty className="border border-dashed border-border-strong py-16">
        <EmptyHeader>
          <EmptyDescription>Event not found.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  if (isAuthenticated && eventAccess !== undefined && !eventAccess.allowed) {
    return (
      <Empty className="border border-dashed border-border-strong py-20">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <ShieldX />
          </EmptyMedia>
          <EmptyTitle>No access to this event</EmptyTitle>
          <EmptyDescription>
            Your account isn&apos;t listed as an admin for this event. Ask a
            system admin or an organizer of this event to add your email.
          </EmptyDescription>
          <Link
            href="/admin"
            className={cn(
              buttonVariants({ variant: "outline", size: "sm" }),
              "mt-4",
            )}
          >
            Back to events
          </Link>
        </EmptyHeader>
      </Empty>
    );
  }
  if (event === undefined) {
    return (
      <div className="mx-auto w-full max-w-xl sm:max-w-lg">
        <Skeleton className="h-96 rounded-xl" />
      </div>
    );
  }
  if (event === null) {
    return (
      <Empty className="border border-dashed border-border-strong py-16">
        <EmptyHeader>
          <EmptyDescription>Event not found.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  const eventId = event._id;
  const identity = event.identity;
  const byHandle = identity === "x";
  const labels = identityLabels(identity);
  const selectableTypes =
    event.claimMode === "one" && event.codeTypes.length > 1
      ? event.codeTypes
      : [];
  const activeCodeType =
    selectableTypes.length > 0
      ? selectedType && selectableTypes.includes(selectedType)
        ? selectedType
        : selectableTypes[0]
      : undefined;
  const pickupUrl =
    origin && lastDispensed
      ? `${origin}/pickup/${lastDispensed.pickupToken}`
      : "";
  const selfClaimUrl =
    origin && selfClaimQr ? `${origin}/claim/${selfClaimQr.token}` : "";
  const remainingSelfClaimMs = selfClaimQr
    ? Math.max(0, selfClaimQr.expiresAt - now)
    : 0;
  const effectiveSelfClaimState: "active" | "used" | "expired" | "revoked" =
    selfClaimStatus?.status === "used"
      ? "used"
      : selfClaimStatus?.status === "revoked"
        ? "revoked"
        : selfClaimStatus?.status === "expired" ||
            (selfClaimQr !== null && remainingSelfClaimMs <= 0)
          ? "expired"
          : "active";

  async function handleGenerateSelfClaimQr(codeType?: string) {
    setGeneratingQr(true);
    try {
      const replaceToken =
        selfClaimQr && effectiveSelfClaimState === "active"
          ? selfClaimQr.token
          : undefined;
      const result = await createWalkUpToken({
        eventId,
        codeType: codeType || undefined,
        replaceToken,
      });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      setLastDispensed(null);
      setSelfClaimQr({
        token: result.token,
        expiresAt: result.expiresAt,
        codeType: result.codeType,
      });
      setNow(Date.now());
      setPending(null);
      setShowQr(true);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to generate QR code",
      );
    } finally {
      setGeneratingQr(false);
    }
  }

  async function handleRevokeSelfClaimQr() {
    if (!selfClaimQr || revokingQr) return;
    setRevokingQr(true);
    try {
      const result = await revokeWalkUpToken({ token: selfClaimQr.token });
      if (result.ok) {
        toast.info("QR code revoked");
      } else if (result.reason === "already_used") {
        toast.info("This QR code was already claimed");
      }
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to revoke QR code",
      );
    } finally {
      setRevokingQr(false);
    }
  }

  function handleReview(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = normalizeIdentityKey(identity, email);
    if (!trimmed) {
      toast.error(`Enter a valid ${labels.addressNoun}`);
      return;
    }
    setPending({ email: trimmed, codeType: activeCodeType });
  }

  async function handleConfirm() {
    if (!pending) return;
    setSubmitting(true);
    try {
      const result = await walkUpDispense({
        eventId,
        email: pending.email,
        codeType: pending.codeType || undefined,
      });
      if (!result.ok) {
        if (result.reason === "blacklisted") {
          toast.error(`${result.email} is blacklisted`, {
            description: `This ${labels.noun} is on the app-wide blacklist and cannot claim a code.`,
          });
        } else if (result.reason === "blocked") {
          toast.error(`${result.email} is blocked`, {
            description: `This ${labels.noun} is blocked from claiming a code for this event.`,
          });
        } else if (result.reason === "cooldown") {
          toast.warning(
            `${result.email} already claimed at ${CLAIM_LIMIT} events in the past ${CLAIM_WINDOW_DAYS} days`,
            {
              description: `${result.added ? "They are on the list, but their" : "Their"} limit lifts on ${formatClaimDate(result.cooldownEligibleAt)} and they already have credits from those claims. To let them claim here anyway, use Allow claim under Waiting to claim again on the manage event page.`,
              duration: 10000,
            },
          );
        } else {
          toast.error(result.error);
        }
        setPending(null);
        return;
      }

      if (result.alreadyClaimed) {
        toast.info(`${result.email} already claimed a code`, {
          description: "They can scan the QR code to view it again.",
        });
      } else if (result.emailedTo) {
        toast.success(`Code emailed to ${result.emailedTo}`);
      } else {
        toast.success(`Code dispensed for ${result.email}`);
      }
      setSelfClaimQr(null);
      setLastDispensed({
        email: result.email,
        pickupToken: result.pickupToken,
        emailedTo: result.emailedTo,
        alreadyClaimed: result.alreadyClaimed,
        codeCount: result.codes.length,
      });
      setEmail("");
      setPending(null);
      setShowQr(true);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : `Failed to dispense code`,
      );
    } finally {
      setSubmitting(false);
    }
  }

  function resetToForm() {
    setShowQr(false);
    setPending(null);
  }

  return (
    <div
      className="mx-auto flex w-full max-w-xl flex-col gap-8 sm:max-w-lg sm:gap-6"
      data-prevent-auto-reload={
        pending || showQr || submitting || generatingQr ? "true" : undefined
      }
    >
      <div>
        <Button
          variant="ghost"
          size="sm"
          className="-ml-2.5 text-sm text-muted-foreground"
          render={<Link href={`/admin/events/${eventId}`} />}
          nativeButton={false}
        >
          <ArrowLeft data-icon="inline-start" />
          Manage event
        </Button>
        <h1 className="mt-3 font-heading text-4xl font-semibold tracking-[-0.02em] wrap-anywhere">
          {event.name}
        </h1>
      </div>

      <div className="perspective-distant">
        <div
          className={cn(
            "grid transition-transform duration-700 ease-[cubic-bezier(0.32,0.72,0,1)] transform-3d motion-reduce:transition-none",
            showQr && "rotate-y-180",
          )}
        >
          <Card
            inert={showQr || undefined}
            className="gap-0 py-0 backface-hidden [grid-area:1/1] [--card-spacing:--spacing(7)] sm:[--card-spacing:--spacing(8)]"
          >
            <CardHeader className="gap-2.5 pt-(--card-spacing)">
              <span className="eyebrow text-sm text-muted-foreground">
                Walk-up claim
              </span>
              <CardTitle className="font-heading text-3xl font-semibold tracking-[-0.02em]">
                {pending
                  ? "Confirm recipient"
                  : event.countDuplicateEntries
                    ? "Dispense codes"
                    : "Dispense a code"}
              </CardTitle>
              <CardDescription className="text-base leading-relaxed">
                {event.countDuplicateEntries
                  ? pending
                    ? "Double-check the recipient. Confirming dispenses all their remaining codes at once."
                    : "Each list entry earns a code. For multiple entries, confirm the recipient here or have them sign in on the event page instead of using a self-claim QR."
                  : pending
                    ? byHandle
                      ? "Double-check the handle — confirming dispenses a real code right away."
                      : "Double-check the spelling — confirming dispenses a real credit code and emails it immediately."
                    : byHandle
                      ? "Enter the attendee's X handle to dispense a code and show a one-time QR pickup page."
                      : "Enter the attendee's email address to dispense and email their code right away, plus show a one-time QR pickup page."}
              </CardDescription>
            </CardHeader>
            <CardContent className="py-(--card-spacing)">
              {event.soldOut ? (
                <Alert className="mb-5">
                  <AlertDescription className="text-sm">
                    No open codes remain in this event. Attendees who already
                    claimed can still get a fresh pickup QR.
                  </AlertDescription>
                </Alert>
              ) : null}

              {pending ? (
                <div
                  className="flex flex-col gap-5"
                  onKeyDown={(e) => {
                    if (e.key === "Escape" && !submitting) {
                      e.preventDefault();
                      setPending(null);
                    }
                  }}
                >
                  <div className="rounded-xl border border-border bg-muted/40 px-5 py-4">
                    <div className="text-sm text-muted-foreground">
                      {byHandle ? "X handle" : "Email address"}
                    </div>
                    <div className="mt-1.5 font-mono text-xl font-semibold break-all">
                      {pending.email}
                    </div>
                    {pending.codeType ? (
                      <div className="mt-3 text-sm text-muted-foreground">
                        Code set:{" "}
                        <span className="font-medium text-foreground">
                          {pending.codeType}
                        </span>
                      </div>
                    ) : null}
                  </div>
                  <div className="flex flex-col gap-3">
                    <Button
                      ref={confirmRef}
                      type="button"
                      size="lg"
                      className="h-14 w-full text-base sm:h-12 [&_svg:not([class*='size-'])]:size-5 sm:[&_svg:not([class*='size-'])]:size-4"
                      disabled={submitting}
                      aria-busy={submitting}
                      onClick={handleConfirm}
                    >
                      {submitting ? (
                        <>
                          <Spinner data-icon="inline-start" />
                          {byHandle ? "Dispensing..." : "Sending..."}
                        </>
                      ) : (
                        <>
                          <Send data-icon="inline-start" />
                          {event.countDuplicateEntries
                            ? "Confirm & dispense codes"
                            : byHandle
                              ? "Confirm & dispense code"
                              : "Confirm & send code"}
                        </>
                      )}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="lg"
                      className="h-14 w-full text-base sm:h-12 [&_svg:not([class*='size-'])]:size-5 sm:[&_svg:not([class*='size-'])]:size-4"
                      disabled={submitting}
                      onClick={() => setPending(null)}
                    >
                      <Pencil data-icon="inline-start" />
                      Edit {labels.noun}
                    </Button>
                  </div>
                </div>
              ) : (
                <form onSubmit={handleReview} className="flex flex-col gap-5">
                  <Input
                    ref={emailRef}
                    type={byHandle ? "text" : "email"}
                    required
                    aria-label={`Attendee ${labels.noun}`}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder={labels.inputPlaceholder}
                    className="h-16 px-4 text-xl sm:h-14 md:text-xl"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                  />
                  {selectableTypes.length > 0 ? (
                    <div className="flex flex-col gap-2.5">
                      <span className="text-sm font-medium text-muted-foreground">
                        Code set
                      </span>
                      <div
                        role="radiogroup"
                        aria-label="Code set"
                        className="grid grid-cols-1 gap-2.5"
                      >
                        {selectableTypes.map((typeKey, index) => {
                          const selected = activeCodeType === typeKey;
                          const rawValue =
                            event.codeTypeValues?.[blockKey(typeKey)];
                          const valueLabel = rawValue
                            ? formatBlockValue(rawValue)
                            : undefined;
                          return (
                            <button
                              key={typeKey || "__unnamed__"}
                              type="button"
                              role="radio"
                              aria-checked={selected}
                              tabIndex={selected ? 0 : -1}
                              onClick={() => setSelectedType(typeKey)}
                              onKeyDown={(e) => {
                                let nextIndex: number | null = null;
                                if (
                                  e.key === "ArrowDown" ||
                                  e.key === "ArrowRight"
                                ) {
                                  nextIndex =
                                    (index + 1) % selectableTypes.length;
                                } else if (
                                  e.key === "ArrowUp" ||
                                  e.key === "ArrowLeft"
                                ) {
                                  nextIndex =
                                    (index - 1 + selectableTypes.length) %
                                    selectableTypes.length;
                                }
                                if (nextIndex === null) return;
                                e.preventDefault();
                                setSelectedType(selectableTypes[nextIndex]);
                                const radios =
                                  e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
                                    '[role="radio"]',
                                  );
                                radios?.[nextIndex]?.focus();
                              }}
                              className={cn(
                                "flex items-center justify-between rounded-xl border px-4 py-3.5 text-left text-base transition-colors sm:py-3",
                                selected
                                  ? "border-foreground bg-muted/60 font-medium text-foreground"
                                  : "border-border text-muted-foreground hover:border-border-strong hover:text-foreground",
                              )}
                            >
                              <span className="truncate">
                                {typeKey || "General"}
                              </span>
                              {valueLabel ? (
                                <span className="ml-3 shrink-0 text-sm text-muted-foreground">
                                  {valueLabel}
                                </span>
                              ) : null}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}
                  <Button
                    type="submit"
                    size="lg"
                    className="h-14 w-full text-base sm:h-12 [&_svg:not([class*='size-'])]:size-5 sm:[&_svg:not([class*='size-'])]:size-4"
                    disabled={!email.trim()}
                  >
                    <UserPlus data-icon="inline-start" />
                    Continue
                  </Button>
                  <div className="relative flex items-center py-1">
                    <div className="flex-1 border-t border-border" />
                    <span className="px-3 text-xs uppercase tracking-wider text-muted-foreground">
                      or let attendee scan
                    </span>
                    <div className="flex-1 border-t border-border" />
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="lg"
                    className="h-14 w-full text-base sm:h-12 [&_svg:not([class*='size-'])]:size-5 sm:[&_svg:not([class*='size-'])]:size-4"
                    disabled={event.soldOut || generatingQr}
                    aria-busy={generatingQr}
                    onClick={() => handleGenerateSelfClaimQr(activeCodeType)}
                  >
                    {generatingQr ? (
                      <>
                        <Spinner data-icon="inline-start" />
                        Generating QR...
                      </>
                    ) : (
                      <>
                        <QrCode data-icon="inline-start" />
                        Show one-time claim QR
                      </>
                    )}
                  </Button>
                </form>
              )}
            </CardContent>
          </Card>

          <Card
            inert={!showQr || undefined}
            className="gap-0 rotate-y-180 py-0 backface-hidden [grid-area:1/1] [--card-spacing:--spacing(7)] sm:[--card-spacing:--spacing(8)]"
          >
            {selfClaimQr ? (
              <>
                <CardHeader className="gap-2.5 pt-(--card-spacing)">
                  <span className="eyebrow text-sm text-muted-foreground">
                    One-time self-claim
                  </span>
                  <CardTitle className="font-heading text-3xl font-semibold tracking-[-0.02em] text-balance">
                    {event.name}
                  </CardTitle>
                  <CardDescription className="text-base leading-relaxed">
                    {effectiveSelfClaimState === "used"
                      ? "This QR code has been used and can no longer be scanned."
                      : effectiveSelfClaimState === "revoked"
                        ? "This QR code was revoked and can no longer be used."
                        : effectiveSelfClaimState === "expired"
                          ? "This QR code expired without being claimed."
                          : byHandle
                            ? "Have the attendee scan to enter their X handle and claim a code."
                            : "Have the attendee scan to enter their email and claim a code."}
                  </CardDescription>
                  {selfClaimQr.codeType ? (
                    <div className="text-sm text-muted-foreground">
                      Code set:{" "}
                      <span className="font-medium text-foreground">
                        {selfClaimQr.codeType}
                      </span>
                    </div>
                  ) : null}
                </CardHeader>
                <CardContent className="flex flex-col items-center gap-6 py-(--card-spacing)">
                  {effectiveSelfClaimState === "used" ? (
                    <div className="flex w-full flex-col items-center gap-3 rounded-xl border border-border bg-muted/40 px-6 py-8 text-center">
                      <CheckCircle2
                        className="size-10 text-emerald-600 dark:text-emerald-400"
                        aria-hidden
                      />
                      <div className="text-lg font-semibold">
                        Code claimed
                      </div>
                      {selfClaimStatus?.claimedBy ? (
                        <div className="font-mono text-base break-all text-foreground">
                          {selfClaimStatus.claimedBy}
                        </div>
                      ) : null}
                      <p className="text-sm text-muted-foreground">
                        {byHandle
                          ? "Code shown on their phone. QR code invalidated."
                          : "Code shown on their phone and emailed. QR code invalidated."}
                      </p>
                    </div>
                  ) : effectiveSelfClaimState === "expired" ||
                    effectiveSelfClaimState === "revoked" ? (
                    <div className="flex w-full flex-col items-center gap-3 rounded-xl border border-dashed border-border-strong bg-muted/30 px-6 py-8 text-center">
                      {effectiveSelfClaimState === "revoked" ? (
                        <Ban
                          className="size-10 text-muted-foreground"
                          aria-hidden
                        />
                      ) : (
                        <Clock
                          className="size-10 text-muted-foreground"
                          aria-hidden
                        />
                      )}
                      <div className="text-lg font-semibold">
                        {effectiveSelfClaimState === "revoked"
                          ? "QR code revoked"
                          : "QR code expired"}
                      </div>
                      <p className="text-sm text-muted-foreground">
                        Generate a fresh one-time QR code for the next attendee.
                      </p>
                    </div>
                  ) : (
                    <>
                      <div className="w-full max-w-[302px] rounded-xl border border-border bg-background p-5 text-foreground sm:max-w-[282px]">
                        {selfClaimUrl ? (
                          <QRCodeSVG
                            value={selfClaimUrl}
                            size={260}
                            marginSize={0}
                            fgColor="currentColor"
                            bgColor="transparent"
                            className="h-auto w-full"
                            aria-label="One-time QR code for attendee self-claim"
                          />
                        ) : (
                          <Skeleton className="aspect-square w-full" />
                        )}
                      </div>
                      <div className="flex flex-col items-center gap-1.5 text-center text-sm text-muted-foreground">
                        <span>
                          Single-use link · expires in{" "}
                          <span className="font-mono font-medium text-foreground">
                            {formatCountdown(remainingSelfClaimMs)}
                          </span>
                        </span>
                        <span>Waiting for attendee to claim…</span>
                      </div>
                    </>
                  )}
                  <div className="flex w-full flex-col gap-3">
                    <Button
                      ref={addAnotherRef}
                      variant={
                        effectiveSelfClaimState === "active"
                          ? "secondary"
                          : "default"
                      }
                      size="lg"
                      className="h-14 w-full text-base sm:h-12 [&_svg:not([class*='size-'])]:size-5 sm:[&_svg:not([class*='size-'])]:size-4"
                      disabled={event.soldOut || generatingQr}
                      aria-busy={generatingQr}
                      onClick={() =>
                        handleGenerateSelfClaimQr(selfClaimQr.codeType)
                      }
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.preventDefault();
                          resetToForm();
                        }
                      }}
                    >
                      {generatingQr ? (
                        <>
                          <Spinner data-icon="inline-start" />
                          Generating QR...
                        </>
                      ) : (
                        <>
                          <RefreshCw data-icon="inline-start" />
                          {effectiveSelfClaimState === "used"
                            ? "Generate next QR"
                            : "Generate new QR"}
                        </>
                      )}
                    </Button>
                    <div className="flex gap-3">
                      <Button
                        type="button"
                        variant="outline"
                        size="lg"
                        className="h-12 flex-1 text-base [&_svg:not([class*='size-'])]:size-4"
                        onClick={resetToForm}
                      >
                        <ArrowLeft data-icon="inline-start" />
                        Back to walk-up
                      </Button>
                      {effectiveSelfClaimState === "active" ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="lg"
                          className="h-12 text-base [&_svg:not([class*='size-'])]:size-4"
                          disabled={revokingQr}
                          onClick={handleRevokeSelfClaimQr}
                        >
                          <Ban data-icon="inline-start" />
                          {revokingQr ? "Revoking..." : "Revoke"}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </CardContent>
              </>
            ) : (
              <>
                <CardHeader className="gap-2.5 pt-(--card-spacing)">
                  <span className="eyebrow text-sm text-muted-foreground">
                    Scan to pick up
                  </span>
                  <CardTitle className="font-heading text-3xl font-semibold tracking-[-0.02em] text-balance">
                    {event.name}
                  </CardTitle>
                  {lastDispensed ? (
                    <CardDescription className="text-base leading-relaxed">
                      {lastDispensed.alreadyClaimed
                        ? `${lastDispensed.email} already claimed ${lastDispensed.codeCount === 1 ? "a code" : "codes"}. Scan to view it on their phone.`
                        : lastDispensed.emailedTo
                          ? `Emailed to ${lastDispensed.emailedTo}. Scan for instant pickup on their phone.`
                          : `Code dispensed for ${lastDispensed.email}. Scan for instant pickup on their phone.`}
                    </CardDescription>
                  ) : null}
                </CardHeader>
                <CardContent className="flex flex-col items-center gap-6 py-(--card-spacing)">
                  <div className="w-full max-w-[302px] rounded-xl border border-border bg-background p-5 text-foreground sm:max-w-[282px]">
                    {pickupUrl ? (
                      <QRCodeSVG
                        value={pickupUrl}
                        size={260}
                        marginSize={0}
                        fgColor="currentColor"
                        bgColor="transparent"
                        className="h-auto w-full"
                        aria-label="One-time QR code for attendee pickup"
                      />
                    ) : (
                      <Skeleton className="aspect-square w-full" />
                    )}
                  </div>
                  <div className="flex flex-col items-center gap-1.5 text-center text-sm text-muted-foreground">
                    <span>One-time pickup link · no sign-in required</span>
                    {lastDispensed?.emailedTo ? (
                      <span className="inline-flex items-center gap-2">
                        <Mail className="size-4 shrink-0" aria-hidden />
                        Copy sent to {lastDispensed.emailedTo}
                      </span>
                    ) : null}
                  </div>
                  <Button
                    ref={addAnotherRef}
                    variant="secondary"
                    size="lg"
                    className="h-14 w-full text-base sm:h-12 [&_svg:not([class*='size-'])]:size-5 sm:[&_svg:not([class*='size-'])]:size-4"
                    onClick={resetToForm}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        e.preventDefault();
                        resetToForm();
                      }
                    }}
                  >
                    <UserPlus data-icon="inline-start" />
                    Add another attendee
                  </Button>
                </CardContent>
              </>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
