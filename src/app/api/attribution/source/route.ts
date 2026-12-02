import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";

/**
 * GET /api/attribution/source
 *
 * Returns pipeline broken down by source channel (hs_analytics_source).
 * Uses existing crm_objects data — no new HubSpot API calls required.
 *
 * Query params:
 *   closeDateFrom / closeDateTo: optional date range
 *   pipeline: optional pipeline filter
 *   includeAll: "true" to include all deal statuses (default: open + closed-won)
 */

const SOURCE_LABELS: Record<string, string> = {
  ORGANIC_SEARCH: "Organic Search",
  PAID_SEARCH: "Paid Search",
  EMAIL_MARKETING: "Email Marketing",
  ORGANIC_SOCIAL: "Organic Social",
  PAID_SOCIAL: "Paid Social",
  REFERRALS: "Referrals",
  AI_REFERRALS: "AI Referrals",
  OTHER_CAMPAIGNS: "Other Campaigns",
  DIRECT_TRAFFIC: "Direct Traffic",
  OFFLINE: "Offline",
};

export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const url = new URL(request.url);
  const closeDateFrom = url.searchParams.get("closeDateFrom");
  const closeDateTo = url.searchParams.get("closeDateTo");
  const pipelineFilter = url.searchParams.get("pipeline");

  const params: (string | number | null)[] = [ctx.orgId];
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
    // Pipeline by source: all deals grouped by hs_analytics_source
    const rows = await client.unsafe(
      `SELECT
         COALESCE(properties->>'hs_analytics_source', 'UNKNOWN') AS source,
         COUNT(*) AS deal_count,
         COALESCE(SUM(${dealAmountHomeCurrencySql()}), 0) AS total_acv,
         SUM(CASE WHEN properties->>'hs_is_closed_won' = 'true' THEN 1 ELSE 0 END) AS won_count,
         COALESCE(
           SUM(CASE WHEN properties->>'hs_is_closed_won' = 'true'
             THEN ${dealAmountHomeCurrencySql()}
             ELSE 0 END),
           0
         ) AS won_acv,
         SUM(CASE WHEN (properties->>'hs_is_closed' = 'true' AND properties->>'hs_is_closed_won' != 'true') THEN 1 ELSE 0 END) AS lost_count,
         SUM(CASE WHEN (properties->>'hs_is_closed' IS NULL OR properties->>'hs_is_closed' = 'false') THEN 1 ELSE 0 END) AS open_count
       FROM crm_objects
       WHERE org_id = $1
         AND object_type = 'deals'
         AND NULLIF(properties->>'amount', '')::numeric IS NOT NULL${whereClause}
       GROUP BY properties->>'hs_analytics_source'
       ORDER BY total_acv DESC`,
      params
    );

    // Drill-down 1: source + channel name breakdown
    const drillRows = await client.unsafe(
      `SELECT
         COALESCE(properties->>'hs_analytics_source', 'UNKNOWN') AS source,
         COALESCE(properties->>'hs_analytics_source_data_1', '') AS source_data_1,
         COUNT(*) AS deal_count,
         COALESCE(SUM(${dealAmountHomeCurrencySql()}), 0) AS total_acv
       FROM crm_objects
       WHERE org_id = $1
         AND object_type = 'deals'
         AND NULLIF(properties->>'amount', '')::numeric IS NOT NULL
         AND NULLIF(properties->>'hs_analytics_source_data_1', '') IS NOT NULL${whereClause}
       GROUP BY properties->>'hs_analytics_source', properties->>'hs_analytics_source_data_1'
       ORDER BY total_acv DESC
       LIMIT 50`,
      params
    );

    const channels = (rows as Record<string, unknown>[]).map((r) => {
      const source = String(r.source);
      const dealCount = Number(r.deal_count);
      const wonCount = Number(r.won_count);
      const lostCount = Number(r.lost_count);
      const closedCount = wonCount + lostCount;
      return {
        source,
        label: SOURCE_LABELS[source] ?? source,
        dealCount,
        totalAcv: Math.round(Number(r.total_acv) * 100) / 100,
        wonCount,
        wonAcv: Math.round(Number(r.won_acv) * 100) / 100,
        lostCount,
        openCount: Number(r.open_count),
        winRate:
          closedCount > 0 ? Math.round((wonCount / closedCount) * 1000) / 10 : null,
      };
    });

    const drilldown = (drillRows as Record<string, unknown>[]).map((r) => ({
      source: String(r.source),
      sourceLabel: SOURCE_LABELS[String(r.source)] ?? String(r.source),
      channelName: String(r.source_data_1),
      dealCount: Number(r.deal_count),
      totalAcv: Math.round(Number(r.total_acv) * 100) / 100,
    }));

    return NextResponse.json({ channels, drilldown });
  } catch (err) {
    console.error("[attribution/source] error:", err);
    return NextResponse.json({ error: "Failed to fetch attribution data" }, { status: 500 });
  }
}
