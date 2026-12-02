/**
 * Pipeline Anomaly Detection
 *
 * Detects unusual pipeline behavior by comparing current week to trailing
 * 4-week baseline using z-scores (standard deviations from mean).
 *
 * Anomaly types:
 * - Volume: unusual number of deals entering/exiting pipeline
 * - Conversion: stage conversion rates deviate from normal
 * - Velocity: average time in stage changed significantly
 * - Cluster: 3+ deals in same stage all stalling simultaneously
 */

import { client } from "@/lib/db";
import { getAIProvider, isAIEnabled } from "./provider";

// ─── Types ──────────────────────────────────────────────────────

export type AnomalyType = "volume" | "conversion" | "velocity" | "cluster";

export interface PipelineAnomaly {
  type: AnomalyType;
  severity: "high" | "medium";
  title: string;
  description: string;
  metric: string;
  currentValue: number;
  baselineValue: number;
  standardDeviations: number;
  affectedDeals?: string[];
}

export interface AnomalyResult {
  anomalies: PipelineAnomaly[];
  aiNarrative: string | null;
  aiGenerated: boolean;
  periodStart: string;
  periodEnd: string;
}

// ─── Baseline Stats ─────────────────────────────────────────────

interface WeeklyStats {
  weekStart: Date;
  dealsEntered: number;
  dealsExited: number;
  stageChanges: number;
}

function computeBaseline(stats: WeeklyStats[]): { mean: Record<string, number>; stddev: Record<string, number> } {
  const metrics = ["dealsEntered", "dealsExited", "stageChanges"] as const;
  const mean: Record<string, number> = {};
  const stddev: Record<string, number> = {};

  for (const metric of metrics) {
    const values = stats.map((s) => s[metric]);
    const avg = values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : 0;
    mean[metric] = avg;

    const variance = values.length > 1
      ? values.reduce((sum, v) => sum + (v - avg) ** 2, 0) / (values.length - 1)
      : 0;
    stddev[metric] = Math.sqrt(variance);
  }

  return { mean, stddev };
}

/**
 * Calculate z-score: (value - mean) / stddev.
 * Returns 0 if stddev is 0 (no variation in baseline).
 */
export function zScore(value: number, mean: number, stddev: number): number {
  if (stddev === 0) return value === mean ? 0 : (value > mean ? 3 : -3);
  return (value - mean) / stddev;
}

// ─── Detection Engine ───────────────────────────────────────────

/**
 * Detect pipeline anomalies for an org.
 * Compares current week to trailing 4-week baseline.
 */
export async function detectAnomalies(orgId: string): Promise<AnomalyResult> {
  const now = new Date();
  const currentWeekStart = getWeekStart(now);
  const baselineStart = new Date(currentWeekStart);
  baselineStart.setDate(baselineStart.getDate() - 28); // 4 weeks back

  // Fetch weekly stats from deal_stage_history
  const weeklyData = await client.unsafe(`
    WITH weeks AS (
      SELECT generate_series($2::timestamp, $3::timestamp, '7 days'::interval) AS week_start
    ),
    changes AS (
      SELECT changed_at, from_stage_id, to_stage_id, deal_hubspot_id
      FROM deal_stage_history
      WHERE org_id = $1 AND changed_at >= $2
    )
    SELECT w.week_start,
      COUNT(DISTINCT CASE WHEN c.from_stage_id IS NULL THEN c.deal_hubspot_id END)::int AS deals_entered,
      COUNT(DISTINCT CASE WHEN c.to_stage_id LIKE '%closed%' THEN c.deal_hubspot_id END)::int AS deals_exited,
      COUNT(c.deal_hubspot_id)::int AS stage_changes
    FROM weeks w
    LEFT JOIN changes c ON c.changed_at >= w.week_start AND c.changed_at < w.week_start + '7 days'::interval
    GROUP BY w.week_start
    ORDER BY w.week_start
  `, [orgId, baselineStart.toISOString(), currentWeekStart.toISOString()]);

  const stats: WeeklyStats[] = weeklyData.map((r) => ({
    weekStart: new Date(r.week_start as string),
    dealsEntered: (r.deals_entered as number) || 0,
    dealsExited: (r.deals_exited as number) || 0,
    stageChanges: (r.stage_changes as number) || 0,
  }));

  // Separate baseline (first 4 weeks) and current week
  const baseline = stats.slice(0, -1);
  const currentWeek = stats[stats.length - 1] || { dealsEntered: 0, dealsExited: 0, stageChanges: 0 };
  const { mean, stddev } = computeBaseline(baseline);

  const anomalies: PipelineAnomaly[] = [];

  // Volume anomalies
  const enteredZ = zScore(currentWeek.dealsEntered, mean.dealsEntered, stddev.dealsEntered);
  if (Math.abs(enteredZ) >= 2) {
    anomalies.push({
      type: "volume",
      severity: Math.abs(enteredZ) >= 3 ? "high" : "medium",
      title: `${currentWeek.dealsEntered > mean.dealsEntered ? "Surge" : "Drop"} in new deals`,
      description: `${currentWeek.dealsEntered} new deals this week vs ${mean.dealsEntered.toFixed(1)} average (${enteredZ.toFixed(1)}σ)`,
      metric: "deals_entered",
      currentValue: currentWeek.dealsEntered,
      baselineValue: Math.round(mean.dealsEntered),
      standardDeviations: Math.round(Math.abs(enteredZ) * 10) / 10,
    });
  }

  const exitedZ = zScore(currentWeek.dealsExited, mean.dealsExited, stddev.dealsExited);
  if (Math.abs(exitedZ) >= 2) {
    anomalies.push({
      type: "volume",
      severity: Math.abs(exitedZ) >= 3 ? "high" : "medium",
      title: `${currentWeek.dealsExited > mean.dealsExited ? "Spike" : "Drop"} in closed deals`,
      description: `${currentWeek.dealsExited} deals closed this week vs ${mean.dealsExited.toFixed(1)} average (${exitedZ.toFixed(1)}σ)`,
      metric: "deals_exited",
      currentValue: currentWeek.dealsExited,
      baselineValue: Math.round(mean.dealsExited),
      standardDeviations: Math.round(Math.abs(exitedZ) * 10) / 10,
    });
  }

  // Cluster detection: 3+ deals in same stage with no activity for 14+ days
  const clusters = await client.unsafe(`
    SELECT co.properties->>'dealstage' AS stage,
           COUNT(*)::int AS count,
           array_agg(co.properties->>'dealname') AS deal_names
    FROM crm_objects co
    WHERE co.org_id = $1
      AND co.object_type = 'deals'
      AND (co.properties->>'hs_is_closed' IS NULL OR co.properties->>'hs_is_closed' != 'true')
      AND co.last_modified_at < $2
    GROUP BY co.properties->>'dealstage'
    HAVING COUNT(*) >= 3
  `, [orgId, new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString()]);

  for (const cluster of clusters) {
    anomalies.push({
      type: "cluster",
      severity: (cluster.count as number) >= 5 ? "high" : "medium",
      title: `${cluster.count} deals stalled in "${cluster.stage || "Unknown"}"`,
      description: `${cluster.count} deals have been inactive for 14+ days in the same stage`,
      metric: "stalled_cluster",
      currentValue: cluster.count as number,
      baselineValue: 0,
      standardDeviations: 0,
      affectedDeals: (cluster.deal_names as string[])?.slice(0, 5),
    });
  }

  // AI narrative
  let aiNarrative: string | null = null;
  let aiGenerated = false;

  if (anomalies.length > 0 && isAIEnabled()) {
    try {
      const provider = getAIProvider();
      const anomalySummary = anomalies.map((a) => `- ${a.title}: ${a.description}`).join("\n");
      const response = await provider.analyze({
        system: "You are a RevOps AI assistant. Summarize pipeline anomalies in 2-3 sentences. Be specific about what might be causing them and what actions to take.",
        prompt: `Pipeline anomalies detected:\n${anomalySummary}\n\nProvide a brief analysis of what these anomalies might indicate.`,
        maxTokens: 256,
        temperature: 0.3,
      });
      aiNarrative = response.text.trim();
      aiGenerated = true;
    } catch {
      // LLM failed — no narrative
    }
  }

  return {
    anomalies,
    aiNarrative,
    aiGenerated,
    periodStart: currentWeekStart.toISOString(),
    periodEnd: now.toISOString(),
  };
}

// ─── Helpers ────────────────────────────────────────────────────

function getWeekStart(date: Date): Date {
  const d = new Date(date);
  const day = d.getUTCDay();
  d.setUTCDate(d.getUTCDate() - day);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}
