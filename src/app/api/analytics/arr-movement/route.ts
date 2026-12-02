import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import { IS_CLOSED_WON_PROPERTY, IS_CLOSED_PROPERTY } from "@/lib/bookings/properties";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";

/**
 * ARR Movement — tracks New, Churn, Expansion, Contraction monthly.
 *
 * Key fix: uses annualized recurring revenue (ARR) instead of raw deal amount.
 * ARR = COALESCE(hs_arr, amount / term_months * 12) × exchange_rate
 *
 * This matches the subscription page's methodology:
 * - If hs_arr is populated, use it directly
 * - Otherwise, annualize: amount / GREATEST(hs_term_in_months, 12) * 12
 */

/** SQL expression to compute ARR from a deal's properties, aliased as `co` */
const ARR_EXPR = `
  CASE
    WHEN COALESCE(NULLIF(co.properties->>'hs_arr', ''), '') != ''
    THEN NULLIF(co.properties->>'hs_arr', '')::numeric
         * COALESCE(NULLIF(co.properties->>'hs_exchange_rate', '')::numeric, 1)
    ELSE ${dealAmountHomeCurrencySql("co")}
         / GREATEST(COALESCE(NULLIF(co.properties->>'hs_term_in_months', '')::numeric, 12), 1)
         * 12
  END
`;

/** Same expression for `prev` alias */
const ARR_EXPR_PREV = `
  CASE
    WHEN COALESCE(NULLIF(prev.properties->>'hs_arr', ''), '') != ''
    THEN NULLIF(prev.properties->>'hs_arr', '')::numeric
         * COALESCE(NULLIF(prev.properties->>'hs_exchange_rate', '')::numeric, 1)
    ELSE ${dealAmountHomeCurrencySql("prev")}
         / GREATEST(COALESCE(NULLIF(prev.properties->>'hs_term_in_months', '')::numeric, 12), 1)
         * 12
  END
`;

/** Company join condition — match by company ID from either hs_company_id or associations */
const COMPANY_MATCH = `
  COALESCE(prev.properties->>'hs_company_id', prev.associations->>'company') =
  COALESCE(co.properties->>'hs_company_id', co.associations->>'company')
  AND COALESCE(co.properties->>'hs_company_id', co.associations->>'company') IS NOT NULL
`;

export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { searchParams } = new URL(request.url);
  const months = Math.min(Math.max(parseInt(searchParams.get("months") || "6", 10), 1), 24);

  const result = [];
  let runningArr = 0;

  // Get the starting ARR (all closed-won deals before our window, annualized)
  const startDate = new Date();
  startDate.setDate(1);
  startDate.setMonth(startDate.getMonth() - months);
  startDate.setHours(0, 0, 0, 0);

  // For base ARR, we only count the MOST RECENT closed-won deal per company
  // to avoid double-counting renewals. Deals without company association are counted individually.
  const baseArr = await client.unsafe(
    `WITH deal_arr AS (
       SELECT
         co.hubspot_id,
         COALESCE(co.properties->>'hs_company_id', co.associations->>'company') AS company_key,
         ${ARR_EXPR} AS arr_value,
         (co.properties->>'closedate')::timestamp AS close_dt,
         ROW_NUMBER() OVER (
           PARTITION BY COALESCE(co.properties->>'hs_company_id', co.associations->>'company')
           ORDER BY (co.properties->>'closedate')::timestamp DESC
         ) AS rn
       FROM crm_objects co
       WHERE co.org_id = $1
         AND co.object_type = 'deals'
         AND co.properties->>'${IS_CLOSED_WON_PROPERTY}' = 'true'
         AND (co.properties->>'closedate')::timestamp < $2
     )
     SELECT COALESCE(SUM(arr_value), 0) AS total
     FROM deal_arr
     WHERE (company_key IS NOT NULL AND rn = 1)
        OR company_key IS NULL`,
    [ctx.orgId, startDate.toISOString()]
  );
  runningArr = Number(baseArr[0].total) || 0;

  for (let i = 0; i < months; i++) {
    const monthStart = new Date(startDate);
    monthStart.setMonth(monthStart.getMonth() + i);
    const monthEnd = new Date(monthStart);
    monthEnd.setMonth(monthEnd.getMonth() + 1);
    monthEnd.setMilliseconds(-1);

    const monthLabel = `${monthStart.getFullYear()}-${String(monthStart.getMonth() + 1).padStart(2, "0")}`;
    const msISO = monthStart.toISOString();
    const meISO = monthEnd.toISOString();

    const [newBookingsResult, churnDealsResult, expansionDealsResult, contractionDealsResult, reactivationDealsResult] = await Promise.allSettled([
      // New ARR: closed-won this month where company had no prior closed-won deal
      client.unsafe(
        `SELECT COALESCE(SUM(${ARR_EXPR}), 0) AS total
         FROM crm_objects co
         WHERE co.org_id = $1
           AND co.object_type = 'deals'
           AND co.properties->>'${IS_CLOSED_WON_PROPERTY}' = 'true'
           AND (co.properties->>'closedate')::timestamp >= $2
           AND (co.properties->>'closedate')::timestamp < $3
           AND NOT EXISTS (
             SELECT 1 FROM crm_objects prev
             WHERE prev.org_id = co.org_id
               AND prev.object_type = 'deals'
               AND prev.hubspot_id != co.hubspot_id
               AND prev.properties->>'${IS_CLOSED_WON_PROPERTY}' = 'true'
               AND (prev.properties->>'closedate')::timestamp < $2
               AND ${COMPANY_MATCH}
           )`,
        [ctx.orgId, msISO, meISO]
      ),
      // Churn: deals closed-lost this month where a prior closed-won existed for the same company
      client.unsafe(
        `SELECT COALESCE(SUM(
           ${ARR_EXPR}
         ), 0) AS total
         FROM crm_objects co
         WHERE co.org_id = $1
           AND co.object_type = 'deals'
           AND (co.properties->>'${IS_CLOSED_PROPERTY}' = 'true' AND (co.properties->>'${IS_CLOSED_WON_PROPERTY}' IS NULL OR co.properties->>'${IS_CLOSED_WON_PROPERTY}' != 'true'))
           AND (co.properties->>'closedate')::timestamp >= $2
           AND (co.properties->>'closedate')::timestamp < $3
           AND EXISTS (
             SELECT 1 FROM crm_objects prev
             WHERE prev.org_id = co.org_id
               AND prev.object_type = 'deals'
               AND prev.hubspot_id != co.hubspot_id
               AND prev.properties->>'${IS_CLOSED_WON_PROPERTY}' = 'true'
               AND (prev.properties->>'closedate')::timestamp < $2
               AND ${COMPANY_MATCH}
           )`,
        [ctx.orgId, msISO, meISO]
      ),
      // Expansion: closed-won this month with ARR > previous closed-won ARR for same company
      client.unsafe(
        `SELECT COALESCE(SUM(
           GREATEST(
             ${ARR_EXPR}
             - COALESCE((
               SELECT ${ARR_EXPR_PREV}
               FROM crm_objects prev
               WHERE prev.org_id = co.org_id
                 AND prev.object_type = 'deals'
                 AND prev.hubspot_id != co.hubspot_id
                 AND prev.properties->>'${IS_CLOSED_WON_PROPERTY}' = 'true'
                 AND (prev.properties->>'closedate')::timestamp < $2
                 AND ${COMPANY_MATCH}
               ORDER BY (prev.properties->>'closedate')::timestamp DESC
               LIMIT 1
             ), 0),
             0
           )
         ), 0) AS total
         FROM crm_objects co
         WHERE co.org_id = $1
           AND co.object_type = 'deals'
           AND co.properties->>'${IS_CLOSED_WON_PROPERTY}' = 'true'
           AND (co.properties->>'closedate')::timestamp >= $2
           AND (co.properties->>'closedate')::timestamp < $3
           AND EXISTS (
             SELECT 1 FROM crm_objects prev
             WHERE prev.org_id = co.org_id
               AND prev.object_type = 'deals'
               AND prev.hubspot_id != co.hubspot_id
               AND prev.properties->>'${IS_CLOSED_WON_PROPERTY}' = 'true'
               AND (prev.properties->>'closedate')::timestamp < $2
               AND ${COMPANY_MATCH}
               AND ${ARR_EXPR_PREV}
                 < ${ARR_EXPR}
           )`,
        [ctx.orgId, msISO, meISO]
      ),
      // Contraction: closed-won this month with ARR < previous closed-won ARR for same company
      client.unsafe(
        `SELECT COALESCE(SUM(
           GREATEST(
             COALESCE((
               SELECT ${ARR_EXPR_PREV}
               FROM crm_objects prev
               WHERE prev.org_id = co.org_id
                 AND prev.object_type = 'deals'
                 AND prev.hubspot_id != co.hubspot_id
                 AND prev.properties->>'${IS_CLOSED_WON_PROPERTY}' = 'true'
                 AND (prev.properties->>'closedate')::timestamp < $2
                 AND ${COMPANY_MATCH}
               ORDER BY (prev.properties->>'closedate')::timestamp DESC
               LIMIT 1
             ), 0)
             - ${ARR_EXPR},
             0
           )
         ), 0) AS total
         FROM crm_objects co
         WHERE co.org_id = $1
           AND co.object_type = 'deals'
           AND co.properties->>'${IS_CLOSED_WON_PROPERTY}' = 'true'
           AND (co.properties->>'closedate')::timestamp >= $2
           AND (co.properties->>'closedate')::timestamp < $3
           AND EXISTS (
             SELECT 1 FROM crm_objects prev
             WHERE prev.org_id = co.org_id
               AND prev.object_type = 'deals'
               AND prev.hubspot_id != co.hubspot_id
               AND prev.properties->>'${IS_CLOSED_WON_PROPERTY}' = 'true'
               AND (prev.properties->>'closedate')::timestamp < $2
               AND ${COMPANY_MATCH}
               AND ${ARR_EXPR_PREV}
                 > ${ARR_EXPR}
           )`,
        [ctx.orgId, msISO, meISO]
      ),
      // Reactivation: closed-won this month for a company whose MOST RECENT
      // prior deal (any close date before this window) was closed-lost
      // i.e. the company had churned and is now coming back. Mutually
      // exclusive with New (New requires no prior closed-won at all) and
      // with Expansion/Contraction (both require the prior deal to be
      // closed-won). Completes the six-bucket ChartMogul-style movement
      // taxonomy named in the configurability research (new/expansion/
      // contraction/churn/reactivation)
      client.unsafe(
        `SELECT COALESCE(SUM(${ARR_EXPR}), 0) AS total
         FROM crm_objects co
         WHERE co.org_id = $1
           AND co.object_type = 'deals'
           AND co.properties->>'${IS_CLOSED_WON_PROPERTY}' = 'true'
           AND (co.properties->>'closedate')::timestamp >= $2
           AND (co.properties->>'closedate')::timestamp < $3
           AND EXISTS (
             SELECT 1 FROM (
               SELECT
                 prev.properties->>'${IS_CLOSED_WON_PROPERTY}' AS is_closed_won,
                 ROW_NUMBER() OVER (ORDER BY (prev.properties->>'closedate')::timestamp DESC) AS rn
               FROM crm_objects prev
               WHERE prev.org_id = co.org_id
                 AND prev.object_type = 'deals'
                 AND prev.hubspot_id != co.hubspot_id
                 AND prev.properties->>'${IS_CLOSED_PROPERTY}' = 'true'
                 AND (prev.properties->>'closedate')::timestamp < $2
                 AND ${COMPANY_MATCH}
             ) most_recent_prior
             WHERE most_recent_prior.rn = 1
               AND (most_recent_prior.is_closed_won IS NULL OR most_recent_prior.is_closed_won != 'true')
           )`,
        [ctx.orgId, msISO, meISO]
      ),
    ]);

    if (newBookingsResult.status === "rejected") console.error("[arr-movement] newBookings query failed:", newBookingsResult.reason);
    if (churnDealsResult.status === "rejected") console.error("[arr-movement] churnDeals query failed:", churnDealsResult.reason);
    if (expansionDealsResult.status === "rejected") console.error("[arr-movement] expansionDeals query failed:", expansionDealsResult.reason);
    if (contractionDealsResult.status === "rejected") console.error("[arr-movement] contractionDeals query failed:", contractionDealsResult.reason);
    if (reactivationDealsResult.status === "rejected") console.error("[arr-movement] reactivationDeals query failed:", reactivationDealsResult.reason);

    const newArr = newBookingsResult.status === "fulfilled" ? Number(newBookingsResult.value[0].total) || 0 : 0;
    const churn = churnDealsResult.status === "fulfilled" ? Number(churnDealsResult.value[0].total) || 0 : 0;
    const expansion = expansionDealsResult.status === "fulfilled" ? Number(expansionDealsResult.value[0].total) || 0 : 0;
    const contraction = contractionDealsResult.status === "fulfilled" ? Number(contractionDealsResult.value[0].total) || 0 : 0;
    const reactivation = reactivationDealsResult.status === "fulfilled" ? Number(reactivationDealsResult.value[0].total) || 0 : 0;
    const netChange = newArr + expansion + reactivation - contraction - churn;
    runningArr += netChange;

    result.push({
      month: monthLabel,
      newArr,
      churn,
      expansion,
      contraction,
      reactivation,
      netChange,
      endingArr: runningArr,
    });
  }

  return NextResponse.json({ months: result });
}
