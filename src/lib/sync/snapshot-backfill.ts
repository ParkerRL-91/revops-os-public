/**
 * Backfill pipeline_snapshots from HubSpot property history.
 *
 * Strategy:
 * 1. Fetch all deals with propertiesWithHistory for key fields
 * 2. For each deal, build a timeline: at each date, what was the state?
 * 3. Generate daily snapshot rows going back N days
 * 4. Upsert into pipeline_snapshots
 *
 * HubSpot's propertiesWithHistory returns an array of {value, timestamp}
 * entries per property, sorted newest-first. We replay these to reconstruct
 * each deal's state at any point in time.
 */

import {
  HubSpotClient,
  type HubSpotObjectWithHistory,
  type HubSpotPropertyHistoryEntry,
} from "@/lib/hubspot/client";
import { client } from "@/lib/db";

// Properties we need history for to reconstruct snapshots
const HISTORY_PROPERTIES = [
  "amount",
  "dealstage",
  "closedate",
  "pipeline",
  "hs_forecast_category",
  "hs_is_closed",
  "hs_is_closed_won",
  "hs_deal_stage_probability",
  "hubspot_owner_id",
];

// Properties we always need current values for
const CURRENT_PROPERTIES = [
  "dealname",
  "amount",
  "dealstage",
  "closedate",
  "pipeline",
  "hs_forecast_category",
  "hs_is_closed",
  "hs_is_closed_won",
  "hs_deal_stage_probability",
  "hubspot_owner_id",
  "createdate",
];

interface DealSnapshot {
  dealId: string;
  date: string; // YYYY-MM-DD
  amount: number;
  stage: string | null;
  probability: number | null;
  ownerId: string | null;
  closeDate: string | null;
  pipeline: string | null;
  forecastCategory: string | null;
  isClosed: boolean;
}

/**
 * Fetch all deals with property history from HubSpot, paginating through results.
 */
async function fetchAllDealsWithHistory(
  hsClient: HubSpotClient
): Promise<HubSpotObjectWithHistory[]> {
  const allDeals: HubSpotObjectWithHistory[] = [];
  let after: string | undefined;

  // HubSpot rate limit: 100 req / 10s for OAuth apps
  // The list endpoint with propertiesWithHistory returns max 50 per page
  let pageCount = 0;

  do {
    const response = await hsClient.getObjectsWithHistory("deals", {
      limit: 50,
      after,
      properties: CURRENT_PROPERTIES,
      propertiesWithHistory: HISTORY_PROPERTIES,
    });

    allDeals.push(...response.results);
    after = response.paging?.next?.after;
    pageCount++;

    // Rate limit protection: pause every 8 pages (8 * 50 = 400 deals)
    if (pageCount % 8 === 0 && after) {
      await new Promise((resolve) => setTimeout(resolve, 1100));
    }
  } while (after);

  return allDeals;
}

/**
 * Given a property's history entries (newest-first from HubSpot),
 * return the value that was active at a given date.
 *
 * We find the latest entry whose timestamp is <= end of the target date.
 */
function getValueAtDate(
  history: HubSpotPropertyHistoryEntry[] | undefined,
  currentValue: string | null,
  targetDate: string // YYYY-MM-DD
): string | null {
  if (!history || history.length === 0) return currentValue;

  // Target date end = targetDate 23:59:59.999
  const targetEnd = new Date(`${targetDate}T23:59:59.999Z`).getTime();

  // History is newest-first from HubSpot. Sort oldest-first for easier logic.
  const sorted = [...history].sort(
    (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
  );

  // Walk through sorted entries, find the last one at or before targetEnd
  let value: string | null = null;
  for (const entry of sorted) {
    const entryTime = new Date(entry.timestamp).getTime();
    if (entryTime <= targetEnd) {
      value = entry.value;
    } else {
      break;
    }
  }

  // If no history entries exist before target date, the deal didn't exist yet
  // (or the property hadn't been set yet) — return null
  return value;
}

/**
 * Determine the earliest date a deal existed based on its createdate or
 * the earliest property history timestamp.
 */
function getDealCreateDate(deal: HubSpotObjectWithHistory): string {
  const createDate = deal.properties.createdate;
  if (createDate) return createDate.slice(0, 10);

  // Fallback: earliest timestamp in any property history
  let earliest = Date.now();
  for (const entries of Object.values(deal.propertiesWithHistory || {})) {
    for (const entry of entries) {
      const t = new Date(entry.timestamp).getTime();
      if (t < earliest) earliest = t;
    }
  }

  return new Date(earliest).toISOString().slice(0, 10);
}

/**
 * Reconstruct a deal's state at a given date using property history.
 */
function reconstructDealAtDate(
  deal: HubSpotObjectWithHistory,
  date: string
): DealSnapshot | null {
  const history = deal.propertiesWithHistory || {};

  // Check if deal existed at this date
  const createDate = getDealCreateDate(deal);
  if (date < createDate) return null;

  const amount = getValueAtDate(
    history.amount,
    deal.properties.amount,
    date
  );
  const stage = getValueAtDate(
    history.dealstage,
    deal.properties.dealstage,
    date
  );
  const closeDate = getValueAtDate(
    history.closedate,
    deal.properties.closedate,
    date
  );
  const pipeline = getValueAtDate(
    history.pipeline,
    deal.properties.pipeline,
    date
  );
  const forecastCategory = getValueAtDate(
    history.hs_forecast_category,
    deal.properties.hs_forecast_category,
    date
  );
  const isClosed = getValueAtDate(
    history.hs_is_closed,
    deal.properties.hs_is_closed,
    date
  );
  const probability = getValueAtDate(
    history.hs_deal_stage_probability,
    deal.properties.hs_deal_stage_probability,
    date
  );
  const ownerId = getValueAtDate(
    history.hubspot_owner_id,
    deal.properties.hubspot_owner_id,
    date
  );

  // Normalize probability to 0-100
  let normalizedProbability: number | null = null;
  if (probability != null && probability !== "") {
    const p = Number(probability);
    normalizedProbability = p <= 1 ? p * 100 : p;
  }

  return {
    dealId: deal.id,
    date,
    amount: amount != null ? Number(amount) || 0 : 0,
    stage: stage || null,
    probability: normalizedProbability,
    ownerId: ownerId || null,
    closeDate: closeDate ? closeDate.slice(0, 10) : null,
    pipeline: pipeline || null,
    forecastCategory: forecastCategory || null,
    isClosed: isClosed === "true",
  };
}

/**
 * Generate a list of dates (YYYY-MM-DD) from startDate to endDate inclusive.
 */
function generateDateRange(startDate: string, endDate: string): string[] {
  const dates: string[] = [];
  const end = new Date(`${endDate}T00:00:00Z`);
  const current = new Date(`${startDate}T00:00:00Z`);

  while (current <= end) {
    dates.push(current.toISOString().slice(0, 10));
    current.setUTCDate(current.getUTCDate() + 1);
  }

  return dates;
}

export interface BackfillResult {
  dealsProcessed: number;
  snapshotsCreated: number;
  datesBackfilled: number;
  startDate: string;
  endDate: string;
  durationMs: number;
  /** Sample of deals with history for verification */
  sampleDeals?: {
    id: string;
    name: string;
    historyDepth: Record<string, number>;
  }[];
}

/**
 * Main backfill function.
 *
 * Fetches all deals with property history from HubSpot,
 * reconstructs daily snapshots, and inserts into pipeline_snapshots.
 *
 * @param orgId - Organization ID
 * @param accessToken - HubSpot access token
 * @param days - Number of days to backfill (default 90)
 */
export async function backfillSnapshotsFromHistory(
  orgId: string,
  accessToken: string,
  days: number = 90
): Promise<BackfillResult> {
  const start = Date.now();

  const hsClient = new HubSpotClient(accessToken);

  console.log(`[snapshot-backfill] Fetching deals with property history...`);
  const deals = await fetchAllDealsWithHistory(hsClient);
  console.log(
    `[snapshot-backfill] Fetched ${deals.length} deals with history`
  );

  // Generate date range
  const endDate = new Date().toISOString().slice(0, 10);
  const startDateObj = new Date();
  startDateObj.setUTCDate(startDateObj.getUTCDate() - days);
  const startDate = startDateObj.toISOString().slice(0, 10);

  const dates = generateDateRange(startDate, endDate);
  console.log(
    `[snapshot-backfill] Generating snapshots for ${dates.length} dates (${startDate} to ${endDate})`
  );

  // Build all snapshot rows
  const allRows: {
    org_id: string;
    deal_id: string;
    snapshot_date: string;
    amount: number;
    stage: string | null;
    probability: number | null;
    owner_id: string | null;
    close_date: string | null;
    pipeline: string | null;
    forecast_category: string | null;
    is_closed: boolean;
  }[] = [];

  for (const deal of deals) {
    for (const date of dates) {
      const snapshot = reconstructDealAtDate(deal, date);
      if (!snapshot) continue;

      // Skip deals with 0 amount that are also closed — not useful for waterfall
      // But DO include open deals with 0 amount (they may have had value before)
      allRows.push({
        org_id: orgId,
        deal_id: snapshot.dealId,
        snapshot_date: snapshot.date,
        amount: snapshot.amount,
        stage: snapshot.stage,
        probability: snapshot.probability,
        owner_id: snapshot.ownerId,
        close_date: snapshot.closeDate,
        pipeline: snapshot.pipeline,
        forecast_category: snapshot.forecastCategory,
        is_closed: snapshot.isClosed,
      });
    }
  }

  console.log(
    `[snapshot-backfill] Generated ${allRows.length} snapshot rows, inserting...`
  );

  // Upsert in batches of 500
  const batchSize = 500;
  for (let i = 0; i < allRows.length; i += batchSize) {
    const batch = allRows.slice(i, i + batchSize);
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

  // Build sample deals for verification
  const sampleDeals = deals.slice(0, 5).map((d) => ({
    id: d.id,
    name: d.properties.dealname || "Unnamed",
    historyDepth: Object.fromEntries(
      Object.entries(d.propertiesWithHistory || {}).map(([k, v]) => [
        k,
        v.length,
      ])
    ),
  }));

  const durationMs = Date.now() - start;
  console.log(
    `[snapshot-backfill] Complete: ${allRows.length} snapshots for ${deals.length} deals across ${dates.length} days in ${durationMs}ms`
  );

  return {
    dealsProcessed: deals.length,
    snapshotsCreated: allRows.length,
    datesBackfilled: dates.length,
    startDate,
    endDate,
    durationMs,
    sampleDeals,
  };
}
