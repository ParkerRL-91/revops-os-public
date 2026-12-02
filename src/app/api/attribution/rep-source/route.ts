import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";

/**
 * GET /api/attribution/rep-source
 *
 * Returns a matrix of rep (hubspot_owner_id) × source channel (hs_analytics_source)
 * showing deal counts and won ACV per cell.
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
    const rows = await client.unsafe(
      `SELECT
         COALESCE(NULLIF(properties->>'hubspot_owner_id', ''), 'UNASSIGNED') AS owner_id,
         COALESCE(properties->>'hs_analytics_source', 'UNKNOWN') AS source,
         COUNT(*) AS deal_count,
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
         AND NULLIF(properties->>'amount', '')::numeric IS NOT NULL${whereClause}
       GROUP BY properties->>'hubspot_owner_id', properties->>'hs_analytics_source'
       ORDER BY won_acv DESC`,
      params
    );

    // Also fetch owner name resolution from HubSpot owners table if available
    const ownerRows = await client.unsafe(
      `SELECT hubspot_id, properties->>'firstName' AS first_name, properties->>'lastName' AS last_name,
              properties->>'email' AS email
       FROM crm_objects
       WHERE org_id = $1 AND object_type = 'owners'
       LIMIT 200`,
      [ctx.orgId]
    ).catch(() => []);

    const ownerMap: Record<string, string> = {};
    for (const row of ownerRows as Record<string, unknown>[]) {
      const id = String(row.hubspot_id ?? "");
      const firstName = String(row.first_name ?? "").trim();
      const lastName = String(row.last_name ?? "").trim();
      const email = String(row.email ?? "");
      ownerMap[id] = firstName || lastName
        ? `${firstName} ${lastName}`.trim()
        : email || id;
    }

    const matrix = (rows as Record<string, unknown>[]).map((r) => ({
      ownerId: String(r.owner_id),
      ownerName: ownerMap[String(r.owner_id)] ?? String(r.owner_id),
      source: String(r.source),
      dealCount: Number(r.deal_count),
      wonCount: Number(r.won_count),
      wonAcv: Math.round(Number(r.won_acv) * 100) / 100,
    }));

    return NextResponse.json({ matrix });
  } catch (err) {
    console.error("[attribution/rep-source] error:", err);
    return NextResponse.json({ error: "Failed to fetch rep-source data" }, { status: 500 });
  }
}
