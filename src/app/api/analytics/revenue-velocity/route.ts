import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";

/**
 * Revenue Velocity = (# Opportunities × Avg Deal Size × Win Rate) / Avg Sales Cycle (days)
 *
 * Components:
 * - Opportunities: count of closed deals (won + lost) in the period
 * - Avg Deal Size: average amount of closed-won deals
 * - Win Rate: closed-won / (closed-won + closed-lost)
 * - Avg Sales Cycle: average days from createdate to closedate for closed-won deals
 *
 * Also provides a monthly trend breakdown.
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { searchParams } = new URL(request.url);
  const days = Math.min(Math.max(parseInt(searchParams.get("days") || "90", 10), 7), 730);
  const pipeline = searchParams.get("pipeline") || "";
  const owner = searchParams.get("owner") || "";

  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - days);
  cutoff.setHours(0, 0, 0, 0);
  const cutoffISO = cutoff.toISOString();

  // Build optional filter clauses
  let extraWhere = "";
  const params: (string | number | boolean | null)[] = [ctx.orgId, cutoffISO];
  let paramIdx = 3;

  if (pipeline) {
    extraWhere += ` AND properties->>'pipeline' = $${paramIdx}`;
    params.push(pipeline);
    paramIdx++;
  }
  if (owner) {
    extraWhere += ` AND properties->>'hubspot_owner_id' = $${paramIdx}`;
    params.push(owner);
    paramIdx++;
  }

  // Core metrics in one query
  const metricsResult = await client.unsafe(
    `SELECT
       COUNT(*) FILTER (WHERE properties->>'hs_is_closed_won' = 'true') AS won_count,
       COUNT(*) FILTER (WHERE properties->>'hs_is_closed' = 'true' AND (properties->>'hs_is_closed_won' IS NULL OR properties->>'hs_is_closed_won' != 'true')) AS lost_count,
       COALESCE(AVG(
         ${dealAmountHomeCurrencySql()}
       ) FILTER (WHERE properties->>'hs_is_closed_won' = 'true'), 0) AS avg_deal_size,
       COALESCE(AVG(
         EXTRACT(EPOCH FROM (
           (properties->>'closedate')::timestamp - (properties->>'createdate')::timestamp
         )) / 86400.0
       ) FILTER (
         WHERE properties->>'hs_is_closed_won' = 'true'
           AND properties->>'createdate' IS NOT NULL
           AND properties->>'closedate' IS NOT NULL
       ), 1) AS avg_sales_cycle
     FROM crm_objects
     WHERE org_id = $1
       AND object_type = 'deals'
       AND (properties->>'hs_is_closed' = 'true' OR properties->>'hs_is_closed_won' = 'true')
       AND (properties->>'closedate')::timestamp >= $2::timestamp
       ${extraWhere}`,
    params
  );

  const row = metricsResult[0];
  const wonCount = Number(row.won_count) || 0;
  const lostCount = Number(row.lost_count) || 0;
  const totalClosed = wonCount + lostCount;
  const avgDealSize = Number(row.avg_deal_size) || 0;
  const avgSalesCycle = Math.max(Number(row.avg_sales_cycle) || 1, 1); // Avoid division by zero
  const winRate = totalClosed > 0 ? wonCount / totalClosed : 0;

  // Revenue Velocity = (Opportunities × Avg Deal Size × Win Rate) / Avg Sales Cycle
  const velocity = avgSalesCycle > 0
    ? (wonCount * avgDealSize * winRate) / avgSalesCycle
    : 0;

  // Monthly trend — break the period into months
  const trendResult = await client.unsafe(
    `SELECT
       TO_CHAR((properties->>'closedate')::timestamp, 'YYYY-MM') AS period,
       COUNT(*) FILTER (WHERE properties->>'hs_is_closed_won' = 'true') AS won_count,
       COUNT(*) FILTER (WHERE properties->>'hs_is_closed' = 'true' AND (properties->>'hs_is_closed_won' IS NULL OR properties->>'hs_is_closed_won' != 'true')) AS lost_count,
       COALESCE(AVG(
         ${dealAmountHomeCurrencySql()}
       ) FILTER (WHERE properties->>'hs_is_closed_won' = 'true'), 0) AS avg_deal_size,
       COALESCE(AVG(
         EXTRACT(EPOCH FROM (
           (properties->>'closedate')::timestamp - (properties->>'createdate')::timestamp
         )) / 86400.0
       ) FILTER (
         WHERE properties->>'hs_is_closed_won' = 'true'
           AND properties->>'createdate' IS NOT NULL
       ), 1) AS avg_sales_cycle
     FROM crm_objects
     WHERE org_id = $1
       AND object_type = 'deals'
       AND (properties->>'hs_is_closed' = 'true' OR properties->>'hs_is_closed_won' = 'true')
       AND (properties->>'closedate')::timestamp >= $2::timestamp
       ${extraWhere}
     GROUP BY period
     ORDER BY period ASC`,
    params
  );

  const trend = trendResult.map((r: Record<string, unknown>) => {
    const mWon = Number(r.won_count) || 0;
    const mLost = Number(r.lost_count) || 0;
    const mTotal = mWon + mLost;
    const mAvgDeal = Number(r.avg_deal_size) || 0;
    const mCycle = Math.max(Number(r.avg_sales_cycle) || 1, 1);
    const mWinRate = mTotal > 0 ? mWon / mTotal : 0;
    const mVelocity = mCycle > 0 ? (mWon * mAvgDeal * mWinRate) / mCycle : 0;

    return {
      period: String(r.period),
      velocity: Math.round(mVelocity),
      opportunities: mWon,
      avgDealSize: Math.round(mAvgDeal),
      winRate: mWinRate,
      avgSalesCycle: Math.round(mCycle),
    };
  });

  return NextResponse.json({
    velocity: Math.round(velocity),
    opportunities: wonCount,
    avgDealSize: Math.round(avgDealSize),
    winRate,
    avgSalesCycle: Math.round(avgSalesCycle),
    trend,
  });
}
