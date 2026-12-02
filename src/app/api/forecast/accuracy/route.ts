import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";
import {
  calculateAccuracy,
  calculateMAPE,
  getCoverageHealth,
  calculateCoverage,
  computeQuarterlyAccuracy,
  computeRepAccuracy,
} from "@/lib/forecast/accuracy";

/**
 * GET /api/forecast/accuracy
 *
 * Query params:
 *   weeksOut    — number of weeks before quarter end to measure forecast (default: 8)
 *   periods     — (legacy) comma-separated periods for backwards compatibility
 *
 * Returns:
 *   quarterlyAccuracy — per-quarter accuracy with forecast vs actual
 *   repAccuracy       — per-rep accuracy track records
 *   periods           — (legacy) period-level accuracy data
 *   mape / coverage   — summary metrics
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const url = new URL(request.url);
  const weeksOut = parseInt(url.searchParams.get("weeksOut") ?? "8", 10);
  const periodsParam = url.searchParams.get("periods");

  // ── New: Quarterly accuracy tracking ──────────────────────────
  const [quarterlyAccuracy, repAccuracy] = await Promise.all([
    computeQuarterlyAccuracy(ctx.orgId, weeksOut),
    computeRepAccuracy(ctx.orgId, weeksOut),
  ]);

  // ── Legacy: period-based accuracy (backwards compat) ──────────
  const legacyPeriods: Array<{
    period: string;
    forecasted: number;
    actual: number;
    error: number;
    percentError: number;
    direction: "over" | "under" | "exact";
  }> = [];

  if (periodsParam) {
    const periods = periodsParam
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);

    for (const period of periods) {
      const actualRows = await client.unsafe(
        `SELECT COALESCE(SUM(${dealAmountHomeCurrencySql()}), 0) AS total
         FROM crm_objects
         WHERE org_id = $1
           AND object_type = 'deals'
           AND (
             properties->>'hs_is_closed_won' = 'true'
             OR properties->>'dealstage' IN ('closedwon', 'closed_won', 'closed won')
           )
           AND properties->>'closedate' LIKE $2`,
        [ctx.orgId, `${period}%`]
      );
      const actual = Number(actualRows[0]?.total ?? 0);

      const submissionRows = await client.unsafe(
        `SELECT COALESCE(SUM(COALESCE(override_amount, submitted_amount)), 0) AS total
         FROM forecast_submissions
         WHERE org_id = $1 AND period = $2`,
        [ctx.orgId, period]
      );
      const forecasted = Number(submissionRows[0]?.total ?? 0);

      const accuracy = calculateAccuracy(forecasted, actual);
      legacyPeriods.push({ period, ...accuracy });
    }
  }

  // ── Summary metrics ───────────────────────────────────────────
  const allForecasts = quarterlyAccuracy.quarters.map((q) => ({
    forecasted: q.forecastAmount,
    actual: q.actualAmount,
  }));
  const mape = calculateMAPE(allForecasts);

  // Pipeline coverage for current quarter
  const pipelineRows = await client.unsafe(
    `SELECT COALESCE(SUM(${dealAmountHomeCurrencySql()}), 0) AS total
     FROM crm_objects
     WHERE org_id = $1
       AND object_type = 'deals'
       AND properties->>'dealstage' NOT IN ('closedwon', 'closed_won', 'closed won', 'closedlost', 'closed_lost', 'closed lost')`,
    [ctx.orgId]
  );
  const pipeline = Number(pipelineRows[0]?.total ?? 0);

  // Use latest period's forecasted as target approximation
  const target =
    quarterlyAccuracy.quarters.length > 0
      ? quarterlyAccuracy.quarters[quarterlyAccuracy.quarters.length - 1].forecastAmount
      : legacyPeriods.length > 0
        ? legacyPeriods[legacyPeriods.length - 1].forecasted
        : 0;
  const coverage = calculateCoverage(pipeline, target);
  const coverageHealth = getCoverageHealth(coverage);

  return NextResponse.json({
    quarterlyAccuracy,
    repAccuracy,
    // Legacy fields for backwards compat
    periods: legacyPeriods,
    mape,
    coverage,
    coverageHealth,
    pipeline,
    target,
  });
}
