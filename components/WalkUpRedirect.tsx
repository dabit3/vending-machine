"use client";

import { useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ShieldX } from "lucide-react";
import { useConvexAuth, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { buttonVariants } from "@/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export default function WalkUpRedirect({ id }: { id: Id<"events"> }) {
  const router = useRouter();
  const { isAuthenticated } = useConvexAuth();
  const eventAccess = useQuery(
    api.admins.canManageEvent,
    isAuthenticated ? { eventId: id } : "skip",
  );
  const canManage = isAuthenticated && eventAccess?.allowed === true;
  const event = useQuery(api.events.get, canManage ? { id } : "skip");

  useEffect(() => {
    if (event) {
      router.replace(`/wu/${event.slug}`);
    }
  }, [event, router]);

  if (eventAccess?.invalidId) {
    return (
      <Empty className="border border-dashed border-border-strong py-16">
        <EmptyHeader>
          <EmptyDescription>Event not found.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  if (isAuthenticated && eventAccess !== undefined && !eventAccess.allowed) {
    return (
      <Empty className="border border-dashed border-border-strong py-20">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <ShieldX />
          </EmptyMedia>
          <EmptyTitle>No access to this event</EmptyTitle>
          <EmptyDescription>
            Your account isn&apos;t listed as an admin for this event. Ask a
            system admin or an organizer of this event to add your email.
          </EmptyDescription>
          <Link
            href="/admin"
            className={cn(
              buttonVariants({ variant: "outline", size: "sm" }),
              "mt-4",
            )}
          >
            Back to events
          </Link>
        </EmptyHeader>
      </Empty>
    );
  }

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
