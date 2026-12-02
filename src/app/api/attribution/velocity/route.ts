import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";

/**
 * GET /api/attribution/velocity
 *
 * Returns per-source channel velocity metrics:
 *   - avgDealSize: avg(amount) across all deals with that source
 *   - avgDaysToClose: avg(closedate - createdate) for closed-won deals
 *   - dealCount, wonCount for context
 *
 * Query params:
 *   closeDateFrom / closeDateTo: optional date range (timestamptz comparison)
 *   pipeline: optional pipeline filter
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const url = new URL(request.url);
  const closeDateFrom = url.searchParams.get("closeDateFrom");
  const closeDateTo = url.searchParams.get("closeDateTo");
  const pipelineFilter = url.searchParams.get("pipeline");

  const params: (string | null)[] = [ctx.orgId];
  const extraWhere: string[] = [];
  let pIdx = 2;

  if (closeDateFrom) {
    extraWhere.push(`(properties->>'closedate')::timestamptz >= $${pIdx}::timestamptz`);
    params.push(closeDateFrom);
    pIdx++;
  }
  if (closeDateTo) {
    extraWhere.push(`(properties->>'closedate')::timestamptz <= $${pIdx}::timestamptz`);
    params.push(closeDateTo);
    pIdx++;
  }
  if (pipelineFilter) {
    extraWhere.push(`properties->>'pipeline' = $${pIdx}`);
    params.push(pipelineFilter);
    pIdx++;
  }

  const whereClause =
    extraWhere.length > 0 ? " AND " + extraWhere.join(" AND ") : "";

  try {
    const rows = await client.unsafe(
      `SELECT
         COALESCE(properties->>'hs_analytics_source', 'UNKNOWN') AS source,
         COUNT(*) AS deal_count,
         SUM(CASE WHEN properties->>'hs_is_closed_won' = 'true' THEN 1 ELSE 0 END) AS won_count,
         ROUND(AVG(${dealAmountHomeCurrencySql()})::numeric, 0) AS avg_deal_size,
         ROUND(AVG(
           CASE WHEN properties->>'hs_is_closed_won' = 'true'
             THEN (properties->>'closedate')::date - (properties->>'createdate')::date
           END
         )::numeric, 1) AS avg_days_to_close
       FROM crm_objects
       WHERE org_id = $1
         AND object_type = 'deals'
         AND NULLIF(properties->>'amount', '')::numeric IS NOT NULL${whereClause}
       GROUP BY properties->>'hs_analytics_source'
       ORDER BY avg_deal_size DESC NULLS LAST`,
      params
    );

    const velocity = (rows as Record<string, unknown>[]).map((r) => ({
      source: String(r.source),
      dealCount: Number(r.deal_count),
      wonCount: Number(r.won_count),
      avgDealSize: r.avg_deal_size != null ? Number(r.avg_deal_size) : null,
      avgDaysToClose: r.avg_days_to_close != null ? Number(r.avg_days_to_close) : null,
    }));

    return NextResponse.json({ velocity });
  } catch (err) {
    console.error("[attribution/velocity] error:", err);
    return NextResponse.json({ error: "Failed to fetch velocity data" }, { status: 500 });
  }
}
