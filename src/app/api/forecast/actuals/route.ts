import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema, client } from "@/lib/db";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";
import { eq, and } from "drizzle-orm";

// GET /api/forecast/actuals — return actual metrics for slider defaults
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const sixMonthsAgo = new Date();
  sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 6);

  // Compute win rate, avg deal size, avg cycle length from closed deals in last 6 months
  const rows = await client`
    SELECT
      COUNT(*) FILTER (WHERE properties->>'hs_is_closed_won' = 'true') AS won_count,
      COUNT(*) FILTER (WHERE properties->>'hs_is_closed' = 'true' AND (properties->>'hs_is_closed_won' IS NULL OR properties->>'hs_is_closed_won' != 'true')) AS lost_count,
      AVG(${client.unsafe(dealAmountHomeCurrencySql())}) FILTER (WHERE properties->>'hs_is_closed_won' = 'true') AS avg_deal_size,
      AVG(NULLIF(properties->>'days_to_close', '')::numeric) FILTER (WHERE properties->>'hs_is_closed_won' = 'true') AS avg_cycle_length
    FROM crm_objects
    WHERE org_id = ${ctx.orgId}
      AND object_type = 'deals'
      AND properties->>'hs_is_closed' = 'true'
      AND last_modified_at >= ${sixMonthsAgo.toISOString()}
  `;

  const wonCount = Number(rows[0]?.won_count ?? 0);
  const lostCount = Number(rows[0]?.lost_count ?? 0);
  const totalClosed = wonCount + lostCount;

  const winRate = totalClosed > 0 ? (wonCount / totalClosed) * 100 : 0;
  const avgDealSize = Number(rows[0]?.avg_deal_size ?? 0);
  const avgCycleLength = Number(rows[0]?.avg_cycle_length ?? 0);

  // Compute pipeline coverage: total open pipeline / quarterly quota (from goals)
  const pipelineRows = await client`
    SELECT COALESCE(SUM(${client.unsafe(dealAmountHomeCurrencySql())}), 0) AS total_pipeline
    FROM crm_objects
    WHERE org_id = ${ctx.orgId}
      AND object_type = 'deals'
      AND (properties->>'hs_is_closed' IS NULL OR properties->>'hs_is_closed' != 'true')
  `;

  const totalPipeline = Number(pipelineRows[0]?.total_pipeline ?? 0);

  // Get quarterly quota from goals
  const now = new Date();
  const quarterStart = new Date(now.getFullYear(), Math.floor(now.getMonth() / 3) * 3, 1);
  const quarterEnd = new Date(quarterStart.getFullYear(), quarterStart.getMonth() + 3, 0);

  const goal = await db.query.goals.findFirst({
    where: and(
      eq(schema.goals.orgId, ctx.orgId),
      eq(schema.goals.type, "revenue"),
      eq(schema.goals.periodType, "quarterly")
    ),
  });

  const quarterlyQuota = goal?.targetValue ?? 0;
  const pipelineCoverage = quarterlyQuota > 0 ? (totalPipeline / quarterlyQuota) * 100 : 0;

  return NextResponse.json({
    actuals: {
      winRate: Math.round(winRate * 10) / 10,
      avgDealSize: Math.round(avgDealSize),
      avgCycleLength: Math.round(avgCycleLength),
      pipelineCoverage: Math.round(pipelineCoverage * 10) / 10,
    },
  });
}
