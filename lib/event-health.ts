export type StockStatus = "ok" | "low" | "empty" | "none";

export interface EventHealthStats {
  totalCodes: number;
  claimedCodes: number;
  remainingCodes: number;
  pendingRequests: number;
  flaggedCount: number;
  stripeClaimedCodes: number;
  stripeRedeemedCodes: number;
  stripeSyncedCodes: number;
  stripeRedemptionSyncedAt?: number;
}

// Remaining-code thresholds for low-stock alerts on active events:
// - 0 remaining (when the event has codes) -> "empty"
// - <= 10% remaining, or <= 5 remaining when at least half the pool is used -> "low"
//   (capping the absolute floor at half the pool avoids flagging brand-new
//   small pools like 5/5 as low stock).
const LOW_STOCK_COUNT = 5;
const LOW_STOCK_RATIO = 0.1;

export function getStockStatus(
  stats: Pick<EventHealthStats, "totalCodes" | "remainingCodes">,
): StockStatus {
  if (stats.totalCodes <= 0) return "none";
  if (stats.remainingCodes <= 0) return "empty";
  if (
    stats.remainingCodes / stats.totalCodes <= LOW_STOCK_RATIO ||
    stats.remainingCodes <= Math.min(LOW_STOCK_COUNT, Math.floor(stats.totalCodes / 2))
  ) {
    return "low";
  }
  return "ok";
}
