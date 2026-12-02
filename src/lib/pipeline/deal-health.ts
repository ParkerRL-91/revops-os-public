/**
 * Deal Health Scoring Engine
 *
 * Computes a 0-100 composite health score for each open deal from 5 weighted factors:
 *   1. Stage Age (25%) — days in current stage vs team benchmark
 *   2. Activity Recency (25%) — days since last activity
 *   3. Close Date Stability (20%) — number of times close date was pushed
 *   4. Contact Engagement (20%) — number of associated contacts
 *   5. Stage Momentum (10%) — forward/backward/static stage movement
 *
 * All scoring functions are pure — DB queries are separated so the scoring
 * logic can be unit-tested without database access.
 */

import { client } from "@/lib/db";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";
import { computeRiskVerdict, type RiskVerdict } from "./risk-verdict";

// ─── Types ────────────────────────────────────────────────────────

export interface HealthComponent {
  name: string;
  weight: number;
  score: number;         // 0-100
  weightedScore: number; // score * weight
  evidence: string;      // human-readable explanation
}

export interface DealHealthScore {
  dealHubspotId: string;
  dealName: string;
  amount: number;
  stage: string;
  stageLabel: string;
  ownerId: string | null;
  score: number; // 0-100 composite
  rating: "green" | "amber" | "red";
  daysInStage: number | null; // null = no deal_stage_history row yet (unknown, not 0)
  lastActivityDate: string | null;
  components: HealthComponent[];
  /** Canonical at-risk verdict (P2.1) — the headline "is this deal at risk" answer. */
  verdict: RiskVerdict;
}

export interface StageBenchmarks {
  [stageId: string]: number; // average days per stage
}

// ─── Pure Scoring Functions ───────────────────────────────────────

/**
 * Stage Age (25%): days in current stage vs team benchmark.
 * Score 100 if <= benchmark, linearly decreasing to 0 at 3x benchmark.
 *
 * `daysInStage: null` means the deal has no `deal_stage_history` row yet
 * (unknown, not "just changed stage"). Scored as neutral (50),
 * matching the "unknown risk" treatment used elsewhere for missing signals
 * (e.g. scoreActivityRecency's null handling), rather than the false-positive
 * 100 a 0-day fallback would produce.
 */
export function scoreStageAge(daysInStage: number | null, benchmarkDays: number | null): HealthComponent {
  if (daysInStage === null) {
    return {
      name: "Stage Age",
      weight: 0.25,
      score: 50,
      weightedScore: Math.round(50 * 0.25),
      evidence: "No stage history yet",
    };
  }

  const benchmark = benchmarkDays ?? 14; // fallback if no benchmark data
  let score: number;
  if (daysInStage <= benchmark) {
    score = 100;
  } else if (daysInStage >= benchmark * 3) {
    score = 0;
  } else {
    // Linear interpolation: 100 at benchmark, 0 at 3x benchmark
    score = Math.round(100 * (1 - (daysInStage - benchmark) / (benchmark * 2)));
  }

  const evidence =
    benchmarkDays !== null
      ? `${daysInStage}d in stage · benchmark: ${benchmark}d${score < 100 ? ` · ${Math.round((daysInStage / benchmark) * 10) / 10}x avg` : ""}`
      : `${daysInStage}d in stage · no benchmark data`;

  return {
    name: "Stage Age",
    weight: 0.25,
    score,
    weightedScore: Math.round(score * 0.25),
    evidence,
  };
}

/**
 * Activity Recency (25%): days since last activity.
 * 100 if <=7d, 75 at 14d, 50 at 21d, 25 at 30d, 0 at 45+d.
 */
export function scoreActivityRecency(daysSinceActivity: number | null): HealthComponent {
  const days = daysSinceActivity ?? 30; // missing = assume 30 days (concerning)
  let score: number;
  if (days <= 7) score = 100;
  else if (days <= 14) score = 75;
  else if (days <= 21) score = 50;
  else if (days <= 30) score = 25;
  else if (days <= 45) score = Math.round(25 * (1 - (days - 30) / 15));
  else score = 0;

  const evidence =
    daysSinceActivity !== null
      ? `Last activity: ${days}d ago`
      : "No activity date available";

  return {
    name: "Activity Recency",
    weight: 0.25,
    score,
    weightedScore: Math.round(score * 0.25),
    evidence,
  };
}

/**
 * Close Date Stability (20%): number of times close date was pushed.
 * 100 for 0 pushes, 75 for 1, 50 for 2, 25 for 3, 0 for 4+.
 */
export function scoreCloseDateStability(pushCount: number): HealthComponent {
  const scoreMap: Record<number, number> = { 0: 100, 1: 75, 2: 50, 3: 25 };
  const score = pushCount >= 4 ? 0 : (scoreMap[pushCount] ?? 0);

  const evidence =
    pushCount === 0
      ? "Close date never changed"
      : `Close date pushed ${pushCount} time${pushCount !== 1 ? "s" : ""}`;

  return {
    name: "Close Date Stability",
    weight: 0.20,
    score,
    weightedScore: Math.round(score * 0.20),
    evidence,
  };
}

/**
 * Contact Engagement (20%): number of associated contacts.
 * 100 for 3+, 75 for 2, 50 for 1, 25 for 0.
 */
export function scoreContactEngagement(contactCount: number): HealthComponent {
  let score: number;
  if (contactCount >= 3) score = 100;
  else if (contactCount === 2) score = 75;
  else if (contactCount === 1) score = 50;
  else score = 25;

  const evidence =
    contactCount === 0
      ? "No contacts associated"
      : `${contactCount} contact${contactCount !== 1 ? "s" : ""} associated`;

  return {
    name: "Contact Engagement",
    weight: 0.20,
    score,
    weightedScore: Math.round(score * 0.20),
    evidence,
  };
}

/**
 * Stage Momentum (10%): recent stage movement direction.
 * 100 if advanced forward, 50 if unchanged, 0 if moved backward.
 */
export function scoreStageMomentum(momentum: "forward" | "static" | "backward"): HealthComponent {
  const score = momentum === "forward" ? 100 : momentum === "static" ? 50 : 0;

  const labels: Record<string, string> = {
    forward: "Advanced stages recently",
    static: "No stage change recorded",
    backward: "Moved backward to earlier stage",
  };

  return {
    name: "Stage Momentum",
    weight: 0.10,
    score,
    weightedScore: Math.round(score * 0.10),
    evidence: labels[momentum],
  };
}

/**
 * Compose all 5 components into a single deal health score.
 */
export function compositeScore(components: HealthComponent[]): number {
  return Math.min(100, Math.max(0, components.reduce((sum, c) => sum + c.weightedScore, 0)));
}

export function healthRating(score: number): "green" | "amber" | "red" {
  if (score >= 70) return "green";
  if (score >= 40) return "amber";
  return "red";
}

// ─── Database-backed Pipeline Scoring ─────────────────────────────

interface RawDeal {
  hubspot_id: string;
  deal_name: string | null;
  amount: string | null;
  stage_id: string | null;
  owner_id: string | null;
  last_activity: string | null;
  close_date: string | null;
}

export interface ScorePipelineFilters {
  pipeline?: string;
  owner?: string;
  closeDateFrom?: string;
  closeDateTo?: string;
  createDateFrom?: string;
  createDateTo?: string;
}

/**
 * Score all open deals for an org and return sorted by score ascending (worst first).
 * Optional filters match the Pipeline page's filter bar (pipeline/owner/close date/create date).
 */
export async function scorePipeline(
  orgId: string,
  filters: ScorePipelineFilters = {}
): Promise<DealHealthScore[]> {
  // 1. Fetch all open deals
  const extraWhere: string[] = [];
  const params: (string | number)[] = [orgId];
  let paramIdx = 2;

  if (filters.pipeline) {
    extraWhere.push(`properties->>'pipeline' = $${paramIdx}`);
    params.push(filters.pipeline);
    paramIdx++;
  }
  if (filters.owner) {
    extraWhere.push(`properties->>'hubspot_owner_id' = $${paramIdx}`);
    params.push(filters.owner);
    paramIdx++;
  }
  if (filters.closeDateFrom) {
    extraWhere.push(`(properties->>'closedate')::timestamptz >= $${paramIdx}::timestamptz`);
    params.push(filters.closeDateFrom);
    paramIdx++;
  }
  if (filters.closeDateTo) {
    extraWhere.push(`(properties->>'closedate')::timestamptz <= $${paramIdx}::timestamptz`);
    params.push(filters.closeDateTo);
    paramIdx++;
  }
  if (filters.createDateFrom) {
    extraWhere.push(`(properties->>'createdate')::timestamptz >= $${paramIdx}::timestamptz`);
    params.push(filters.createDateFrom);
    paramIdx++;
  }
  if (filters.createDateTo) {
    extraWhere.push(`(properties->>'createdate')::timestamptz <= $${paramIdx}::timestamptz`);
    params.push(filters.createDateTo);
    paramIdx++;
  }
  const extraClause = extraWhere.length > 0 ? ` AND ${extraWhere.join(" AND ")}` : "";

  const deals = await client.unsafe<RawDeal[]>(
    `SELECT
      hubspot_id,
      properties->>'dealname' AS deal_name,
      (${dealAmountHomeCurrencySql()})::text AS amount,
      properties->>'dealstage' AS stage_id,
      properties->>'hubspot_owner_id' AS owner_id,
      COALESCE(
        properties->>'hs_last_activity_date',
        properties->>'notes_last_updated',
        last_modified_at::text
      ) AS last_activity,
      properties->>'closedate' AS close_date
    FROM crm_objects
    WHERE org_id = $1
      AND object_type = 'deals'
      AND (properties->>'hs_is_closed' IS NULL OR properties->>'hs_is_closed' != 'true')${extraClause}`,
    params
  );

  if (deals.length === 0) return [];

  // 2. Stage benchmarks (12-month rolling average per stage).
  // days_in_previous_stage is never populated at write time (see
  // src/lib/sync/engine.ts), so duration is derived via LAG() over each
  // deal's transition history — same approach as getStageBenchmarks in
  // stage-velocity.ts, which is the shared definition of "benchmark days".
  const benchmarkRows = await client.unsafe<Array<{ from_stage_id: string; benchmark_days: string }>>(
    `WITH durations AS (
      SELECT
        from_stage_id,
        changed_at,
        EXTRACT(EPOCH FROM (
          changed_at - LAG(changed_at) OVER (
            PARTITION BY deal_hubspot_id ORDER BY changed_at
          )
        )) / 86400.0 AS days_in_stage
      FROM deal_stage_history
      WHERE org_id = $1
        AND from_stage_id IS NOT NULL
    )
    SELECT
      from_stage_id,
      AVG(days_in_stage) AS benchmark_days
    FROM durations
    WHERE days_in_stage IS NOT NULL
      AND days_in_stage >= 0
      AND changed_at >= NOW() - INTERVAL '12 months'
    GROUP BY from_stage_id`,
    [orgId]
  );
  const benchmarks: StageBenchmarks = {};
  for (const r of benchmarkRows) {
    benchmarks[r.from_stage_id] = Math.round(Number(r.benchmark_days) || 0);
  }

  // 3. Stage labels
  const stageLabels = await client.unsafe<Array<{ to_stage_id: string; to_stage_label: string }>>(
    `SELECT DISTINCT ON (to_stage_id) to_stage_id, to_stage_label
    FROM deal_stage_history
    WHERE org_id = $1 AND to_stage_id IS NOT NULL
    ORDER BY to_stage_id, changed_at DESC`,
    [orgId]
  );
  const labelMap: Record<string, string> = {};
  for (const r of stageLabels) {
    labelMap[r.to_stage_id] = r.to_stage_label;
  }

  // 4. Days in current stage for each deal (last transition)
  const dealIds = deals.map((d) => d.hubspot_id);
  const stageHistoryRows = await client.unsafe<Array<{
    deal_hubspot_id: string;
    to_stage_id: string;
    changed_at: string;
  }>>(
    `SELECT DISTINCT ON (deal_hubspot_id)
      deal_hubspot_id, to_stage_id, changed_at
    FROM deal_stage_history
    WHERE org_id = $1 AND deal_hubspot_id = ANY($2)
    ORDER BY deal_hubspot_id, changed_at DESC`,
    [orgId, dealIds]
  );
  // No row in stageHistoryRows for a deal means no deal_stage_history entry
  // exists yet — left absent from the map so daysInStageMap[id] ?? null
  // below stays null (unknown), not defaulted to 0 (would read as "changed
  // stage today", a false green signal).
  const daysInStageMap: Record<string, number> = {};
  for (const r of stageHistoryRows) {
    daysInStageMap[r.deal_hubspot_id] = Math.round(
      (Date.now() - new Date(r.changed_at).getTime()) / (1000 * 60 * 60 * 24)
    );
  }

  // 5. Close date push count — count property changes where closedate was pushed later
  const pushCountRows = await client.unsafe<Array<{ hubspot_id: string; push_count: string }>>(
    `SELECT hubspot_id, COUNT(*) AS push_count
    FROM property_change_log
    WHERE org_id = $1
      AND object_type = 'deals'
      AND hubspot_id = ANY($2)
      AND property_name = 'closedate'
      AND new_value > old_value
    GROUP BY hubspot_id`,
    [orgId, dealIds]
  );
  const pushCountMap: Record<string, number> = {};
  for (const r of pushCountRows) {
    pushCountMap[r.hubspot_id] = Number(r.push_count) || 0;
  }

  // 6. Contact count per deal from crm_associations
  const contactCountRows = await client.unsafe<Array<{ from_object_id: string; contact_count: string }>>(
    `SELECT from_object_id, COUNT(*) AS contact_count
    FROM crm_associations
    WHERE org_id = $1
      AND from_object_type = 'deals'
      AND from_object_id = ANY($2)
      AND to_object_type = 'contacts'
    GROUP BY from_object_id`,
    [orgId, dealIds]
  );
  const contactCountMap: Record<string, number> = {};
  for (const r of contactCountRows) {
    contactCountMap[r.from_object_id] = Number(r.contact_count) || 0;
  }

  // 7. Stage momentum — check last 2 transitions to see if deal moved forward, backward, or static
  const momentumRows = await client.unsafe<Array<{
    deal_hubspot_id: string;
    from_stage_id: string | null;
    to_stage_id: string;
    changed_at: string;
  }>>(
    `SELECT deal_hubspot_id, from_stage_id, to_stage_id, changed_at
    FROM (
      SELECT *, ROW_NUMBER() OVER (PARTITION BY deal_hubspot_id ORDER BY changed_at DESC) AS rn
      FROM deal_stage_history
      WHERE org_id = $1 AND deal_hubspot_id = ANY($2)
    ) sub
    WHERE rn <= 2
    ORDER BY deal_hubspot_id, changed_at DESC`,
    [orgId, dealIds]
  );

  // Build momentum map: if last transition moved to a stage with higher display_order
  // we call it forward. Since we don't have display_order, we use a heuristic:
  // if from_stage_id exists and is different from to_stage_id in the most recent transition,
  // and the transition happened in the last 30 days, consider it "forward".
  // If only one transition or transition was > 30 days ago, "static".
  // If a deal's most recent from_stage_id === to_stage_id of an older transition (moved back), "backward".
  const momentumMap: Record<string, "forward" | "static" | "backward"> = {};
  const dealTransitions: Record<string, Array<{ from: string | null; to: string; at: Date }>> = {};
  for (const r of momentumRows) {
    if (!dealTransitions[r.deal_hubspot_id]) dealTransitions[r.deal_hubspot_id] = [];
    dealTransitions[r.deal_hubspot_id].push({
      from: r.from_stage_id,
      to: r.to_stage_id,
      at: new Date(r.changed_at),
    });
  }
  const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
  for (const [dealId, transitions] of Object.entries(dealTransitions)) {
    if (transitions.length === 0) {
      momentumMap[dealId] = "static";
      continue;
    }
    const latest = transitions[0];
    if (latest.at.getTime() < thirtyDaysAgo) {
      momentumMap[dealId] = "static";
      continue;
    }
    // If there are 2 transitions, check if the latest "to" matches the older "from" (backward)
    if (transitions.length >= 2) {
      const older = transitions[1];
      if (latest.to === older.from) {
        momentumMap[dealId] = "backward";
        continue;
      }
    }
    // Has a recent transition with from !== to → forward
    if (latest.from && latest.from !== latest.to) {
      momentumMap[dealId] = "forward";
    } else {
      momentumMap[dealId] = "static";
    }
  }

  // 8. Score each deal
  const results: DealHealthScore[] = [];
  for (const deal of deals) {
    const stageId = deal.stage_id ?? "";
    const daysInStage = daysInStageMap[deal.hubspot_id] ?? null;
    const benchmarkDays = benchmarks[stageId] ?? null;

    // Activity recency
    let daysSinceActivity: number | null = null;
    if (deal.last_activity) {
      const actDate = new Date(deal.last_activity);
      if (!isNaN(actDate.getTime())) {
        daysSinceActivity = Math.round((Date.now() - actDate.getTime()) / (1000 * 60 * 60 * 24));
      }
    }

    const pushCount = pushCountMap[deal.hubspot_id] ?? 0;
    const contactCount = contactCountMap[deal.hubspot_id] ?? 0;
    const momentum = momentumMap[deal.hubspot_id] ?? "static";

    const components = [
      scoreStageAge(daysInStage, benchmarkDays),
      scoreActivityRecency(daysSinceActivity),
      scoreCloseDateStability(pushCount),
      scoreContactEngagement(contactCount),
      scoreStageMomentum(momentum),
    ];

    const score = compositeScore(components);

    const closeDate = deal.close_date ? new Date(deal.close_date) : null;
    const verdict = computeRiskVerdict({
      daysInStage,
      benchmarkDays,
      closeDatePassed: !!(closeDate && closeDate.getTime() < Date.now()),
      missingCloseDate: !deal.close_date || deal.close_date.trim() === "",
      closeDatePushCount: pushCount,
      healthScore: score,
    });

    results.push({
      dealHubspotId: deal.hubspot_id,
      dealName: deal.deal_name ?? deal.hubspot_id,
      amount: Number(deal.amount) || 0,
      stage: stageId,
      stageLabel: labelMap[stageId] ?? stageId,
      ownerId: deal.owner_id,
      score,
      rating: healthRating(score),
      daysInStage,
      lastActivityDate: deal.last_activity,
      components,
      verdict,
    });
  }

  // Sort by score ascending (worst first)
  results.sort((a, b) => a.score - b.score);

  return results;
}
