"use client";

import { useEffect } from "react";
import Link from "next/link";
import { BrandWordmark } from "@/components/BrandMark";
import { Button, buttonVariants } from "@/components/ui/button";
import { reportClientError } from "@/lib/client-error-report";
import {
  attemptDomErrorRecovery,
  isDomTamperingError,
} from "@/lib/dom-mutation-guard";
import { cn } from "@/lib/utils";

export default function AppError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  const domTampered = isDomTamperingError(error);

  useEffect(() => {
    console.error(error);
    if (domTampered && attemptDomErrorRecovery()) {
      return;
    }
    reportClientError(error, "route");
  }, [error, domTampered]);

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
