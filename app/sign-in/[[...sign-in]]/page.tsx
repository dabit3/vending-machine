import type { Metadata } from "next";
import { SignIn } from "@clerk/nextjs";
import { safeReturnPath } from "@/lib/return-url";
import SiteHeader from "@/components/SiteHeader";
import SiteFooter from "@/components/SiteFooter";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

// `redirect_url` (from proxy.ts `auth.protect()` and Clerk hops) and
// `sign_in_force_redirect_url` / `sign_up_force_redirect_url` (from
// `SignInButton` redirect mode) carry the page to return to after sign-in.
// `withSignUp` turns an unknown email into account creation instead of an
// "account not found" error.
export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{
    redirect_url?: string | string[];
    sign_in_force_redirect_url?: string | string[];
    sign_up_force_redirect_url?: string | string[];
  }>;
}) {
  const params = await searchParams;
  const returnTo =
    safeReturnPath(params.redirect_url) ??
    safeReturnPath(params.sign_in_force_redirect_url) ??
    safeReturnPath(params.sign_up_force_redirect_url);
  const isAdminReturn =
    returnTo !== undefined && /^\/(?:admin|wu)(?:[/?]|$)/.test(returnTo);
  return (
    <div className="flex min-h-screen flex-col">
      <SiteHeader showSignIn={false} />
      <main
        id="main-content"
        className="relative flex flex-1 flex-col items-center justify-center gap-8 px-4 py-10 sm:px-6 sm:py-16"
      >
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 bg-dotgrid [mask-image:radial-gradient(ellipse_60%_60%_at_50%_45%,black,transparent)]"
        />
        <div className="relative flex flex-col items-center gap-3 text-center">
          <p className="eyebrow text-muted-foreground">
            {isAdminReturn ? "Operator access" : "Welcome back"}
          </p>
          <h1 className="font-heading text-3xl font-semibold tracking-[-0.02em]">
            {isAdminReturn
              ? "Sign in to the control room"
              : "Sign in to your account"}
          </h1>
        </div>
        <div className="relative">
          <SignIn
            forceRedirectUrl={returnTo}
            signUpForceRedirectUrl={returnTo}
            withSignUp
          />
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
