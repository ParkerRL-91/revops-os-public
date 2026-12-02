/**
 * Slipping Deals Engine
 *
 * Identifies deals where the close date was pushed to a later date ("slipped").
 * Uses the property_change_log table which tracks closedate changes during sync.
 *
 * A "push" = closedate changed to a LATER date. Moving earlier is a pull-in (positive).
 * Multiple changes on the same calendar day count as one push event.
 *
 * Data source: property_change_log where property_name = 'closedate' and object_type = 'deals'
 */

import { client } from "@/lib/db";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";

// ─── Types ──────────────────────────────────────────────────────

export interface SlippingDeal {
  dealHubspotId: string;
  dealName: string;
  company: string | null;
  ownerId: string | null;
  amount: number;
  oldCloseDate: string;
  newCloseDate: string;
  pushCount: number;
  daysPushed: number;
  lastPushDate: string;
}

export interface PushEvent {
  changedAt: string;
  oldDate: string;
  newDate: string;
  daysMoved: number;
}

export interface SlippingDealsSummary {
  count: number;
  totalAmount: number;
  vsLastWeek: {
    countDelta: number;
    amountDelta: number;
  };
}

export interface SlippingDealsResult {
  deals: SlippingDeal[];
  summary: SlippingDealsSummary;
}

export interface SlippingDealsInput {
  orgId: string;
  /** Minimum number of pushes to include (default: 1) */
  minPushes?: number;
  /** Only include deals pushed within the last N days (default: no limit) */
  pushedWithinDays?: number;
  /** Optional filters matching the Pipeline page's filter bar */
  pipeline?: string;
  owner?: string;
  closeDateFrom?: string;
  closeDateTo?: string;
  createDateFrom?: string;
  createDateTo?: string;
}

// ─── Engine ─────────────────────────────────────────────────────

export async function getSlippingDeals(
  input: SlippingDealsInput
): Promise<SlippingDealsResult> {
  const { orgId, minPushes = 1, pushedWithinDays } = input;

  // Step 1: Get all closedate push events from property_change_log
  // A "push" is where new_value date > old_value date
  const pushParams: (string | number)[] = [orgId];
  let dateFilter = "";
  if (pushedWithinDays) {
    dateFilter = ` AND pcl.changed_at >= NOW() - INTERVAL '${Number(pushedWithinDays)} days'`;
  }

  const pushRows = await client.unsafe<Array<{
    hubspot_id: string;
    old_value: string | null;
    new_value: string | null;
    changed_at: string;
  }>>(
    `SELECT
      pcl.hubspot_id,
      pcl.old_value,
      pcl.new_value,
      pcl.changed_at
    FROM property_change_log pcl
    WHERE pcl.org_id = $1
      AND pcl.object_type = 'deals'
      AND pcl.property_name = 'closedate'
      AND pcl.old_value IS NOT NULL
      AND pcl.new_value IS NOT NULL
      ${dateFilter}
    ORDER BY pcl.hubspot_id, pcl.changed_at ASC`,
    pushParams
  );

  // Step 2: Group by deal, filter to only pushes (new > old), deduplicate same-day pushes
  const dealPushes = new Map<string, PushEvent[]>();

  for (const row of pushRows) {
    const oldDate = parseDate(row.old_value);
    const newDate = parseDate(row.new_value);
    if (!oldDate || !newDate) continue;

    // Only count as a push if the new date is later
    if (newDate <= oldDate) continue;

    const daysMoved = Math.round((newDate.getTime() - oldDate.getTime()) / (1000 * 60 * 60 * 24));
    const changedDay = row.changed_at.slice(0, 10); // YYYY-MM-DD

    if (!dealPushes.has(row.hubspot_id)) {
      dealPushes.set(row.hubspot_id, []);
    }

    const events = dealPushes.get(row.hubspot_id)!;
    // Deduplicate: if last event was on the same calendar day, replace it (same-day = one push)
    if (events.length > 0 && events[events.length - 1].changedAt.slice(0, 10) === changedDay) {
      events[events.length - 1] = {
        changedAt: row.changed_at,
        oldDate: row.old_value!,
        newDate: row.new_value!,
        daysMoved,
      };
    } else {
      events.push({
        changedAt: row.changed_at,
        oldDate: row.old_value!,
        newDate: row.new_value!,
        daysMoved,
      });
    }
  }

  // Filter by minPushes
  const qualifyingDealIds: string[] = [];
  for (const [dealId, events] of dealPushes) {
    if (events.length >= minPushes) {
      qualifyingDealIds.push(dealId);
    }
  }

  if (qualifyingDealIds.length === 0) {
    // Still compute vs-last-week for the empty case
    const lastWeekSummary = await getLastWeekSummary(orgId);
    return {
      deals: [],
      summary: {
        count: 0,
        totalAmount: 0,
        vsLastWeek: {
          countDelta: 0 - lastWeekSummary.count,
          amountDelta: 0 - lastWeekSummary.totalAmount,
        },
      },
    };
  }

  // Step 3: Fetch deal metadata for qualifying deals (only open deals)
  const dealFilterParams: (string | number)[] = [orgId, ...qualifyingDealIds];
  const placeholders = qualifyingDealIds.map((_, i) => `$${i + 2}`).join(",");
  let dealFilterIdx = dealFilterParams.length + 1;
  const dealExtraWhere: string[] = [];
  if (input.pipeline) {
    dealExtraWhere.push(`co.properties->>'pipeline' = $${dealFilterIdx}`);
    dealFilterParams.push(input.pipeline);
    dealFilterIdx++;
  }
  if (input.owner) {
    dealExtraWhere.push(`co.properties->>'hubspot_owner_id' = $${dealFilterIdx}`);
    dealFilterParams.push(input.owner);
    dealFilterIdx++;
  }
  if (input.closeDateFrom) {
    dealExtraWhere.push(`(co.properties->>'closedate')::timestamptz >= $${dealFilterIdx}::timestamptz`);
    dealFilterParams.push(input.closeDateFrom);
    dealFilterIdx++;
  }
  if (input.closeDateTo) {
    dealExtraWhere.push(`(co.properties->>'closedate')::timestamptz <= $${dealFilterIdx}::timestamptz`);
    dealFilterParams.push(input.closeDateTo);
    dealFilterIdx++;
  }
  if (input.createDateFrom) {
    dealExtraWhere.push(`(co.properties->>'createdate')::timestamptz >= $${dealFilterIdx}::timestamptz`);
    dealFilterParams.push(input.createDateFrom);
    dealFilterIdx++;
  }
  if (input.createDateTo) {
    dealExtraWhere.push(`(co.properties->>'createdate')::timestamptz <= $${dealFilterIdx}::timestamptz`);
    dealFilterParams.push(input.createDateTo);
    dealFilterIdx++;
  }
  const dealExtraClause = dealExtraWhere.length > 0 ? ` AND ${dealExtraWhere.join(" AND ")}` : "";

  const dealRows = await client.unsafe<Array<{
    hubspot_id: string;
    deal_name: string | null;
    owner_id: string | null;
    amount: string | null;
    closedate: string | null;
    company_name: string | null;
  }>>(
    `SELECT
      co.hubspot_id,
      co.properties->>'dealname' AS deal_name,
      co.properties->>'hubspot_owner_id' AS owner_id,
      (${dealAmountHomeCurrencySql("co")})::text AS amount,
      co.properties->>'closedate' AS closedate,
      comp.properties->>'name' AS company_name
    FROM crm_objects co
    LEFT JOIN crm_associations ca
      ON ca.org_id = co.org_id
      AND ca.from_object_type = 'deals'
      AND ca.from_object_id = co.hubspot_id
      AND ca.to_object_type = 'companies'
    LEFT JOIN crm_objects comp
      ON comp.org_id = co.org_id
      AND comp.object_type = 'companies'
      AND comp.hubspot_id = ca.to_object_id
    WHERE co.org_id = $1
      AND co.object_type = 'deals'
      AND co.hubspot_id IN (${placeholders})
      AND (co.properties->>'hs_is_closed' IS NULL OR co.properties->>'hs_is_closed' != 'true')${dealExtraClause}`,
    dealFilterParams
  );

  // Build deal map
  const dealMeta = new Map<string, {
    dealName: string;
    company: string | null;
    ownerId: string | null;
    amount: number;
    closedate: string | null;
  }>();
  for (const r of dealRows) {
    dealMeta.set(r.hubspot_id, {
      dealName: r.deal_name ?? r.hubspot_id,
      company: r.company_name ?? null,
      ownerId: r.owner_id ?? null,
      amount: Number(r.amount) || 0,
      closedate: r.closedate ?? null,
    });
  }

  // Step 4: Assemble slipping deals
  const deals: SlippingDeal[] = [];

  for (const dealId of qualifyingDealIds) {
    const meta = dealMeta.get(dealId);
    if (!meta) continue; // deal is closed or doesn't exist — skip

    const events = dealPushes.get(dealId)!;
    const lastEvent = events[events.length - 1];
    const firstEvent = events[0];
    const totalDaysPushed = events.reduce((sum, e) => sum + e.daysMoved, 0);

    deals.push({
      dealHubspotId: dealId,
      dealName: meta.dealName,
      company: meta.company,
      ownerId: meta.ownerId,
      amount: meta.amount,
      oldCloseDate: firstEvent.oldDate,
      newCloseDate: lastEvent.newDate,
      pushCount: events.length,
      daysPushed: totalDaysPushed,
      lastPushDate: lastEvent.changedAt,
    });
  }

  // Sort by push count descending, then amount descending
  deals.sort((a, b) => b.pushCount - a.pushCount || b.amount - a.amount);

  // Step 5: Compute summary with week-over-week comparison
  const totalAmount = deals.reduce((sum, d) => sum + d.amount, 0);
  const lastWeekSummary = await getLastWeekSummary(orgId);

  return {
    deals,
    summary: {
      count: deals.length,
      totalAmount,
      vsLastWeek: {
        countDelta: deals.length - lastWeekSummary.count,
        amountDelta: totalAmount - lastWeekSummary.totalAmount,
      },
    },
  };
}

/**
 * Get push history for a single deal — used by deal drawer timeline.
 */
export async function getDealPushHistory(
  orgId: string,
  dealHubspotId: string
): Promise<PushEvent[]> {
  const rows = await client.unsafe<Array<{
    old_value: string | null;
    new_value: string | null;
    changed_at: string;
  }>>(
    `SELECT old_value, new_value, changed_at
    FROM property_change_log
    WHERE org_id = $1
      AND object_type = 'deals'
      AND hubspot_id = $2
      AND property_name = 'closedate'
      AND old_value IS NOT NULL
      AND new_value IS NOT NULL
    ORDER BY changed_at ASC`,
    [orgId, dealHubspotId]
  );

  const events: PushEvent[] = [];
  for (const row of rows) {
    const oldDate = parseDate(row.old_value);
    const newDate = parseDate(row.new_value);
    if (!oldDate || !newDate) continue;

    const daysMoved = Math.round(
      (newDate.getTime() - oldDate.getTime()) / (1000 * 60 * 60 * 24)
    );

    events.push({
      changedAt: row.changed_at,
      oldDate: row.old_value!,
      newDate: row.new_value!,
      daysMoved,
    });
  }

  return events;
}

// ─── Helpers ────────────────────────────────────────────────────

/**
 * Get slipping deal counts from the PREVIOUS 7-day window for week-over-week comparison.
 * "Last week" = deals that had a push 8-14 days ago (the week before the current week).
 */
async function getLastWeekSummary(
  orgId: string
): Promise<{ count: number; totalAmount: number }> {
  const rows = await client.unsafe<Array<{
    hubspot_id: string;
    amount: string | null;
  }>>(
    `SELECT DISTINCT pcl.hubspot_id,
      (${dealAmountHomeCurrencySql("co")})::text AS amount
    FROM property_change_log pcl
    JOIN crm_objects co
      ON co.org_id = pcl.org_id
      AND co.object_type = 'deals'
      AND co.hubspot_id = pcl.hubspot_id
    WHERE pcl.org_id = $1
      AND pcl.object_type = 'deals'
      AND pcl.property_name = 'closedate'
      AND pcl.old_value IS NOT NULL
      AND pcl.new_value IS NOT NULL
      AND pcl.changed_at >= NOW() - INTERVAL '14 days'
      AND pcl.changed_at < NOW() - INTERVAL '7 days'
      AND pcl.new_value::timestamp > pcl.old_value::timestamp
      AND (co.properties->>'hs_is_closed' IS NULL OR co.properties->>'hs_is_closed' != 'true')`,
    [orgId]
  );

  return {
    count: rows.length,
    totalAmount: rows.reduce((sum, r) => sum + (Number(r.amount) || 0), 0),
  };
}

function parseDate(val: string | null | undefined): Date | null {
  if (!val) return null;
  const d = new Date(val);
  return isNaN(d.getTime()) ? null : d;
}
