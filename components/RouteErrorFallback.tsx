"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, WifiOff } from "lucide-react";
import { BrandWordmark } from "@/components/BrandMark";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { reportClientError } from "@/lib/client-error-report";
import {
  attemptDomErrorRecovery,
  isDomTamperingError,
} from "@/lib/dom-mutation-guard";
import {
  type NetworkRecoveryPlan,
  advanceNetworkErrorRetry,
  clearNetworkErrorRecoveryState,
  isTransientConvexServerError,
  isTransientNetworkError,
  planNetworkErrorRecovery,
  probeNetworkConnectivity,
  retryDelaysFor,
} from "@/lib/network-error-recovery";
import { cn } from "@/lib/utils";

type NetworkPhase = "retrying" | "offline" | "exhausted";

export default function RouteErrorFallback({
  error,
  retry,
  scope = "app",
}: {
  error: Error & { digest?: string };
  retry: () => void;
  scope?: "app" | "event";
}) {
  const domTampered = isDomTamperingError(error);
  const networkError = !domTampered && isTransientNetworkError(error);
  const serverError =
    !domTampered && !networkError && isTransientConvexServerError(error);
  const recoverable = networkError || serverError;
  const [networkPhase, setNetworkPhase] = useState<NetworkPhase>("retrying");

  useEffect(() => {
    console.error(error);
    if (domTampered && attemptDomErrorRecovery()) {
      return;
    }

    if (recoverable) {
      const delays = retryDelaysFor(error);
      let cancelled = false;
      let timer: number | undefined;
      let probeController: AbortController | null = null;

      const hasWindowListeners =
        typeof window !== "undefined" &&
        typeof window.addEventListener === "function";

      const clearScheduledTimer = () => {
        if (timer !== undefined) {
          window.clearTimeout(timer);
          timer = undefined;
        }
      };

      const attemptConnectedRetry = async (resetBudget: boolean) => {
        probeController?.abort();
        const controller = new AbortController();
        probeController = controller;

        const reachable = await probeNetworkConnectivity({
          signal: controller.signal,
        });
        if (cancelled || controller.signal.aborted) return;

        if (reachable) {
          if (resetBudget) {
            clearNetworkErrorRecoveryState();
          }
          retry();
          return;
        }

        // Keep the recovery UI mounted instead of calling retry() into a dead
        // network (which causes Next.js to fall back to a hard MPA navigation).
        schedulePlan(advanceNetworkErrorRetry({ delays }));
      };

      const schedulePlan = (plan: NetworkRecoveryPlan) => {
        clearScheduledTimer();

        if (plan.action === "reload") {
          window.location.reload();
          return;
        }

        if (plan.action === "wait_online") {
          void Promise.resolve().then(() => {
            if (!cancelled) setNetworkPhase("offline");
          });
          return;
        }

        if (plan.action === "retry") {
          void Promise.resolve().then(() => {
            if (!cancelled) setNetworkPhase("retrying");
          });
          timer = window.setTimeout(() => {
            timer = undefined;
            void attemptConnectedRetry(false);
          }, plan.delayMs);
          return;
        }

        // Retries exhausted: show inline notice, keep listening for reconnect,
        // and only alert if the browser believes it is online.
        void Promise.resolve().then(() => {
          if (!cancelled) setNetworkPhase("exhausted");
        });
        if (typeof navigator === "undefined" || navigator.onLine !== false) {
          reportClientError(error, "route");
        }
      };

      const handleOnline = () => {
        clearScheduledTimer();
        clearNetworkErrorRecoveryState();
        void attemptConnectedRetry(true);
      };

      const initialPlan = planNetworkErrorRecovery(error);
      if (initialPlan.action === "reload") {
        window.location.reload();
        return;
      }

      if (hasWindowListeners) {
        window.addEventListener("online", handleOnline);
      }
      schedulePlan(initialPlan);

      return () => {
        cancelled = true;
        clearScheduledTimer();
        probeController?.abort();
        if (hasWindowListeners) {
          window.removeEventListener("online", handleOnline);
        }
      };
    }

    reportClientError(error, "route");
  }, [error, domTampered, recoverable, retry]);

  function handleManualRetry() {
    clearNetworkErrorRecoveryState();
    setNetworkPhase("retrying");
    retry();
  }

  if (recoverable) {
    const isRetrying = networkPhase === "retrying";
    const isOffline = networkPhase === "offline";

    return (
      <main
        id="main-content"
        className={cn(
          "mx-auto flex min-h-svh w-full flex-col justify-center px-6 py-16",
          scope === "event" ? "max-w-lg" : "max-w-xl"
        )}
      >
        <div className="mb-8">
          <BrandWordmark />
        </div>
        <Alert
          role={isRetrying || isOffline ? "status" : "alert"}
          className="border-border-strong"
        >
          {isRetrying ? (
            <Spinner aria-hidden />
          ) : serverError && !isOffline ? (
            <AlertTriangle aria-hidden />
          ) : (
            <WifiOff aria-hidden />
          )}
          <AlertTitle>
            {isRetrying
              ? "Reconnecting…"
              : serverError && !isOffline
                ? "Couldn\u2019t load this page"
                : "Connection interrupted"}
          </AlertTitle>
          <AlertDescription className="space-y-4">
            <p>
              {isRetrying
                ? serverError
                  ? "The server hit a temporary problem loading this page. Retrying automatically…"
                  : "Your connection was briefly interrupted. Retrying automatically…"
                : isOffline
                  ? "You appear to be offline. This page will retry automatically once you reconnect."
                  : serverError
                    ? "The server is still having trouble loading this page. Try again in a moment."
                    : "Couldn\u2019t load this page because of a network error. Check your connection and try again."}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" onClick={handleManualRetry}>
                {isRetrying ? "Try now" : "Try again"}
              </Button>
              {!isRetrying && !isOffline && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => window.location.reload()}
                >
                  Reload page
                </Button>
              )}
              <Link
                href="/"
                className={cn(buttonVariants({ variant: "ghost", size: "sm" }))}
              >
                Go home
              </Link>
            </div>
          </AlertDescription>
        </Alert>
      </main>
    );
  }

  return (
    <main
      id="main-content"
      className="mx-auto flex min-h-svh w-full max-w-xl flex-col justify-center px-6 py-16"
    >
      <div className="mb-8">
        <BrandWordmark />
      </div>
      <h1 className="text-2xl font-semibold tracking-tight text-foreground">
        {domTampered ? "Page display interrupted" : "Something went wrong"}
      </h1>
      <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
        {domTampered
          ? "A browser translator or extension changed this page while it was updating. Reload the page, or pause translation for this site."
          : "We hit an unexpected error loading this page. Try again, or head back to the home page."}
      </p>
      {error.digest && (
        <p className="mt-4 font-mono text-xs text-muted-foreground">
          Reference: {error.digest}
        </p>
      )}
      <div className="mt-6 flex flex-wrap items-center gap-3">
        {domTampered ? (
          <>
            <Button type="button" onClick={() => window.location.reload()}>
              Reload page
            </Button>
            {/* Full document navigation resets any browser-modified DOM nodes. */}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
            <a href="/" className={cn(buttonVariants({ variant: "outline" }))}>
              Go home
            </a>
          </>
        ) : (
          <>
            <Button type="button" onClick={() => retry()}>
              Try again
            </Button>
            <Link href="/" className={cn(buttonVariants({ variant: "outline" }))}>
              Go home
            </Link>
          </>
        )}
      </div>
    </main>
  );
}
