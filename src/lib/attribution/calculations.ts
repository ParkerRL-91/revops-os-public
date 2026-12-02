/**
 * Pure attribution calculation helpers.
 *
 * These functions contain no side effects and no DB calls — they are fully
 * testable and can be reused across API routes and UI components.
 *
 * All "divide by zero" cases return null, not 0, to distinguish
 * "no data" from "calculated zero".
 */

// ---------------------------------------------------------------------------
// Win rate
// ---------------------------------------------------------------------------

/**
 * Win rate = wonCount / (wonCount + lostCount).
 * Returns null when totalClosed === 0 (no data).
 * Returns 0 when wonCount === 0 but there were losses.
 * Returns a value 0–100 (percentage points, e.g. 42.3).
 */
export function calcWinRate(wonCount: number, lostCount: number): number | null {
  const totalClosed = wonCount + lostCount;
  if (totalClosed <= 0) return null;
  return Math.round((wonCount / totalClosed) * 1000) / 10;
}

// ---------------------------------------------------------------------------
// ROI
// ---------------------------------------------------------------------------

/**
 * ROI = (wonAcv - spend) / spend × 100.
 * Returns null when spend is 0 or null (cannot compute).
 * Can be negative when wonAcv < spend.
 * Result is in percentage points (e.g. 250.5 = 250.5% ROI).
 */
export function calcRoi(wonAcv: number, spend: number | null | undefined): number | null {
  if (!spend || spend <= 0) return null;
  return Math.round(((wonAcv - spend) / spend) * 1000) / 10;
}

// ---------------------------------------------------------------------------
// Average deal size
// ---------------------------------------------------------------------------

/**
 * Average deal size = totalAcv / dealCount.
 * Returns null when dealCount === 0.
 */
export function calcAvgDealSize(totalAcv: number, dealCount: number): number | null {
  if (dealCount <= 0) return null;
  return Math.round(totalAcv / dealCount);
}

// ---------------------------------------------------------------------------
// Time to close
// ---------------------------------------------------------------------------

/**
 * Days from createdate to closedate.
 * Accepts ISO 8601 strings (as stored by HubSpot: "2026-03-15T00:00:00.000Z").
 * Returns null if either date is missing/invalid, or if closedate < createdate.
 * Returns 0 for same-day close (createdate === closedate).
 */
export function calcTimeToClose(
  createDateIso: string | null | undefined,
  closeDateIso: string | null | undefined,
): number | null {
  if (!createDateIso || !closeDateIso) return null;

  const createTs = Date.parse(createDateIso);
  const closeTs = Date.parse(closeDateIso);

  if (isNaN(createTs) || isNaN(closeTs)) return null;
  if (closeTs < createTs) return null;

  const diffMs = closeTs - createTs;
  const diffDays = Math.round(diffMs / (1000 * 60 * 60 * 24));
  return diffDays;
}

// ---------------------------------------------------------------------------
// Formatters
// ---------------------------------------------------------------------------

/**
 * Format a win rate for display.
 * null → "—"
 * 42.3 → "42.3%"
 */
export function formatWinRate(rate: number | null): string {
  if (rate === null) return "—";
  return `${rate}%`;
}

/**
 * Format an ROI value for display.
 * null → "—"
 * 250.5 → "+250.5%"
 * -30.0 → "-30.0%"
 */
export function formatRoi(roi: number | null): string {
  if (roi === null) return "—";
  const sign = roi >= 0 ? "+" : "";
  return `${sign}${roi}%`;
}

/**
 * Format avg deal size (rounds to nearest dollar).
 * null → "—"
 */
export function formatAvgDealSize(
  size: number | null,
  currency = "USD",
  locale = "en-US",
): string {
  if (size === null) return "—";
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    maximumFractionDigits: 0,
  }).format(size);
}

/**
 * Format days-to-close.
 * null → "—"
 * 45 → "45d"
 */
export function formatDaysToClose(days: number | null): string {
  if (days === null) return "—";
  return `${days}d`;
}
