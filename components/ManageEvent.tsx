"use client";

import {
  Component,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ArrowUpRight,
  Ban,
  Check,
  Download,
  Eye,
  EyeOff,
  Globe,
  Hourglass,
  Inbox,
  Lock,
  Mail,
  Plus,
  Pencil,
  QrCode,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  ShieldX,
  Ticket,
  Trash2,
  UserMinus,
  Undo2,
  Upload,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { useConvex, useConvexAuth, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import * as optimistic from "@/lib/admin-optimistic";
import { AdminDialogAction as AlertDialogAction } from "@/components/AdminDialogAction";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import {
  blockKey,
  isArchivedType,
} from "@/convex/blockValues";
import { blockTermsSummary } from "@/lib/block-value";
import { downloadCsv } from "@/lib/csv";
import { slugify } from "@/lib/slug";
import { mutationError } from "@/lib/stripe-form";
import {
  EMAIL_STATUS_FILTERS,
  entryProgress,
  type EmailStatusFilter,
} from "@/lib/email-search";
import {
  identityLabels,
  type AttendeeIdentity,
} from "@/lib/attendee-identity";
import { DynamicEventWarning } from "@/components/DynamicEventWarning";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { fileToItems, InvalidHandleRows, type ImportKind } from "@/lib/spreadsheet";
import BulkAdminAdd from "@/components/BulkAdminAdd";
import BulkApproveFlagged from "@/components/BulkApproveFlagged";
import {
  bulkAddSummary,
  extractAdminEmails,
  singleAdminEmail,
} from "@/lib/admin-emails";
import { MAX_BULK_ADMINS } from "@/lib/organizer-emails";
import { UPLOAD_CHUNK_SIZE } from "@/lib/upload-limits";
import { useCountUp } from "@/lib/use-count-up";
import { blockExpirySummary } from "@/lib/code-expiry";
import { cooldownNotice } from "@/lib/claim-cooldown";
import { daysSinceEventEnded } from "@/lib/event-date";
import { getStockStatus } from "@/lib/event-health";

const COOLDOWN_PAGE_SIZE = 25;
const LIST_PAGE_SIZE = 50;
const FILTERED_EMAIL_SCAN_SIZE = 500;
const EXPORT_PAGE_SIZE = 100;

type CodeBlockSummary = NonNullable<
  FunctionReturnType<typeof api.codes.summary>
>["blocks"][number];
import { cn } from "@/lib/utils";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import EventStripeCodes from "@/components/EventStripeCodes";
import { MarkdownText } from "@/components/MarkdownText";
import { EventOptionalSettings } from "@/components/EventOptionalSettings";
import {
  AdminNoteField,
  AllowedDomainsField,
  ClaimAccessPicker,
  EventDatesField,
  ClaimModeToggle,
  IdentityPicker,
  SlugInput,
  type ClaimAccessMode,
} from "@/components/EventFormFields";
import {
  formatAllowedDomains,
  hasAllowedDomains,
  MAX_ALLOWED_DOMAINS,
  parseAllowedDomains,
  shouldListAllowedDomains,
} from "@/lib/allowed-domains";

type ReclaimTarget = {
  eventId: Id<"events">;
  email: string;
  reviewed?: FunctionReturnType<typeof api.claims.reclaimPreview>;
  error?: string;
};

export default function ManageEvent({ id }: { id: Id<"events"> }) {
  const convex = useConvex();
  const { isAuthenticated } = useConvexAuth();
  const eventAccess = useQuery(
    api.admins.canManageEvent,
    isAuthenticated ? { eventId: id } : "skip"
  );
  const canManage = isAuthenticated && eventAccess?.allowed === true;
  const event = useQuery(api.events.get, canManage ? { id } : "skip");
  const perEntry = event?.countDuplicateEntries === true;
  const setClaimMode = useMutation(api.events.setClaimMode).withOptimisticUpdate(optimistic.setClaimModeOptimistic);
  const emailSummary = useQuery(
    api.emails.summary,
    canManage ? { eventId: id } : "skip"
  );
  const flagged = useQuery(
    api.emails.listFlagged,
    canManage ? { eventId: id } : "skip"
  );
  const blacklistHits = useQuery(
    api.blacklist.listHits,
    canManage ? { eventId: id } : "skip"
  );
  const codeSummary = useQuery(
    api.codes.summary,
    canManage ? { eventId: id } : "skip"
  );
  const access = useQuery(
    api.admins.accessLevel,
    isAuthenticated ? {} : "skip"
  );
  const addEmails = useMutation(api.emails.add);
  const removeEmail = useMutation(api.emails.remove).withOptimisticUpdate(optimistic.removeEmailOptimistic);
  const setEmailBlocked = useMutation(api.emails.setBlocked).withOptimisticUpdate(optimistic.setBlockedOptimistic);
  const setCooldownWaived = useMutation(api.emails.setCooldownWaived).withOptimisticUpdate(optimistic.setCooldownOptimistic);
  const removeAllEmails = useMutation(api.emails.removeAll).withOptimisticUpdate(optimistic.removeAllEmailsOptimistic);
  const removeUnclaimedEmails = useMutation(api.emails.removeUnclaimed).withOptimisticUpdate(optimistic.removeUnclaimedEmailsOptimistic);
  const approveFlagged = useMutation(api.emails.approveFlagged).withOptimisticUpdate(optimistic.approveFlaggedOptimistic);
  const rejectFlagged = useMutation(api.emails.rejectFlagged).withOptimisticUpdate(optimistic.rejectFlaggedOptimistic);
  const addCodes = useMutation(api.codes.add);
  const removeCode = useMutation(api.codes.remove).withOptimisticUpdate(optimistic.removeCodeOptimistic);
  const releaseCode = useMutation(api.codes.release).withOptimisticUpdate(optimistic.releaseCodeOptimistic);
  const renameCodeType = useMutation(api.codes.renameType).withOptimisticUpdate(optimistic.renameTypeOptimistic);
  const removeCodeType = useMutation(api.codes.removeType).withOptimisticUpdate(optimistic.removeTypeOptimistic);
  const setTypeValue = useMutation(api.codes.setTypeValue).withOptimisticUpdate(optimistic.setTypeValueOptimistic);
  const setTypeArchived = useMutation(api.codes.setTypeArchived).withOptimisticUpdate(optimistic.setTypeArchivedOptimistic);
  const retryStripeSync = useMutation(api.codes.retryStripeSync);
  const syncStripeRedemptions = useMutation(api.codes.syncStripeRedemptions);

  const [emailInput, setEmailInput] = useState("");
  const [emailSearch, setEmailSearch] = useState("");
  const [emailFilter, setEmailFilter] = useState<EmailStatusFilter>("all");
  const [codeInput, setCodeInput] = useState("");
  const [blockTarget, setBlockTarget] = useState<string | null>(null);
  // Which archived block's codes are listed once the add form, whose block
  // picker normally doubles as the list filter, is hidden.
  const [archivedListType, setArchivedListType] = useState<string | null>(
    null
  );
  const [newBlockName, setNewBlockName] = useState("");
  const [newBlockValue, setNewBlockValue] = useState("");
  const [firstBlockName, setFirstBlockName] = useState("");
  const [emailBusy, setEmailBusy] = useState(false);
  const [handleError, setHandleError] = useState<InvalidHandleRows | null>(null);
  const [codeBusy, setCodeBusy] = useState(false);
  const [redemptionSyncBusy, setRedemptionSyncBusy] = useState(false);
  const [exportingEmails, setExportingEmails] = useState(false);
  const [exportingCodes, setExportingCodes] = useState(false);
  const detailsFormRef = useRef<EventDetailsFormHandle>(null);
  const [detailsDirty, setDetailsDirty] = useState(false);
  const [savingPreview, setSavingPreview] = useState(false);
  const [reclaimTarget, setReclaimTarget] = useState<ReclaimTarget | null>(null);
  const [releaseTarget, setReleaseTarget] = useState<{
    id: Id<"codes">;
    code: string;
    claimedBy: string;
  } | null>(null);

  // Existing code blocks ("" = unnamed) drive the add form: codes go into a
  // selected existing block, or into a new named block when only one exists.
  // Blocks are ordered by when each was first created, not alphabetically.
  const blockTypes = codeSummary?.blockTypes ?? event?.codeTypes ?? [];
  // Archived blocks keep their place in the two-block limit but take no new
  // codes, so they are left out of the add form's targets.
  const openBlockTypes = event
    ? blockTypes.filter((t) => !isArchivedType(event, t))
    : [];
  // Target values are namespaced ("existing:<type>" / "new") so a block
  // whose name matches a sentinel can't be confused with new-block creation.
  const targetOptions = [
    ...openBlockTypes.map((t) => `existing:${t}`),
    ...(blockTypes.length < 2 ? ["new"] : []),
  ];
  const effectiveTarget =
    blockTarget !== null && targetOptions.includes(blockTarget)
      ? blockTarget
      : (targetOptions[0] ?? "new");
  const isNewBlock = effectiveTarget === "new";
  const selectedType = isNewBlock
    ? null
    : effectiveTarget.slice("existing:".length);
  const hasBlocks = blockTypes.length > 0;
  // With both blocks archived nothing can take new codes; with one archived
  // block the add form still offers the free second slot.
  const allBlocksArchived =
    openBlockTypes.length === 0 && blockTypes.length >= 2;
  const listedType = allBlocksArchived
    ? archivedListType !== null && blockTypes.includes(archivedListType)
      ? archivedListType
      : blockTypes[0]
    : (selectedType ?? blockTypes[0]);
  // A second block requires both blocks to be named, so creating one next to
  // an unnamed block also asks for the existing block's name.
  const needsFirstBlockName =
    isNewBlock && hasBlocks && blockTypes.includes("");
  const codeFormReady =
    (!isNewBlock || !hasBlocks || newBlockName.trim().length > 0) &&
    (!needsFirstBlockName || firstBlockName.trim().length > 0);

  // Dynamic and company-domain events have no participant list to manage;
  // the emails card only shows who has actually claimed a code.
  const isDynamic = event?.dynamic === true;
  const isDomainRestricted = hasAllowedDomains(event);
  const isSelfEnrolling = isDynamic || isDomainRestricted;
  const identity = event?.identity ?? "email";
  const byHandle = identity === "x";
  const labels = identityLabels(identity);
  const isGlobalAdmin = access?.isGlobalAdmin === true;
  // Self-enrolling lists are claimants only, so the status filter doesn't apply.
  const activeEmailFilter: EmailStatusFilter = isSelfEnrolling ? "all" : emailFilter;
  const statusLabels = {
    all: "All",
    claimed: perEntry ? "Fully claimed" : "Claimed",
    unclaimed: perEntry ? "Pending" : "Unclaimed",
  };
  const filteredLabel =
    activeEmailFilter === "all"
      ? labels.plural
      : `${statusLabels[activeEmailFilter].toLowerCase()} ${perEntry ? "prizes" : labels.plural}`;
  const trimmedEmailSearch = emailSearch.trim();
  const isEmailFiltered =
    trimmedEmailSearch.length > 0 || activeEmailFilter !== "all";

  const emailsPage = usePaginatedQuery(
    api.emails.listPage,
    canManage
      ? {
          eventId: id,
          ...(trimmedEmailSearch ? { search: trimmedEmailSearch } : {}),
          ...(activeEmailFilter !== "all" ? { filter: activeEmailFilter } : {}),
        }
      : "skip",
    {
      initialNumItems: isEmailFiltered
        ? FILTERED_EMAIL_SCAN_SIZE
        : LIST_PAGE_SIZE,
    }
  );
  const codesPage = usePaginatedQuery(
    api.codes.listPage,
    canManage
      ? {
          eventId: id,
          ...(blockTypes.length > 1 && listedType !== undefined
            ? { codeType: listedType }
            : {}),
        }
      : "skip",
    { initialNumItems: LIST_PAGE_SIZE }
  );

  // Computed before the early returns so the count-up hook can run
  // unconditionally; 0 while the summary query is still in flight.
  const claimedCount = codeSummary?.claimed ?? 0;
  const codeCount = codeSummary?.total ?? 0;
  const claimedDisplay = useCountUp(claimedCount);
  const unclaimedCodeCount = codeSummary?.available ?? 0;
  const emailCount = emailSummary?.total;
  const entrySummary =
    emailSummary && "totalEntries" in emailSummary ? emailSummary : undefined;
  const entryCount = entrySummary?.totalEntries;
  const pendingEntries = entrySummary?.pendingEntries;
  const unclaimedEmailCount = emailSummary?.unclaimed ?? 0;

  // Dedupe claimants across page boundaries on self-enrolling events where
  // claimMode === "all" dispenses two codes per attendee.
  const visibleEmails =
    emailsPage.status === "LoadingFirstPage"
      ? undefined
      : isSelfEnrolling
        ? (() => {
            const merged = new Map<string, (typeof emailsPage.results)[number]>();
            for (const row of emailsPage.results) {
              const prev = merged.get(row.email);
              if (prev) {
                prev.claimedCodes = [
                  ...new Set([...prev.claimedCodes, ...row.claimedCodes]),
                ];
              } else {
                merged.set(row.email, {
                  ...row,
                  claimedCodes: [...row.claimedCodes],
                });
              }
            }
            return [...merged.values()];
          })()
        : emailsPage.results;
  const availableCodeCount = codeSummary?.dispensable ?? 0;
  const eventIsActive =
    event !== undefined &&
    event !== null &&
    event.archivedAt === undefined &&
    (!event.eventDate ||
      daysSinceEventEnded(event.eventDate, event.eventEndDate) <= 0);
  const stockStatus = codeSummary
    ? getStockStatus({ totalCodes: codeCount, remainingCodes: availableCodeCount })
    : null;
  const stripeClaimedCount = codeSummary?.stripeClaimed ?? 0;
  const stripeSyncedCount = codeSummary?.stripeSynced ?? 0;
  const stripeRedeemedCount = codeSummary?.stripeRedeemed ?? 0;
  const pendingEmailCount = countItems(emailInput);
  const pendingCodeCount = countItems(codeInput);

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
            className={cn(buttonVariants({ variant: "outline", size: "sm" }), "mt-4")}
          >
            Back to events
          </Link>
        </EmptyHeader>
      </Empty>
    );
  }

  // Mirrors the real layout below (header → stat grid → details → two-up →
  // admins) so nothing reorganises itself when the queries land.
  if (event === undefined) {
    return (
      <div
        className="flex flex-col gap-8"
        role="status"
        aria-label="Loading event"
      >
        <div>
          <Skeleton className="h-6 w-24 rounded-md" />
          <div className="mt-3 flex flex-wrap items-end justify-between gap-4">
            <Skeleton className="h-9 w-64 max-w-full rounded-md" />
            <div className="flex flex-wrap items-center gap-2">
              <Skeleton className="h-8 w-36 rounded-lg" />
              <Skeleton className="h-8 w-28 rounded-lg" />
            </div>
          </div>
        </div>
        <div className="grid grid-cols-1 divide-y divide-border border-y border-border sm:grid-cols-3 sm:divide-x sm:divide-y-0">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="flex flex-col gap-3 py-5 sm:px-8 sm:first:pl-0 sm:last:pr-0"
            >
              <Skeleton className="h-4 w-24 rounded-sm" />
              <Skeleton className="h-9 w-14 rounded-md" />
            </div>
          ))}
        </div>
        <Skeleton className="h-96 rounded-xl" />
        <div className="grid gap-8 lg:grid-cols-2">
          <Skeleton className="h-80 rounded-xl" />
          <Skeleton className="h-80 rounded-xl" />
        </div>
        <Skeleton className="h-64 rounded-xl" />
      </div>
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

  // The backend clears one chunk per call; keep calling until it reports the
  // list is empty. Shares the email busy flag so adds can't race the clear.
  async function handleRemoveAllEmails() {
    const total = emailSummary?.total ?? 0;
    setEmailBusy(true);
    const toastId = toast.loading(`Removing ${labels.plural}...`);
    let removed = 0;
    try {
      let hasMore = true;
      while (hasMore) {
        const res = await removeAllEmails({ eventId: id });
        removed += res.removed;
        hasMore = res.hasMore;
        if (hasMore) {
          toast.loading(`Removing ${removed} / ${total}...`, { id: toastId });
        }
      }
      toast.success(
        `Removed ${removed} ${removed === 1 ? labels.noun : labels.plural}`,
        { id: toastId }
      );
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : `Failed to remove ${labels.plural}`,
        {
          id: toastId,
          description:
            removed > 0 ? `${removed} removed before the error.` : undefined,
        }
      );
    } finally {
      setEmailBusy(false);
    }
  }

  // Like handleRemoveAllEmails, but skips anyone who has claimed a code and
  // resumes from the backend's cursor because those rows stay in the list.
  async function handleRemoveUnclaimedEmails() {
    const total = unclaimedEmailCount;
    setEmailBusy(true);
    const toastId = toast.loading(`Removing unclaimed ${labels.plural}...`);
    let removed = 0;
    try {
      let hasMore = true;
      let cursor: string | null = null;
      while (hasMore) {
        const res: { removed: number; hasMore: boolean; cursor: string } =
          await removeUnclaimedEmails({ eventId: id, cursor });
        removed += res.removed;
        hasMore = res.hasMore;
        cursor = res.cursor;
        if (hasMore) {
          toast.loading(`Removing ${removed} / ${total}...`, { id: toastId });
        }
      }
      toast.success(
        `Removed ${removed} unclaimed ${removed === 1 ? labels.noun : labels.plural}`,
        { id: toastId }
      );
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : `Failed to remove unclaimed ${labels.plural}`,
        {
          id: toastId,
          description:
            removed > 0 ? `${removed} removed before the error.` : undefined,
        }
      );
    } finally {
      setEmailBusy(false);
    }
  }

  // Shares the busy flag with the file upload so the two ways of adding to the
  // same list can't run at once. Large pastes go up in chunks; on failure the
  // textarea keeps only the addresses not yet sent, so a retry doesn't
  // re-submit what already landed.
  async function handleAddEmails(e: React.FormEvent) {
    e.preventDefault();
    const rows = emailInput.split(/[\n,;\s]+/).filter(Boolean);
    if (rows.length === 0) return;
    const list = perEntry ? rows : [...new Set(rows.map((r) => r.toLowerCase()))];
    setEmailBusy(true);
    let sent = 0;
    try {
      let added = 0;
      let skipped = rows.length - list.length;
      let flagged = 0;
      let blacklisted = 0;
      for (let i = 0; i < list.length; i += UPLOAD_CHUNK_SIZE) {
        const res = await addEmails({
          eventId: id,
          emails: list.slice(i, i + UPLOAD_CHUNK_SIZE),
        });
        sent = Math.min(i + UPLOAD_CHUNK_SIZE, list.length);
        added += res.added;
        skipped += res.skipped;
        flagged += res.flagged;
        blacklisted += res.blacklisted;
      }
      const description =
        [
          blacklisted ? `${blacklisted} rejected (blacklisted).` : "",
          flagged ? `${flagged} flagged for review (found in past events).` : "",
          skipped ? `Skipped ${skipped} (duplicates/invalid).` : "",
        ]
          .filter(Boolean)
          .join(" ") || undefined;
      if (added === 0 && blacklisted > 0 && flagged === 0) {
        toast.warning(
          `${blacklisted} ${labels.plural} rejected (blacklisted)`,
          { description }
        );
      } else if (added === 0 && flagged > 0) {
        toast.warning(`${flagged} ${labels.plural} awaiting review`, {
          description,
        });
      } else {
        toast.success(`Added ${added} ${perEntry ? "list entries" : labels.plural}`, { description });
      }
      setEmailInput("");
    } catch (err) {
      const message =
        err instanceof Error ? err.message : `Failed to add ${labels.plural}`;
      if (sent > 0) {
        setEmailInput(list.slice(sent).join("\n"));
        toast.error(message, {
          description: `${sent} of ${list.length} ${labels.plural} were submitted before the error; the rest are still in the box.`,
        });
      } else {
        toast.error(message);
      }
    } finally {
      setEmailBusy(false);
    }
  }

  async function reviewReclaim(email: string) {
    const target = { eventId: id, email };
    setReclaimTarget(target);
    // Freeze what the organizer sees. A late response must not replace a
    // different confirmation or reopen one that was canceled.
    try {
      const reviewed = await convex.query(api.claims.reclaimPreview, target);
      setReclaimTarget((open) =>
        open === target ? { ...target, reviewed } : open
      );
    } catch (err) {
      const error = mutationError(err, "Failed to load claimed codes.");
      setReclaimTarget((open) =>
        open === target ? { ...target, error } : open
      );
    }
  }

  // Resolves which block incoming codes belong to, naming the existing
  // unnamed block first when a second block is being created next to it.
  async function resolveTargetType(): Promise<string | undefined> {
    if (!isNewBlock) return selectedType || undefined;
    if (needsFirstBlockName) {
      await renameCodeType({ eventId: id, to: firstBlockName.trim() });
    }
    return newBlockName.trim() || undefined;
  }

  function codeRows(showTag: boolean) {
    if (codesPage.status === "LoadingFirstPage") return undefined;
    return codesPage.results.map((c) => ({
      key: c._id,
      label: c.code,
      tag: showTag ? (c.codeType ?? undefined) : undefined,
      claimedBy: c.claimedBy ?? undefined,
      redeemedTimes: c.stripeTimesRedeemed,
      redemptionSynced: c.stripeRedemptionSyncedAt !== undefined,
      onRelease: c.claimedBy
        ? () =>
            setReleaseTarget({
              id: c._id,
              code: c.code,
              claimedBy: c.claimedBy ?? "",
            })
        : undefined,
      onRemove: c.claimedBy
        ? undefined
        : () =>
            removeCode({ id: c._id }).catch((err) =>
              toast.error(
                err instanceof Error ? err.message : "Failed to remove code"
              )
            ),
    }));
  }

  function resetBlockForm(codeType: string | undefined) {
    setBlockTarget(`existing:${codeType ?? ""}`);
    setNewBlockName("");
    setNewBlockValue("");
    setFirstBlockName("");
  }

  async function handleAddCodes(e: React.FormEvent) {
    e.preventDefault();
    const list = codeInput.split(/[\n,;\s]+/).filter(Boolean);
    if (list.length === 0 || !codeFormReady) return;
    setCodeBusy(true);
    try {
      const codeType = await resolveTargetType();
      const { added, skipped } = await addCodes({
        eventId: id,
        codes: list,
        codeType,
        value: isNewBlock ? newBlockValue.trim() || undefined : undefined,
      });
      toast.success(`Added ${added} codes`, {
        description: skipped ? `Skipped ${skipped} (duplicates).` : undefined,
      });
      setCodeInput("");
      resetBlockForm(codeType);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to add codes");
    } finally {
      setCodeBusy(false);
    }
  }

  async function handleCodeFile(file: File) {
    if (!codeFormReady) {
      toast.error(
        needsFirstBlockName && !firstBlockName.trim()
          ? "Name the existing block before uploading a second block."
          : "Name the new block before uploading its codes."
      );
      return;
    }
    // The rename of an unnamed existing block is deferred until the file has
    // actually produced codes to import, so an empty or unreadable upload
    // leaves the current block untouched.
    let codeType: string | undefined;
    let resolved = false;
    await importFile(
      file,
      "codes",
      async (items) => {
        if (!resolved) {
          codeType = await resolveTargetType();
          resolved = true;
        }
        return addCodes({
          eventId: id,
          codes: items,
          codeType,
          value: isNewBlock ? newBlockValue.trim() || undefined : undefined,
        });
      },
      setCodeBusy
    );
    if (resolved) resetBlockForm(codeType);
  }

  async function exportEmails() {
    if (!event || exportingEmails) return;
    setExportingEmails(true);
    try {
      const seen = new Set<string>();
      const rows: string[][] = [];
      let cursor: string | null = null;
      let isDone = false;
      while (!isDone) {
        const res: FunctionReturnType<typeof api.emails.listPage> =
          await convex.query(api.emails.listPage, {
            eventId: id,
            paginationOpts: { numItems: EXPORT_PAGE_SIZE, cursor },
          });
        for (const e of res.page) {
          if (isSelfEnrolling) {
            if (seen.has(e.email)) continue;
            seen.add(e.email);
          }
          for (let i = 0; i < (e.entryCount ?? 1); i++) {
            rows.push([e.email, e.name ?? ""]);
          }
        }
        isDone = res.isDone;
        cursor = res.continueCursor;
      }
      downloadCsv(`${event.slug}-${labels.exportName}.csv`, [
        [byHandle ? "handle" : "email", "name"],
        ...rows,
      ]);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : `Failed to export ${labels.plural}`
      );
    } finally {
      setExportingEmails(false);
    }
  }

  async function exportCodes() {
    if (!event || exportingCodes) return;
    setExportingCodes(true);
    try {
      const rows: string[][] = [];
      let cursor: string | null = null;
      let isDone = false;
      while (!isDone) {
        const res: FunctionReturnType<typeof api.codes.listPage> =
          await convex.query(api.codes.listPage, {
            eventId: id,
            paginationOpts: { numItems: EXPORT_PAGE_SIZE, cursor },
          });
        for (const c of res.page) {
          rows.push([
            c.code,
            c.codeType ?? "",
            c.claimedBy ?? "",
            c.claimedAt ? new Date(c.claimedAt).toISOString() : "",
            c.stripeTimesRedeemed !== undefined
              ? String(c.stripeTimesRedeemed)
              : "",
          ]);
        }
        isDone = res.isDone;
        cursor = res.continueCursor;
      }
      downloadCsv(`${event.slug}-codes.csv`, [
        ["code", "type", "claimed_by", "claimed_at", "stripe_redeemed"],
        ...rows,
      ]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to export codes");
    } finally {
      setExportingCodes(false);
    }
  }

  async function importFile(
    file: File,
    kind: ImportKind,
    send: (
      items: string[]
    ) => Promise<{
      added: number;
      skipped: number;
      flagged?: number;
      blacklisted?: number;
    }>,
    setBusy: (busy: boolean) => void
  ) {
    setBusy(true);
    if (kind === "handles") setHandleError(null);
    const toastId = toast.loading(`Reading ${file.name}...`);
    const keepDuplicates = perEntry && kind !== "codes";
    let sent = 0;
    try {
      const items = await fileToItems(file, kind, keepDuplicates);
      if (items.length === 0) {
        toast.warning(`Nothing to import found in ${file.name}`, { id: toastId });
        return;
      }
      let added = 0;
      let skipped = 0;
      let flagged = 0;
      let blacklisted = 0;
      for (let i = 0; i < items.length; i += UPLOAD_CHUNK_SIZE) {
        toast.loading(
          `Uploading ${Math.min(i + UPLOAD_CHUNK_SIZE, items.length)} / ${items.length}...`,
          { id: toastId }
        );
        const res = await send(items.slice(i, i + UPLOAD_CHUNK_SIZE));
        sent = Math.min(i + UPLOAD_CHUNK_SIZE, items.length);
        added += res.added;
        skipped += res.skipped;
        flagged += res.flagged ?? 0;
        blacklisted += res.blacklisted ?? 0;
      }
      const description =
        [
          blacklisted ? `${blacklisted} rejected (blacklisted).` : "",
          flagged ? `${flagged} flagged for review (found in past events).` : "",
          skipped ? `Skipped ${skipped} duplicates or invalid rows.` : "",
        ]
          .filter(Boolean)
          .join(" ") || undefined;
      if (added === 0 && blacklisted > 0 && flagged === 0) {
        toast.warning(`${blacklisted} from ${file.name} rejected (blacklisted)`, {
          id: toastId,
          description,
        });
      } else if (added === 0 && flagged > 0) {
        toast.warning(`${flagged} from ${file.name} awaiting review`, {
          id: toastId,
          description,
        });
      } else {
        toast.success(`Added ${added} from ${file.name}`, {
          id: toastId,
          description,
        });
      }
    } catch (err) {
      if (err instanceof InvalidHandleRows) {
        toast.dismiss(toastId);
        setHandleError(err);
        return;
      }
      toast.error(`Could not import ${file.name}`, {
        id: toastId,
        description: keepDuplicates && sent
          ? `The first ${sent} entries were submitted. Upload only the remaining entries to avoid awarding extra codes.`
          : "Upload a .csv or .xlsx file, or try again.",
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveAndPreview() {
    const form = detailsFormRef.current;
    if (!form || savingPreview) return;
    setSavingPreview(true);
    try {
      await openSavedPreview(form);
    } finally {
      setSavingPreview(false);
    }
  }

  return (
    <div className="flex flex-col gap-8">
      <div>
        <Button
          variant="ghost"
          size="xs"
          className="-ml-2 text-muted-foreground"
          render={<Link href="/admin" />}
          nativeButton={false}
        >
          <ArrowLeft data-icon="inline-start" />
          All events
        </Button>
        <div className="mt-3 flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <EventTitle key={event._id} id={event._id} name={event.name} />
            {event.unpublishedAt !== undefined ||
            event.archivedAt !== undefined ? (
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                {event.unpublishedAt !== undefined ? (
                  <Badge variant="secondary">Unpublished</Badge>
                ) : null}
                {event.archivedAt !== undefined ? (
                  <Badge variant="secondary">Archived</Badge>
                ) : null}
              </div>
            ) : null}
            {event.createdBy ? (
              <p className="mt-1 truncate text-xs text-muted-foreground">
                Created by {event.createdBy}
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <PublishToggleButton event={event} compact />
            <Button
              render={<Link href={`/wu/${event.slug}`} />}
              nativeButton={false}
            >
              <UserPlus data-icon="inline-start" />
              Walk-up claim
            </Button>
            <PreviewClaimButton
              slug={event.slug}
              dirty={detailsDirty}
              saving={savingPreview}
              onSaveAndPreview={handleSaveAndPreview}
            />
            <Button
              variant="outline"
              size="icon"
              aria-label="Open shareable QR code page"
              title="Open shareable QR code page"
              render={
                <Link
                  href={`/${event.slug}/qr`}
                  target="_blank"
                  rel="noreferrer"
                />
              }
              nativeButton={false}
            >
              <QrCode />
            </Button>
          <Button
            variant="outline"
            render={
              <Link
                href={`/${event.slug}`}
                target="_blank"
                rel="noreferrer"
              />
            }
            nativeButton={false}
          >
            <span className="font-mono text-xs">/{event.slug}</span>
            <ArrowUpRight data-icon="inline-end" />
          </Button>
          </div>
        </div>
        {event.adminNote ? (
          <div className="mt-4 rounded-lg border bg-muted/40 px-4 py-3">
            <div className="mb-1.5 flex items-center gap-2 text-xs font-medium text-muted-foreground">
              <Lock className="size-3.5" aria-hidden />
              <span>Admin note</span>
              <Badge variant="outline" className="text-[11px]">
                Admins only
              </Badge>
            </div>
            <MarkdownText
              value={event.adminNote}
              className="text-sm text-foreground"
            />
          </div>
        ) : null}
      </div>

      {eventIsActive && (stockStatus === "empty" || stockStatus === "low") ? (
        <Alert variant={stockStatus === "empty" ? "destructive" : "default"}>
          <AlertTriangle aria-hidden />
          <AlertTitle>
            {stockStatus === "empty"
              ? "Out of codes"
              : `Low stock: ${availableCodeCount} of ${codeCount} codes remaining`}
          </AlertTitle>
          <AlertDescription>
            {stockStatus === "empty"
              ? "Attendees cannot claim a code until you add or unarchive more codes below."
              : "Add more codes below before attendees run out."}
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid grid-cols-1 divide-y divide-border border-y border-border sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        <StatCard
          label={
            isSelfEnrolling ? `Claimed ${labels.plural}` : `Eligible ${labels.plural}`
          }
          value={emailCount}
          sub={
            pendingEntries !== undefined
              ? `${pendingEntries} ${pendingEntries === 1 ? "entry" : "entries"} pending`
              : !perEntry && !isSelfEnrolling && emailSummary
                ? `${unclaimedEmailCount} yet to claim`
                : undefined
          }
        />
        <StatCard
          label="Codes in pool"
          value={codeSummary?.total}
          sub={codeSummary ? `${unclaimedCodeCount} still available` : undefined}
        />
        <div className="flex flex-col gap-3 py-5 sm:px-8 sm:last:pr-0">
          <div className="flex items-baseline justify-between">
            <span className="text-xs font-medium text-muted-foreground">
              Claimed
            </span>
            {codeSummary ? (
              <span className="font-mono text-xs text-muted-dim tabular-nums">
                {codeCount > 0
                  ? `${Math.round((claimedCount / codeCount) * 100)}%`
                  : "-"}
              </span>
            ) : null}
          </div>
          {codeSummary ? (
            <div className="font-heading text-3xl font-semibold tracking-tight tabular-nums">
              {claimedDisplay}
              <span className="text-base text-muted-dim"> / {codeCount}</span>
            </div>
          ) : (
            <Skeleton className="h-9 w-20 rounded-md" />
          )}
          <Progress
            value={codeCount > 0 ? (claimedCount / codeCount) * 100 : 0}
            className="w-full"
          />
          {stripeClaimedCount > 0 && stripeSyncedCount > 0 ? (
            <span className="text-xs text-muted-dim tabular-nums">
              {stripeRedeemedCount} of {stripeClaimedCount} Stripe redeemed
            </span>
          ) : null}
        </div>
      </div>

      <EventDetailsForm
        key={event._id}
        ref={detailsFormRef}
        event={event}
        canDelete={access?.isGlobalAdmin ?? false}
        onDirtyChange={setDetailsDirty}
      />

      {blacklistHits && blacklistHits.length > 0 ? (
        <Card className="border-destructive/40">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Ban className="size-4 text-destructive" aria-hidden />
              Blacklisted
              <Badge variant="secondary">{blacklistHits.length}</Badge>
            </CardTitle>
            <CardDescription>
              These uploaded {labels.plural} are on the app-wide blacklist and were
              rejected. Only global admins can manage the blacklist.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="max-h-96 divide-y divide-border overflow-y-auto border-y border-border">
              {blacklistHits.map((hit) => (
                <li
                  key={hit._id}
                  className="flex min-h-10 items-center px-1 py-2 transition-colors hover:bg-surface"
                >
                  <span className="truncate text-sm">{hit.email}</span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      {flagged && flagged.entries.length > 0 ? (
        <Card className="border-amber-500/40">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <AlertTriangle className="size-4 text-amber-500" aria-hidden />
              Flagged for review
              <Badge variant="secondary">
                {flagged.entries.length}
                {flagged.hasMore ? "+" : ""}
              </Badge>
            </CardTitle>
            <CardDescription>
              These uploaded {labels.plural} already signed up for previous events.
              Approve them individually or in bulk to add them to the eligible
              list, or reject an entry to discard it.
              {flagged.hasMore
                ? " Showing the first batch; more will appear as these are resolved."
                : ""}
            </CardDescription>
            <CardAction>
              <BulkApproveFlagged
                entries={flagged.entries}
                hasMore={flagged.hasMore}
                onApprove={approveFlagged}
              />
            </CardAction>
          </CardHeader>
          <CardContent>
            <ul className="max-h-96 divide-y divide-border overflow-y-auto border-y border-border">
              {flagged.entries.map((f) => (
                <li
                  key={f._id}
                  className="flex min-h-12 flex-wrap items-center justify-between gap-3 px-1 py-2 transition-colors hover:bg-surface"
                >
                  <div className="flex min-w-0 flex-col">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-sm">{f.email}</span>
                      {perEntry && f.entryCount && f.entryCount > 1 ? (
                        <Badge variant="outline">{f.entryCount} entries</Badge>
                      ) : null}
                      <Badge
                        variant="secondary"
                        className="shrink-0 text-[10px]"
                      >
                        {f.claimCount === 0
                          ? "Never claimed"
                          : `Claimed ${f.claimCount} code${f.claimCount === 1 ? "" : "s"} before`}
                      </Badge>
                    </span>
                    <span className="truncate text-xs text-muted-dim">
                      Also in:{" "}
                      {[
                        f.matchedEvents.map((e) => e.name).join(", "),
                        f.otherMatchCount > 0
                          ? `${f.otherMatchCount} other event(s)`
                          : "",
                      ]
                        .filter(Boolean)
                        .join(", ") || "no longer on another event's list"}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        approveFlagged({ id: f._id })
                          .then(() => toast.success(`Approved ${f.email}`))
                          .catch((err) =>
                            toast.error(
                              err instanceof Error &&
                                err.message.includes("blacklisted")
                                ? `${f.email} is blacklisted and cannot be added`
                                : "Failed to approve"
                            )
                          )
                      }
                    >
                      <Check data-icon="inline-start" />
                      Approve
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-muted-foreground"
                      onClick={() =>
                        rejectFlagged({ id: f._id })
                          .then(() => toast.success(`Rejected ${f.email}`))
                          .catch(() => toast.error("Failed to reject"))
                      }
                    >
                      <X data-icon="inline-start" />
                      Reject
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      <div className="grid gap-8 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Inbox className="size-4 text-muted-dim" aria-hidden />
              {isSelfEnrolling
                ? `Claimed ${labels.plural}`
                : `Eligible ${labels.plural}`}
              {emailCount !== undefined ? (
                <Badge variant="secondary">{emailCount}</Badge>
              ) : null}
              {entryCount !== undefined ? (
                <Badge variant="outline">
                  {entryCount} {entryCount === 1 ? "entry" : "entries"}
                </Badge>
              ) : null}
            </CardTitle>
            <CardDescription>
              {isDomainRestricted && event?.allowedDomains
                ? shouldListAllowedDomains(event.allowedDomains)
                  ? `Anyone who signs in with a verified ${formatAllowedDomains(event.allowedDomains)} email can claim, so there's no participant list. These ${labels.addressPlural} have claimed a code.`
                  : `Anyone with an email on one of the ${event.allowedDomains.length} allowed domains can claim, so there's no participant list. These ${labels.addressPlural} have claimed a code.`
                : isDynamic
                  ? `This event is dynamic: anyone who signs in${byHandle ? " with X" : ""} can claim, so there's no participant list. These ${labels.addressPlural} have claimed a code.`
                  : perEntry
                    ? "Each pasted entry or spreadsheet row earns one code. Uploading the same list again adds more entries."
                    : `Only these ${labels.addressPlural} can claim a code.${byHandle ? " Attendees sign in with X." : ""}${emailSummary ? ` ${unclaimedEmailCount} yet to claim.` : ""}`}
            </CardDescription>
            <CardAction className="col-span-full col-start-1 row-span-1 row-start-3 mt-2 flex w-full flex-wrap items-center gap-2 justify-self-start sm:col-span-1 sm:col-start-2 sm:row-span-2 sm:row-start-1 sm:mt-0 sm:w-auto sm:flex-nowrap sm:justify-self-end">
              {emailCount !== undefined && emailCount > 0 ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={exportEmails}
                  disabled={exportingEmails}
                >
                  {exportingEmails ? (
                    <Spinner data-icon="inline-start" />
                  ) : (
                    <Download data-icon="inline-start" />
                  )}
                  Export
                </Button>
              ) : null}
              {isSelfEnrolling ? null : (
                <UploadButton
                  busy={emailBusy}
                  onFile={(f) =>
                    importFile(
                      f,
                      byHandle ? "handles" : "emails",
                      (items) => addEmails({ eventId: id, emails: items }),
                      setEmailBusy
                    )
                  }
                />
              )}
              {isGlobalAdmin && !isSelfEnrolling && emailCount !== undefined && emailCount > 0 ? (
                <AlertDialog>
                  <AlertDialogTrigger
                    render={
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        className="shrink-0 text-muted-foreground"
                        aria-label={`Remove all ${labels.plural}`}
                        disabled={emailBusy}
                      />
                    }
                  >
                    <Trash2 />
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>
                        Remove all {emailCount}{" "}
                        {emailCount === 1 ? labels.noun : labels.plural}?
                      </AlertDialogTitle>
                      <AlertDialogDescription>
                        This clears the eligible list, so no one can claim until
                        {labels.plural} are added again. Codes already dispensed
                        are kept, and codes reserved for these {labels.plural}{" "}
                        return to the pool.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Cancel</AlertDialogCancel>
                      <AlertDialogAction
                        disabled={emailBusy}
                        onClick={handleRemoveAllEmails}
                      >
                        Remove all
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              ) : null}
            </CardAction>
            {byHandle && !isSelfEnrolling && handleError && (
              <Alert className="col-span-full mt-2">
                <AlertTriangle aria-hidden />
                <AlertTitle className="wrap-anywhere">
                  No entries added from {handleError.fileName}
                </AlertTitle>
                <AlertDescription>
                  Fix missing, invalid or conflicting X handles:
                  <ul className="my-1 max-h-32 overflow-y-auto tabular-nums">
                    {handleError.sheets.map(({ sheet, rows }) => (
                      <li key={sheet ?? "csv"}>
                        {sheet && `${sheet}: `}
                        {rows.length === 1 ? "Row" : "Rows"} {rows.join(", ")}
                      </li>
                    ))}
                  </ul>
                  Use one @handle or X profile link per cell. For bare usernames,
                  label one column “X handle”. Then upload the corrected file.
                </AlertDescription>
                <AlertAction>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label="Dismiss upload warning"
                    onClick={() => setHandleError(null)}
                  >
                    <X />
                  </Button>
                </AlertAction>
              </Alert>
            )}
          </CardHeader>
          {/* Scroll the body rather than clip it when the sibling codes card is
              shorter than the form, the waiting section and the list minimum. */}
          <CardContent className="flex flex-col gap-4 lg:h-0 lg:grow lg:overflow-y-auto">
            {isSelfEnrolling ? null : (
              <form onSubmit={handleAddEmails} className="flex flex-col gap-3">
                <Textarea
                  aria-label={`${labels.addressPlural} to add`}
                  value={emailInput}
                  onChange={(e) => setEmailInput(e.target.value)}
                  disabled={emailBusy}
                  rows={4}
                  placeholder={labels.placeholder}
                  className="max-h-48 resize-y overflow-y-auto text-sm"
                />
                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    type="submit"
                    variant="secondary"
                    disabled={emailBusy || !emailInput.trim()}
                    aria-busy={emailBusy}
                  >
                    {emailBusy ? (
                      <>
                        <Spinner data-icon="inline-start" />
                        Adding...
                      </>
                    ) : (
                      `Add ${labels.plural}`
                    )}
                  </Button>
                  {pendingEmailCount > 0 ? (
                    <span className="text-xs text-muted-dim tabular-nums">
                      {pendingEmailCount}{" "}
                      {pendingEmailCount === 1 ? labels.noun : labels.plural}{" "}
                      pasted
                    </span>
                  ) : null}
                </div>
              </form>
            )}
            {emailCount !== undefined && emailCount > 0 ? (
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <InputGroup className="sm:flex-1">
                  <InputGroupAddon>
                    <Search aria-hidden />
                  </InputGroupAddon>
                  <InputGroupInput
                    type="search"
                    aria-label={`Search ${labels.plural}`}
                    placeholder={`Search ${labels.plural}`}
                    value={emailSearch}
                    onChange={(e) => setEmailSearch(e.target.value)}
                    className="text-sm"
                  />
                </InputGroup>
                {isSelfEnrolling ? null : (
                  <ToggleGroup
                    aria-label={`Filter ${labels.plural} by claim status`}
                    value={[emailFilter]}
                    onValueChange={(next) => {
                      const picked = EMAIL_STATUS_FILTERS.find((f) => f === next[0]);
                      if (picked) setEmailFilter(picked);
                    }}
                    className="gap-1"
                  >
                    {EMAIL_STATUS_FILTERS.map((filter) => (
                      <ToggleGroupItem
                        key={filter}
                        value={filter}
                        variant="outline"
                        size="sm"
                      >
                        {statusLabels[filter]}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                )}
              </div>
            ) : null}
            {!isSelfEnrolling && emailSummary && unclaimedEmailCount > 0 ? (
              <div className="flex justify-end">
                <AlertDialog>
                  <AlertDialogTrigger
                    render={
                      <Button
                        size="sm"
                        variant="outline"
                        className="shrink-0"
                        disabled={emailBusy}
                      />
                    }
                  >
                    <UserMinus data-icon="inline-start" />
                    Remove unclaimed
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>
                        Remove {unclaimedEmailCount} unclaimed{" "}
                        {unclaimedEmailCount === 1 ? labels.noun : labels.plural}?
                      </AlertDialogTitle>
                      <AlertDialogDescription>
                        Only {labels.plural} that have not claimed a code are
                        removed. Everyone who already claimed stays on the list
                        with their code, and codes reserved for the removed{" "}
                        {labels.plural} return to the pool.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Cancel</AlertDialogCancel>
                      <AlertDialogAction
                        disabled={emailBusy}
                        onClick={handleRemoveUnclaimedEmails}
                      >
                        Remove unclaimed
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </div>
            ) : null}
            <CooldownSection
              eventId={id}
              enabled={canManage}
              pluralLabel={labels.plural}
              onSetWaived={(args) => setCooldownWaived(args)}
            />
            <RowList
              fill
              items={visibleEmails?.map((e) => {
                const emailId = e.id;
                const progress = perEntry
                  ? entryProgress(e.entryCount, e.claimedCodes.length)
                  : undefined;
                return {
                  key: emailId ?? e.email,
                  label: e.email,
                  detail: progress
                    ? `${progress.claimed} of ${progress.total} claimed`
                    : e.name,
                  pendingEntries: progress?.pending,
                  claimed: e.claimed && !isSelfEnrolling,
                  blocked: e.blocked,
                  onToggleBlock:
                    emailId === undefined
                      ? undefined
                      : () =>
                          setEmailBlocked({
                            id: emailId,
                            blocked: !e.blocked,
                          }).catch(() =>
                            toast.error(
                              e.blocked
                                ? `Failed to allow ${e.email} to claim`
                                : `Failed to block ${e.email}`
                            )
                          ),
                  onReclaim: e.claimed ? () => reviewReclaim(e.email) : undefined,
                  onRemove:
                    emailId === undefined
                      ? undefined
                      : () =>
                          removeEmail({ id: emailId }).catch(() =>
                            toast.error(`Failed to remove ${labels.noun}`)
                          ),
                };
              })}
              loadMore={{
                status: emailsPage.status,
                onLoadMore: () =>
                  emailsPage.loadMore(
                    isEmailFiltered ? FILTERED_EMAIL_SCAN_SIZE : LIST_PAGE_SIZE
                  ),
                label: isEmailFiltered
                  ? `Search more ${labels.plural}`
                  : `Load more ${labels.plural}`,
              }}
              emptyText={
                emailCount !== undefined && emailCount > 0
                  ? trimmedEmailSearch
                    ? `No ${filteredLabel} match "${trimmedEmailSearch}".`
                    : `No ${filteredLabel} yet.`
                  : isSelfEnrolling
                    ? "No one has claimed yet."
                    : `No ${labels.plural} yet.`
              }
            />
            <AlertDialog
              open={reclaimTarget?.eventId === id}
              onOpenChange={(open) => {
                if (!open) setReclaimTarget(null);
              }}
            >
              <AlertDialogContent className="max-h-[90dvh] overflow-y-auto">
                {reclaimTarget && (
                  <ReclaimConfirmation target={reclaimTarget} perEntry={perEntry} />
                )}
              </AlertDialogContent>
            </AlertDialog>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Ticket className="size-4 text-muted-dim" aria-hidden />
              Codes
              {codeSummary ? <Badge variant="secondary">{codeCount}</Badge> : null}
            </CardTitle>
            <CardDescription>
              {perEntry
                ? "Winners get one code per list entry."
                : `Each ${labels.noun} is assigned one unclaimed code.`}
              {codeSummary ? ` ${unclaimedCodeCount} still available.` : ""}
            </CardDescription>
            <CardAction className="col-span-full col-start-1 row-span-1 row-start-3 mt-2 flex w-full flex-wrap items-center gap-2 justify-self-start sm:col-span-1 sm:col-start-2 sm:row-span-2 sm:row-start-1 sm:mt-0 sm:w-auto sm:flex-nowrap sm:justify-self-end">
              {codeSummary && codeCount > 0 ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={exportCodes}
                  disabled={exportingCodes}
                >
                  {exportingCodes ? (
                    <Spinner data-icon="inline-start" />
                  ) : (
                    <Download data-icon="inline-start" />
                  )}
                  Export
                </Button>
              ) : null}
              <UploadButton busy={codeBusy} onFile={handleCodeFile} />
            </CardAction>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {access?.isGlobalAdmin && <EventStripeCodes eventId={id} />}
            {stripeClaimedCount > 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface/60 px-3 py-2.5 text-xs">
                <div className="flex flex-col gap-0.5">
                  <span className="font-medium text-foreground tabular-nums">
                    {event.stripeRedemptionSync?.status === "pending"
                      ? `Checking ${event.stripeRedemptionSync.total} claimed Stripe code${event.stripeRedemptionSync.total === 1 ? "" : "s"}…`
                      : stripeSyncedCount > 0
                        ? `${stripeRedeemedCount} of ${stripeClaimedCount} claimed Stripe code${stripeClaimedCount === 1 ? "" : "s"} redeemed`
                        : `${stripeClaimedCount} claimed Stripe code${stripeClaimedCount === 1 ? "" : "s"} · redemptions not checked yet`}
                  </span>
                  {event.stripeRedemptionSync?.status === "failed" ? (
                    <span className="text-destructive">
                      {event.stripeRedemptionSync.error ??
                        "Some Stripe codes could not be checked."}
                    </span>
                  ) : event.stripeRedemptionSync?.at && stripeSyncedCount > 0 ? (
                    <span className="text-muted-dim">
                      Last checked{" "}
                      {new Date(event.stripeRedemptionSync.at).toLocaleString()}
                    </span>
                  ) : null}
                </div>
                {isGlobalAdmin ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={
                      redemptionSyncBusy ||
                      event.stripeRedemptionSync?.status === "pending"
                    }
                    onClick={async () => {
                      setRedemptionSyncBusy(true);
                      try {
                        const res = await syncStripeRedemptions({ eventId: id });
                        if (res.stripeCodes > 0) {
                          toast.success(
                            `Checking ${res.stripeCodes} claimed Stripe code${res.stripeCodes === 1 ? "" : "s"}.`,
                          );
                        }
                      } catch (err) {
                        toast.error(
                          err instanceof Error
                            ? err.message
                            : "Could not check Stripe redemptions",
                        );
                      } finally {
                        setRedemptionSyncBusy(false);
                      }
                    }}
                  >
                    {redemptionSyncBusy ||
                    event.stripeRedemptionSync?.status === "pending" ? (
                      <Spinner data-icon="inline-start" />
                    ) : (
                      <RefreshCw data-icon="inline-start" />
                    )}
                    {stripeSyncedCount > 0
                      ? "Refresh redemptions"
                      : "Check Stripe redemptions"}
                  </Button>
                ) : null}
              </div>
            ) : null}
            {blockTypes.length > 1 && !event.countDuplicateEntries ? (
              <ClaimModeToggle
                id="manage-claim-mode"
                value={event.claimMode === "all" ? "all" : "one"}
                onChange={async (claimMode) => {
                  try {
                    await setClaimMode({ id, claimMode });
                    toast.success(
                      claimMode === "all"
                        ? "Attendees now get both codes"
                        : "Attendees now choose one code"
                    );
                  } catch (err) {
                    toast.error(
                      err instanceof Error
                        ? err.message
                        : "Could not change how codes are dispensed"
                    );
                  }
                }}
              />
            ) : null}
            <CodeBlocks
              types={blockTypes}
              blocks={codeSummary?.blocks}
              values={event.codeTypeValues}
              archived={event.archivedCodeTypes ?? []}
              stripeSync={event.stripeArchiveSync}
              canArchive={isGlobalAdmin}
              onRetryStripe={(codeType) =>
                retryStripeSync({ eventId: id, codeType })
              }
              onArchive={(codeType, archived) => {
                const result = setTypeArchived({
                  eventId: id,
                  codeType,
                  archived,
                });
                if (archived) {
                  setBlockTarget((prev) =>
                    prev === `existing:${codeType ?? ""}` ? null : prev
                  );
                }
                return result;
              }}
              onSetValue={(codeType, value) =>
                setTypeValue({ eventId: id, codeType, value })
              }
              onRename={(from, to) => {
                const result = renameCodeType({ eventId: id, from, to });
                // Keep the selection (and the filtered list) on the block
                // that was just renamed.
                setBlockTarget((prev) =>
                  prev === `existing:${from ?? ""}` ? `existing:${to}` : prev
                );
                setArchivedListType((prev) =>
                  prev === (from ?? "") ? to : prev
                );
                return result;
              }}
              onDelete={(codeType) => {
                const result = removeCodeType({ eventId: id, codeType });
                setBlockTarget((prev) =>
                  prev === `existing:${codeType ?? ""}` ? null : prev
                );
                return result;
              }}
            />
            {allBlocksArchived ? (
              <div className="flex flex-col gap-3">
                <p className="text-sm text-muted-foreground">
                  Every block on this event is archived. Unarchive one to add
                  codes to it.
                </p>
                <Field>
                  <FieldLabel>Show codes in</FieldLabel>
                  <div className="flex flex-wrap gap-2">
                    {blockTypes.map((t) => (
                      <Button
                        key={t || "__unnamed"}
                        type="button"
                        size="sm"
                        variant={listedType === t ? "secondary" : "outline"}
                        onClick={() => setArchivedListType(t)}
                      >
                        {t || "Unnamed block"}
                      </Button>
                    ))}
                  </div>
                </Field>
              </div>
            ) : (
            <form onSubmit={handleAddCodes} className="flex flex-col gap-3">
              {hasBlocks ? (
                <Field>
                  <FieldLabel>Add codes to</FieldLabel>
                  <div className="flex flex-wrap gap-2">
                    {openBlockTypes.map((t) => (
                      <Button
                        key={t || "__unnamed"}
                        type="button"
                        size="sm"
                        variant={
                          !isNewBlock && selectedType === t
                            ? "secondary"
                            : "outline"
                        }
                        onClick={() => setBlockTarget(`existing:${t}`)}
                      >
                        {t || "Unnamed block"}
                      </Button>
                    ))}
                    {blockTypes.length < 2 ? (
                      <Button
                        type="button"
                        size="sm"
                        variant={isNewBlock ? "secondary" : "outline"}
                        onClick={() => setBlockTarget("new")}
                      >
                        <Plus data-icon="inline-start" />
                        Second code block
                      </Button>
                    ) : null}
                  </div>
                  <FieldDescription>
                    {blockTypes.length < 2
                      ? "Events can have up to two code blocks. Attendees pick one by name when there are two."
                      : "This event has both code blocks. Pasted and uploaded codes go into the selected one."}
                  </FieldDescription>
                </Field>
              ) : null}
              {!hasBlocks || isNewBlock ? (
                <Field>
                  <FieldLabel htmlFor="new-block-name">
                    {hasBlocks ? "Second block name" : "Code name"}
                  </FieldLabel>
                  <Input
                    id="new-block-name"
                    value={newBlockName}
                    onChange={(e) => setNewBlockName(e.target.value)}
                    placeholder="e.g. $20 credits"
                    className="text-sm"
                  />
                  <FieldDescription>
                    {hasBlocks
                      ? "Required: attendees choose between the two blocks by name."
                      : "Optional with a single code block. Applies to pasted and uploaded codes."}
                  </FieldDescription>
                </Field>
              ) : null}
              {!hasBlocks || isNewBlock ? (
                <Field>
                  <FieldLabel htmlFor="new-block-value">Value</FieldLabel>
                  <Input
                    id="new-block-value"
                    value={newBlockValue}
                    onChange={(e) => setNewBlockValue(e.target.value)}
                    placeholder="e.g. 100 or Team plan"
                    className="text-sm"
                  />
                  <FieldDescription>
                    Optional, shown on the claim page. Numbers get a
                    &ldquo;$&rdquo; prefix; anything else is shown as-is.
                  </FieldDescription>
                </Field>
              ) : null}
              {needsFirstBlockName ? (
                <Field>
                  <FieldLabel htmlFor="first-block-name">
                    Name the existing block
                  </FieldLabel>
                  <Input
                    id="first-block-name"
                    value={firstBlockName}
                    onChange={(e) => setFirstBlockName(e.target.value)}
                    placeholder="e.g. $25 credits"
                    className="text-sm"
                  />
                  <FieldDescription>
                    Your current codes are unnamed. Give them a name so
                    attendees can tell the two blocks apart.
                  </FieldDescription>
                </Field>
              ) : null}
              <Textarea
                aria-label="Credit codes to add"
                value={codeInput}
                onChange={(e) => setCodeInput(e.target.value)}
                rows={4}
                placeholder={"CODE-001\nCODE-002"}
                className="max-h-48 resize-y overflow-y-auto font-mono text-sm"
              />
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  type="submit"
                  variant="secondary"
                  disabled={codeBusy || !codeInput.trim() || !codeFormReady}
                  aria-busy={codeBusy}
                >
                  {codeBusy ? (
                    <>
                      <Spinner data-icon="inline-start" />
                      Adding...
                    </>
                  ) : (
                    "Add codes"
                  )}
                </Button>
                {pendingCodeCount > 0 ? (
                  <span className="text-xs text-muted-dim tabular-nums">
                    {pendingCodeCount} code{pendingCodeCount === 1 ? "" : "s"} pasted
                  </span>
                ) : null}
              </div>
            </form>
            )}
            {blockTypes.length > 1 ? (
              // The "Add codes to" selection doubles as the list filter, so
              // one toggle controls both where codes go and which are shown.
              <RowList
                mono
                items={codeRows(false)}
                loadMore={{
                  status: codesPage.status,
                  onLoadMore: () => codesPage.loadMore(LIST_PAGE_SIZE),
                  label: "Load more codes",
                }}
                emptyText="No codes in this block yet."
              />
            ) : (
              <RowList
                mono
                items={codeRows(true)}
                loadMore={{
                  status: codesPage.status,
                  onLoadMore: () => codesPage.loadMore(LIST_PAGE_SIZE),
                  label: "Load more codes",
                }}
                emptyText="No codes yet."
              />
            )}
            <AlertDialog
              open={releaseTarget !== null}
              onOpenChange={(open) => {
                if (!open) setReleaseTarget(null);
              }}
            >
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    Release {releaseTarget?.code}?
                  </AlertDialogTitle>
                  <AlertDialogDescription>
                    This takes the code back from {releaseTarget?.claimedBy}{" "}
                    and returns it to the pool for someone else to claim.{" "}
                    {releaseTarget?.claimedBy} has already seen the code, so
                    only release it if they will not redeem it.{" "}
                    {isSelfEnrolling
                      ? "They can claim again from the event link."
                      : `They stay on the list and can claim again unless you remove or block them.`}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction
                    onClick={() => {
                      const target = releaseTarget;
                      setReleaseTarget(null);
                      if (!target) return;
                      releaseCode({
                        id: target.id,
                        claimedBy: target.claimedBy,
                      })
                        .then((res) =>
                          res.released
                            ? toast.success(
                                `${target.code} released from ${target.claimedBy}`
                              )
                            : toast.info(`${target.code} was already released`)
                        )
                        .catch((err) =>
                          toast.error(
                            mutationError(err, "Failed to release code")
                          )
                        );
                    }}
                  >
                    <Undo2 data-icon="inline-start" />
                    Release code
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </CardContent>
        </Card>
      </div>

      <EventAdminsCard eventId={id} />
    </div>
  );
}

export function ReclaimConfirmation({
  target: { eventId, email, reviewed, error },
  perEntry,
}: {
  target: ReclaimTarget;
  perEntry: boolean;
}) {
  const allowReclaim = useMutation(api.claims.allowReclaim);
  const count = reviewed?.codes.length;

  async function confirm() {
    if (!reviewed) return;
    try {
      const { removed } = await allowReclaim({ eventId, email, reviewed });
      toast.success(
        `Deleted ${removed} claimed code${removed === 1 ? "" : "s"} for ${email}`
      );
    } catch (err) {
      toast.error(mutationError(err, "Failed to allow re-claim"));
    }
  }

  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>Let {email} claim again?</AlertDialogTitle>
        <AlertDialogDescription>
          {reviewed ? (
            <>
              This permanently deletes {count === 1 ? "the code" : `all ${count} codes`}{" "}
              they claimed for this event. Deleted codes never return to the pool.
              Blocks left empty are removed. This does not revoke Stripe promotion codes.{" "}
              {reviewed.pickupIds.length > 0 &&
                "Any outstanding walk-up pickup links will stop working. "}
              {perEntry && "They keep their list entries. "}
              They can claim again if eligible and enough codes are available.
            </>
          ) : (
            <span role="status">{error ?? "Loading claimed codes…"}</span>
          )}
        </AlertDialogDescription>
      </AlertDialogHeader>
      {reviewed && (
        <ul
          aria-label="Codes to delete"
          className="max-h-[30dvh] overflow-y-auto text-sm wrap-anywhere"
        >
          {reviewed.codes.map(({ id, code, codeType }) => (
            <li key={id}>
              {codeType && `${codeType}: `}
              <code>{code}</code>
            </li>
          ))}
        </ul>
      )}
      <AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        {reviewed && (
          <AlertDialogAction variant="destructive" onClick={confirm}>
            <Trash2 data-icon="inline-start" />
            {count === 1 ? "Delete 1 code" : `Delete all ${count} codes`}
          </AlertDialogAction>
        )}
      </AlertDialogFooter>
    </>
  );
}

function CodeBlocks({
  types,
  blocks,
  values,
  archived,
  stripeSync,
  canArchive,
  onArchive,
  onRetryStripe,
  onRename,
  onSetValue,
  onDelete,
}: {
  types: string[];
  blocks: CodeBlockSummary[] | undefined;
  values: Record<string, string> | undefined;
  archived: string[];
  stripeSync: Record<string, StripeSync> | undefined;
  canArchive: boolean;
  onArchive: (
    codeType: string | undefined,
    archived: boolean
  ) => Promise<ArchiveResult>;
  onRetryStripe: (codeType: string | undefined) => Promise<unknown>;
  onRename: (from: string | undefined, to: string) => Promise<unknown>;
  onSetValue: (
    codeType: string | undefined,
    value: string | undefined
  ) => Promise<unknown>;
  onDelete: (
    codeType: string | undefined
  ) => Promise<{ removed: number; kept: number }>;
}) {
  if (types.length === 0) return null;
  const byType = new Map(blocks?.map((b) => [b.type, b]));
  const row = (type: string, isArchived: boolean) => (
    <CodeBlockRow
      key={type || "__unnamed"}
      type={type}
      block={byType.get(type)}
      value={values?.[blockKey(type)]}
      archived={isArchived}
      stripeSync={stripeSync?.[blockKey(type)]}
      canArchive={canArchive}
      onArchive={onArchive}
      onRetryStripe={onRetryStripe}
      onRename={onRename}
      onSetValue={onSetValue}
      onDelete={onDelete}
    />
  );
  const open = types.filter((t) => !archived.includes(t));
  const closed = types.filter((t) => archived.includes(t));
  return (
    <div className="flex flex-col gap-2">
      {open.map((type) => row(type, false))}
      {closed.length > 0 ? (
        <details className="group rounded-lg border border-dashed border-border">
          <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm text-muted-foreground [&::-webkit-details-marker]:hidden">
            <Archive className="size-4 shrink-0" aria-hidden />
            <span>
              Archived ({closed.length} block{closed.length === 1 ? "" : "s"})
            </span>
            <span className="ml-auto text-xs group-open:hidden">Show</span>
            <span className="ml-auto hidden text-xs group-open:inline">
              Hide
            </span>
          </summary>
          <div className="flex flex-col gap-2 border-t border-border p-2">
            <p className="px-1 text-xs text-muted-foreground">
              Archived blocks dispense no codes, and their Stripe promotion
              codes are deactivated. Claimed codes stay with their attendees.
            </p>
            {closed.map((type) => row(type, true))}
          </div>
        </details>
      ) : null}
    </div>
  );
}

function CodeBlockRow({
  type,
  block,
  value,
  archived,
  stripeSync,
  canArchive,
  onArchive,
  onRetryStripe,
  onRename,
  onSetValue,
  onDelete,
}: {
  type: string;
  block: CodeBlockSummary | undefined;
  value?: string;
  archived: boolean;
  stripeSync: StripeSync | undefined;
  canArchive: boolean;
  onArchive: (
    codeType: string | undefined,
    archived: boolean
  ) => Promise<ArchiveResult>;
  onRetryStripe: (codeType: string | undefined) => Promise<unknown>;
  onRename: (from: string | undefined, to: string) => Promise<unknown>;
  onSetValue: (
    codeType: string | undefined,
    value: string | undefined
  ) => Promise<unknown>;
  onDelete: (
    codeType: string | undefined
  ) => Promise<{ removed: number; kept: number }>;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(type);
  const [valueInput, setValueInput] = useState(value ?? "");
  const count = block?.total ?? 0;
  const claimed = block?.claimed ?? 0;
  const available = block?.available ?? 0;
  const blockTerms = block?.mixedTerms
    ? [
        { redemptions: 2, months: 1 },
        { redemptions: 1, months: 2 },
      ]
    : block?.termsKind
      ? Array.from({ length: block.termsCount }, () => block.termsKind!)
      : [];
  const valueSummary = value
    ? blockTermsSummary(value, count, blockTerms)
    : null;
  const expiryInputs: (number | undefined)[] = [];
  if (block?.expiryMin !== undefined) expiryInputs.push(block.expiryMin);
  if (block?.expiryMax !== undefined && block.expiryMax !== block.expiryMin) {
    expiryInputs.push(block.expiryMax);
  }
  if (block?.hasNeverExpire) expiryInputs.push(undefined);
  const expiry = blockExpirySummary(expiryInputs);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    const to = name.trim();
    const newValue = valueInput.trim();
    const renaming = to !== "" && to !== type;
    const valueChanged = newValue !== (value ?? "");
    if (!renaming && !valueChanged) {
      setEditing(false);
      setName(type);
      setValueInput(value ?? "");
      return;
    }
    setEditing(false);
    try {
      if (renaming) {
        void onRename(type || undefined, to)
          .then(() => toast.success(type ? `Renamed “${type}” to “${to}”` : `Named code block “${to}”`))
          .catch((err) => toast.error(mutationError(err, "Failed to rename code block")));
      }
      if (valueChanged) {
        void onSetValue(
          (renaming ? to : type) || undefined,
          newValue || undefined
        ).then(() => toast.success(newValue ? "Block value saved" : "Block value cleared"))
          .catch((err) => toast.error(mutationError(err, "Failed to save block value")));
      }
      setEditing(false);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to update code block"
      );
    }
  }

  async function handleArchive(next: boolean) {
    try {
      const { unclaimed, stripeCodes } = await onArchive(
        type || undefined,
        next
      );
      const stripeNote =
        stripeCodes > 0
          ? `, ${next ? "deactivating" : "reactivating"} ${stripeCodes} in Stripe`
          : "";
      toast.success(
        next
          ? `Archived block${type ? ` “${type}”` : ""}: ${unclaimed} unclaimed code${unclaimed === 1 ? "" : "s"} held back${stripeNote}`
          : `Unarchived block${type ? ` “${type}”` : ""}: ${unclaimed} code${unclaimed === 1 ? "" : "s"} available again${stripeNote}`
      );
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : `Failed to ${next ? "archive" : "unarchive"} code block`
      );
    }
  }

  return (
    <div
      className={cn(
        "rounded-lg border border-border bg-surface",
        archived && "opacity-80"
      )}
    >
      {editing ? (
        <form
          onSubmit={handleSave}
          className="flex flex-wrap items-center gap-2 px-3 py-2"
        >
          <Input
            autoFocus
            aria-label="Code block name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. $20 credits"
            className="h-7 max-w-48 text-sm"
          />
          <Input
            aria-label="Code block value"
            value={valueInput}
            onChange={(e) => setValueInput(e.target.value)}
            placeholder="Value, e.g. 100 or Team plan"
            className="h-7 max-w-48 text-sm"
          />
          <Button type="submit" size="xs" variant="secondary">
            Save
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="text-muted-foreground"
            onClick={() => {
              setEditing(false);
              setName(type);
              setValueInput(value ?? "");
            }}
          >
            Cancel
          </Button>
        </form>
      ) : (
        <>
          <div className="flex min-h-10 items-center gap-2 px-3 py-1.5">
            <Ticket className="size-4 shrink-0 text-muted-dim" aria-hidden />
            <span
              className={cn(
                "truncate text-sm font-medium",
                !type && "text-muted-foreground"
              )}
            >
              {type || "Unnamed block"}
            </span>
            {archived ? <Badge variant="secondary">Archived</Badge> : null}
            <Button
              size="xs"
              variant="ghost"
              className="ml-auto text-muted-foreground"
              onClick={() => setEditing(true)}
            >
              Edit
            </Button>
            {canArchive && archived ? (
              <Button
                size="xs"
                variant="ghost"
                className="text-muted-foreground"
                onClick={() => handleArchive(false)}
              >
                <ArchiveRestore data-icon="inline-start" />
                Unarchive
              </Button>
            ) : canArchive ? (
              <AlertDialog>
                <AlertDialogTrigger
                  render={
                    <Button
                      size="xs"
                      variant="ghost"
                      className="text-muted-foreground"
                    />
                  }
                >
                  <Archive data-icon="inline-start" />
                  Archive
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>
                      Archive the &ldquo;{type || "Unnamed"}&rdquo; block?
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                      Attendees can no longer claim from this block, and its{" "}
                      {available} unclaimed code{available === 1 ? "" : "s"}{" "}
                      stay{available === 1 ? "s" : ""} on record. Codes
                      already dispensed are kept, so attendees can still see
                      their code. Codes generated in Code studio are also
                      deactivated in Stripe, so they can no longer be redeemed;
                      pasted codes are not changed. You can unarchive the block
                      at any time, which reactivates them.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction onClick={() => handleArchive(true)}>
                      Archive block
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            ) : null}
            <AlertDialog>
              <AlertDialogTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    className="shrink-0 text-muted-foreground"
                    aria-label={`Delete block ${type || "Unnamed"}`}
                  />
                }
              >
                <Trash2 />
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    Delete the &ldquo;{type || "Unnamed"}&rdquo; block?
                  </AlertDialogTitle>
                  <AlertDialogDescription>
                    This removes the block and all of its unclaimed codes.
                    Codes already dispensed are kept, so attendees keep their
                    claim status and can still see their code. This does not
                    revoke Stripe promotion codes.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction
                    onClick={() => {
                      onDelete(type || undefined)
                        .then(({ removed, kept }) =>
                          toast.success(
                            `Deleted block${type ? ` “${type}”` : ""}: ${removed} unclaimed code${removed === 1 ? "" : "s"} removed${kept > 0 ? `, ${kept} claimed kept` : ""}`
                          )
                        )
                        .catch((err) =>
                          toast.error(
                            err instanceof Error
                              ? err.message
                              : "Failed to delete code block"
                          )
                        );
                    }}
                  >
                    Delete block
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
          <dl className="grid grid-cols-1 border-t border-border sm:grid-cols-3 sm:divide-x sm:divide-border">
            <BlockStat label="Value per code">
              {valueSummary ? (
                <>
                  <span className="truncate text-xl font-semibold tracking-tight tabular-nums">
                    {valueSummary.headline}
                  </span>
                  {valueSummary.detail ? (
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {valueSummary.detail}
                    </span>
                  ) : null}
                </>
              ) : (
                <button
                  type="button"
                  className="text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                  onClick={() => setEditing(true)}
                >
                  Not set, add a value
                </button>
              )}
            </BlockStat>
            <BlockStat label="Codes expire">
              <span
                className={cn(
                  "text-xl font-semibold tracking-tight",
                  expiry.status === "none" && "text-base font-normal text-muted-foreground",
                  expiry.status === "expired" && "text-destructive"
                )}
              >
                {expiry.label}
              </span>
              {expiry.status === "expired" ? (
                <Badge variant="destructive">Expired</Badge>
              ) : expiry.status === "partlyExpired" ? (
                <Badge variant="destructive">Some expired</Badge>
              ) : null}
            </BlockStat>
            <BlockStat label="Codes">
              <span className="text-xl font-semibold tracking-tight tabular-nums">
                {available}
              </span>
              <span className="text-xs text-muted-foreground tabular-nums">
                available · {claimed} of {count} claimed
              </span>
            </BlockStat>
          </dl>
          {stripeSync ? (
            <StripeSyncStatus
              sync={stripeSync}
              canRetry={canArchive}
              onRetry={() => onRetryStripe(type || undefined)}
            />
          ) : null}
        </>
      )}
    </div>
  );
}

type StripeSync = NonNullable<Doc<"events">["stripeArchiveSync"]>[string];
type ArchiveResult = { unclaimed: number; claimed: number; stripeCodes: number };

function StripeSyncStatus({
  sync,
  canRetry,
  onRetry,
}: {
  sync: StripeSync;
  canRetry: boolean;
  onRetry: () => Promise<unknown>;
}) {
  const [retrying, setRetrying] = useState(false);
  const verb = sync.active ? "reactivat" : "deactivat";
  const plural = sync.total === 1 ? "" : "s";
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-border px-3 py-1.5 text-xs",
        sync.status === "failed" ? "text-destructive" : "text-muted-foreground"
      )}
    >
      {sync.status === "pending" ? (
        <>
          <Spinner className="size-3" />
          <span>
            Stripe: {verb}ing {sync.total} promotion code{plural}…
          </span>
        </>
      ) : sync.status === "done" ? (
        <span>
          Stripe: {sync.updated} promotion code{plural} {verb}ed
        </span>
      ) : (
        <>
          <span>
            Stripe: {sync.updated} of {sync.total} promotion code{plural}{" "}
            {verb}ed, {sync.failed} failed
            {sync.error ? `: ${sync.error}` : ""}
          </span>
          {canRetry ? (
            <Button
              size="xs"
              variant="outline"
              disabled={retrying}
              onClick={async () => {
                setRetrying(true);
                try {
                  await onRetry();
                } catch (err) {
                  toast.error(
                    err instanceof Error ? err.message : "Failed to retry"
                  );
                } finally {
                  setRetrying(false);
                }
              }}
            >
              {retrying ? <Spinner data-icon="inline-start" /> : null}
              Retry
            </Button>
          ) : null}
        </>
      )}
    </div>
  );
}

function BlockStat({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1 border-t border-border px-3 py-2.5 first:border-t-0 sm:border-t-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
        {children}
      </dd>
    </div>
  );
}

function EventAdminsCard({ eventId }: { eventId: Id<"events"> }) {
  const admins = useQuery(api.eventAdmins.list, { eventId });
  const addAdmin = useMutation(api.eventAdmins.add).withOptimisticUpdate(optimistic.addEventAdminOptimistic);
  const addAdmins = useMutation(api.eventAdmins.addMany);
  const removeAdmin = useMutation(api.eventAdmins.remove).withOptimisticUpdate(optimistic.removeEventAdminOptimistic);

  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    // A pasted list in the single box goes through the bulk add.
    const several = /[\s,;]/.test(email.trim());
    const found = several
      ? extractAdminEmails(email)
      : [singleAdminEmail(email)].filter((e): e is string => e !== null);
    if (found.length === 0) {
      toast.error("Enter a valid email address");
      return;
    }
    if (found.length > MAX_BULK_ADMINS) {
      toast.error(`Add at most ${MAX_BULK_ADMINS} organizers at a time`);
      return;
    }
    const submittedEmail = email;
    setSubmitting(several);
    setEmail("");
    try {
      if (several) {
        toast.success(
          bulkAddSummary(await addAdmins({ eventId, emails: found }), "organizers")
        );
      } else {
        await addAdmin({ eventId, email: found[0] });
        toast.success(`${found[0]} can now manage this event`);
      }
    } catch (err) {
      setEmail((current) => current === "" ? submittedEmail : current);
      toast.error(
        err instanceof Error ? err.message : "Failed to add organizer"
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldCheck className="size-4 text-muted-dim" aria-hidden />
          Organizers
          {admins && admins.length > 0 ? (
            <span className="text-sm font-normal text-muted-dim tabular-nums">
              {admins.length}
            </span>
          ) : null}
        </CardTitle>
        <CardDescription>
          Organizers can edit this event and manage its attendees and codes.
          Global admins always have access.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        <form onSubmit={handleAdd} className="flex flex-col gap-2">
          <Label htmlFor="organizer-email">Add an organizer</Label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <InputGroup className="sm:max-w-sm">
              <InputGroupAddon>
                <Mail aria-hidden />
              </InputGroupAddon>
              <InputGroupInput
                id="organizer-email"
                type="text"
                inputMode="email"
                autoComplete="off"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="organizer@example.com"
                className="text-sm"
              />
            </InputGroup>
            <Button
              type="submit"
              disabled={submitting}
              aria-busy={submitting}
              className="sm:w-auto"
            >
              <UserPlus data-icon="inline-start" />
              {submitting ? "Adding..." : "Add organizer"}
            </Button>
          </div>
          <p className="text-xs text-muted-dim">
            They sign in with this email and find the event under Admin.
          </p>
        </form>
        <BulkAdminAdd
          noun="organizers"
          onAdd={(emails) => addAdmins({ eventId, emails })}
        />
        {!admins ? (
          <div className="flex flex-col gap-2">
            <Skeleton className="h-12 rounded-lg" />
            <Skeleton className="h-12 rounded-lg" />
          </div>
        ) : admins.length === 0 ? (
          <div className="flex flex-col items-center gap-1 rounded-lg border border-dashed border-border px-4 py-6 text-center">
            <Users className="size-5 text-muted-dim" aria-hidden />
            <p className="text-sm font-medium">No organizers yet</p>
            <p className="text-xs text-muted-dim">
              Only global admins can manage this event.
            </p>
          </div>
        ) : (
          <ul className="flex flex-col gap-2">
            {admins.map((a) => (
              <li
                key={a._id}
                className="flex items-center gap-3 rounded-lg border border-border bg-surface px-3 py-2"
              >
                <span
                  aria-hidden
                  className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-medium text-muted-foreground uppercase"
                >
                  {a.email.charAt(0)}
                </span>
                <span className="min-w-0 flex-1 truncate text-sm">
                  {a.email}
                </span>
                {a.isSelf ? <Badge variant="secondary">You</Badge> : null}
                <AlertDialog>
                  <AlertDialogTrigger
                    render={
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        className="shrink-0 text-muted-foreground"
                        aria-label={`Remove ${a.email}`}
                        disabled={optimistic.isOptimisticId(a._id)}
                      />
                    }
                  >
                    <Trash2 />
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>
                        {a.isSelf
                          ? "Remove yourself as an organizer?"
                          : `Remove ${a.email}?`}
                      </AlertDialogTitle>
                      <AlertDialogDescription>
                        {a.isSelf
                          ? "You'll lose access to this event unless you're a global admin."
                          : "They'll no longer be able to manage this event."}
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Cancel</AlertDialogCancel>
                      <AlertDialogAction
                        variant="destructive"
                        disabled={optimistic.isOptimisticId(a._id)}
                        onClick={() =>
                          removeAdmin({ id: a._id }).catch((err) =>
                            toast.error(
                              err instanceof Error
                                ? err.message
                                : "Failed to remove organizer"
                            )
                          )
                        }
                      >
                        Remove
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

// Same splitting as the add handlers, so the live count matches what submit
// will actually send.
function countItems(input: string): number {
  return input.split(/[\n,;\s]+/).filter(Boolean).length;
}

function StatCard({
  label,
  value,
  sub,
}: {
  label: string;
  value?: number;
  sub?: string;
}) {
  const display = useCountUp(value ?? 0);
  return (
    <div className="flex flex-col gap-3 py-5 sm:px-8 sm:first:pl-0">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {value === undefined ? (
        <Skeleton className="h-9 w-14 rounded-md" />
      ) : (
        <span className="font-heading text-3xl font-semibold tracking-tight tabular-nums">
          {display}
        </span>
      )}
      {sub && value !== undefined ? (
        <span className="text-xs text-muted-dim tabular-nums">{sub}</span>
      ) : null}
    </div>
  );
}

function UploadButton({
  busy,
  onFile,
}: {
  busy: boolean;
  onFile: (file: File) => void;
}) {
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={busy}
      aria-busy={busy}
      render={<label />}
      nativeButton={false}
    >
      {busy ? (
        <Spinner data-icon="inline-start" />
      ) : (
        <Upload data-icon="inline-start" />
      )}
      CSV / XLSX
      <input
        type="file"
        accept=".csv,.txt,.xlsx,text/csv,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        className="sr-only"
        disabled={busy}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) onFile(file);
        }}
      />
    </Button>
  );
}

function RowList({
  items,
  emptyText,
  mono,
  fill,
  loadMore,
}: {
  items?: {
    key: string;
    label: string;
    detail?: string;
    tag?: string;
    claimed?: boolean;
    pendingEntries?: number;
    blocked?: boolean;
    claimedBy?: string;
    redeemedTimes?: number;
    redemptionSynced?: boolean;
    onReclaim?: () => void;
    onToggleBlock?: () => void;
    onRelease?: () => void;
    onRemove?: () => void;
  }[];
  emptyText: string;
  mono?: boolean;
  // Grow to take the remaining height of a flex parent (scrolling inside)
  // instead of capping at a fixed max height.
  fill?: boolean;
  loadMore?: {
    status: "CanLoadMore" | "LoadingMore" | "Exhausted" | "LoadingFirstPage";
    onLoadMore: () => void;
    label?: string;
  };
}) {
  if (!items) {
    return (
      <div className="flex flex-col gap-2">
        <Skeleton className="h-9 rounded-md" />
        <Skeleton className="h-9 rounded-md" />
      </div>
    );
  }
  const loadMoreControl =
    loadMore?.status === "CanLoadMore" ? (
      <Button
        variant="outline"
        size="sm"
        className="self-start"
        onClick={loadMore.onLoadMore}
      >
        {loadMore.label ?? "Load more"}
      </Button>
    ) : loadMore?.status === "LoadingMore" ? (
      <p className="text-xs text-muted-dim">Loading…</p>
    ) : null;
  if (items.length === 0) {
    return (
      <div className="flex flex-col gap-2">
        <p className="rounded-md border border-dashed border-border px-3 py-4 text-center text-xs text-muted-dim">
          {emptyText}
        </p>
        {loadMoreControl}
      </div>
    );
  }
  return (
    <>
      <ul
        className={cn(
          "divide-y divide-border overflow-y-auto border-y border-border",
          // grow + h-0 (not flex-1) so the list's flex basis is 0 rather than
          // 0% — a percentage basis in an indefinite-height column falls back
          // to content size, letting a long list grow the page instead of
          // scrolling within the space left by the taller sibling card.
          // Only zero the basis on lg, where the grid row is stretched by the
          // sibling card; in the single-column stack nothing stretches the row,
          // so a zero height would collapse the card entirely.
          fill ? "max-h-72 lg:h-0 lg:max-h-none lg:min-h-56 lg:grow" : "max-h-72"
        )}
      >
      {items.map((item) => (
        <li
          key={item.key}
          className={cn(
            "flex min-h-10 items-center justify-between gap-3 px-1 py-1.5 transition-colors hover:bg-surface",
            item.pendingEntries !== undefined && "flex-wrap gap-y-1"
          )}
        >
          <span
            className={cn(
              "flex min-w-0",
              item.pendingEntries !== undefined ? "flex-col" : "items-center gap-2"
            )}
          >
            <span
              className={cn(
                "truncate text-sm",
                mono && "font-mono text-xs",
                item.blocked && "text-muted-foreground line-through"
              )}
            >
              {item.label}
            </span>
            {item.detail ? (
              <span className="truncate text-xs text-muted-foreground">
                {item.detail}
              </span>
            ) : null}
            {item.tag ? (
              <Badge
                variant="outline"
                className="max-w-24 shrink-0 truncate text-[10px] sm:max-w-40"
              >
                {item.tag}
              </Badge>
            ) : null}
          </span>
          <span className="flex shrink-0 items-center gap-1">
            {item.pendingEntries ? (
              <Badge variant="outline">{item.pendingEntries} pending</Badge>
            ) : item.claimed ? (
              <Badge variant="secondary" className="text-[10px]">
                <Check data-icon="inline-start" />
                {item.pendingEntries === 0 ? "Fully claimed" : "Claimed"}
              </Badge>
            ) : null}
            {item.blocked ? (
              <Badge variant="destructive" className="text-[10px]">
                <Ban data-icon="inline-start" />
                Blocked
              </Badge>
            ) : null}
            {item.onToggleBlock ? (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={
                  item.blocked
                    ? `Allow ${item.label} to claim`
                    : `Block ${item.label} from claiming`
                }
                title={item.blocked ? "Allow claiming" : "Block from claiming"}
                onClick={item.onToggleBlock}
                disabled={optimistic.isOptimisticId(item.key)}
                className="shrink-0 text-muted-foreground"
              >
                {item.blocked ? <Undo2 /> : <Ban />}
              </Button>
            ) : null}
            {item.onReclaim ? (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`Allow ${item.label} to claim again`}
                title="Allow re-claim"
                onClick={item.onReclaim}
                disabled={optimistic.isOptimisticId(item.key)}
                className="shrink-0 text-muted-foreground"
              >
                <RotateCcw />
              </Button>
            ) : null}
            {item.claimedBy ? (
              <>
                {item.redeemedTimes !== undefined && item.redeemedTimes > 0 ? (
                  <Badge variant="outline" className="shrink-0 text-[10px]">
                    Redeemed{item.redeemedTimes > 1 ? ` ×${item.redeemedTimes}` : ""}
                  </Badge>
                ) : item.redemptionSynced ? (
                  <span className="shrink-0 text-[10px] text-muted-dim">
                    Unredeemed
                  </span>
                ) : null}
                <Badge
                  variant="secondary"
                  className="max-w-32 shrink-0 truncate text-[10px] sm:max-w-48"
                >
                  <Check data-icon="inline-start" />
                  {item.claimedBy}
                </Badge>
                {item.onRelease ? (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Release ${item.label} from ${item.claimedBy}`}
                    title="Release code"
                    onClick={item.onRelease}
                    disabled={optimistic.isOptimisticId(item.key)}
                    className="shrink-0 text-muted-foreground"
                  >
                    <Undo2 />
                  </Button>
                ) : null}
              </>
            ) : item.onRemove ? (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`Remove ${item.label}`}
                onClick={item.onRemove}
                disabled={optimistic.isOptimisticId(item.key)}
                className="shrink-0 text-muted-foreground"
              >
                <X />
              </Button>
            ) : null}
          </span>
        </li>
      ))}
      </ul>
      {loadMoreControl}
    </>
  );
}

// The page heading doubles as the event's name editor: the pencil swaps it
// for an input, Enter or Save renames, Escape or Cancel puts it back.
function EventTitle({ id, name }: { id: Id<"events">; name: string }) {
  const renameEvent = useMutation(api.events.rename).withOptimisticUpdate(optimistic.renameEventOptimistic);
  const [draft, setDraft] = useState<string | null>(null);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    const next = (draft ?? "").trim();
    if (!next) return;
    if (next === name) {
      setDraft(null);
      return;
    }
    setDraft(null);
    try {
      await renameEvent({ id, name: next });
      toast.success(`Event renamed to “${next}”`);
    } catch (err) {
      toast.error(mutationError(err, "Failed to rename event"));
    }
  }

  if (draft === null) {
    return (
      <div className="flex items-start gap-1">
        <h1 className="min-w-0 font-heading text-3xl font-semibold tracking-[-0.02em] wrap-anywhere">
          {name}
        </h1>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Edit event name"
          title="Edit event name"
          onClick={() => setDraft(name)}
          className="mt-1 shrink-0 text-muted-foreground"
        >
          <Pencil />
        </Button>
      </div>
    );
  }
  return (
    <form onSubmit={handleSave} className="flex flex-wrap items-center gap-2">
      <Input
        autoFocus
        aria-label="Event name"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") setDraft(null);
        }}
        className="h-11 w-full font-heading text-2xl font-semibold tracking-[-0.02em] sm:w-96 md:text-2xl"
      />
      <Button type="submit" size="sm" disabled={!draft.trim()}>
        Save
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => setDraft(null)}
      >
        Cancel
      </Button>
    </form>
  );
}

export type EventDetailsFormHandle = {
  validate: () => boolean;
  save: () => Promise<{ ok: true; slug: string } | { ok: false }>;
};

type PreviewTab = {
  opener: unknown;
  closed: boolean;
  close: () => void;
  location: { replace: (url: string) => void };
};

export async function openSavedPreview(
  form: EventDetailsFormHandle,
  openTab: (
    url: string,
    target: string,
    features?: string
  ) => PreviewTab | null = (url, target, features) =>
    window.open(url, target, features)
): Promise<boolean> {
  if (!form.validate()) return false;
  // Open the tab synchronously inside the click gesture so popup blockers
  // allow it once the save mutation finishes.
  const tab = openTab("", "_blank");
  if (tab) tab.opener = null;
  let res: { ok: true; slug: string } | { ok: false };
  try {
    res = await form.save();
  } catch (err) {
    tab?.close();
    throw err;
  }
  if (!res.ok) {
    tab?.close();
    return false;
  }
  const url = `/${res.slug}?preview=1`;
  if (tab && !tab.closed) {
    tab.location.replace(url);
  } else {
    openTab(url, "_blank", "noopener,noreferrer");
  }
  return true;
}

export function PreviewClaimButton({
  slug,
  dirty,
  saving,
  onSaveAndPreview,
}: {
  slug: string;
  dirty: boolean;
  saving: boolean;
  onSaveAndPreview: () => void;
}) {
  if (dirty) {
    return (
      <Button
        type="button"
        variant="outline"
        disabled={saving}
        aria-busy={saving}
        onClick={onSaveAndPreview}
      >
        {saving ? (
          <Spinner data-icon="inline-start" />
        ) : (
          <Eye data-icon="inline-start" />
        )}
        {saving ? "Saving..." : "Save & preview"}
      </Button>
    );
  }
  return (
    <Button
      variant="outline"
      render={
        <Link
          href={`/${slug}?preview=1`}
          target="_blank"
          rel="noreferrer"
        />
      }
      nativeButton={false}
    >
      <Eye data-icon="inline-start" />
      Preview claim
    </Button>
  );
}

function PublishToggleButton({
  event,
  compact = false,
}: {
  event: Pick<Doc<"events">, "_id" | "name" | "unpublishedAt">;
  compact?: boolean;
}) {
  const setEventPublished = useMutation(api.events.setPublished);
  const [busy, setBusy] = useState(false);
  const isUnpublished = event.unpublishedAt !== undefined;

  async function toggle(published: boolean) {
    if (busy) return;
    setBusy(true);
    try {
      await setEventPublished({ id: event._id, published });
      toast.success(
        published
          ? `Event "${event.name}" published`
          : `Event "${event.name}" unpublished`,
      );
    } catch (err) {
      toast.error(
        mutationError(
          err,
          `Failed to ${published ? "publish" : "unpublish"} event`,
        ),
      );
    } finally {
      setBusy(false);
    }
  }

  if (isUnpublished) {
    return (
      <Button
        type="button"
        variant="brand"
        disabled={busy}
        onClick={() => void toggle(true)}
      >
        <Globe data-icon="inline-start" />
        {compact ? "Publish" : "Publish event"}
      </Button>
    );
  }

  return (
    <AlertDialog>
      <AlertDialogTrigger
        render={<Button type="button" variant="outline" disabled={busy} />}
      >
        <EyeOff data-icon="inline-start" />
        {compact ? "Unpublish" : "Unpublish event"}
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Unpublish “{event.name}”?</AlertDialogTitle>
          <AlertDialogDescription>
            The public claim page will be hidden and new claims will be paused.
            Attendees, codes, and Stripe batches stay intact, and you can
            publish it again anytime.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={() => void toggle(false)}>
            Unpublish event
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function EventDetailsForm({
  event,
  canDelete,
  onDirtyChange,
  ref,
}: {
  event: Doc<"events">;
  canDelete: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  ref?: Ref<EventDetailsFormHandle>;
}) {
  const updateEvent = useMutation(api.events.update).withOptimisticUpdate(optimistic.updateEventOptimistic);
  const removeEvent = useMutation(api.events.remove).withOptimisticUpdate(optimistic.removeEventOptimistic);
  const setEventArchived = useMutation(api.events.setArchived);
  const router = useRouter();

  const [name, setName] = useState(event.name);
  // A rename from the page heading reaches this form too, unless the Name
  // field holds an edit of its own.
  const [savedName, setSavedName] = useState(event.name);
  if (event.name !== savedName) {
    setSavedName(event.name);
    if (name.trim() === savedName) setName(event.name);
  }
  const [slug, setSlug] = useState(event.slug);
  const [description, setDescription] = useState(event.description ?? "");
  const [adminNoteDraft, setAdminNoteDraft] = useState<string | null>(null);
  const adminNote = adminNoteDraft ?? event.adminNote ?? "";
  const adminNoteChanged =
    adminNoteDraft !== null && adminNoteDraft.trim() !== (event.adminNote ?? "");
  const [eventDate, setEventDate] = useState(event.eventDate ?? "");
  const [eventEndDate, setEventEndDate] = useState(event.eventEndDate ?? "");
  const [claimInstructions, setClaimInstructions] = useState(
    event.claimInstructions ?? ""
  );
  const initialAccessMode: ClaimAccessMode = hasAllowedDomains(event)
    ? "domain"
    : event.dynamic
      ? "dynamic"
      : "list";
  const [accessMode, setAccessMode] = useState<ClaimAccessMode>(initialAccessMode);
  const [allowedDomainsInput, setAllowedDomainsInput] = useState(
    (event.allowedDomains ?? []).join(", ")
  );
  const [identity, setIdentity] = useState<AttendeeIdentity>(
    event.identity ?? "email"
  );
  const [signInMessage, setSignInMessage] = useState(
    event.signInMessage ?? ""
  );
  const [claimMessageDraft, setClaimMessageDraft] = useState<string | null>(
    null
  );
  const claimMessage = claimMessageDraft ?? event.claimMessage ?? "";
  const claimMessageChanged =
    claimMessageDraft !== null &&
    claimMessageDraft.trim() !== (event.claimMessage ?? "");
  const [contactEmail, setContactEmail] = useState(event.contactEmail ?? "");
  const [hasLocalEdits, setHasLocalEdits] = useState(false);
  const editVersionRef = useRef(0);
  function markEdited() {
    editVersionRef.current += 1;
    setHasLocalEdits(true);
  }
  const parsedDomains = parseAllowedDomains(allowedDomainsInput);
  const savedDomains = event.allowedDomains ?? [];
  const domainsDirty =
    accessMode === "domain" &&
    (parsedDomains.invalid.length > 0 ||
      parsedDomains.domains.length !== savedDomains.length ||
      parsedDomains.domains.some((d, i) => d !== savedDomains[i]));
  const dirty =
    name.trim() !== event.name ||
    slugify(slug) !== event.slug ||
    description.trim() !== (event.description ?? "") ||
    adminNoteChanged ||
    eventDate !== (event.eventDate ?? "") ||
    eventEndDate !== (event.eventEndDate ?? "") ||
    claimInstructions.trim() !== (event.claimInstructions ?? "") ||
    accessMode !== initialAccessMode ||
    domainsDirty ||
    identity !== (event.identity ?? "email") ||
    signInMessage.trim() !== (event.signInMessage ?? "") ||
    claimMessageChanged ||
    contactEmail.trim().toLowerCase() !== (event.contactEmail ?? "");

  const formElRef = useRef<HTMLFormElement>(null);
  const savingRef = useRef(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    onDirtyChange?.(hasLocalEdits && dirty);
  }, [hasLocalEdits, dirty, onDirtyChange]);

  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  function validateForm(): boolean {
    if (formElRef.current && !formElRef.current.reportValidity()) {
      return false;
    }
    if (!name.trim()) {
      toast.error("Event name is required.");
      return false;
    }
    if (!slugify(slug)) {
      toast.error("Slug must contain letters or numbers.");
      return false;
    }
    if (accessMode === "domain") {
      if (parsedDomains.invalid.length > 0) {
        toast.error(
          `Enter valid email domains (for example, acme.com): ${parsedDomains.invalid.join(", ")}`
        );
        return false;
      }
      if (parsedDomains.domains.length === 0) {
        toast.error("Enter at least one allowed company email domain.");
        return false;
      }
      if (parsedDomains.domains.length > MAX_ALLOWED_DOMAINS) {
        toast.error(
          `Add up to ${MAX_ALLOWED_DOMAINS} allowed email domains per event.`
        );
        return false;
      }
    }
    return true;
  }

  async function saveDetails(): Promise<
    { ok: true; slug: string } | { ok: false }
  > {
    if (savingRef.current) return { ok: false };
    if (!validateForm()) return { ok: false };
    savingRef.current = true;
    setSaving(true);
    const nextSlug = slugify(slug);
    setSlug(nextSlug);
    const submittedAdminNote = adminNoteDraft;
    const submittedClaimMessage = claimMessageDraft;
    const editVersion = editVersionRef.current;
    try {
      await updateEvent({
        id: event._id,
        name,
        slug: nextSlug,
        description: description || undefined,
        ...(adminNoteChanged ? { adminNote } : {}),
        eventDate: eventDate || undefined,
        eventEndDate,
        claimInstructions: claimInstructions || undefined,
        dynamic: accessMode === "dynamic" ? true : undefined,
        allowedDomains: accessMode === "domain" ? parsedDomains.domains : [],
        identity,
        signInMessage,
        ...(claimMessageChanged ? { claimMessage } : {}),
        contactEmail,
      });
      setAdminNoteDraft((current) =>
        current === submittedAdminNote ? null : current
      );
      setClaimMessageDraft((current) =>
        current === submittedClaimMessage ? null : current
      );
      if (editVersionRef.current === editVersion) {
        setHasLocalEdits(false);
      }
      toast.success("Event saved");
      return { ok: true, slug: nextSlug };
    } catch (err) {
      toast.error(
        mutationError(
          err,
          err instanceof Error ? err.message : "Failed to save"
        )
      );
      return { ok: false };
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  useImperativeHandle(ref, () => ({
    validate: validateForm,
    save: saveDetails,
  }));

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    await saveDetails();
  }

  async function handleArchiveToggle() {
    const archived = event.archivedAt === undefined;
    try {
      await setEventArchived({ id: event._id, archived });
      toast.success(
        archived
          ? `Event "${event.name}" archived`
          : `Event "${event.name}" unarchived`
      );
    } catch (err) {
      toast.error(
        mutationError(
          err,
          `Failed to ${archived ? "" : "un"}archive event`
        )
      );
    }
  }

  async function handleDelete() {
    void removeEvent({ id: event._id })
      .then(() => toast.success(`Event "${event.name}" deleted`))
      .catch((err) => {
        toast.error(mutationError(err, "Failed to delete event"));
        router.push(`/admin/events/${event._id}`);
      });
    router.push("/admin");
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Event details</CardTitle>
        <CardDescription>
          Changing the claim URL moves the page.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form ref={formElRef} onSubmit={handleSave} className="flex flex-col gap-6">
          <FieldGroup className="grid gap-5 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="detail-name">Name</FieldLabel>
              <Input
                id="detail-name"
                required
                value={name}
                onChange={(e) => {
                  markEdited();
                  setName(e.target.value);
                }}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="detail-slug">Claim URL</FieldLabel>
              <SlugInput
                id="detail-slug"
                required
                value={slug}
                onChange={(next) => {
                  markEdited();
                  setSlug(next);
                }}
              />
            </Field>
            <EventDatesField
              id="detail-date"
              startDate={eventDate}
              endDate={eventEndDate}
              onChange={(dates) => {
                markEdited();
                setEventDate(dates.startDate);
                setEventEndDate(dates.endDate);
              }}
              placeholder="No date"
              description="Optional. Leave it empty and no date is shown anywhere."
            />
            <div className="sm:col-span-2">
              <IdentityPicker
                id="detail-identity"
                value={identity}
                onChange={(next) => {
                  markEdited();
                  setIdentity(next);
                  if (next === "x" && accessMode === "domain") {
                    setAccessMode("list");
                  }
                }}
                description={
                  identity === "x"
                    ? "Attendees sign in with X; the list holds @handles. Can only be changed while the event has no participants or claims."
                    : "Attendees sign in with a verified email address. Can only be changed while the event has no participants or claims."
                }
              />
            </div>
            <EventOptionalSettings
              className="sm:col-span-2"
              idPrefix="detail"
              description={description}
              onDescriptionChange={(next) => {
                markEdited();
                setDescription(next);
              }}
              instructions={claimInstructions}
              onInstructionsChange={(next) => {
                markEdited();
                setClaimInstructions(next);
              }}
              instructionsDescription="When set, attendees see a “Redemption steps” button after claiming their code."
              signInMessage={signInMessage}
              onSignInMessageChange={(next) => {
                markEdited();
                setSignInMessage(next);
              }}
              claimMessage={claimMessage}
              onClaimMessageChange={(next) => {
                markEdited();
                setClaimMessageDraft(next);
              }}
              identity={identity}
              contactEmail={contactEmail}
              onContactEmailChange={(next) => {
                markEdited();
                setContactEmail(next);
              }}
            />
            <AdminNoteField
              id="detail-admin-note"
              className="sm:col-span-2"
              value={adminNote}
              onChange={(next) => {
                markEdited();
                setAdminNoteDraft(next);
              }}
            />
            {event.countDuplicateEntries ? (
              <Field className="sm:col-span-2">
                <FieldLabel>Who can claim</FieldLabel>
                <FieldDescription>
                  Participant list only. Attendees get one code per list entry
                  in a single claim. With two blocks, they choose one block
                  for all their codes.
                </FieldDescription>
              </Field>
            ) : (
              <ClaimAccessPicker
                id="detail-access"
                className="sm:col-span-2"
                value={accessMode}
                onChange={(next) => {
                  markEdited();
                  setAccessMode(next);
                }}
                identity={identity}
              />
            )}
            {accessMode === "domain" ? (
              <AllowedDomainsField
                id="detail-allowed-domains"
                className="sm:col-span-2"
                value={allowedDomainsInput}
                onChange={(next) => {
                  markEdited();
                  setAllowedDomainsInput(next);
                }}
              />
            ) : accessMode === "dynamic" ? (
              <DynamicEventWarning className="sm:col-span-2" />
            ) : null}
          </FieldGroup>
          <div className="flex items-center justify-between gap-4 border-t pt-5">
            <div className="flex items-center gap-3">
              <Button
                type="submit"
                disabled={!dirty || saving}
              >
                {saving ? "Saving..." : "Save changes"}
              </Button>
              {dirty ? (
                <span className="text-xs text-muted-foreground">
                  Unsaved changes
                </span>
              ) : null}
            </div>
            <PublishToggleButton event={event} />
            {canDelete ? (
              <AlertDialog>
                <AlertDialogTrigger render={<Button variant="outline" />}>
                  {event.archivedAt !== undefined ? (
                    <>
                      <ArchiveRestore data-icon="inline-start" />
                      Unarchive event
                    </>
                  ) : (
                    <>
                      <Archive data-icon="inline-start" />
                      Archive event
                    </>
                  )}
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>
                      {event.archivedAt !== undefined
                        ? `Unarchive “${event.name}”?`
                        : `Archive “${event.name}”?`}
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                      {event.archivedAt !== undefined
                        ? "The event returns to the active lists and every code block it had archived reopens, so unclaimed codes can be dispensed again."
                        : "The event moves to the Archived section and every code block on it is archived, so no more codes can be claimed. Claimed codes and Stripe batches stay on record."}
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction onClick={handleArchiveToggle}>
                      {event.archivedAt !== undefined
                        ? "Unarchive event"
                        : "Archive event"}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            ) : null}
            {canDelete ? (
              <AlertDialog>
                <AlertDialogTrigger render={<Button variant="destructive" />}>
                  <Trash2 data-icon="inline-start" />
                  Delete event
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Delete “{event.name}”?</AlertDialogTitle>
                    <AlertDialogDescription>
                      This permanently removes the event along with all of its
                      eligible {event.identity === "x" ? "handles" : "emails"}{" "}
                      and codes. Attendees will no longer be
                      able to claim or re-view their codes. This does not revoke
                      Stripe promotion codes. Code studio keeps their batch history.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      variant="destructive"
                      onClick={handleDelete}
                    >
                      Delete event
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            ) : null}
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

class CooldownErrorBoundary extends Component<
  { children: ReactNode; resetKey: string },
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error: Error) {
    console.error("Failed to load cooldowns banner:", error);
  }

  componentDidUpdate(prevProps: { resetKey: string }) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false });
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <Alert className="mb-4">
          <AlertTriangle />
          <AlertTitle>Couldn&apos;t load waiting list</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>
              The 60-day cooldown check hit an error. The rest of this event
              still works normally.
            </span>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => this.setState({ hasError: false })}
            >
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      );
    }
    return this.props.children;
  }
}

function CooldownSection({
  eventId,
  enabled,
  pluralLabel,
  onSetWaived,
}: {
  eventId: Id<"events">;
  enabled: boolean;
  pluralLabel: string;
  onSetWaived: (args: { id: Id<"emails">; waived: boolean }) => Promise<unknown>;
}) {
  if (!enabled) return null;
  return (
    <CooldownErrorBoundary resetKey={eventId}>
      <CooldownSectionInner
        eventId={eventId}
        pluralLabel={pluralLabel}
        onSetWaived={onSetWaived}
      />
    </CooldownErrorBoundary>
  );
}

function CooldownSectionInner({
  eventId,
  pluralLabel,
  onSetWaived,
}: {
  eventId: Id<"events">;
  pluralLabel: string;
  onSetWaived: (args: { id: Id<"emails">; waived: boolean }) => Promise<unknown>;
}) {
  const waivedCooldowns = usePaginatedQuery(
    api.emails.listWaivedCooldowns,
    { eventId },
    { initialNumItems: COOLDOWN_PAGE_SIZE }
  );
  const cooldowns = usePaginatedQuery(
    api.emails.listCooldowns,
    { eventId },
    { initialNumItems: COOLDOWN_PAGE_SIZE }
  );

  const seen = new Set<Id<"emails">>();
  const entries = [
    ...waivedCooldowns.results,
    ...cooldowns.results,
  ].filter((row) => {
    if (seen.has(row.id)) return false;
    seen.add(row.id);
    return true;
  });
  const hasMore =
    waivedCooldowns.status === "CanLoadMore" ||
    cooldowns.status === "CanLoadMore";

  if (entries.length === 0 && !hasMore) {
    return null;
  }

  return (
    <section
      aria-label="Waiting to claim again"
      className="mb-4 flex flex-col gap-2 rounded-md border border-amber-500/40 bg-amber-500/5 p-3"
    >
      <p className="flex items-center gap-2 text-sm font-medium">
        <Hourglass className="size-4 text-amber-500" aria-hidden />
        Waiting to claim again
        <Badge variant="secondary">
          {entries.length}
          {hasMore ? "+" : ""}
        </Badge>
      </p>
      <p className="text-xs text-muted-dim">
        These {pluralLabel} are on the list but hit the limit of 2 codes every
        60 days. They already have credits from those claims. Allow claim lets
        someone claim from this event anyway and stays on until they claim here
        or you undo it.
      </p>
      <ul className="flex max-h-72 flex-col gap-1 overflow-y-auto">
        {entries.map((c) => (
          <li
            key={c.email}
            className="flex items-center justify-between gap-3 rounded-md bg-background px-3 py-2"
          >
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="flex min-w-0 items-center gap-2">
                <span className="truncate text-sm">{c.email}</span>
                {c.waived ? (
                  <Badge className="shrink-0 text-[10px]">Allowed</Badge>
                ) : null}
              </span>
              <span className="text-xs text-muted-dim">
                {c.waived && c.eligibleAt === undefined
                  ? "Their 60-day limit has lifted on its own, so Undo only removes the allowance"
                  : cooldownNotice(c)}
              </span>
            </span>
            <Button
              variant={c.waived ? "ghost" : "outline"}
              size="xs"
              className="shrink-0"
              onClick={async () => {
                try {
                  await onSetWaived({
                    id: c.id,
                    waived: !c.waived,
                  });
                  toast.success(
                    !c.waived
                      ? `${c.email} can claim from this event`
                      : c.eligibleAt === undefined
                        ? `Allowance removed for ${c.email}`
                        : `${c.email} must wait again`
                  );
                } catch (err) {
                  toast.error(mutationError(err, "Could not update"));
                }
              }}
            >
              {c.waived ? "Undo" : "Allow claim"}
            </Button>
          </li>
        ))}
      </ul>
      {waivedCooldowns.status === "CanLoadMore" ||
      waivedCooldowns.status === "LoadingMore" ||
      cooldowns.status === "CanLoadMore" ||
      cooldowns.status === "LoadingMore" ? (
        <div className="flex flex-wrap items-center gap-2">
          {waivedCooldowns.status === "CanLoadMore" ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => waivedCooldowns.loadMore(COOLDOWN_PAGE_SIZE)}
            >
              Show more allowed
            </Button>
          ) : waivedCooldowns.status === "LoadingMore" ? (
            <p className="text-xs text-muted-dim">Loading allowed…</p>
          ) : null}
          {cooldowns.status === "CanLoadMore" ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => cooldowns.loadMore(COOLDOWN_PAGE_SIZE)}
            >
              Check more {pluralLabel}
            </Button>
          ) : cooldowns.status === "LoadingMore" ? (
            <p className="text-xs text-muted-dim">Checking…</p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
