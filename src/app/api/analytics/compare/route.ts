import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";

/**
 * GET /api/analytics/compare?startDate=...&endDate=...&compStartDate=...&compEndDate=...&pipeline=...&owner=...
 *
 * Computes pipeline metrics for two periods and returns primary, comparison, and delta values.
 * Used by the comparison mode toggle on Pipeline and Analytics pages.
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { searchParams } = new URL(request.url);

  const startDate = searchParams.get("startDate");
  const endDate = searchParams.get("endDate");
  const compStartDate = searchParams.get("compStartDate");
  const compEndDate = searchParams.get("compEndDate");
  const pipeline = searchParams.get("pipeline") ?? undefined;
  const owner = searchParams.get("owner") ?? undefined;

  if (!startDate || !endDate || !compStartDate || !compEndDate) {
    return NextResponse.json(
      { error: "All four date parameters are required: startDate, endDate, compStartDate, compEndDate" },
      { status: 400 }
    );
  }

  try {
    const [primary, comparison] = await Promise.all([
      computePeriodMetrics(ctx.orgId, startDate, endDate, pipeline, owner),
      computePeriodMetrics(ctx.orgId, compStartDate, compEndDate, pipeline, owner),
    ]);

    const deltas = {
      totalPipeline: computeDelta(primary.totalPipeline, comparison.totalPipeline),
      dealCount: computeDelta(primary.dealCount, comparison.dealCount),
      avgDealSize: computeDelta(primary.avgDealSize, comparison.avgDealSize),
      winRate: computeDelta(primary.winRate, comparison.winRate),
      totalWonRevenue: computeDelta(primary.totalWonRevenue, comparison.totalWonRevenue),
    };

    return NextResponse.json({ primary, comparison, deltas });
  } catch (e) {
    console.error("Compare analytics error:", e);
    return NextResponse.json(
      { error: "Failed to compute comparison metrics" },
      { status: 500 }
    );
  }
}

interface PeriodMetrics {
  totalPipeline: number;
  dealCount: number;
  avgDealSize: number;
  winRate: number;
  totalWonRevenue: number;
}

interface DeltaResult {
  delta: number;
  deltaPct: number;
}

function computeDelta(primary: number, comparison: number): DeltaResult {
  const delta = primary - comparison;
  const deltaPct = comparison !== 0 ? (delta / comparison) * 100 : 0;
  return { delta, deltaPct };
}

function buildWhereClause(
  orgId: string,
  startDate: string,
  endDate: string,
  pipeline?: string,
  owner?: string,
  extraConditions: string[] = []
): { where: string; params: (string | number)[] } {
  const conditions: string[] = [
    `org_id = $1`,
    `object_type = 'deals'`,
    `properties->>'createdate' >= $2`,
    `properties->>'createdate' <= $3`,
  ];
  const params: (string | number)[] = [orgId, startDate, endDate];
  let idx = 4;

  if (pipeline) {
    conditions.push(`properties->>'pipeline' = $${idx}`);
    params.push(pipeline);
    idx++;
  }
  if (owner) {
    conditions.push(`properties->>'hubspot_owner_id' = $${idx}`);
    params.push(owner);
    idx++;
  }

  for (const c of extraConditions) {
    conditions.push(c);
  }

  return { where: conditions.join(" AND "), params };
}

async function computePeriodMetrics(
  orgId: string,
  startDate: string,
  endDate: string,
  pipeline?: string,
  owner?: string
): Promise<PeriodMetrics> {
  const { where, params } = buildWhereClause(orgId, startDate, endDate, pipeline, owner);

  // Total pipeline value + deal count
  const pipelineRows = await client.unsafe<
    Array<{ total_pipeline: string; deal_count: string; avg_deal_size: string }>
  >(
    `SELECT
      COALESCE(SUM(${dealAmountHomeCurrencySql()}), 0) AS total_pipeline,
      COUNT(*) AS deal_count,
      CASE WHEN COUNT(*) > 0
        THEN COALESCE(SUM(${dealAmountHomeCurrencySql()}), 0) / COUNT(*)
        ELSE 0
      END AS avg_deal_size
    FROM crm_objects
    WHERE ${where}`,
    params
  );

  // Won deals
  const wonWhere = `${where} AND (properties->>'hs_is_closed_won')::text = 'true'`;
  const wonRows = await client.unsafe<
    Array<{ won_count: string; won_revenue: string }>
  >(
    `SELECT
      COUNT(*) AS won_count,
      COALESCE(SUM(${dealAmountHomeCurrencySql()}), 0) AS won_revenue
    FROM crm_objects
    WHERE ${wonWhere}`,
    params
  );

  // All closed deals (win rate denominator)
  const closedWhere = `${where} AND (properties->>'hs_is_closed')::text = 'true'`;
  const closedRows = await client.unsafe<Array<{ closed_count: string }>>(
    `SELECT COUNT(*) AS closed_count
    FROM crm_objects
    WHERE ${closedWhere}`,
    params
  );

  const p = pipelineRows[0];
  const w = wonRows[0];
  const c = closedRows[0];

  const totalPipeline = Number(p?.total_pipeline) || 0;
  const dealCount = Number(p?.deal_count) || 0;
  const avgDealSize = Number(p?.avg_deal_size) || 0;
  const wonCount = Number(w?.won_count) || 0;
  const wonRevenue = Number(w?.won_revenue) || 0;
  const closedCount = Number(c?.closed_count) || 0;
  const winRate = closedCount > 0 ? (wonCount / closedCount) * 100 : 0;

  return {
    totalPipeline,
    dealCount,
    avgDealSize,
    winRate,
    totalWonRevenue: wonRevenue,
  };
}
