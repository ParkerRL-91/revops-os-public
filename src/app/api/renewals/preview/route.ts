import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client, db } from "@/lib/db";
import { dealRenewals } from "@/lib/db/schema";
import { and, eq } from "drizzle-orm";
import { buildRenewalProposal } from "@/lib/renewals/engine";
import type { RenewalInputDeal, RenewalInputLineItem } from "@/lib/renewals/types";
import { getOrgConfigSection } from "@/lib/config/registry";
import {
  DEAL_FIELD_ALIASES,
  filterFieldsByRole,
  getScopedVisibilityMap,
  hiddenFieldsForRole,
  redactRecord,
} from "@/lib/auth/apply-field-visibility";

/**
 * GET /api/renewals/preview?dealId=X
 *
 * Returns a renewal proposal for the specified deal without touching HubSpot.
 * Loads deal + line items from local crm_objects DB, checks existing renewals,
 * and runs buildRenewalProposal() to compute what the renewal would look like.
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const url = new URL(request.url);
  const dealId = url.searchParams.get("dealId");
  if (!dealId) {
    return NextResponse.json({ error: "dealId is required" }, { status: 400 });
  }

  try {
    // 1. Load the deal
    const deals = await client.unsafe(
      `SELECT hubspot_id, properties
       FROM crm_objects
       WHERE org_id = $1
         AND object_type = 'deals'
         AND hubspot_id = $2
       LIMIT 1`,
      [ctx.orgId, dealId]
    );

    if (deals.length === 0) {
      return NextResponse.json({ error: "Deal not found" }, { status: 404 });
    }

    const dealRow = deals[0];
    const props = dealRow.properties as Record<string, string | null>;

    if (!props.closedate) {
      return NextResponse.json(
        { error: "Deal has no close date — cannot compute renewal dates" },
        { status: 400 }
      );
    }

    const deal: RenewalInputDeal = {
      hubspotId: String(dealRow.hubspot_id),
      dealName: props.dealname || "Unnamed Deal",
      closeDate: props.closedate,
      billingStartDate: props.hs_recurring_billing_start_date || null,
      amount: Number(props.amount) || 0,
      pipeline: props.pipeline || "",
      dealStage: props.dealstage || "",
      ownerId: props.hubspot_owner_id || "",
      currency: props.deal_currency_code || "USD",
      dealType: props.dealtype || undefined,
      description: props.description || undefined,
    };

    // 2. Load line items via crm_associations
    const assocRows = await client.unsafe(
      `SELECT to_object_id AS line_item_id
       FROM crm_associations
       WHERE org_id = $1
         AND from_object_type = 'deals'
         AND from_object_id = $2
         AND to_object_type = 'line_items'`,
      [ctx.orgId, dealId]
    );

    const lineItems: RenewalInputLineItem[] = [];

    if (assocRows.length > 0) {
      const liIds = assocRows.map((r: Record<string, unknown>) => String(r.line_item_id));
      const placeholders = liIds.map((_: string, i: number) => `$${i + 2}`).join(",");
      const liRows = await client.unsafe(
        `SELECT hubspot_id, properties
         FROM crm_objects
         WHERE org_id = $1
           AND object_type = 'line_items'
           AND hubspot_id IN (${placeholders})`,
        [ctx.orgId, ...liIds]
      );

      for (const row of liRows) {
        const p = row.properties as Record<string, string | null>;
        lineItems.push({
          hubspotId: String(row.hubspot_id),
          name: p.name || "Line Item",
          quantity: Number(p.quantity) || 1,
          price: Number(p.price) || 0,
          amount: Number(p.amount) || 0,
          billingPeriod: p.hs_recurring_billing_period || null,
          billingStartDate: p.hs_recurring_billing_start_date || null,
          termMonths: p.hs_term_in_months ? Number(p.hs_term_in_months) : null,
          productId: p.hs_product_id || null,
          discount: p.discount || null,
          discountPercentage: p.hs_discount_percentage || null,
          sku: p.hs_sku || null,
          description: p.description || null,
        });
      }
    }

    // 3. Check existing renewals for this deal
    const existingRenewals = await db
      .select()
      .from(dealRenewals)
      .where(
        and(
          eq(dealRenewals.orgId, ctx.orgId),
          eq(dealRenewals.originalDealHubspotId, dealId)
        )
      );

    const nextRenewalNumber =
      existingRenewals.filter((r) => r.status === "created").length + 1;

    // 4. Build the proposal
    const bookingsConfig = await getOrgConfigSection(ctx.orgId, "bookingsConfig");
    const proposal = buildRenewalProposal(deal, lineItems, nextRenewalNumber, bookingsConfig.renewalDealTypeValue);

    // 5. Field-level RBAC: the proposal is a single-deal payload. The
    // renewal deal/line-item props are keyed by raw HubSpot property names,
    // so filterFieldsByRole applies directly; originalDeal uses renamed
    // output keys and goes through the alias map. proposalSnapshot blobs on
    // existing renewals contain full pre-redaction proposals, so they are
    // dropped whenever any deal field is hidden for this role.
    const visibility = await getScopedVisibilityMap(ctx.orgId, ["deals", "line_items"]);
    const hiddenDealFields = hiddenFieldsForRole(visibility.deals, ctx.role);

    const redactedProposal = {
      ...proposal,
      originalDeal: redactRecord(proposal.originalDeal, hiddenDealFields, DEAL_FIELD_ALIASES),
      renewalDeal: filterFieldsByRole(
        proposal.renewalDeal as unknown as Record<string, unknown>,
        visibility.deals,
        ctx.role
      ),
      renewalLineItems: proposal.renewalLineItems.map((li) =>
        filterFieldsByRole(
          li as unknown as Record<string, unknown>,
          visibility.line_items,
          ctx.role
        )
      ),
    };

    const redactedExistingRenewals =
      hiddenDealFields.size > 0
        ? existingRenewals.map(({ proposalSnapshot: _proposalSnapshot, ...rest }) => rest)
        : existingRenewals;

    return NextResponse.json({
      proposal: redactedProposal,
      existingRenewals: redactedExistingRenewals,
      nextRenewalNumber,
    });
  } catch (err) {
    console.error("[renewals/preview] Error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Unknown error" },
      { status: 500 }
    );
  }
}
