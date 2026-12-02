import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";

export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { searchParams } = new URL(request.url);
  const weeks = Math.min(Math.max(parseInt(searchParams.get("weeks") || "5", 10), 1), 52);

  // Optional date range params from pipeline page filters
  const dateFrom = searchParams.get("dateFrom") || searchParams.get("closeDateFrom");
  const dateTo = searchParams.get("dateTo") || searchParams.get("closeDateTo");
  const pipelineFilter = searchParams.get("pipeline");
  const ownerFilter = searchParams.get("owner");

  // Build extra WHERE clauses for optional filters
  const extraWhere: string[] = [];
  const extraParams: unknown[] = [];
  let extraIdx = 4; // params $1=orgId, $2=weekStart, $3=weekEnd; extras start at $4

  if (pipelineFilter) {
    extraWhere.push(`properties->>'pipeline' = $${extraIdx}`);
    extraParams.push(pipelineFilter);
    extraIdx++;
  }
  if (ownerFilter) {
    extraWhere.push(`properties->>'hubspot_owner_id' = $${extraIdx}`);
    extraParams.push(ownerFilter);
    extraIdx++;
  }

  const extraClause = extraWhere.length > 0
    ? " AND " + extraWhere.join(" AND ")
    : "";

  // For joined queries (moved), build similar but with co. prefix
  const extraWhereJoined = extraWhere.map((w) => w.replace(/properties/g, "co.properties"));
  const extraClauseJoined = extraWhereJoined.length > 0
    ? " AND " + extraWhereJoined.join(" AND ")
    : "";

  const result = [];

  for (let i = weeks - 1; i >= 0; i--) {
    const weekStart = new Date();
    weekStart.setDate(weekStart.getDate() - weekStart.getDay() - i * 7);
    weekStart.setHours(0, 0, 0, 0);

    const weekEnd = new Date(weekStart);
    weekEnd.setDate(weekEnd.getDate() + 6);
    weekEnd.setHours(23, 59, 59, 999);

    const wsISO = weekStart.toISOString();
    const weISO = weekEnd.toISOString();

    const baseParams = [ctx.orgId, wsISO, weISO, ...extraParams] as (string | number | boolean | null)[];

    const [addedResult, wonResult, lostResult, movedResult] = await Promise.allSettled([
      // Added: use HubSpot's createdate property (not first_synced_at)
      client.unsafe(
        `SELECT COUNT(*) AS count,
           COALESCE(SUM(${dealAmountHomeCurrencySql()}), 0) AS value
         FROM crm_objects
         WHERE org_id = $1
           AND object_type = 'deals'
           AND (properties->>'createdate')::timestamp >= $2::timestamp
           AND (properties->>'createdate')::timestamp <= $3::timestamp${extraClause}`,
        baseParams
      ),
      // Won: closed-won deals with closedate in the week window
      client.unsafe(
        `SELECT COUNT(*) AS count,
           COALESCE(SUM(${dealAmountHomeCurrencySql()}), 0) AS value
         FROM crm_objects
         WHERE org_id = $1
           AND object_type = 'deals'
           AND properties->>'hs_is_closed_won' = 'true'
           AND (properties->>'closedate')::timestamp >= $2::timestamp
           AND (properties->>'closedate')::timestamp <= $3::timestamp${extraClause}`,
        baseParams
      ),
      // Lost: closed (non-won) deals with closedate in the week window
      client.unsafe(
        `SELECT COUNT(*) AS count,
           COALESCE(SUM(${dealAmountHomeCurrencySql()}), 0) AS value
         FROM crm_objects
         WHERE org_id = $1
           AND object_type = 'deals'
           AND properties->>'hs_is_closed' = 'true'
           AND (properties->>'hs_is_closed_won' IS NULL OR properties->>'hs_is_closed_won' != 'true')
           AND (properties->>'closedate')::timestamp >= $2::timestamp
           AND (properties->>'closedate')::timestamp <= $3::timestamp${extraClause}`,
        baseParams
      ),
      // Moved: open deals with stage changes in the window
      client.unsafe(
        `SELECT COUNT(DISTINCT dsh.deal_hubspot_id) AS count,
           COALESCE(SUM(${dealAmountHomeCurrencySql("co")}), 0) AS value
         FROM deal_stage_history dsh
         JOIN crm_objects co
           ON co.org_id = dsh.org_id AND co.object_type = 'deals' AND co.hubspot_id = dsh.deal_hubspot_id
         WHERE dsh.org_id = $1
           AND (co.properties->>'hs_is_closed' IS NULL OR co.properties->>'hs_is_closed' != 'true')
           AND dsh.changed_at >= $2::timestamp
           AND dsh.changed_at <= $3::timestamp${extraClauseJoined}`,
        baseParams
      ),
    ]);

    if (addedResult.status === "rejected") console.error("[movement] added query failed:", addedResult.reason);
    if (wonResult.status === "rejected") console.error("[movement] won query failed:", wonResult.reason);
    if (lostResult.status === "rejected") console.error("[movement] lost query failed:", lostResult.reason);
    if (movedResult.status === "rejected") console.error("[movement] moved query failed:", movedResult.reason);

    const added = addedResult.status === "fulfilled" ? addedResult.value : null;
    const won = wonResult.status === "fulfilled" ? wonResult.value : null;
    const lost = lostResult.status === "fulfilled" ? lostResult.value : null;
    const moved = movedResult.status === "fulfilled" ? movedResult.value : null;

    const addedVal = added ? Number(added[0].value) || 0 : 0;
    const wonVal = won ? Number(won[0].value) || 0 : 0;
    const lostVal = lost ? Number(lost[0].value) || 0 : 0;

    result.push({
      weekStart: wsISO.split("T")[0],
      weekEnd: weISO.split("T")[0],
      added: added ? { count: Number(added[0].count), value: addedVal } : null,
      won: won ? { count: Number(won[0].count), value: wonVal } : null,
      lost: lost ? { count: Number(lost[0].count), value: lostVal } : null,
      moved: moved ? { count: Number(moved[0].count), value: Number(moved[0].value) || 0 } : null,
      net: addedVal + wonVal - lostVal,
    });
  }

  return NextResponse.json({ weeks: result });
}
