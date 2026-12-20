export const EMAIL_STATUS_FILTERS = ["all", "claimed", "unclaimed"] as const;
export type EmailStatusFilter = (typeof EMAIL_STATUS_FILTERS)[number];

export function entryProgress(entryCount: number | undefined, codeCount: number) {
  const total = entryCount ?? 1;
  // Removing a winner and adding them back can leave them with more codes than entries.
  const claimed = Math.min(total, codeCount);
  return { total, claimed, pending: total - claimed };
}

// Case-insensitive substring match on the address (a blank query matches
// all), optionally narrowed to addresses that have or haven't claimed a code.
export function filterEmails<
  T extends { email: string; name?: string; claimed?: boolean },
>(
  items: T[],
  query: string,
  status: EmailStatusFilter = "all"
): T[] {
  const needle = query.trim().toLowerCase();
  if (!needle && status === "all") return items;
  return items.filter(
    (item) =>
      (status === "all" ||
        (status === "claimed") === (item.claimed === true)) &&
      (!needle ||
        `${item.email} ${item.name ?? ""}`.toLowerCase().includes(needle))
  );
}
