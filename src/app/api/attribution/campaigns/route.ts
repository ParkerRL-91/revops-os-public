import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";

/**
 * GET /api/attribution/campaigns
 *
 * Returns synced HubSpot campaigns merged with attributed deal data.
 * Campaigns are sourced from crm_objects (object_type = 'campaigns'),
 * populated by syncCampaigns() in the sync engine.
 *
 * Attribution is computed by matching campaign name (hs_name) against
 * deal hs_campaign property.
 *
 * Query params:
 *   closeDateFrom / closeDateTo: optional date range for deal attribution
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const url = new URL(request.url);
  const closeDateFrom = url.searchParams.get("closeDateFrom");
  const closeDateTo = url.searchParams.get("closeDateTo");

  try {
    // Fetch synced campaigns
    const campaignRows = await client.unsafe(
      `SELECT
         hubspot_id AS id,
         properties->>'hs_name' AS name,
         properties->>'hs_campaign_status' AS status,
         properties->>'hs_start_date' AS start_date,
         properties->>'hs_end_date' AS end_date,
         properties->>'hs_utm' AS utm,
         properties->>'hs_currency_code' AS currency,
         NULLIF(properties->>'hs_budget_items_sum_amount', '')::numeric AS budget,
         NULLIF(properties->>'hs_spend_items_sum_amount', '')::numeric AS spend,
         properties->>'_metrics' AS metrics_json
       FROM crm_objects
       WHERE org_id = $1
         AND object_type = 'campaigns'
         AND NULLIF(properties->>'hs_name', '') IS NOT NULL
       ORDER BY (properties->>'hs_start_date') DESC NULLS LAST`,
      [ctx.orgId]
    );

    if ((campaignRows as unknown[]).length === 0) {
      return NextResponse.json({
        campaigns: [],
        hasCampaignSync: false,
        message: "No campaigns synced. Campaigns require Marketing Hub Professional or higher.",
      });
    }

    // For each campaign, compute deal attribution from hs_campaign property match
    const dealParams: (string | null)[] = [ctx.orgId];
    const dateWhere: string[] = [];
    let pIdx = 2;

    if (closeDateFrom) {
      dateWhere.push(`(properties->>'closedate')::timestamptz >= $${pIdx}::timestamptz`);
      dealParams.push(closeDateFrom);
      pIdx++;
    }
    if (closeDateTo) {
      dateWhere.push(`(properties->>'closedate')::timestamptz <= $${pIdx}::timestamptz`);
      dealParams.push(closeDateTo);
      pIdx++;
    }

    const dealWhereClause =
      dateWhere.length > 0 ? " AND " + dateWhere.join(" AND ") : "";

    const dealAttribution = await client.unsafe(
      `SELECT
         COALESCE(NULLIF(TRIM(properties->>'hs_campaign'), ''), '') AS campaign_name,
         COUNT(*) AS deal_count,
         COALESCE(SUM(${dealAmountHomeCurrencySql()}), 0) AS total_acv,
         SUM(CASE WHEN properties->>'hs_is_closed_won' = 'true' THEN 1 ELSE 0 END) AS won_count,
         COALESCE(
           SUM(CASE WHEN properties->>'hs_is_closed_won' = 'true'
             THEN ${dealAmountHomeCurrencySql()}
             ELSE 0 END),
           0
         ) AS won_acv
       FROM crm_objects
       WHERE org_id = $1
         AND object_type = 'deals'
         AND NULLIF(properties->>'amount', '')::numeric IS NOT NULL
         AND NULLIF(TRIM(properties->>'hs_campaign'), '') IS NOT NULL${dealWhereClause}
       GROUP BY properties->>'hs_campaign'`,
      dealParams
    );

    // Build a lookup map: campaign_name → deal stats
    const dealMap: Record<string, {
      dealCount: number;
      totalAcv: number;
      wonCount: number;
      wonAcv: number;
    }> = {};
    for (const row of dealAttribution as Record<string, unknown>[]) {
      dealMap[String(row.campaign_name)] = {
        dealCount: Number(row.deal_count),
        totalAcv: Math.round(Number(row.total_acv) * 100) / 100,
        wonCount: Number(row.won_count),
        wonAcv: Math.round(Number(row.won_acv) * 100) / 100,
      };
    }

    const campaigns = (campaignRows as Record<string, unknown>[]).map((r) => {
      const name = String(r.name ?? "");
      const attribution = dealMap[name] ?? {
        dealCount: 0,
        totalAcv: 0,
        wonCount: 0,
        wonAcv: 0,
      };

      // Parse metrics from JSON stored during sync
      let metrics: {
        sessions?: number;
        influencedContacts?: number;
        newContactsFirstTouch?: number;
        newContactsLastTouch?: number;
      } = {};
      try {
        if (r.metrics_json) {
          metrics = JSON.parse(String(r.metrics_json));
        }
      } catch {
        // ignore parse errors
      }

      const spend = r.spend ? Math.round(Number(r.spend) * 100) / 100 : null;
      const roi =
        spend && spend > 0 && attribution.wonAcv > 0
          ? Math.round(((attribution.wonAcv - spend) / spend) * 1000) / 10
          : null;

      return {
        id: String(r.id),
        name,
        status: String(r.status ?? ""),
        startDate: r.start_date ? String(r.start_date) : null,
        endDate: r.end_date ? String(r.end_date) : null,
        utm: r.utm ? String(r.utm) : null,
        budget: r.budget ? Math.round(Number(r.budget) * 100) / 100 : null,
        spend,
        roi,
        // HubSpot metrics
        sessions: metrics.sessions ?? null,
        influencedContacts: metrics.influencedContacts ?? null,
        newContactsFirstTouch: metrics.newContactsFirstTouch ?? null,
        newContactsLastTouch: metrics.newContactsLastTouch ?? null,
        // Deal attribution
        ...attribution,
      };
    });

    return NextResponse.json({ campaigns, hasCampaignSync: true });
  } catch (err) {
    console.error("[attribution/campaigns] error:", err);
    return NextResponse.json({ error: "Failed to fetch campaign data" }, { status: 500 });
  }
}
