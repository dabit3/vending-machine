"use client";

import { useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  Copy,
  LogIn,
  Share2,
  Ticket,
} from "lucide-react";
import { toast } from "sonner";
import { SignInButton, SignUpButton } from "@clerk/nextjs";
import { useQuery } from "convex/react";
import { useViewerAuth } from "@/lib/use-viewer-auth";
import { api } from "@/convex/_generated/api";
import { formatEventDateRange } from "@/lib/event-date";
import { codeExpiry } from "@/lib/code-expiry";
import { copyText } from "@/lib/clipboard";
import { formatShareCodeText, shareCode } from "@/lib/share-code";
import { cn } from "@/lib/utils";
import SiteHeader from "@/components/SiteHeader";
import SiteFooter from "@/components/SiteFooter";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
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
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { codeValueSummary } from "@/lib/block-value";
import { OfflineCodesControls } from "@/components/OfflineCodes";

interface EventInfo {
  _id: string;
  name: string;
  slug: string;
  creditAmount?: string;
  eventDate?: string;
  eventEndDate?: string;
}

function eventMeta(event: EventInfo) {
  const parts: string[] = [];
  if (event.eventDate) parts.push(formatEventDateRange(event.eventDate, event.eventEndDate));
  return parts.length > 0 ? parts.join(" · ") : null;
}

// Same grid and card proportions as the loaded state, so the list doesn't
// reflow from a column into three columns once the query lands.
function CodesSkeleton() {
  return (
    <div
      className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3"
      role="status"
      aria-label="Loading your codes"
    >
      {[0, 1, 2].map((i) => (
        <div
          key={i}
          className="flex flex-col gap-4 rounded-xl border border-border bg-card p-6"
        >
          <Skeleton className="h-5 w-2/3 rounded-sm" />
          <Skeleton className="h-4 w-1/2 rounded-sm" />
          <Skeleton className="h-7 w-4/5 rounded-sm" />
          <Skeleton className="h-7 w-20 self-end rounded-md" />
        </div>
      ))}
    </div>
  );
}

export default function MyCodesPage() {
  const { authReady, signedIn, canQuery } = useViewerAuth();
  const codes = useQuery(api.codes.mine, canQuery ? {} : "skip");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  async function handleCopy(id: string, code: string) {
    const ok = await copyText(code);
    if (!ok) {
      toast.error("Couldn't copy automatically", {
        description: "Select the code and copy it manually.",
      });
      return;
    }
    setCopiedId(id);
    toast.success("Code copied to clipboard");
    setTimeout(() => setCopiedId((current) => (current === id ? null : current)), 2000);
  }

  async function handleShare(item: NonNullable<typeof codes>[number]) {
    const payload = formatShareCodeText({
      eventName: item.event?.name ?? "Try Devin",
      eventSlug: item.event?.slug,
      codes: [
        {
          code: item.code,
          codeType: item.codeType,
          creditAmount: item.event?.creditAmount,
          terms: item.terms,
          expiresAt: item.expiresAt,
        },
      ],
      origin: typeof window !== "undefined" ? window.location.origin : undefined,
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
      <SiteHeader />
      <main id="main-content" className="flex-1">
        <section className="mx-auto w-full max-w-5xl px-4 py-12 sm:px-6 sm:py-14">
          <div className="mb-10 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h1 className="font-heading text-3xl font-semibold tracking-[-0.02em]">
                My codes
              </h1>
              <p className="mt-2 text-sm text-muted-foreground">
                All the credit codes you&apos;ve claimed across events.
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              className="self-start sm:self-auto"
              render={<Link href="/get-started" />}
              nativeButton={false}
            >
              Get started with Devin
              <ArrowRight data-icon="inline-end" aria-hidden />
            </Button>
          </div>

          <OfflineCodesControls />
          {!authReady ? (
            <CodesSkeleton />
          ) : !signedIn ? (
            <Card className="mx-auto max-w-md">
              <CardHeader>
                <CardTitle>Sign in to see your codes</CardTitle>
                <CardDescription>
                  Codes are tied to your verified email address.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <SignInButton
                  mode="redirect"
                  forceRedirectUrl="/my-codes"
                  signUpForceRedirectUrl="/my-codes"
                  withSignUp
                >
                  <Button variant="brand" size="lg" className="w-full">
                    <LogIn data-icon="inline-start" />
                    Sign in
                  </Button>
                </SignInButton>
                <p className="mt-3 text-center text-sm text-muted-foreground">
                  New here?{" "}
                  <SignUpButton
                    mode="redirect"
                    forceRedirectUrl="/my-codes"
                    signInForceRedirectUrl="/my-codes"
                  >
                    <button
                      type="button"
                      className="font-medium text-foreground underline-offset-4 hover:underline"
                    >
                      Create an account
                    </button>
                  </SignUpButton>
                </p>
              </CardContent>
            </Card>
          ) : codes === undefined ? (
            <CodesSkeleton />
          ) : codes === null ? (
            <Alert variant="destructive" className="max-w-md">
              <AlertTitle>
                Your account needs a verified email address to view claimed codes.
              </AlertTitle>
            </Alert>
          ) : codes.length === 0 ? (
            <Empty className="border border-dashed border-border-strong py-16">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Ticket />
                </EmptyMedia>
                <EmptyTitle>No codes yet</EmptyTitle>
                <EmptyDescription>
                  Codes you claim will appear here.{" "}
                  <Link href="/" className="hover:text-foreground">
                    See your events
                  </Link>
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {codes.map((item) => {
                const meta = item.event ? eventMeta(item.event) : null;
                const expiry = codeExpiry(item.expiresAt);
                const value = item.event?.creditAmount
                  ? codeValueSummary(item.event.creditAmount, item.terms)
                  : null;
                return (
                  <Card key={item._id}>
                    <CardHeader>
                      <CardTitle className="font-heading text-base">
                        {item.event ? (
                          <Link
                            href={`/${item.event.slug}`}
                            className="group flex items-center gap-1.5 rounded-sm transition-colors hover:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
                          >
                            <span className="min-w-0 wrap-anywhere">
                              {item.event.name}
                            </span>
                            <ArrowUpRight
                              className="size-3.5 shrink-0 text-muted-dim transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-foreground"
                              aria-hidden
                            />
                          </Link>
                        ) : (
                          "Unknown event"
                        )}
                      </CardTitle>
                      {meta ? <CardDescription>{meta}</CardDescription> : null}
                      {value ? (
                        <CardDescription>
                          <span
                            className={cn(
                              "text-base",
                              value.detail && "font-medium text-foreground",
                            )}
                          >
                            {value.headline}
                          </span>
                          {value.detail ? (
                            <span className="block">{value.detail}</span>
                          ) : null}
                        </CardDescription>
                      ) : null}
                    </CardHeader>
                  <CardContent className="flex-1 pt-2 pb-1">
                    {item.codeType ? (
                      <Badge variant="secondary" className="mb-2 text-[10px]">
                        {item.codeType}
                      </Badge>
                    ) : null}
                    <div
                      translate="no"
                      className="notranslate font-mono text-xl font-medium tracking-[0.04em] break-all select-all"
                    >
                      {item.code}
                    </div>
                    {expiry ? (
                      <div
                        className={
                          expiry.expired
                            ? "mt-2 text-sm font-medium text-destructive"
                            : "mt-2 text-sm font-medium"
                        }
                      >
                        {expiry.label}
                      </div>
                    ) : null}
                  </CardContent>
                  <CardFooter className="justify-end gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handleShare(item)}
                    >
                      <Share2 data-icon="inline-start" />
                      <span>Share</span>
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handleCopy(item._id, item.code)}
                    >
                      {copiedId === item._id ? (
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
                          <span>Copy</span>
                        </>
                      )}
                    </Button>
                  </CardFooter>
                </Card>
              );
            })}
            </div>
          )}
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
