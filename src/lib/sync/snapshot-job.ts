import { db, client } from "@/lib/db";
import { schema } from "@/lib/db";
import { eq, and, or, gte, sql } from "drizzle-orm";
import { pipelineSnapshots } from "@/lib/db/pipeline-snapshots-schema";

/**
 * Capture a daily pipeline snapshot for an organization.
 *
 * Snapshots all open deals + deals closed within the last 30 days.
 * Idempotent: upserts on (org_id, deal_id, snapshot_date) so re-running
 * the same day replaces rather than duplicates.
 */
export async function capturePipelineSnapshot(
  orgId: string
): Promise<{ snapshotCount: number; durationMs: number }> {
  const start = Date.now();
  const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD

  // Query all deals for this org: open deals + recently closed (last 30 days)
  const thirtyDaysAgo = new Date();
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

  const deals = await db
    .select()
    .from(schema.crmObjects)
    .where(
      and(
        eq(schema.crmObjects.orgId, orgId),
        eq(schema.crmObjects.objectType, "deals"),
        or(
          // Open deals (not closed)
          sql`(${schema.crmObjects.properties}->>'hs_is_closed')::text != 'true'`,
          // Or closed within last 30 days
          sql`(${schema.crmObjects.properties}->>'closedate')::date >= ${thirtyDaysAgo.toISOString().slice(0, 10)}`
        )
      )
    );

  if (deals.length === 0) {
    return { snapshotCount: 0, durationMs: Date.now() - start };
  }

  // Build snapshot rows
  const rows = deals.map((deal) => {
    const props = deal.properties as Record<string, unknown>;
    const probability = props.hs_deal_stage_probability;
    // Normalize probability to 0-100 scale (HubSpot may store as 0-1 or 0-100)
    let normalizedProbability: number | null = null;
    if (probability != null) {
      const p = Number(probability);
      normalizedProbability = p <= 1 ? p * 100 : p;
    }

    return {
      orgId,
      dealId: deal.hubspotId,
      snapshotDate: today,
      amount: props.amount != null ? Number(props.amount) : 0,
      stage: (props.dealstage as string) ?? null,
      probability: normalizedProbability,
      ownerId: (props.hubspot_owner_id as string) ?? null,
      closeDate: (props.closedate as string)?.slice(0, 10) ?? null,
      pipeline: (props.pipeline as string) ?? null,
      forecastCategory: (props.hs_forecast_category as string) ?? null,
      isClosed: String(props.hs_is_closed) === "true",
    };
  });

  // Upsert in batches of 500 using raw SQL for ON CONFLICT DO UPDATE
  const batchSize = 500;
  for (let i = 0; i < rows.length; i += batchSize) {
    const batch = rows.slice(i, i + batchSize);
    await client.unsafe(
      `INSERT INTO pipeline_snapshots (
        org_id, deal_id, snapshot_date, amount, stage, probability,
        owner_id, close_date, pipeline, forecast_category, is_closed
      )
      SELECT * FROM json_to_recordset($1::json) AS t(
        org_id uuid, deal_id varchar, snapshot_date date, amount real,
        stage varchar, probability real, owner_id varchar, close_date date,
        pipeline varchar, forecast_category varchar, is_closed boolean
      )
      ON CONFLICT (org_id, deal_id, snapshot_date) DO UPDATE SET
        amount = EXCLUDED.amount,
        stage = EXCLUDED.stage,
        probability = EXCLUDED.probability,
        owner_id = EXCLUDED.owner_id,
        close_date = EXCLUDED.close_date,
        pipeline = EXCLUDED.pipeline,
        forecast_category = EXCLUDED.forecast_category,
        is_closed = EXCLUDED.is_closed`,
      [JSON.stringify(batch)]
    );
  }

  const durationMs = Date.now() - start;
  console.log(
    `[snapshot-job] Captured ${rows.length} deal snapshots for org ${orgId} in ${durationMs}ms`
  );

  return { snapshotCount: rows.length, durationMs };
}
