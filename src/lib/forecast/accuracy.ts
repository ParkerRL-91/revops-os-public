/**
 * Forecast Accuracy Engine — RevOps OS
 *
 * Calculates forecast vs actuals accuracy metrics including MAPE,
 * directional accuracy, category-level breakdown, quarterly accuracy,
 * and per-rep accuracy tracking.
 *
 * Used by for forecast accuracy reporting.
 * Enhanced by for quarterly accuracy & rep-level tracking.
 */

import { client } from "@/lib/db";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";

// ─── Types ──────────────────────────────────────────────────────

export interface AccuracyResult {
  forecasted: number;
  actual: number;
  error: number; // forecasted - actual
  percentError: number; // |error| / actual * 100 (or 0 if actual is 0)
  direction: "over" | "under" | "exact";
}

export interface CategoryAccuracy {
  category: string;
  forecasted: number;
  actual: number;
  percentError: number;
}

export type CoverageHealth = "red" | "yellow" | "green";

export interface QuarterAccuracy {
  quarter: string;
  forecastAmount: number;
  actualAmount: number;
  accuracy: number; // 0-100
  direction: "over" | "under" | "exact";
}

export interface QuarterlyAccuracyResult {
  quarters: QuarterAccuracy[];
  hasHistoricalData: boolean;
  nextQuarterEnd: string; // ISO date of when first accuracy result will be available
}

export interface RepQuarterAccuracy {
  quarter: string;
  forecast: number;
  actual: number;
  accuracy: number;
}

export interface RepAccuracyRecord {
  ownerId: string;
  ownerName: string | null;
  quarters: RepQuarterAccuracy[];
  avgAccuracy: number;
}

export interface RepAccuracyResult {
  reps: RepAccuracyRecord[];
}

// ─── Helper: Quarter Date Ranges ─────────────────────────────────

function getQuarterDateRange(quarter: string): { start: string; end: string } {
  // quarter format: "2026-Q1"
  const [yearStr, qStr] = quarter.split("-Q");
  const year = parseInt(yearStr);
  const q = parseInt(qStr);
  const startMonth = (q - 1) * 3; // 0-indexed: Q1=0, Q2=3, Q3=6, Q4=9
  const start = new Date(year, startMonth, 1);
  const end = new Date(year, startMonth + 3, 0, 23, 59, 59); // last day of quarter
  return {
    start: start.toISOString().split("T")[0],
    end: end.toISOString().split("T")[0],
  };
}

function getCompletedQuarters(count: number): string[] {
  const now = new Date();
  const currentYear = now.getFullYear();
  const currentQ = Math.ceil((now.getMonth() + 1) / 3);

  const quarters: string[] = [];
  for (let i = count; i >= 1; i--) {
    let qNum = currentQ - i;
    let year = currentYear;
    while (qNum <= 0) {
      qNum += 4;
      year -= 1;
    }
    quarters.push(`${year}-Q${qNum}`);
  }
  return quarters;
}

function getWeeksBeforeQuarterEnd(quarter: string, weeksOut: number): Date {
  const { end } = getQuarterDateRange(quarter);
  const endDate = new Date(end + "T23:59:59Z");
  const snapshotDate = new Date(endDate.getTime() - weeksOut * 7 * 24 * 60 * 60 * 1000);
  return snapshotDate;
}

function getNextQuarterEndDate(): string {
  const now = new Date();
  const currentQ = Math.ceil((now.getMonth() + 1) / 3);
  const endMonth = currentQ * 3; // 1-indexed end month of current quarter
  const endDate = new Date(now.getFullYear(), endMonth, 0);
  return endDate.toISOString().split("T")[0];
}

// ─── Pure Calculations ───────────────────────────────────────────

/**
 * Calculate accuracy between a forecasted and actual value.
 */
export function calculateAccuracy(forecasted: number, actual: number): AccuracyResult {
  const error = forecasted - actual;
  const percentError = actual !== 0 ? Math.round((Math.abs(error) / Math.abs(actual)) * 10000) / 100 : 0;
  const direction: AccuracyResult["direction"] =
    error > 0 ? "over" : error < 0 ? "under" : "exact";

  return { forecasted, actual, error, percentError, direction };
}

/**
 * Calculate accuracy as a 0-100% value.
 * Formula: 1 - |forecast - actual| / actual, capped to [0, 100].
 */
export function computeAccuracyPercent(forecast: number, actual: number): number {
  if (actual === 0) {
    return forecast === 0 ? 100 : 0;
  }
  const raw = 1 - Math.abs(forecast - actual) / Math.abs(actual);
  return Math.round(Math.max(0, Math.min(1, raw)) * 10000) / 100;
}

/**
 * Calculate Mean Absolute Percentage Error across multiple periods.
 * Skips periods where actual is 0 (undefined accuracy).
 */
export function calculateMAPE(
  periods: Array<{ forecasted: number; actual: number }>
): number {
  const valid = periods.filter((p) => p.actual !== 0);
  if (valid.length === 0) return 0;

  const sumAbsPctError = valid.reduce(
    (sum, p) => sum + Math.abs((p.forecasted - p.actual) / p.actual),
    0
  );

  return Math.round((sumAbsPctError / valid.length) * 10000) / 100;
}

/**
 * Calculate per-category accuracy.
 */
export function calculateCategoryAccuracy(
  categoryForecasts: Array<{ category: string; forecasted: number }>,
  categoryActuals: Array<{ category: string; actual: number }>
): CategoryAccuracy[] {
  const actualsMap = new Map(categoryActuals.map((a) => [a.category, a.actual]));

  return categoryForecasts.map((f) => {
    const actual = actualsMap.get(f.category) ?? 0;
    const percentError =
      actual !== 0
        ? Math.round((Math.abs(f.forecasted - actual) / Math.abs(actual)) * 10000) / 100
        : 0;

    return {
      category: f.category,
      forecasted: f.forecasted,
      actual,
      percentError,
    };
  });
}

/**
 * Determine pipeline coverage health.
 * @param coverage - Pipeline / Target ratio
 */
export function getCoverageHealth(coverage: number): CoverageHealth {
  if (coverage < 2) return "red";
  if (coverage < 3) return "yellow";
  return "green";
}

/**
 * Calculate pipeline coverage ratio.
 */
export function calculateCoverage(pipeline: number, target: number): number {
  if (target <= 0) return 0;
  return Math.round((pipeline / target) * 100) / 100;
}

// ─── Database-Backed Quarterly Accuracy ──────────────────────────

/**
 * Compute quarterly forecast accuracy for an org.
 *
 * For each completed quarter, finds the forecast submission closest to
 * N weeks before quarter end, and compares to actual closed-won deals.
 *
 * Falls back to weekly snapshot data if submissions are not available,
 * and to forecast_outputs totals as a last resort.
 */
export async function computeQuarterlyAccuracy(
  orgId: string,
  nWeeksOut: number = 8
): Promise<QuarterlyAccuracyResult> {
  const completedQuarters = getCompletedQuarters(8); // look back up to 8 quarters
  const quarters: QuarterAccuracy[] = [];

  for (const quarter of completedQuarters) {
    const { start, end } = getQuarterDateRange(quarter);
    const snapshotCutoff = getWeeksBeforeQuarterEnd(quarter, nWeeksOut);

    // 1. Get actual closed-won amount for this quarter
    const actualRows = await client.unsafe(
      `SELECT COALESCE(SUM(${dealAmountHomeCurrencySql()}), 0) AS total
       FROM crm_objects
       WHERE org_id = $1
         AND object_type = 'deals'
         AND (
           properties->>'hs_is_closed_won' = 'true'
           OR properties->>'dealstage' IN ('closedwon', 'closed_won', 'closed won')
         )
         AND properties->>'closedate' >= $2
         AND properties->>'closedate' <= $3`,
      [orgId, start, end + "T23:59:59.999Z"]
    );
    const actualAmount = Number(actualRows[0]?.total ?? 0);

    // Skip quarters with no closed deals
    if (actualAmount === 0) continue;

    // 2. Try to get forecast from submissions (closest to snapshot date)
    let forecastAmount = 0;
    let found = false;

    // Try forecast_submissions first
    const submissionRows = await client.unsafe(
      `SELECT COALESCE(SUM(COALESCE(override_amount, submitted_amount)), 0) AS total
       FROM forecast_submissions
       WHERE org_id = $1
         AND period = $2
         AND submitted_at <= $3`,
      [orgId, quarter, snapshotCutoff.toISOString()]
    );
    if (submissionRows.length > 0 && Number(submissionRows[0].total) > 0) {
      forecastAmount = Number(submissionRows[0].total);
      found = true;
    }

    // Fallback: try weekly snapshots
    if (!found) {
      const snapshotRows = await client.unsafe(
        `SELECT COALESCE(overridden_total, submitted_total) AS total
         FROM forecast_weekly_snapshots
         WHERE org_id = $1
           AND period = $2
           AND week_start_date <= $3
         ORDER BY week_start_date DESC
         LIMIT 1`,
        [orgId, quarter, snapshotCutoff.toISOString().split("T")[0]]
      );
      if (snapshotRows.length > 0 && Number(snapshotRows[0].total) > 0) {
        forecastAmount = Number(snapshotRows[0].total);
        found = true;
      }
    }

    // Fallback: try forecast_outputs (sum of months in this quarter)
    if (!found) {
      const months = [];
      const [yearStr, qStr] = quarter.split("-Q");
      const q = parseInt(qStr);
      const year = parseInt(yearStr);
      const startMonth = (q - 1) * 3 + 1;
      for (let m = startMonth; m < startMonth + 3; m++) {
        months.push(`${year}-${String(m).padStart(2, "0")}`);
      }

      const outputRows = await client.unsafe(
        `SELECT COALESCE(SUM(bookings_total), 0) AS total
         FROM forecast_outputs fo
         JOIN forecast_scenarios fs ON fo.scenario_id = fs.id
         WHERE fs.org_id = $1
           AND fs.is_baseline = true
           AND fo.segment_key = '_total'
           AND fo.period_month = ANY($2)`,
        [orgId, months]
      );
      if (outputRows.length > 0 && Number(outputRows[0].total) > 0) {
        forecastAmount = Number(outputRows[0].total);
        found = true;
      }
    }

    if (!found) continue;

    const accuracy = computeAccuracyPercent(forecastAmount, actualAmount);
    const diff = forecastAmount - actualAmount;
    const direction: QuarterAccuracy["direction"] =
      diff > 0 ? "over" : diff < 0 ? "under" : "exact";

    quarters.push({
      quarter,
      forecastAmount,
      actualAmount,
      accuracy,
      direction,
    });
  }

  return {
    quarters,
    hasHistoricalData: quarters.length > 0,
    nextQuarterEnd: getNextQuarterEndDate(),
  };
}

/**
 * Compute per-rep forecast accuracy across completed quarters.
 *
 * For each rep with forecast submissions, compares their submitted amount
 * to actual closed-won deals owned by that rep in each quarter.
 */
export async function computeRepAccuracy(
  orgId: string,
  nWeeksOut: number = 8
): Promise<RepAccuracyResult> {
  const completedQuarters = getCompletedQuarters(8);

  // Get all reps who have submitted forecasts
  const repRows = await client.unsafe(
    `SELECT DISTINCT u.hubspot_owner_id, u.name
     FROM forecast_submissions fs
     JOIN users u ON fs.user_id = u.id
     WHERE fs.org_id = $1
       AND u.hubspot_owner_id IS NOT NULL`,
    [orgId]
  );

  if (repRows.length === 0) {
    return { reps: [] };
  }

  const reps: RepAccuracyRecord[] = [];

  for (const rep of repRows) {
    const ownerId = rep.hubspot_owner_id;
    const ownerName = rep.name || null;
    const repQuarters: RepQuarterAccuracy[] = [];

    for (const quarter of completedQuarters) {
      const { start, end } = getQuarterDateRange(quarter);
      const snapshotCutoff = getWeeksBeforeQuarterEnd(quarter, nWeeksOut);

      // Rep's actual closed-won
      const actualRows = await client.unsafe(
        `SELECT COALESCE(SUM(${dealAmountHomeCurrencySql()}), 0) AS total
         FROM crm_objects
         WHERE org_id = $1
           AND object_type = 'deals'
           AND (
             properties->>'hs_is_closed_won' = 'true'
             OR properties->>'dealstage' IN ('closedwon', 'closed_won', 'closed won')
           )
           AND properties->>'hubspot_owner_id' = $2
           AND properties->>'closedate' >= $3
           AND properties->>'closedate' <= $4`,
        [orgId, ownerId, start, end + "T23:59:59.999Z"]
      );
      const actual = Number(actualRows[0]?.total ?? 0);

      // Rep's forecast submission
      const subRows = await client.unsafe(
        `SELECT COALESCE(SUM(COALESCE(override_amount, submitted_amount)), 0) AS total
         FROM forecast_submissions fs
         JOIN users u ON fs.user_id = u.id
         WHERE fs.org_id = $1
           AND u.hubspot_owner_id = $2
           AND fs.period = $3
           AND fs.submitted_at <= $4`,
        [orgId, ownerId, quarter, snapshotCutoff.toISOString()]
      );
      const forecast = Number(subRows[0]?.total ?? 0);

      // Only include if we have both a forecast and actual
      if (forecast > 0 && actual > 0) {
        const accuracy = computeAccuracyPercent(forecast, actual);
        repQuarters.push({ quarter, forecast, actual, accuracy });
      }
    }

    if (repQuarters.length > 0) {
      const avgAccuracy =
        Math.round(
          (repQuarters.reduce((sum, q) => sum + q.accuracy, 0) / repQuarters.length) * 100
        ) / 100;

      reps.push({ ownerId, ownerName, quarters: repQuarters, avgAccuracy });
    }
  }

  // Sort by avg accuracy descending
  reps.sort((a, b) => b.avgAccuracy - a.avgAccuracy);

  return { reps };
}
