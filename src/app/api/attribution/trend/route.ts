import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";

/**
 * GET /api/attribution/trend
 *
 * Returns monthly deal count + ACV per source channel for the last 12 months.
 * Used to render a stacked bar trend chart on the Channels tab.
 *
 * Response shape:
 *   {
 *     months: string[],              // e.g. ["2025-04", "2025-05", ...]
 *     series: {
 *       source: string;
 *       label: string;
 *       data: number[];              // ACV aligned to months array
 *       dealCounts: number[];        // deal count aligned to months array
 *     }[]
 *   }
 *
 * Query params:
 *   pipeline: optional pipeline filter
 *   valueMode: "acv" | "deals" (default: "acv") — determines which data[] to use
 *     (both arrays are always returned regardless)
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
  const pipelineFilter = url.searchParams.get("pipeline");

  const params: (string | null)[] = [ctx.orgId];
  const extraWhere: string[] = [];
  let pIdx = 2;

  if (pipelineFilter) {
    extraWhere.push(`properties->>'pipeline' = $${pIdx}`);
    params.push(pipelineFilter);
    pIdx++;
  }

  const whereClause =
    extraWhere.length > 0 ? " AND " + extraWhere.join(" AND ") : "";

  try {
    // Fetch raw monthly data for last 12 months
    const rows = await client.unsafe(
      `SELECT
         TO_CHAR(DATE_TRUNC('month', (properties->>'createdate')::timestamptz), 'YYYY-MM') AS month,
         COALESCE(properties->>'hs_analytics_source', 'UNKNOWN') AS source,
         COUNT(*) AS deal_count,
         COALESCE(SUM(${dealAmountHomeCurrencySql()}), 0) AS total_acv
       FROM crm_objects
       WHERE org_id = $1
         AND object_type = 'deals'
         AND NULLIF(properties->>'amount', '')::numeric IS NOT NULL
         AND (properties->>'createdate')::timestamptz >= NOW() - INTERVAL '12 months'${whereClause}
       GROUP BY
         DATE_TRUNC('month', (properties->>'createdate')::timestamptz),
         properties->>'hs_analytics_source'
       ORDER BY month ASC, total_acv DESC`,
      params
    );

    // Build sorted month list (last 12 complete months)
    const monthSet = new Set<string>();
    for (const row of rows as Record<string, unknown>[]) {
      monthSet.add(String(row.month));
    }
    const months = Array.from(monthSet).sort();

    // Aggregate ACV per source to find top 5 sources
    const sourceAcvTotals: Record<string, number> = {};
    for (const row of rows as Record<string, unknown>[]) {
      const src = String(row.source);
      sourceAcvTotals[src] = (sourceAcvTotals[src] ?? 0) + Number(row.total_acv);
    }
    const top5Sources = Object.entries(sourceAcvTotals)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([src]) => src);

    // Build a lookup: source → month → { acv, dealCount }
    const lookup: Record<string, Record<string, { acv: number; dealCount: number }>> = {};
    for (const row of rows as Record<string, unknown>[]) {
      const src = String(row.source);
      if (!top5Sources.includes(src)) continue;
      const month = String(row.month);
      if (!lookup[src]) lookup[src] = {};
      lookup[src][month] = {
        acv: Number(row.total_acv),
        dealCount: Number(row.deal_count),
      };
    }

    // Build series array aligned to months
    const series = top5Sources.map((source) => ({
      source,
      label: SOURCE_LABELS[source] ?? source,
      data: months.map((m) => lookup[source]?.[m]?.acv ?? 0),
      dealCounts: months.map((m) => lookup[source]?.[m]?.dealCount ?? 0),
    }));

    return NextResponse.json({ months, series });
  } catch (err) {
    console.error("[attribution/trend] error:", err);
    return NextResponse.json({ error: "Failed to fetch trend data" }, { status: 500 });
  }
}
