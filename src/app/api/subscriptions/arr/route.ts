import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client, db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import {
  buildSubscriptionSummary,
  type CompanySubscription,
  type DealSubscription,
  type LineItemData,
} from "@/lib/subscriptions/mrr-engine";
import { DEFAULT_ARR_CONFIG, type ArrConfig } from "@/lib/subscriptions/arr-config";
import {
  COMPANY_FIELD_ALIASES,
  DEAL_FIELD_ALIASES,
  LINE_ITEM_FIELD_ALIASES,
  getScopedVisibilityMap,
  hiddenFieldsForRole,
  redactRecord,
  redactRecords,
} from "@/lib/auth/apply-field-visibility";
import { DEAL_TYPE_PROPERTY, IS_CLOSED_WON_PROPERTY } from "@/lib/bookings/properties";

/**
 * GET /api/subscriptions/arr
 *
 * Compute MRR/ARR from closed-won deals and their associated line items.
 *
 * Methodology matches the Excel forecast model (Contracted ARR tab):
 *   - effective_start = billing_start_date ?? first-of-next-month(close_date)
 *   - MRR = amount / 12  (amount = ACV; always normalize to monthly)
 *   - active = effective_start ≤ today < effective_end
 *   - term = hs_term_in_months ?? parsed from hs_recurring_billing_period
 *
 * Line-item linking: prefers crm_associations table; falls back to the
 * associations JSONB column on line_item crm_objects (populated at sync time).
 */
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  try {
    // Load ARR config from the org's tenant-scoped orgConfig
    const org = await db.query.organizations.findFirst({
      where: eq(schema.organizations.id, ctx.orgId),
    });
    const orgConfig = (org?.orgConfig as Record<string, unknown>) ?? {};
    const savedConfig = (orgConfig.arrConfig as Partial<ArrConfig>) ?? {};
    const config: ArrConfig = { ...DEFAULT_ARR_CONFIG, ...savedConfig };

    // 1. Get closed-won deals with optional company association
    const deals = await client.unsafe(
      `SELECT d.hubspot_id,
              d.properties->>'dealname'                         AS dealname,
              d.properties->>'amount'                          AS deal_amount,
              d.properties->>'hs_arr'                          AS deal_arr,
              d.properties->>'hs_closed_amount_in_home_currency' AS deal_amount_home_currency,
              d.properties->>'closedate'                        AS closedate,
              d.properties->>'deal_currency_code'               AS currency_code,
              d.properties->>'pipeline'                         AS pipeline,
              d.properties->>'${DEAL_TYPE_PROPERTY}'            AS deal_type,
              d.properties->>'hs_recurring_billing_start_date'  AS billing_start_date,
              c.properties->>'name'                             AS company_name,
              ca_company.to_object_id                           AS company_id
       FROM crm_objects d
       LEFT JOIN crm_associations ca_company
         ON ca_company.org_id = d.org_id
         AND ca_company.from_object_type = 'deals'
         AND ca_company.from_object_id = d.hubspot_id
         AND ca_company.to_object_type = 'companies'
       LEFT JOIN crm_objects c
         ON c.org_id = d.org_id
         AND c.object_type = 'companies'
         AND c.hubspot_id = ca_company.to_object_id
       WHERE d.org_id = $1
         AND d.object_type = 'deals'
         AND d.properties->>'${IS_CLOSED_WON_PROPERTY}' = 'true'
       ORDER BY d.properties->>'closedate' DESC`,
      [ctx.orgId]
    );

    // 2. Build deal → line item ID map.
    //    Primary:  crm_associations table (populated by association sync)
    //    Fallback: associations JSONB on each line_item (populated at object sync)
    const dealToLiIds = new Map<string, string[]>();
    const allLiIds = new Set<string>();

    // 2a. Try crm_associations first
    const crmAssocRows = await client.unsafe(
      `SELECT from_object_id AS deal_id, to_object_id AS line_item_id
       FROM crm_associations
       WHERE org_id = $1
         AND from_object_type = 'deals'
         AND to_object_type = 'line_items'`,
      [ctx.orgId]
    );

    if (crmAssocRows.length > 0) {
      for (const a of crmAssocRows) {
        const dealId = String(a.deal_id);
        const liId = String(a.line_item_id);
        if (!dealToLiIds.has(dealId)) dealToLiIds.set(dealId, []);
        dealToLiIds.get(dealId)!.push(liId);
        allLiIds.add(liId);
      }
    } else {
      // 2b. Fallback: read associations JSONB column on line_items
      //     Format: { "deals": ["deal_id_1", "deal_id_2"] }
      const lineItemRows = await client.unsafe(
        `SELECT hubspot_id, associations
         FROM crm_objects
         WHERE org_id = $1
           AND object_type = 'line_items'
           AND associations IS NOT NULL`,
        [ctx.orgId]
      );

      for (const row of lineItemRows) {
        const liId = String(row.hubspot_id);
        const assoc = row.associations as Record<string, unknown> | null;
        if (!assoc) continue;
        const dealIds = (assoc as Record<string, string[]>).deals || [];
        for (const dealId of dealIds) {
          const dId = String(dealId);
          if (!dealToLiIds.has(dId)) dealToLiIds.set(dId, []);
          dealToLiIds.get(dId)!.push(liId);
          allLiIds.add(liId);
        }
      }
    }

    // 3. Fetch all referenced line items with billing metadata
    const lineItemMap = new Map<string, LineItemData>();

    if (allLiIds.size > 0) {
      const liIdArray = Array.from(allLiIds);
      for (let i = 0; i < liIdArray.length; i += 500) {
        const chunk = liIdArray.slice(i, i + 500);
        const placeholders = chunk.map((_, idx) => `$${idx + 2}`).join(",");
        const rows = await client.unsafe(
          `SELECT hubspot_id, properties
           FROM crm_objects
           WHERE org_id = $1
             AND object_type = 'line_items'
             AND hubspot_id IN (${placeholders})`,
          [ctx.orgId, ...chunk]
        );
        for (const row of rows) {
          const props = row.properties as Record<string, string | null>;
          lineItemMap.set(String(row.hubspot_id), {
            hubspotId: String(row.hubspot_id),
            name: props.name || "Line Item",
            amount: Number(props.amount) || 0,
            billingPeriod: props.hs_recurring_billing_period || null,
            billingStartDate: props.hs_recurring_billing_start_date || null,
            termMonths: props.hs_term_in_months ? Number(props.hs_term_in_months) : null,
            quantity: Number(props.quantity) || 1,
            price: Number(props.price) || 0,
          });
        }
      }
    }

    // 4. Build deal → line items map
    const dealLineItems = new Map<string, LineItemData[]>();
    for (const [dealId, liIds] of dealToLiIds) {
      const items: LineItemData[] = [];
      for (const liId of liIds) {
        const li = lineItemMap.get(liId);
        if (li) items.push(li);
      }
      if (items.length > 0) dealLineItems.set(dealId, items);
    }

    // 5. Deduplicate deals (LEFT JOIN on company can produce duplicates)
    const seenDeals = new Set<string>();
    const structuredDeals = [];

    for (const deal of deals) {
      const hubspotId = String(deal.hubspot_id);
      if (seenDeals.has(hubspotId)) continue;
      seenDeals.add(hubspotId);

      const dealAmount = Number(deal.deal_amount) || 0;
      const dealAmountHomeCurrency = Number(deal.deal_amount_home_currency) || 0;
      // Derive FX rate from HubSpot's home-currency conversion (hs_closed_amount_in_home_currency)
      // hs_exchange_rate field is not reliably populated, so compute from amounts instead
      const exchangeRate =
        dealAmount > 0 && dealAmountHomeCurrency > 0 ? dealAmountHomeCurrency / dealAmount : 1;

      structuredDeals.push({
        hubspotId,
        dealName: String(deal.dealname || `Deal ${hubspotId}`),
        closeDate: deal.closedate ? String(deal.closedate) : null,
        exchangeRate,
        currency: deal.currency_code ? String(deal.currency_code) : "USD",
        companyName: deal.company_name ? String(deal.company_name) : null,
        companyId: deal.company_id ? String(deal.company_id) : null,
        dealAmount,
        dealAmountHomeCurrency,
        dealARR: Number(deal.deal_arr) || 0,
        billingStartDate: deal.billing_start_date ? String(deal.billing_start_date) : undefined,
        pipeline: deal.pipeline ? String(deal.pipeline) : undefined,
        dealType: deal.deal_type ? String(deal.deal_type) : undefined,
      });
    }

    // 6. Calculate via MRR engine
    const summary = buildSubscriptionSummary(structuredDeals, dealLineItems, new Date(), config);

    // 7. Field-level RBAC: per-deal subscription rows (and their nested line
    // items) carry restricted CRM values, so redact them for this role.
    // Per-deal and per-company MRR/ARR follow the deals.amount rule because
    // at record granularity they reveal the restricted amount; the org-wide
    // totals remain as derived aggregates.
    const visibility = await getScopedVisibilityMap(ctx.orgId, [
      "deals",
      "companies",
      "line_items",
    ]);
    const hiddenDealFields = hiddenFieldsForRole(visibility.deals, ctx.role);
    const hiddenCompanyFields = hiddenFieldsForRole(visibility.companies, ctx.role);
    const hiddenLineItemFields = hiddenFieldsForRole(visibility.line_items, ctx.role);

    const redactDealSub = (d: DealSubscription): DealSubscription => {
      const dealPass = redactRecord(d, hiddenDealFields, DEAL_FIELD_ALIASES);
      const companyPass = redactRecord(dealPass, hiddenCompanyFields, COMPANY_FIELD_ALIASES);
      if (Array.isArray(companyPass.lineItems)) {
        return {
          ...companyPass,
          lineItems: redactRecords(
            companyPass.lineItems,
            hiddenLineItemFields,
            LINE_ITEM_FIELD_ALIASES
          ),
        };
      }
      return companyPass;
    };

    const redactCompanySub = (c: CompanySubscription): CompanySubscription => {
      const companyPass = redactRecord(c, hiddenCompanyFields, COMPANY_FIELD_ALIASES);
      const amountPass = redactRecord(companyPass, hiddenDealFields, {
        totalMrr: "amount",
        totalArr: "amount",
        totalOneTime: "amount",
      });
      if (Array.isArray(amountPass.deals)) {
        return { ...amountPass, deals: amountPass.deals.map(redactDealSub) };
      }
      return amountPass;
    };

    return NextResponse.json({
      ...summary,
      deals: summary.deals.map(redactDealSub),
      companies: summary.companies.map(redactCompanySub),
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to compute subscriptions";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
