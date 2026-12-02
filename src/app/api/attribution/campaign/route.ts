import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";

/**
 * GET /api/attribution/campaign
 *
 * Returns deals grouped by hs_campaign (campaign name string on deals),
 * plus first/last touch converting campaigns from contact data.
 *
 * Query params:
 *   closeDateFrom / closeDateTo: optional date range
 *   pipeline: optional pipeline filter
 */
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
    // Deals grouped by hs_campaign
    const campaignRows = await client.unsafe(
      `SELECT
         COALESCE(NULLIF(TRIM(properties->>'hs_campaign'), ''), '(no campaign)') AS campaign,
         COUNT(*) AS deal_count,
         COALESCE(SUM(${dealAmountHomeCurrencySql()}), 0) AS total_acv,
         SUM(CASE WHEN properties->>'hs_is_closed_won' = 'true' THEN 1 ELSE 0 END) AS won_count,
         COALESCE(
           SUM(CASE WHEN properties->>'hs_is_closed_won' = 'true'
             THEN ${dealAmountHomeCurrencySql()}
             ELSE 0 END),
           0
         ) AS won_acv,
         SUM(CASE WHEN (properties->>'hs_is_closed' IS NULL OR properties->>'hs_is_closed' = 'false') THEN 1 ELSE 0 END) AS open_count
       FROM crm_objects
       WHERE org_id = $1
         AND object_type = 'deals'
         AND NULLIF(properties->>'amount', '')::numeric IS NOT NULL${whereClause}
       GROUP BY COALESCE(NULLIF(TRIM(properties->>'hs_campaign'), ''), '(no campaign)')
       ORDER BY total_acv DESC
       LIMIT 100`,
      params
    );

    // First-touch converting campaigns (from contacts in this org)
    const firstTouchRows = await client.unsafe(
      `SELECT
         NULLIF(TRIM(properties->>'hs_analytics_first_touch_converting_campaign'), '') AS campaign,
         COUNT(*) AS contact_count
       FROM crm_objects
       WHERE org_id = $1
         AND object_type = 'contacts'
         AND NULLIF(TRIM(properties->>'hs_analytics_first_touch_converting_campaign'), '') IS NOT NULL
       GROUP BY properties->>'hs_analytics_first_touch_converting_campaign'
       ORDER BY contact_count DESC
       LIMIT 50`,
      [ctx.orgId]
    );

    // Last-touch converting campaigns (from contacts)
    const lastTouchRows = await client.unsafe(
      `SELECT
         NULLIF(TRIM(properties->>'hs_analytics_last_touch_converting_campaign'), '') AS campaign,
         COUNT(*) AS contact_count
       FROM crm_objects
       WHERE org_id = $1
         AND object_type = 'contacts'
         AND NULLIF(TRIM(properties->>'hs_analytics_last_touch_converting_campaign'), '') IS NOT NULL
       GROUP BY properties->>'hs_analytics_last_touch_converting_campaign'
       ORDER BY contact_count DESC
       LIMIT 50`,
      [ctx.orgId]
    );

    const byCampaign = (campaignRows as Record<string, unknown>[]).map((r) => {
      const dealCount = Number(r.deal_count);
      const wonCount = Number(r.won_count);
      const lostCount = dealCount - wonCount - Number(r.open_count);
      const closedCount = wonCount + (lostCount > 0 ? lostCount : 0);
      return {
        campaign: String(r.campaign),
        dealCount,
        totalAcv: Math.round(Number(r.total_acv) * 100) / 100,
        wonCount,
        wonAcv: Math.round(Number(r.won_acv) * 100) / 100,
        openCount: Number(r.open_count),
        winRate:
          closedCount > 0 ? Math.round((wonCount / closedCount) * 1000) / 10 : null,
      };
    });

    const firstTouch = (firstTouchRows as Record<string, unknown>[]).map((r) => ({
      campaign: String(r.campaign),
      contactCount: Number(r.contact_count),
    }));

    const lastTouch = (lastTouchRows as Record<string, unknown>[]).map((r) => ({
      campaign: String(r.campaign),
      contactCount: Number(r.contact_count),
    }));

    return NextResponse.json({ byCampaign, firstTouch, lastTouch });
  } catch (err) {
    console.error("[attribution/campaign] error:", err);
    return NextResponse.json({ error: "Failed to fetch campaign attribution data" }, { status: 500 });
  }
}
