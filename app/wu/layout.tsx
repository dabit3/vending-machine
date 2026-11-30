import type { Metadata } from "next";
import AdminShell from "@/components/AdminShell";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default function WalkUpLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <AdminShell minimal>{children}</AdminShell>;
}
