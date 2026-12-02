/**
 * Event Detection Engine
 *
 * Detects pipeline events, goal misses, and forecast deviations by comparing
 * current state to historical data. Runs as a cron job, generates typed events
 * for downstream notification delivery.
 *
 * Event types:
 * - deal_stage_change: deal moved between stages
 * - deal_stale: deal has no activity for N days (default 14)
 * - deal_close_date_slip: close date pushed to the future
 * - deal_amount_change: deal amount changed significantly
 * - deal_new: new deal entered pipeline
 * - deal_lost: deal moved to closed-lost
 * - goal_target_miss: actual < target at period end
 * - forecast_deviation: forecast value changed > threshold% week-over-week
 */

import { client } from "@/lib/db";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";

// ─── Types ──────────────────────────────────────────────────────

export type EventType =
  | "deal_stage_change"
  | "deal_stale"
  | "deal_close_date_slip"
  | "deal_amount_change"
  | "deal_new"
  | "deal_lost"
  | "goal_target_miss"
  | "forecast_deviation"
  // GTM monitor signals; raised by the monitor engine, not detectEvents().
  | "gtm_new_prospect"
  | "gtm_buyer_moved"
  | "gtm_new_target_person";

export type EventSeverity = "error" | "warning" | "info";

export interface DetectedEvent {
  eventType: EventType;
  severity: EventSeverity;
  entityType: string;
  entityId: string;
  title: string;
  details: Record<string, unknown>;
}

export interface DetectionConfig {
  staleDealDays?: number; // default 14
  amountChangeThreshold?: number; // default 0.2 (20%)
  forecastDeviationThreshold?: number; // default 0.1 (10%)
  lookbackHours?: number; // default 24
}

const DEFAULT_CONFIG: Required<DetectionConfig> = {
  staleDealDays: 14,
  amountChangeThreshold: 0.2,
  forecastDeviationThreshold: 0.1,
  lookbackHours: 24,
};

// ─── Severity Classification ────────────────────────────────────

export function classifySeverity(eventType: EventType, details?: Record<string, unknown>): EventSeverity {
  switch (eventType) {
    case "deal_lost":
    case "goal_target_miss":
      return "error"; // P0
    case "deal_stale":
    case "deal_close_date_slip":
    case "forecast_deviation":
      return "warning"; // P1
    case "deal_stage_change": {
      // Stage regression = warning, progression = info
      if (details?.direction === "regression") return "warning";
      return "info";
    }
    case "deal_amount_change":
    case "deal_new":
    default:
      return "info"; // P2
  }
}

// ─── Pipeline Event Detection ───────────────────────────────────

/**
 * Detect deal stage changes from deal_stage_history within lookback window.
 */
export async function detectStageChanges(orgId: string, config: Required<DetectionConfig>): Promise<DetectedEvent[]> {
  const cutoff = new Date(Date.now() - config.lookbackHours * 60 * 60 * 1000);
  const rows = await client.unsafe(`
    SELECT dsh.deal_hubspot_id, dsh.from_stage_label, dsh.to_stage_label,
           dsh.from_stage_id, dsh.to_stage_id, dsh.changed_at,
           co.properties->>'dealname' AS deal_name,
           (${dealAmountHomeCurrencySql("co")})::text AS amount
    FROM deal_stage_history dsh
    LEFT JOIN crm_objects co ON co.org_id = $1 AND co.object_type = 'deals' AND co.hubspot_id = dsh.deal_hubspot_id
    WHERE dsh.org_id = $1 AND dsh.changed_at >= $2
    ORDER BY dsh.changed_at DESC
  `, [orgId, cutoff.toISOString()]);

  const events: DetectedEvent[] = [];
  for (const row of rows) {
    const dealName = (row.deal_name as string) || `Deal ${row.deal_hubspot_id}`;
    const toStage = (row.to_stage_label as string) || (row.to_stage_id as string);
    const fromStage = (row.from_stage_label as string) || (row.from_stage_id as string) || "Unknown";

    // Check if this is a "deal lost" event
    const toLower = toStage.toLowerCase();
    if (toLower.includes("closed") && toLower.includes("lost")) {
      events.push({
        eventType: "deal_lost",
        severity: classifySeverity("deal_lost"),
        entityType: "deals",
        entityId: row.deal_hubspot_id as string,
        title: `Deal Lost: ${dealName}`,
        details: {
          dealName,
          fromStage,
          toStage,
          amount: row.amount ? Number(row.amount) : null,
          changedAt: row.changed_at,
        },
      });
    } else {
      events.push({
        eventType: "deal_stage_change",
        severity: classifySeverity("deal_stage_change"),
        entityType: "deals",
        entityId: row.deal_hubspot_id as string,
        title: `${dealName}: ${fromStage} → ${toStage}`,
        details: {
          dealName,
          fromStage,
          toStage,
          amount: row.amount ? Number(row.amount) : null,
          changedAt: row.changed_at,
        },
      });
    }
  }
  return events;
}

/**
 * Detect deals with no stage change in N days (stale deals).
 */
export async function detectStaleDeals(orgId: string, config: Required<DetectionConfig>): Promise<DetectedEvent[]> {
  const staleCutoff = new Date(Date.now() - config.staleDealDays * 24 * 60 * 60 * 1000);
  const rows = await client.unsafe(`
    SELECT co.hubspot_id, co.properties->>'dealname' AS deal_name,
           (${dealAmountHomeCurrencySql("co")})::text AS amount,
           co.properties->>'dealstage' AS stage,
           co.last_modified_at
    FROM crm_objects co
    WHERE co.org_id = $1
      AND co.object_type = 'deals'
      AND co.last_modified_at < $2
      AND co.properties->>'dealstage' IS NOT NULL
      AND LOWER(co.properties->>'dealstage') NOT LIKE '%closed%'
      AND LOWER(co.properties->>'dealstage') NOT LIKE '%won%'
      AND LOWER(co.properties->>'dealstage') NOT LIKE '%lost%'
  `, [orgId, staleCutoff.toISOString()]);

  return rows.map((row) => {
    const dealName = (row.deal_name as string) || `Deal ${row.hubspot_id}`;
    const daysSinceUpdate = Math.floor((Date.now() - new Date(row.last_modified_at as string).getTime()) / (1000 * 60 * 60 * 24));
    return {
      eventType: "deal_stale" as EventType,
      severity: classifySeverity("deal_stale"),
      entityType: "deals",
      entityId: row.hubspot_id as string,
      title: `Stale Deal: ${dealName} (${daysSinceUpdate} days)`,
      details: {
        dealName,
        daysSinceUpdate,
        amount: row.amount ? Number(row.amount) : null,
        stage: row.stage,
        lastModified: row.last_modified_at,
      },
    };
  });
}

/**
 * Detect deals where close date was pushed to the future.
 * Uses property_change_log for closedate changes within lookback window.
 */
export async function detectCloseDateSlips(orgId: string, config: Required<DetectionConfig>): Promise<DetectedEvent[]> {
  const cutoff = new Date(Date.now() - config.lookbackHours * 60 * 60 * 1000);
  const rows = await client.unsafe(`
    SELECT pcl.hubspot_id, pcl.old_value, pcl.new_value, pcl.changed_at,
           co.properties->>'dealname' AS deal_name,
           (${dealAmountHomeCurrencySql("co")})::text AS amount
    FROM property_change_log pcl
    LEFT JOIN crm_objects co ON co.org_id = $1 AND co.object_type = 'deals' AND co.hubspot_id = pcl.hubspot_id
    WHERE pcl.org_id = $1
      AND pcl.object_type = 'deals'
      AND pcl.property_name = 'closedate'
      AND pcl.changed_at >= $2
      AND pcl.new_value > pcl.old_value
    ORDER BY pcl.changed_at DESC
  `, [orgId, cutoff.toISOString()]);

  return rows.map((row) => {
    const dealName = (row.deal_name as string) || `Deal ${row.hubspot_id}`;
    return {
      eventType: "deal_close_date_slip" as EventType,
      severity: classifySeverity("deal_close_date_slip"),
      entityType: "deals",
      entityId: row.hubspot_id as string,
      title: `Close Date Slipped: ${dealName}`,
      details: {
        dealName,
        oldCloseDate: row.old_value,
        newCloseDate: row.new_value,
        amount: row.amount ? Number(row.amount) : null,
        changedAt: row.changed_at,
      },
    };
  });
}

/**
 * Detect significant deal amount changes within lookback window.
 */
export async function detectAmountChanges(orgId: string, config: Required<DetectionConfig>): Promise<DetectedEvent[]> {
  const cutoff = new Date(Date.now() - config.lookbackHours * 60 * 60 * 1000);
  const rows = await client.unsafe(`
    SELECT pcl.hubspot_id, pcl.old_value, pcl.new_value, pcl.changed_at,
           co.properties->>'dealname' AS deal_name
    FROM property_change_log pcl
    LEFT JOIN crm_objects co ON co.org_id = $1 AND co.object_type = 'deals' AND co.hubspot_id = pcl.hubspot_id
    WHERE pcl.org_id = $1
      AND pcl.object_type = 'deals'
      AND pcl.property_name = 'amount'
      AND pcl.changed_at >= $2
    ORDER BY pcl.changed_at DESC
  `, [orgId, cutoff.toISOString()]);

  const events: DetectedEvent[] = [];
  for (const row of rows) {
    const oldAmount = Number(row.old_value) || 0;
    const newAmount = Number(row.new_value) || 0;
    if (oldAmount === 0 && newAmount === 0) continue;

    const changePercent = oldAmount > 0 ? Math.abs(newAmount - oldAmount) / oldAmount : 1;
    if (changePercent < config.amountChangeThreshold) continue;

    const dealName = (row.deal_name as string) || `Deal ${row.hubspot_id}`;
    const direction = newAmount > oldAmount ? "increased" : "decreased";
    events.push({
      eventType: "deal_amount_change",
      severity: classifySeverity("deal_amount_change"),
      entityType: "deals",
      entityId: row.hubspot_id as string,
      title: `Amount ${direction}: ${dealName} ($${oldAmount.toLocaleString()} → $${newAmount.toLocaleString()})`,
      details: {
        dealName,
        oldAmount,
        newAmount,
        changePercent: Math.round(changePercent * 100),
        direction,
        changedAt: row.changed_at,
      },
    });
  }
  return events;
}

/**
 * Detect new deals that entered the pipeline within lookback window.
 */
export async function detectNewDeals(orgId: string, config: Required<DetectionConfig>): Promise<DetectedEvent[]> {
  const cutoff = new Date(Date.now() - config.lookbackHours * 60 * 60 * 1000);
  const rows = await client.unsafe(`
    SELECT co.hubspot_id, co.properties->>'dealname' AS deal_name,
           (${dealAmountHomeCurrencySql("co")})::text AS amount,
           co.properties->>'dealstage' AS stage,
           co.properties->>'pipeline' AS pipeline,
           co.first_synced_at
    FROM crm_objects co
    WHERE co.org_id = $1
      AND co.object_type = 'deals'
      AND co.first_synced_at >= $2
    ORDER BY co.first_synced_at DESC
  `, [orgId, cutoff.toISOString()]);

  return rows.map((row) => {
    const dealName = (row.deal_name as string) || `Deal ${row.hubspot_id}`;
    return {
      eventType: "deal_new" as EventType,
      severity: classifySeverity("deal_new"),
      entityType: "deals",
      entityId: row.hubspot_id as string,
      title: `New Deal: ${dealName}${row.amount ? ` ($${Number(row.amount).toLocaleString()})` : ""}`,
      details: {
        dealName,
        amount: row.amount ? Number(row.amount) : null,
        stage: row.stage,
        pipeline: row.pipeline,
        firstSyncedAt: row.first_synced_at,
      },
    };
  });
}

// ─── Goal Event Detection ───────────────────────────────────────

/**
 * Detect goals where actual is below target at or past period end.
 */
export async function detectGoalMisses(orgId: string): Promise<DetectedEvent[]> {
  const now = new Date();
  const rows = await client.unsafe(`
    SELECT g.id, g.name, g.target_value, g.period_end, g.period_type, g.owner_id,
      COALESCE((
        SELECT SUM(CAST(co.properties->>'amount' AS numeric)
          * COALESCE(NULLIF(co.properties->>'hs_exchange_rate', '')::numeric, 1))
        FROM crm_objects co
        WHERE co.org_id = $1
          AND co.object_type = 'deals'
          AND LOWER(co.properties->>'dealstage') LIKE '%closedwon%'
          AND co.last_modified_at >= g.period_start
          AND co.last_modified_at <= g.period_end
          ${/* owner filter handled below */""}
      ), 0) AS actual_value
    FROM goals g
    WHERE g.org_id = $1
      AND g.period_end <= $2
      AND g.period_end >= $3
  `, [orgId, now.toISOString(), new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString()]);

  const events: DetectedEvent[] = [];
  for (const row of rows) {
    const target = Number(row.target_value);
    const actual = Number(row.actual_value);
    if (actual >= target) continue;

    const missPercent = target > 0 ? Math.round((1 - actual / target) * 100) : 100;
    events.push({
      eventType: "goal_target_miss",
      severity: classifySeverity("goal_target_miss"),
      entityType: "goals",
      entityId: row.id as string,
      title: `Goal Missed: ${row.name} (${missPercent}% below target)`,
      details: {
        goalName: row.name,
        targetValue: target,
        actualValue: actual,
        missPercent,
        periodType: row.period_type,
        periodEnd: row.period_end,
      },
    });
  }
  return events;
}

// ─── Forecast Event Detection ───────────────────────────────────

/**
 * Detect forecast deviations > threshold% between two most recent snapshots.
 */
export async function detectForecastDeviations(orgId: string, config: Required<DetectionConfig>): Promise<DetectedEvent[]> {
  const rows = await client.unsafe(`
    WITH ranked AS (
      SELECT id, method, period_type, period_start, forecast_value, snapshot_at,
             ROW_NUMBER() OVER (PARTITION BY method, period_type, period_start ORDER BY snapshot_at DESC) AS rn
      FROM forecast_snapshots
      WHERE org_id = $1
    )
    SELECT
      curr.id, curr.method, curr.period_type, curr.period_start,
      curr.forecast_value AS current_value,
      prev.forecast_value AS previous_value,
      curr.snapshot_at
    FROM ranked curr
    JOIN ranked prev ON curr.method = prev.method
      AND curr.period_type = prev.period_type
      AND curr.period_start = prev.period_start
      AND prev.rn = 2
    WHERE curr.rn = 1
  `, [orgId]);

  const events: DetectedEvent[] = [];
  for (const row of rows) {
    const current = Number(row.current_value);
    const previous = Number(row.previous_value);
    if (previous === 0) continue;

    const deviation = Math.abs(current - previous) / previous;
    if (deviation < config.forecastDeviationThreshold) continue;

    const direction = current > previous ? "increased" : "decreased";
    events.push({
      eventType: "forecast_deviation",
      severity: classifySeverity("forecast_deviation"),
      entityType: "forecasts",
      entityId: row.id as string,
      title: `Forecast ${direction} ${Math.round(deviation * 100)}%: ${row.method} (${row.period_type})`,
      details: {
        method: row.method,
        periodType: row.period_type,
        periodStart: row.period_start,
        currentValue: current,
        previousValue: previous,
        deviationPercent: Math.round(deviation * 100),
        direction,
        snapshotAt: row.snapshot_at,
      },
    });
  }
  return events;
}

// ─── Deduplication ──────────────────────────────────────────────

/**
 * Filter out events that already exist in notification_events within the cooldown period.
 */
export async function deduplicateEvents(orgId: string, events: DetectedEvent[], cooldownHours: number = 24): Promise<DetectedEvent[]> {
  if (events.length === 0) return [];

  const cutoff = new Date(Date.now() - cooldownHours * 60 * 60 * 1000);
  const existing = await client.unsafe(`
    SELECT event_type, entity_id FROM notification_events
    WHERE org_id = $1 AND created_at >= $2
  `, [orgId, cutoff.toISOString()]);

  const existingSet = new Set(
    (existing as unknown as Array<{ event_type: string; entity_id: string }>).map(
      (r) => `${r.event_type}:${r.entity_id}`
    )
  );

  return events.filter((e) => !existingSet.has(`${e.eventType}:${e.entityId}`));
}

// ─── Store Events ───────────────────────────────────────────────

/**
 * Store detected events in the notification_events table.
 */
export async function storeEvents(orgId: string, events: DetectedEvent[]): Promise<number> {
  if (events.length === 0) return 0;

  // Use parameterized batch insert
  let inserted = 0;
  for (const event of events) {
    await client.unsafe(
      `INSERT INTO notification_events (org_id, event_type, severity, entity_type, entity_id, title, details)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [orgId, event.eventType, event.severity, event.entityType, event.entityId, event.title, JSON.stringify(event.details)]
    );
    inserted++;
  }
  return inserted;
}

// ─── Main Detection Orchestrator ────────────────────────────────

export interface DetectionResult {
  orgId: string;
  eventsDetected: number;
  eventsStored: number;
  breakdown: Record<string, number>;
  events: DetectedEvent[];
}

/**
 * Run all detectors for a given org. Returns summary of detected events.
 */
export async function detectEvents(orgId: string, userConfig?: DetectionConfig): Promise<DetectionResult> {
  const config = { ...DEFAULT_CONFIG, ...userConfig };

  // Run all detectors
  const [stageChanges, staleDeals, closeDateSlips, amountChanges, newDeals, goalMisses, forecastDeviations] =
    await Promise.all([
      detectStageChanges(orgId, config),
      detectStaleDeals(orgId, config),
      detectCloseDateSlips(orgId, config),
      detectAmountChanges(orgId, config),
      detectNewDeals(orgId, config),
      detectGoalMisses(orgId),
      detectForecastDeviations(orgId, config),
    ]);

  const allEvents = [
    ...stageChanges,
    ...staleDeals,
    ...closeDateSlips,
    ...amountChanges,
    ...newDeals,
    ...goalMisses,
    ...forecastDeviations,
  ];

  // Deduplicate
  const uniqueEvents = await deduplicateEvents(orgId, allEvents);

  // Store
  const stored = await storeEvents(orgId, uniqueEvents);

  // Breakdown
  const breakdown: Record<string, number> = {};
  for (const e of uniqueEvents) {
    breakdown[e.eventType] = (breakdown[e.eventType] || 0) + 1;
  }

  return {
    orgId,
    eventsDetected: allEvents.length,
    eventsStored: stored,
    breakdown,
    events: uniqueEvents,
  };
}
