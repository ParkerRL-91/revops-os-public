import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import {
  computeMultiTouchAttribution,
  type MultiTouchDeal,
  type MultiTouchModel,
} from "@/lib/attribution/multi-touch";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";

/**
 * GET /api/attribution/multi-touch
 *
 * Runs multi-touch attribution across closed-won deals.
 *
 * Query params:
 *   model: "first-touch" | "last-touch" | "linear" | "time-decay" (default: linear)
 *   startDate: optional ISO date — closed-won deals on or after this date
 *   endDate: optional ISO date — closed-won deals on or before this date
 *   pipeline: optional pipeline filter
 *   halfLife: optional integer — half-life days for time-decay (default: 14)
 */

const VALID_MODELS: MultiTouchModel[] = [
  "first-touch",
  "last-touch",
  "linear",
  "time-decay",
];

export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const url = new URL(request.url);
  const modelParam = url.searchParams.get("model") ?? "linear";
  const startDate = url.searchParams.get("startDate");
  const endDate = url.searchParams.get("endDate");
  const pipelineFilter = url.searchParams.get("pipeline");
  const halfLifeParam = url.searchParams.get("halfLife");
  const halfLife = halfLifeParam ? parseInt(halfLifeParam, 10) : 14;

  if (!VALID_MODELS.includes(modelParam as MultiTouchModel)) {
    return NextResponse.json(
      { error: `Invalid model. Must be one of: ${VALID_MODELS.join(", ")}` },
      { status: 400 }
    );
  }

  const model = modelParam as MultiTouchModel;

  try {
    // Build dynamic WHERE clauses
    const params: (string | null)[] = [ctx.orgId];
    const where: string[] = [];
    let pIdx = 2;

    // Only closed-won deals
    where.push(`properties->>'hs_is_closed_won' = 'true'`);

    if (startDate) {
      where.push(
        `(properties->>'closedate')::timestamptz >= $${pIdx}::timestamptz`
      );
      params.push(startDate);
      pIdx++;
    }
    if (endDate) {
      where.push(
        `(properties->>'closedate')::timestamptz <= $${pIdx}::timestamptz`
      );
      params.push(endDate);
      pIdx++;
    }
    if (pipelineFilter) {
      where.push(`properties->>'pipeline' = $${pIdx}`);
      params.push(pipelineFilter);
      pIdx++;
    }

    const whereClause =
      where.length > 0 ? " AND " + where.join(" AND ") : "";

    const dealRows = await client.unsafe(
      `SELECT
         hubspot_id AS id,
         ${dealAmountHomeCurrencySql()} AS amount,
         properties->>'closedate' AS close_date,
         properties->>'pipeline' AS pipeline,
         properties->>'hs_analytics_source' AS first_source,
         properties->>'hs_analytics_source_data_2' AS last_source,
         properties->>'hs_latest_source' AS latest_source
       FROM crm_objects
       WHERE org_id = $1
         AND object_type = 'deals'
         AND NULLIF(properties->>'amount', '') IS NOT NULL${whereClause}`,
      params
    );

    if ((dealRows as unknown[]).length === 0) {
      return NextResponse.json({
        channels: [],
        model,
        totalDeals: 0,
        totalRevenue: 0,
      });
    }

    // Try to fetch contact associations for richer touch data
    const dealIds = (dealRows as Record<string, unknown>[]).map((r) =>
      String(r.id)
    );

    const contactSourcesByDeal: Record<
      string,
      { source: string; timestamp: string | null }[]
    > = {};

    try {
      // Get deal -> contact associations
      const assocRows = await client.unsafe(
        `SELECT from_object_id AS deal_id, to_object_id AS contact_id
         FROM crm_associations
         WHERE org_id = $1
           AND from_object_type = 'deals'
           AND to_object_type = 'contacts'
           AND from_object_id = ANY($2::text[])`,
        [ctx.orgId, dealIds]
      );

      const dealContactMap: Record<string, string[]> = {};
      for (const row of assocRows as Record<string, unknown>[]) {
        const dealId = String(row.deal_id);
        if (!dealContactMap[dealId]) dealContactMap[dealId] = [];
        dealContactMap[dealId].push(String(row.contact_id));
      }

      const allContactIds = Object.values(dealContactMap).flat();
      if (allContactIds.length > 0) {
        const contactRows = await client.unsafe(
          `SELECT
             hubspot_id AS id,
             properties->>'hs_analytics_source' AS original_source,
             properties->>'hs_latest_source' AS latest_source,
             properties->>'createdate' AS created_at
           FROM crm_objects
           WHERE org_id = $1
             AND object_type = 'contacts'
             AND hubspot_id = ANY($2::text[])`,
          [ctx.orgId, allContactIds]
        );

        const contactMap: Record<
          string,
          { source: string | null; latestSource: string | null; createdAt: string | null }
        > = {};
        for (const row of contactRows as Record<string, unknown>[]) {
          contactMap[String(row.id)] = {
            source: row.original_source ? String(row.original_source) : null,
            latestSource: row.latest_source
              ? String(row.latest_source)
              : null,
            createdAt: row.created_at ? String(row.created_at) : null,
          };
        }

        // Build per-deal contact source lists
        for (const [dealId, contactIds] of Object.entries(dealContactMap)) {
          const sources: { source: string; timestamp: string | null }[] = [];
          for (const cid of contactIds) {
            const contact = contactMap[cid];
            if (contact?.source) {
              sources.push({
                source: contact.source,
                timestamp: contact.createdAt,
              });
            }
            if (
              contact?.latestSource &&
              contact.latestSource !== contact.source
            ) {
              sources.push({
                source: contact.latestSource,
                timestamp: null,
              });
            }
          }
          if (sources.length > 0) {
            contactSourcesByDeal[dealId] = sources;
          }
        }
      }
    } catch {
      // crm_associations may not exist — fall back to deal-level sources only
    }

    // Build MultiTouchDeal array
    const deals: MultiTouchDeal[] = (
      dealRows as Record<string, unknown>[]
    ).map((r) => {
      const dealId = String(r.id);
      const firstSource = r.first_source ? String(r.first_source) : null;
      const lastSource =
        (r.last_source ? String(r.last_source) : null) ??
        (r.latest_source ? String(r.latest_source) : null);

      // Build all sources from deal + contacts
      const contactTouches = contactSourcesByDeal[dealId] ?? [];
      const allSourcesSet = new Set<string>();
      const allSources: string[] = [];
      const touchTimestamps: (string | null)[] = [];

      // First source
      if (firstSource) {
        allSourcesSet.add(firstSource);
        allSources.push(firstSource);
        touchTimestamps.push(r.close_date ? null : null); // no specific timestamp for deal source
      }

      // Contact sources
      for (const ct of contactTouches) {
        if (!allSourcesSet.has(ct.source)) {
          allSourcesSet.add(ct.source);
          allSources.push(ct.source);
          touchTimestamps.push(ct.timestamp);
        }
      }

      // Last source
      if (lastSource && !allSourcesSet.has(lastSource)) {
        allSources.push(lastSource);
        touchTimestamps.push(r.close_date ? String(r.close_date) : null);
      }

      return {
        id: dealId,
        amount: Number(r.amount) || 0,
        closeDate: r.close_date ? String(r.close_date) : new Date().toISOString(),
        pipeline: r.pipeline ? String(r.pipeline) : null,
        firstSource,
        lastSource,
        allSources,
        touchTimestamps,
      };
    });

    const result = computeMultiTouchAttribution(deals, model, {
      halfLifeDays: halfLife,
    });

    return NextResponse.json(result);
  } catch (err) {
    console.error("[attribution/multi-touch] error:", err);
    return NextResponse.json(
      { error: "Failed to compute multi-touch attribution" },
      { status: 500 }
    );
  }
}
