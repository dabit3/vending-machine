import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Code pickup",
  robots: { index: false, follow: false },
};

export default function PickupLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
