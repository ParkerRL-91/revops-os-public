/**
 * Data Quality Trend
 *
 * Aggregates historical `dataQualityResults` rows into a day-level score
 * trend, using the same weighting as the page's overall score:
 * org-configured per-category weight when settings exist, falling back to
 * fixed severity weights (error=3, warning=2, info=1) otherwise — so the
 * trend line and the current score stay consistent with each other even
 * after an org customizes category weights.
 */

import { resolveResultWeight, type DataQualitySettings } from "./engine";

export interface TrendInputRow {
  runAt: Date;
  score: number;
  severity: string;
  category: string;
}

export interface TrendPoint {
  date: string; // YYYY-MM-DD
  score: number;
}

function dayKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function buildScoreTrend(
  rows: TrendInputRow[],
  settings?: DataQualitySettings | null
): TrendPoint[] {
  const byDay = new Map<string, { weightedSum: number; totalWeight: number }>();

  for (const row of rows) {
    const key = dayKey(row.runAt);
    const weight = resolveResultWeight(row, settings);
    const bucket = byDay.get(key) ?? { weightedSum: 0, totalWeight: 0 };
    bucket.weightedSum += row.score * weight;
    bucket.totalWeight += weight;
    byDay.set(key, bucket);
  }

  return Array.from(byDay.entries())
    .map(([date, { weightedSum, totalWeight }]) => ({
      date,
      score: totalWeight > 0 ? Math.round(weightedSum / totalWeight) : 0,
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
}
