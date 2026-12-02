import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import { getOrgConfigSection } from "@/lib/config/registry";
import {
  DEAL_FIELD_ALIASES,
  getScopedFieldVisibility,
  hiddenFieldsForRole,
  redactRecords,
} from "@/lib/auth/apply-field-visibility";

// rev_rec_schedules.total_amount is generated in HubSpot's home currency
// (see src/app/api/rev-rec/generate/route.ts), so leakage comparisons
// must use the deal's home-currency amount too, not the raw transaction-
// currency `amount` field, by default. hs_closed_amount_in_home_currency is
// that value as resolved by HubSpot; fall back to `amount` when it's blank
// (matches the fxRate=1 fallback in the generate route for deals with no
// home-currency value set). `revRec.leakage.basis` can
// switch this to the raw deal-currency `amount` instead.
const DEAL_AMOUNT_HOME_CURRENCY_SQL = `COALESCE(
  NULLIF(NULLIF(co.properties->>'hs_closed_amount_in_home_currency','')::numeric, 0),
  NULLIF(co.properties->>'amount','')::numeric,
  0
)`;

const DEAL_AMOUNT_DEAL_CURRENCY_SQL = `COALESCE(NULLIF(co.properties->>'amount','')::numeric, 0)`;

// rev_rec_schedules.total_amount is numeric(14,2), so storage is exact — but
// a deal's schedules are generated per line item, with each line item's
// amount computed as a float (rawAmount x fxRate x weight in the generate
// route) and quantized to cents on insert. Summing several independently
// quantized line items can land a fraction of a cent away from the deal's
// home-currency amount, so an exact equality check would flag ordinary
// multi-line-item deals as "leaking". One cent (the registry's
// `revRec.leakage.toleranceCents` default, see registry.ts
// DEFAULT_REV_REC_LEAKAGE) absorbs that rounding noise without hiding real
// mismatches.

// GET /api/rev-rec/leakage — detect revenue leakage
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  // tolerance/basis default to today's hardcoded
  // LEAKAGE_TOLERANCE_CENTS + home-currency comparison — an org with no
  // revRec.leakage config resolves to identical alerts as before.
  const revRecConfig = await getOrgConfigSection(ctx.orgId, "revRec");
  const toleranceCents = revRecConfig.leakage.toleranceCents;
  const amountSql =
    revRecConfig.leakage.basis === "deal_currency"
      ? DEAL_AMOUNT_DEAL_CURRENCY_SQL
      : DEAL_AMOUNT_HOME_CURRENCY_SQL;

  // 1. Find closed-won deals with no rev_rec_schedule
  const noSchedule = await client`
    SELECT
      co.properties->>'dealname' AS deal_name,
      co.hubspot_id,
      ${client.unsafe(amountSql)} AS amount
    FROM crm_objects co
    LEFT JOIN rev_rec_schedules rrs
      ON rrs.org_id = co.org_id
      AND rrs.deal_hubspot_id = co.hubspot_id
    WHERE co.org_id = ${ctx.orgId}
      AND co.object_type = 'deals'
      AND co.properties->>'hs_is_closed_won' = 'true'
      AND rrs.id IS NULL
  `;

  // 2. Find schedules where total recognized != deal amount (both compared
  // on the configured basis, within the configured tolerance).
  const mismatch = await client`
    SELECT
      co.properties->>'dealname' AS deal_name,
      co.hubspot_id,
      ${client.unsafe(amountSql)} AS deal_amount,
      COALESCE(SUM(rrs.total_amount), 0) AS schedule_total
    FROM crm_objects co
    INNER JOIN rev_rec_schedules rrs
      ON rrs.org_id = co.org_id
      AND rrs.deal_hubspot_id = co.hubspot_id
    WHERE co.org_id = ${ctx.orgId}
      AND co.object_type = 'deals'
      AND co.properties->>'hs_is_closed_won' = 'true'
    GROUP BY co.id, co.properties, co.hubspot_id
    HAVING ABS(${client.unsafe(amountSql)} - COALESCE(SUM(rrs.total_amount), 0)) > ${toleranceCents}
  `;

  const alerts = [
    ...noSchedule.map((d) => ({
      type: "no_schedule" as const,
      dealName: d.deal_name,
      hubspotId: d.hubspot_id,
      amount: Number(d.amount),
      discrepancy: Number(d.amount),
    })),
    ...mismatch.map((d) => ({
      type: "amount_mismatch" as const,
      dealName: d.deal_name,
      hubspotId: d.hubspot_id,
      amount: Number(d.deal_amount),
      discrepancy: Math.abs(Number(d.deal_amount) - Number(d.schedule_total)),
    })),
  ];

  const totalLeakage = alerts.reduce((sum, a) => sum + a.discrepancy, 0);

  // Field-level RBAC: alerts are per-deal rows; the discrepancy is a direct
  // transform of the restricted amount, so it follows the deals.amount rule.
  const dealVisibility = await getScopedFieldVisibility(ctx.orgId, "deals");
  const hiddenFields = hiddenFieldsForRole(dealVisibility, ctx.role);

  return NextResponse.json({
    alerts: redactRecords(alerts, hiddenFields, {
      ...DEAL_FIELD_ALIASES,
      discrepancy: "amount",
    }),
    totalLeakage,
  });
}
