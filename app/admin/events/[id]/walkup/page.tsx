import { redirect } from "next/navigation";
import { auth } from "@clerk/nextjs/server";
import { fetchQuery } from "convex/nextjs";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import WalkUpRedirect from "@/components/WalkUpRedirect";

export default async function LegacyWalkUpPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  let slug: string | null = null;
  try {
    const { getToken } = await auth();
    const token = await getToken({ template: "convex" });
    if (token) {
      const event = await fetchQuery(
        api.events.get,
        { id: id as Id<"events"> },
        { token },
      );
      slug = event?.slug ?? null;
    }
  } catch {
    // Fall back to client-side redirect and AdminGate error handling.
  }
  if (slug) {
    redirect(`/wu/${slug}`);
  }
  return <WalkUpRedirect id={id as Id<"events">} />;
}
