"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";

export default function WalkUpRedirect({ id }: { id: Id<"events"> }) {
  const router = useRouter();
  const event = useQuery(api.events.get, { id });

  useEffect(() => {
    if (event) {
      router.replace(`/wu/${event.slug}`);
    }
  }, [event, router]);

  if (event === null) {
    return (
      <Empty className="border border-dashed border-border-strong py-16">
        <EmptyHeader>
          <EmptyDescription>Event not found.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className="mx-auto w-full max-w-md">
      <Skeleton className="h-80 rounded-xl" />
    </div>
  );
}
