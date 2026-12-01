import type { Metadata, Viewport } from "next";
import { IBM_Plex_Mono } from "next/font/google";
import { ClerkProvider } from "@clerk/nextjs";
import ConvexClientProvider from "@/components/ConvexClientProvider";
import { ThemeProvider } from "@/components/ThemeProvider";
import { Toaster } from "@/components/ui/sonner";
import { APP_URL, getAppName } from "@/lib/app-name";
import PwaProvider from "@/components/PwaProvider";
import VersionGuard from "@/components/VersionGuard";
import "./globals.css";

const ibmPlexMono = IBM_Plex_Mono({
  variable: "--font-ibm-plex-mono",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL(APP_URL),
  applicationName: getAppName(),
  title: getAppName(),
  description: "Claim credits for hackathons, conferences, and meetups.",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: getAppName(),
  },
  formatDetection: { telephone: false },
  openGraph: {
    type: "website",
    siteName: getAppName(),
    title: getAppName(),
    description: "Sign in to claim your credits.",
  },
  twitter: {
    card: "summary_large_image",
    title: getAppName(),
    description: "Sign in to claim your credits.",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#121212",
};

// Clerk appearance: brand color + minimal overrides; Clerk adapts to the
// page background automatically.
const clerkAppearance: React.ComponentProps<typeof ClerkProvider>["appearance"] = {
  variables: {
    colorPrimary: "#467bf7",
    colorPrimaryForeground: "#121212",
    borderRadius: "0.625rem",
    fontFamily: '"General Sans", Arial, sans-serif',
  },
  options: {
    unsafe_disableDevelopmentModeWarnings: true,
  },
  elements: {
    footer: "hidden",
    userButtonPopoverFooter: "hidden",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <ClerkProvider
      appearance={clerkAppearance}
      signInUrl={process.env.NEXT_PUBLIC_CLERK_SIGN_IN_URL || "/sign-in"}
      signUpUrl={process.env.NEXT_PUBLIC_CLERK_SIGN_UP_URL || "/sign-up"}
    >
      <html
        lang="en"
        className={`${ibmPlexMono.variable} h-full overscroll-none antialiased`}
        suppressHydrationWarning
      >
        <head>
          <link rel="preconnect" href="https://api.fontshare.com" />
          <link rel="preconnect" href="https://cdn.fontshare.com" crossOrigin="anonymous" />
          <link
            rel="stylesheet"
            href="https://api.fontshare.com/v2/css?f[]=general-sans@400,500,600,700&display=swap"
          />
        </head>
        <body className="flex min-h-full flex-col overscroll-none">
          <ThemeProvider
            attribute="class"
            defaultTheme="dark"
            enableSystem
            disableTransitionOnChange
          >
            <a
              href="#main-content"
              className="fixed top-3 left-3 z-50 -translate-y-20 rounded-md bg-foreground px-3 py-2 text-sm font-medium text-background transition-transform focus:translate-y-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              Skip to content
            </a>
            <PwaProvider>
              <ConvexClientProvider>{children}</ConvexClientProvider>
              <VersionGuard />
            </PwaProvider>
            <Toaster />
          </ThemeProvider>
        </body>
      </html>
    </ClerkProvider>
  );
}
