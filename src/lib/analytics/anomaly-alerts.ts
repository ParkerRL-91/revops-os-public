/**
 * Proactive Anomaly Alerts
 *
 * Detects anomalies in pipeline data:
 * - Pipeline value drop > 20% WoW
 * - Win rate drop > 10pp QoQ
 * - Deals stuck > 3x stage benchmark
 * - Unusual deal volume spike (> 2 std dev)
 */

import { client } from "@/lib/db";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";

// ─── Types ──────────────────────────────────────────────────────

export type AnomalySeverity = "critical" | "warning" | "info";

export interface Anomaly {
  type: "pipeline_drop" | "win_rate_drop" | "deal_stuck" | "volume_spike";
  severity: AnomalySeverity;
  description: string;
  metric: string;
  current: number;
  expected: number;
}

export interface AnomalyResult {
  anomalies: Anomaly[];
  checkedAt: string;
}

// ─── Detection Functions ────────────────────────────────────────

async function detectPipelineDrop(orgId: string): Promise<Anomaly | null> {
  const now = new Date();
  const oneWeekAgo = new Date(now.getTime() - 7 * 86400000);
  const twoWeeksAgo = new Date(now.getTime() - 14 * 86400000);

  // Current open pipeline value
  const [currentRow] = await client.unsafe(`
    SELECT COALESCE(SUM(${dealAmountHomeCurrencySql()}), 0) AS total
    FROM crm_objects
    WHERE org_id = $1 AND object_type = 'deals'
      AND (properties->>'hs_is_closed') IS DISTINCT FROM 'true'
  `, [orgId]) as unknown as [{ total: number }];

  // Count deals that were created before this week (proxy for last week's pipeline)
  // We use deals modified in the prior week as an approximation
  const [priorRow] = await client.unsafe(`
    SELECT COALESCE(SUM(${dealAmountHomeCurrencySql()}), 0) AS total
    FROM crm_objects
    WHERE org_id = $1 AND object_type = 'deals'
      AND (properties->>'hs_is_closed') IS DISTINCT FROM 'true'
      AND (properties->>'createdate')::timestamp < $2
  `, [orgId, oneWeekAgo.toISOString()]) as unknown as [{ total: number }];

  const current = Number(currentRow?.total ?? 0);
  const prior = Number(priorRow?.total ?? 0);

  if (prior <= 0) return null;

  const dropPercent = ((prior - current) / prior) * 100;

  if (dropPercent > 20) {
    return {
      type: "pipeline_drop",
      severity: dropPercent > 40 ? "critical" : "warning",
      description: `Pipeline value dropped ${dropPercent.toFixed(1)}% week-over-week`,
      metric: "Pipeline Value (WoW)",
      current,
      expected: prior,
    };
  }

  return null;
}

async function detectWinRateDrop(orgId: string): Promise<Anomaly | null> {
  const now = new Date();
  const qStart = new Date(now.getFullYear(), Math.floor(now.getMonth() / 3) * 3, 1);
  const prevQStart = new Date(qStart.getFullYear(), qStart.getMonth() - 3, 1);
  const prevQEnd = new Date(qStart.getTime() - 1);

  // Current quarter win rate
  const [currentQ] = await client.unsafe(`
    SELECT
      COUNT(*) FILTER (WHERE properties->>'hs_is_closed_won' = 'true')::numeric AS won,
      COUNT(*)::numeric AS total
    FROM crm_objects
    WHERE org_id = $1 AND object_type = 'deals'
      AND (properties->>'hs_is_closed') = 'true'
      AND (properties->>'closedate')::date >= $2
  `, [orgId, qStart.toISOString().slice(0, 10)]) as unknown as [{ won: number; total: number }];

  // Prior quarter win rate
  const [priorQ] = await client.unsafe(`
    SELECT
      COUNT(*) FILTER (WHERE properties->>'hs_is_closed_won' = 'true')::numeric AS won,
      COUNT(*)::numeric AS total
    FROM crm_objects
    WHERE org_id = $1 AND object_type = 'deals'
      AND (properties->>'hs_is_closed') = 'true'
      AND (properties->>'closedate')::date >= $2
      AND (properties->>'closedate')::date <= $3
  `, [orgId, prevQStart.toISOString().slice(0, 10), prevQEnd.toISOString().slice(0, 10)]) as unknown as [{ won: number; total: number }];

  const currentTotal = Number(currentQ?.total ?? 0);
  const priorTotal = Number(priorQ?.total ?? 0);

  if (currentTotal < 5 || priorTotal < 5) return null; // Not enough data

  const currentWinRate = (Number(currentQ.won) / currentTotal) * 100;
  const priorWinRate = (Number(priorQ.won) / priorTotal) * 100;
  const drop = priorWinRate - currentWinRate;

  if (drop > 10) {
    return {
      type: "win_rate_drop",
      severity: drop > 20 ? "critical" : "warning",
      description: `Win rate dropped ${drop.toFixed(1)}pp quarter-over-quarter (${priorWinRate.toFixed(0)}% -> ${currentWinRate.toFixed(0)}%)`,
      metric: "Win Rate (QoQ)",
      current: currentWinRate,
      expected: priorWinRate,
    };
  }

  return null;
}

async function detectStuckDeals(orgId: string): Promise<Anomaly[]> {
  // Get average days in stage across all deals, then find deals > 3x
  const rows = await client.unsafe(`
    WITH stage_stats AS (
      SELECT
        properties->>'dealstage' AS stage,
        AVG(EXTRACT(EPOCH FROM (NOW() - last_modified_at)) / 86400)::numeric AS avg_days,
        STDDEV(EXTRACT(EPOCH FROM (NOW() - last_modified_at)) / 86400)::numeric AS std_days
      FROM crm_objects
      WHERE org_id = $1 AND object_type = 'deals'
        AND (properties->>'hs_is_closed') IS DISTINCT FROM 'true'
        AND properties->>'dealstage' IS NOT NULL
      GROUP BY 1
      HAVING COUNT(*) >= 3
    )
    SELECT
      d.properties->>'dealname' AS deal_name,
      d.properties->>'dealstage' AS stage,
      EXTRACT(EPOCH FROM (NOW() - d.last_modified_at)) / 86400 AS days_in_stage,
      ss.avg_days AS benchmark_days
    FROM crm_objects d
    JOIN stage_stats ss ON ss.stage = d.properties->>'dealstage'
    WHERE d.org_id = $1 AND d.object_type = 'deals'
      AND (d.properties->>'hs_is_closed') IS DISTINCT FROM 'true'
      AND EXTRACT(EPOCH FROM (NOW() - d.last_modified_at)) / 86400 > ss.avg_days * 3
    ORDER BY days_in_stage DESC
    LIMIT 5
  `, [orgId]) as unknown as Array<{ deal_name: string; stage: string; days_in_stage: number; benchmark_days: number }>;

  return rows.map((r) => ({
    type: "deal_stuck" as const,
    severity: (Number(r.days_in_stage) > Number(r.benchmark_days) * 5 ? "critical" : "warning") as AnomalySeverity,
    description: `"${r.deal_name}" has been in stage for ${Math.round(Number(r.days_in_stage))} days (benchmark: ${Math.round(Number(r.benchmark_days))} days)`,
    metric: "Days in Stage",
    current: Math.round(Number(r.days_in_stage)),
    expected: Math.round(Number(r.benchmark_days)),
  }));
}

async function detectVolumeSpike(orgId: string): Promise<Anomaly | null> {
  // Count deals created per week over last 12 weeks
  const rows = await client.unsafe(`
    SELECT
      DATE_TRUNC('week', (properties->>'createdate')::timestamp) AS week,
      COUNT(*)::int AS cnt
    FROM crm_objects
    WHERE org_id = $1 AND object_type = 'deals'
      AND (properties->>'createdate')::timestamp >= NOW() - INTERVAL '12 weeks'
    GROUP BY 1
    ORDER BY 1
  `, [orgId]) as unknown as Array<{ week: string; cnt: number }>;

  if (rows.length < 4) return null;

  const counts = rows.map((r) => Number(r.cnt));
  const latestWeek = counts[counts.length - 1];
  const priorWeeks = counts.slice(0, -1);

  const mean = priorWeeks.reduce((a, b) => a + b, 0) / priorWeeks.length;
  const variance = priorWeeks.reduce((a, b) => a + (b - mean) ** 2, 0) / priorWeeks.length;
  const stdDev = Math.sqrt(variance);

  if (stdDev === 0) return null;

  const zScore = (latestWeek - mean) / stdDev;

  if (zScore > 2) {
    return {
      type: "volume_spike",
      severity: zScore > 3 ? "critical" : "info",
      description: `${latestWeek} new deals this week vs ${mean.toFixed(0)} avg (${zScore.toFixed(1)} std deviations above normal)`,
      metric: "Weekly Deal Volume",
      current: latestWeek,
      expected: Math.round(mean),
    };
  }

  return null;
}

// ─── Main Export ─────────────────────────────────────────────────

export async function detectAnomalies(orgId: string): Promise<AnomalyResult> {
  const [pipelineDrop, winRateDrop, stuckDeals, volumeSpike] = await Promise.all([
    detectPipelineDrop(orgId),
    detectWinRateDrop(orgId),
    detectStuckDeals(orgId),
    detectVolumeSpike(orgId),
  ]);

  const anomalies: Anomaly[] = [];
  if (pipelineDrop) anomalies.push(pipelineDrop);
  if (winRateDrop) anomalies.push(winRateDrop);
  anomalies.push(...stuckDeals);
  if (volumeSpike) anomalies.push(volumeSpike);

  // Sort by severity: critical first, then warning, then info
  const severityOrder: Record<AnomalySeverity, number> = { critical: 0, warning: 1, info: 2 };
  anomalies.sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]);

  return { anomalies, checkedAt: new Date().toISOString() };
}
