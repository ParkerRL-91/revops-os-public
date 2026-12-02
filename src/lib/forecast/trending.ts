/**
 * Forecast Trending — RevOps OS
 *
 * Calculations for week-over-week forecast trending analysis.
 * Used by for stability/direction detection and trending UI.
 */

// ─── Types ──────────────────────────────────────────────────────

export interface TrendingDataPoint {
  weekNumber: number;
  weekStartDate: string;
  submittedTotal: number;
  overriddenTotal: number;
  weightedPipelineTotal: number;
  categoryBreakdown: Record<string, number>;
}

export type TrendDirection = "up" | "down" | "flat";

// ─── Calculations ───────────────────────────────────────────────

/**
 * Calculate forecast stability as the coefficient of variation
 * of week-over-week deltas, expressed as a percentage.
 *
 * Lower = more stable. Returns 0 if fewer than 2 data points.
 */
export function calculateStability(weeklyTotals: number[]): number {
  if (weeklyTotals.length < 2) return 0;

  const deltas: number[] = [];
  for (let i = 1; i < weeklyTotals.length; i++) {
    deltas.push(weeklyTotals[i] - weeklyTotals[i - 1]);
  }

  const mean = deltas.reduce((sum, d) => sum + d, 0) / deltas.length;
  const variance = deltas.reduce((sum, d) => sum + (d - mean) ** 2, 0) / deltas.length;
  const stddev = Math.sqrt(variance);

  // Normalize by latest value to get a percentage
  const latest = weeklyTotals[weeklyTotals.length - 1];
  if (latest === 0) return 0;

  return Math.round((stddev / Math.abs(latest)) * 10000) / 100; // percentage with 2 decimals
}

/**
 * Determine trend direction based on the last 3 data points.
 * "up" if consistently increasing, "down" if consistently decreasing, "flat" otherwise.
 */
export function calculateDirection(weeklyTotals: number[]): TrendDirection {
  if (weeklyTotals.length < 2) return "flat";

  // Use last 3 points (or last 2 if only 2 available)
  const recent = weeklyTotals.slice(-3);

  let ups = 0;
  let downs = 0;
  for (let i = 1; i < recent.length; i++) {
    const delta = recent[i] - recent[i - 1];
    if (delta > 0) ups++;
    else if (delta < 0) downs++;
  }

  if (ups > 0 && downs === 0) return "up";
  if (downs > 0 && ups === 0) return "down";
  return "flat";
}

/**
 * Get the stability label and color based on stability percentage.
 */
export function getStabilityLabel(stabilityPct: number): {
  label: string;
  color: "green" | "yellow" | "red";
} {
  if (stabilityPct <= 5) return { label: "Stable", color: "green" };
  if (stabilityPct <= 15) return { label: "Converging", color: "yellow" };
  return { label: "Volatile", color: "red" };
}

/**
 * Format snapshot rows into chart-ready trending data.
 */
export function formatTrendingData(
  snapshots: Array<{
    weekNumber: number;
    weekStartDate: string;
    submittedTotal: number;
    overriddenTotal: number;
    weightedPipelineTotal: number;
    categoryBreakdown: unknown;
  }>
): TrendingDataPoint[] {
  return snapshots
    .sort((a, b) => a.weekNumber - b.weekNumber)
    .map((s) => ({
      weekNumber: s.weekNumber,
      weekStartDate: s.weekStartDate,
      submittedTotal: s.submittedTotal,
      overriddenTotal: s.overriddenTotal,
      weightedPipelineTotal: s.weightedPipelineTotal,
      categoryBreakdown: (s.categoryBreakdown ?? {}) as Record<string, number>,
    }));
}
