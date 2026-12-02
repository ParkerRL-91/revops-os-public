import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import {
  runAttributionModel,
  type AttributionModel,
  type DealRecord,
  type ContactRecord,
} from "@/lib/attribution/engine";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";

/**
 * GET /api/attribution/model
 *
 * Runs the selected multi-touch attribution model against deal + contact data.
 * Uses contact-deal associations from crm_associations (if populated) or
 * falls back to the deal's own hs_analytics_source.
 *
 * Query params:
 *   model: "first_touch" | "last_touch" | "linear" | "w_shaped" (default: w_shaped)
 *   closeDateFrom / closeDateTo: optional date range
 *   pipeline: optional pipeline filter
 */

const VALID_MODELS: AttributionModel[] = ["first_touch", "last_touch", "linear", "w_shaped"];

export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const url = new URL(request.url);
  const modelParam = url.searchParams.get("model") ?? "w_shaped";
  const closeDateFrom = url.searchParams.get("closeDateFrom");
  const closeDateTo = url.searchParams.get("closeDateTo");
  const pipelineFilter = url.searchParams.get("pipeline");

  if (!VALID_MODELS.includes(modelParam as AttributionModel)) {
    return NextResponse.json(
      { error: `Invalid model. Must be one of: ${VALID_MODELS.join(", ")}` },
      { status: 400 }
    );
  }

  const model = modelParam as AttributionModel;

  try {
    // Fetch deals with their attribution source properties
    const dealParams: (string | null)[] = [ctx.orgId];
    const dealWhere: string[] = [];
    let pIdx = 2;

    if (closeDateFrom) {
      dealWhere.push(`(properties->>'closedate')::timestamptz >= $${pIdx}::timestamptz`);
      dealParams.push(closeDateFrom);
      pIdx++;
    }
    if (closeDateTo) {
      dealWhere.push(`(properties->>'closedate')::timestamptz <= $${pIdx}::timestamptz`);
      dealParams.push(closeDateTo);
      pIdx++;
    }
    if (pipelineFilter) {
      dealWhere.push(`properties->>'pipeline' = $${pIdx}`);
      dealParams.push(pipelineFilter);
      pIdx++;
    }

    const dealWhereClause =
      dealWhere.length > 0 ? " AND " + dealWhere.join(" AND ") : "";

    const dealRows = await client.unsafe(
      `SELECT
         hubspot_id AS id,
         ${dealAmountHomeCurrencySql()} AS amount,
         properties->>'hs_is_closed_won' AS is_closed_won,
         properties->>'hs_analytics_source' AS deal_source
       FROM crm_objects
       WHERE org_id = $1
         AND object_type = 'deals'
         AND NULLIF(properties->>'amount', '')::numeric IS NOT NULL${dealWhereClause}`,
      dealParams
    );

    if ((dealRows as unknown[]).length === 0) {
      return NextResponse.json({ attribution: [], model, dealCount: 0 });
    }

    // Try to fetch contact associations for richer attribution
    const dealIds = (dealRows as Record<string, unknown>[]).map((r) => String(r.id));

    // Check if crm_associations exists and has contact data
    const associationMap: Record<string, string[]> = {};
    try {
      const assocRows = await client.unsafe(
        `SELECT from_object_id AS deal_id, to_object_id AS contact_id
         FROM crm_associations
         WHERE org_id = $1
           AND from_object_type = 'deals'
           AND to_object_type = 'contacts'
           AND from_object_id = ANY($2::text[])`,
        [ctx.orgId, dealIds]
      );
      for (const row of assocRows as Record<string, unknown>[]) {
        const dealId = String(row.deal_id);
        if (!associationMap[dealId]) associationMap[dealId] = [];
        associationMap[dealId].push(String(row.contact_id));
      }
    } catch {
      // crm_associations may not exist yet — fall back to deal-source-only attribution
    }

    // Fetch contact source properties for all associated contacts
    const allContactIds = Object.values(associationMap).flat();
    const contactMap: Record<string, ContactRecord> = {};

    if (allContactIds.length > 0) {
      const contactRows = await client.unsafe(
        `SELECT
           hubspot_id AS id,
           properties->>'hs_analytics_source' AS original_source,
           properties->>'hs_latest_source' AS latest_source,
           properties->>'lifecyclestage' AS lifecycle_stage
         FROM crm_objects
         WHERE org_id = $1
           AND object_type = 'contacts'
           AND hubspot_id = ANY($2::text[])`,
        [ctx.orgId, allContactIds]
      );
      for (const row of contactRows as Record<string, unknown>[]) {
        const id = String(row.id);
        contactMap[id] = {
          id,
          originalSource: row.original_source ? String(row.original_source) : undefined,
          latestSource: row.latest_source ? String(row.latest_source) : undefined,
          lifecycleStage: row.lifecycle_stage ? String(row.lifecycle_stage) : undefined,
        };
      }
    }

    // Build DealRecord array for the attribution engine
    const deals: DealRecord[] = (dealRows as Record<string, unknown>[]).map((r) => {
      const dealId = String(r.id);
      const contactIds = associationMap[dealId] ?? [];
      const contacts: ContactRecord[] = contactIds
        .map((cid) => contactMap[cid])
        .filter(Boolean);

      return {
        id: dealId,
        amount: Number(r.amount) || 0,
        isClosedWon: r.is_closed_won === "true",
        dealSource: r.deal_source ? String(r.deal_source) : undefined,
        contacts,
      };
    });

    // Run attribution engine
    const attribution = runAttributionModel(model, deals);

    return NextResponse.json({
      attribution,
      model,
      dealCount: deals.length,
      hasContactData: allContactIds.length > 0,
    });
  } catch (err) {
    console.error("[attribution/model] error:", err);
    return NextResponse.json({ error: "Failed to run attribution model" }, { status: 500 });
  }
}
