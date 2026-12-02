/**
 * Stage Velocity Engine
 *
 * Computes average time deals spend in each pipeline stage using the
 * deal_stage_history table, which stores actual HubSpot stage transitions.
 *
 * Data source: deal_stage_history rows, ordered by changed_at per deal.
 *   deal_stage_history.days_in_previous_stage is written as NULL at insert
 *   time (see src/lib/sync/engine.ts) and never backfilled, so it cannot be
 *   trusted. Instead, stage duration is derived at query time via a LAG()
 *   window function: for each row, the "days in from_stage_id" is the gap
 *   between this transition's changed_at and the deal's previous transition
 *   (or, for a deal's first recorded transition, we have no prior timestamp
 *   to measure from, so that row is excluded from averages).
 *
 * Validation: a RevOps lead manually tracks a few strategic deals and knows
 * how long they've been in each stage. She'll cross-check those specific deals
 * against what the platform shows.
 *
 * Benchmark: 12-month rolling average for this org's data.
 * Status thresholds (configurable):
 *   - On-track: current ≤ benchmark × 1.2
 *   - Slow: benchmark × 1.2 < current ≤ benchmark × 1.5
 *   - Stuck: current > benchmark × 1.5
 */

import { client } from "@/lib/db";

export interface StageVelocityRow {
  stageId: string;
  stageLabel: string;
  avgDays: number;        // current period average (all-time or filtered)
  benchmarkDays: number;  // 12-month rolling average (as baseline)
  dealCount: number;      // number of transitions used to compute avgDays
  status: "on-track" | "slow" | "stuck";
}

export interface DealTimeInStage {
  dealHubspotId: string;
  dealName: string | null;
  ownerId: string | null;
  currentStageId: string;
  currentStageLabel: string;
  daysInCurrentStage: number;
  benchmarkDays: number | null;
  /** e.g. "2.6x slower than average" */
  comparisonLabel: string | null;
}

export interface SalesCycleTrend {
  month: string; // "YYYY-MM"
  avgDays: number;
  dealCount: number;
}

export interface RepVelocity {
  ownerId: string;
  avgSalesCycleDays: number;
  dealCount: number;
}

export interface StageVelocityResult {
  stages: StageVelocityRow[];
  /** avg time from createdate to closedate for closed-won deals, by month */
  salesCycleTrend: SalesCycleTrend[];
  /** per-rep avg sales cycle */
  byRep: RepVelocity[];
  /** open deals with time-in-current-stage > threshold */
  stuckDeals: DealTimeInStage[];
}

export interface StageVelocityInput {
  orgId: string;
  /** Multiplier for "slow" threshold. Default 1.2 */
  slowThreshold?: number;
  /** Multiplier for "stuck" threshold. Default 1.5 */
  stuckThreshold?: number;
  pipeline?: string;
}

/**
 * Get the 12-month rolling average days-in-stage per stage for an org.
 * Shared benchmark source for stage velocity, deal health scoring, and
 * pipeline risk flagging — one definition of "how long is normal for this stage".
 */
export async function getStageBenchmarks(
  orgId: string,
  pipeline?: string
): Promise<Record<string, number>> {
  const twelveMonthsAgo = new Date();
  twelveMonthsAgo.setFullYear(twelveMonthsAgo.getFullYear() - 1);

  const benchmarkParams: string[] = [orgId, twelveMonthsAgo.toISOString()];
  let benchmarkPipelineWhere = "";
  if (pipeline) {
    benchmarkPipelineWhere = " AND pipeline_id = $3";
    benchmarkParams.push(pipeline);
  }

  // days_in_previous_stage is never populated at write time (see
  // src/lib/sync/engine.ts), so duration is derived here via LAG() over each
  // deal's transition history: days spent in from_stage_id is the gap
  // between this transition and the deal's prior transition.
  const benchmarkRows = await client.unsafe<Array<{
    from_stage_id: string;
    benchmark_days: string;
  }>>(
    `WITH durations AS (
      SELECT
        from_stage_id,
        pipeline_id,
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
      AND changed_at >= $2
      ${benchmarkPipelineWhere}
    GROUP BY from_stage_id`,
    benchmarkParams
  );

  const benchmarkMap: Record<string, number> = {};
  for (const r of benchmarkRows) {
    benchmarkMap[r.from_stage_id] = Math.round(Number(r.benchmark_days) || 0);
  }
  return benchmarkMap;
}

export async function computeStageVelocity(input: StageVelocityInput): Promise<StageVelocityResult> {
  const slowThreshold = input.slowThreshold ?? 1.2;
  const stuckThreshold = input.stuckThreshold ?? 1.5;

  const params: (string)[] = [input.orgId];
  let pipelineWhere = "";
  if (input.pipeline) {
    pipelineWhere = " AND pipeline_id = $2";
    params.push(input.pipeline);
  }

  // ─── Stage averages + benchmarks ────────────────────────────
  // All-time average per stage (from fromStageId — days the deal spent there).
  // days_in_previous_stage is never populated at write time, so duration is
  // derived via LAG() over each deal's transition history (see
  // getStageBenchmarks above for the same pattern).
  const stageRows = await client.unsafe<Array<{
    from_stage_id: string;
    from_stage_label: string | null;
    avg_days: string;
    deal_count: string;
  }>>(
    `WITH durations AS (
      SELECT
        from_stage_id,
        from_stage_label,
        pipeline_id,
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
      MAX(from_stage_label) AS from_stage_label,
      AVG(days_in_stage) AS avg_days,
      COUNT(*) AS deal_count
    FROM durations
    WHERE days_in_stage IS NOT NULL
      AND days_in_stage >= 0
      ${pipelineWhere}
    GROUP BY from_stage_id
    ORDER BY avg_days DESC`,
    params
  );

  const benchmarkMap = await getStageBenchmarks(input.orgId, input.pipeline);

  const stages: StageVelocityRow[] = stageRows.map((r) => {
    const avgDays = Math.round(Number(r.avg_days) || 0);
    const benchmarkDays = benchmarkMap[r.from_stage_id] ?? avgDays; // fallback to all-time avg
    const ratio = benchmarkDays > 0 ? avgDays / benchmarkDays : 1;
    const status: StageVelocityRow["status"] =
      ratio <= slowThreshold ? "on-track" : ratio <= stuckThreshold ? "slow" : "stuck";

    return {
      stageId: r.from_stage_id,
      stageLabel: r.from_stage_label ?? r.from_stage_id,
      avgDays,
      benchmarkDays,
      dealCount: Number(r.deal_count) || 0,
      status,
    };
  });

  // ─── Sales cycle trend (closed-won, by month) ─────────────────
  const trendRows = await client.unsafe<Array<{
    month: string;
    avg_days: string;
    deal_count: string;
  }>>(
    `SELECT
      TO_CHAR((properties->>'closedate')::timestamp, 'YYYY-MM') AS month,
      AVG(
        EXTRACT(EPOCH FROM (
          (properties->>'closedate')::timestamp - (properties->>'createdate')::timestamp
        )) / 86400.0
      ) AS avg_days,
      COUNT(*) AS deal_count
    FROM crm_objects
    WHERE org_id = $1
      AND object_type = 'deals'
      AND properties->>'hs_is_closed_won' = 'true'
      AND properties->>'closedate' IS NOT NULL
      AND properties->>'createdate' IS NOT NULL
      AND (properties->>'closedate')::timestamp >= NOW() - INTERVAL '12 months'
    GROUP BY month
    ORDER BY month ASC`,
    [input.orgId]
  );

  const salesCycleTrend: SalesCycleTrend[] = trendRows.map((r) => ({
    month: r.month,
    avgDays: Math.round(Number(r.avg_days) || 0),
    dealCount: Number(r.deal_count) || 0,
  }));

  // ─── Per-rep average sales cycle ──────────────────────────────
  const repRows = await client.unsafe<Array<{
    owner_id: string | null;
    avg_days: string;
    deal_count: string;
  }>>(
    `SELECT
      properties->>'hubspot_owner_id' AS owner_id,
      AVG(
        EXTRACT(EPOCH FROM (
          (properties->>'closedate')::timestamp - (properties->>'createdate')::timestamp
        )) / 86400.0
      ) AS avg_days,
      COUNT(*) AS deal_count
    FROM crm_objects
    WHERE org_id = $1
      AND object_type = 'deals'
      AND properties->>'hs_is_closed_won' = 'true'
      AND properties->>'closedate' IS NOT NULL
      AND properties->>'createdate' IS NOT NULL
    GROUP BY owner_id`,
    [input.orgId]
  );

  const byRep: RepVelocity[] = repRows.map((r) => ({
    ownerId: r.owner_id ?? "unknown",
    avgSalesCycleDays: Math.round(Number(r.avg_days) || 0),
    dealCount: Number(r.deal_count) || 0,
  }));

  // ─── Stuck deals (open deals with time-in-current-stage > 2× benchmark) ──
  // For each open deal, find the last stage transition and compute days since then
  const stuckRows = await client.unsafe<Array<{
    deal_hubspot_id: string;
    to_stage_id: string;
    to_stage_label: string | null;
    changed_at: string;
  }>>(
    `SELECT DISTINCT ON (deal_hubspot_id)
      deal_hubspot_id,
      to_stage_id,
      to_stage_label,
      changed_at
    FROM deal_stage_history
    WHERE org_id = $1
      ${pipelineWhere}
    ORDER BY deal_hubspot_id, changed_at DESC`,
    params
  );

  // Cross-reference with open deals to get only currently open ones,
  // and fetch deal name + owner for display in stuck deals cards.
  const openDealIds = new Set<string>();
  const dealMeta = new Map<string, { dealName: string | null; ownerId: string | null }>();
  if (stuckRows.length > 0) {
    const openRows = await client.unsafe<Array<{
      hubspot_id: string;
      deal_name: string | null;
      owner_id: string | null;
    }>>(
      `SELECT
        hubspot_id,
        properties->>'dealname' AS deal_name,
        properties->>'hubspot_owner_id' AS owner_id
      FROM crm_objects
      WHERE org_id = $1
        AND object_type = 'deals'
        AND (properties->>'hs_is_closed' IS NULL OR properties->>'hs_is_closed' != 'true')`,
      [input.orgId]
    );
    for (const r of openRows) {
      openDealIds.add(r.hubspot_id);
      dealMeta.set(r.hubspot_id, { dealName: r.deal_name, ownerId: r.owner_id });
    }
  }

  const stuckDeals: DealTimeInStage[] = [];
  for (const r of stuckRows) {
    if (!openDealIds.has(r.deal_hubspot_id)) continue;
    const changedAt = new Date(r.changed_at);
    const daysInCurrentStage = Math.round(
      (Date.now() - changedAt.getTime()) / (1000 * 60 * 60 * 24)
    );
    const benchmarkDays = benchmarkMap[r.to_stage_id] ?? null;
    const threshold = benchmarkDays !== null ? benchmarkDays * stuckThreshold : null;

    if (threshold !== null && daysInCurrentStage > threshold) {
      const multiplier = benchmarkDays! > 0 ? daysInCurrentStage / benchmarkDays! : null;
      const meta = dealMeta.get(r.deal_hubspot_id);
      stuckDeals.push({
        dealHubspotId: r.deal_hubspot_id,
        dealName: meta?.dealName ?? null,
        ownerId: meta?.ownerId ?? null,
        currentStageId: r.to_stage_id,
        currentStageLabel: r.to_stage_label ?? r.to_stage_id,
        daysInCurrentStage,
        benchmarkDays,
        comparisonLabel:
          multiplier !== null
            ? `${multiplier.toFixed(1)}× the team average (${benchmarkDays}d)`
            : null,
      });
    }
  }

  // Sort stuck deals by daysInCurrentStage descending
  stuckDeals.sort((a, b) => b.daysInCurrentStage - a.daysInCurrentStage);

  return { stages, salesCycleTrend, byRep, stuckDeals };
}

/**
 * Get time-in-current-stage for a specific deal.
 * Used by the deal drawer to show how long a deal has been in its current stage.
 */
export async function getDealTimeInStage(
  orgId: string,
  dealHubspotId: string,
  benchmarkMap: Record<string, number>
): Promise<DealTimeInStage | null> {
  const rows = await client.unsafe<Array<{
    to_stage_id: string;
    to_stage_label: string | null;
    changed_at: string;
  }>>(
    `SELECT to_stage_id, to_stage_label, changed_at
    FROM deal_stage_history
    WHERE org_id = $1 AND deal_hubspot_id = $2
    ORDER BY changed_at DESC
    LIMIT 1`,
    [orgId, dealHubspotId]
  );

  if (rows.length === 0) return null;

  const r = rows[0];
  const changedAt = new Date(r.changed_at);
  const daysInCurrentStage = Math.round(
    (Date.now() - changedAt.getTime()) / (1000 * 60 * 60 * 24)
  );
  const benchmarkDays = benchmarkMap[r.to_stage_id] ?? null;
  const multiplier = benchmarkDays !== null && benchmarkDays > 0
    ? daysInCurrentStage / benchmarkDays
    : null;

  return {
    dealHubspotId,
    dealName: null,
    ownerId: null,
    currentStageId: r.to_stage_id,
    currentStageLabel: r.to_stage_label ?? r.to_stage_id,
    daysInCurrentStage,
    benchmarkDays,
    comparisonLabel:
      multiplier !== null
        ? `${multiplier.toFixed(1)}× the team average (${benchmarkDays}d)`
        : null,
  };
}
