import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Claim code",
  robots: { index: false, follow: false },
};

export default function WalkUpSelfClaimLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
