/**
 * Pipeline Coverage Engine
 *
 * Computes pipeline coverage ratio = weighted pipeline ÷ remaining quota.
 * "Weighted pipeline" = sum of (deal.amount × deal probability) for open deals
 * closing within the specified period.
 *
 * Validation methodology:
 *   Open HubSpot → pipeline report → filter by close date range → "weighted amount"
 *   Divide by team quota for the quarter.
 *   If this engine's number is within 5% of that, she trusts it.
 *
 * Probability sourcing (in priority order):
 *   1. hs_deal_stage_probability stored on the deal (HubSpot sets this)
 *   2. hs_forecast_probability override on the deal
 *   3. Falls back to 0 if neither is present
 *
 * Open deals = hs_is_closed !== 'true' AND dealstage is not a closed stage.
 * Closed-won / closed-lost deals are EXCLUDED from pipeline (they're already
 * in revenue or lost — including them would inflate coverage).
 */

import { client } from "@/lib/db";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";
import { probabilityFraction } from "./probability";
import { resolvePeriod, DEFAULT_ORG_SETTINGS, type OrgSettings } from "@/lib/fiscal";
import { DEFAULT_QUOTA_CONFIG } from "@/lib/config/registry";
import type { QuotaAttainmentConfig } from "@/lib/team/attainment";

export interface CoverageResult {
  /** Weighted pipeline sum ($) — deals × probability */
  weightedPipeline: number;
  /** Raw pipeline sum ($) — deals unweighted */
  rawPipeline: number;
  /** Quota for the period ($) */
  quota: number;
  /** weightedPipeline ÷ quota, e.g. 2.4 */
  coverageRatio: number;
  /** Days remaining in the period */
  daysRemaining: number;
  /** Period string e.g. "Q2-2026" */
  period: string;
  /** Per-rep breakdown */
  byRep: RepCoverage[];
  /** Deals included in the calculation (for audit trail) */
  deals: CoverageDeal[];
  /** Total number of deals included */
  dealCount: number;
}

export interface RepCoverage {
  ownerId: string;
  weightedPipeline: number;
  rawPipeline: number;
  quota: number;
  coverageRatio: number;
  dealCount: number;
}

export interface CoverageDeal {
  hubspotId: string;
  dealName: string;
  amount: number;
  probability: number;
  weightedAmount: number;
  closeDate: string | null;
  stage: string | null;
  ownerId: string | null;
}

/**
 * Derive current quarter string from date, e.g. "Q2-2026"
 */
export function currentQuarter(date: Date = new Date()): string {
  const q = Math.ceil((date.getMonth() + 1) / 3);
  return `Q${q}-${date.getFullYear()}`;
}

/**
 * Returns start and end dates for a period string — "Q{N}-{YYYY}"
 * (quarterly), "{Mon}-{YYYY}" (monthly), or "{YYYY}" (yearly) — via the
 * fiscal-aware unified period service (see
 * src/lib/fiscal.ts resolvePeriod). This is the fix for the cadence
 * mismatch: before this change, only "Q{N}-{YYYY}" was understood here, so a
 * monthly or yearly quota's period string always fell through to "Fallback
 * to current quarter" and coverage silently used the wrong window. The
 * fallback is retained only for a genuinely unparseable string (never a
 * cadence this module now understands).
 */
export function periodBounds(
  period: string,
  orgSettings: OrgSettings = DEFAULT_ORG_SETTINGS
): { start: Date; end: Date } {
  const resolved = resolvePeriod(period, orgSettings);
  if (!resolved) {
    // Fallback to current quarter — only reached for a genuinely
    // unparseable string, not for any cadence resolvePeriod understands.
    return periodBounds(currentQuarter(), orgSettings);
  }
  const [sy, sm, sd] = resolved.start.split("-").map(Number);
  const [ey, em, ed] = resolved.end.split("-").map(Number);
  const start = new Date(sy, sm - 1, sd);
  const end = new Date(ey, em - 1, ed);
  end.setHours(23, 59, 59, 999);
  return { start, end };
}

export interface CoverageEngineInput {
  orgId: string;
  period?: string; // defaults to current quarter
  /** Override quota (used when caller already has it) */
  teamQuota?: number;
  /** Per-rep quotas keyed by ownerId */
  repQuotas?: Record<string, number>;
  /** Org fiscal settings — defaults reproduce calendar-quarter behavior. */
  orgSettings?: OrgSettings;
  /** Resolved quotaConfig — defaults reproduce today's all-pipelines scope. */
  quotaConfig?: QuotaAttainmentConfig;
}

export async function computeCoverage(input: CoverageEngineInput): Promise<CoverageResult> {
  const orgSettings = input.orgSettings ?? DEFAULT_ORG_SETTINGS;
  const quotaConfig = input.quotaConfig ?? DEFAULT_QUOTA_CONFIG;
  const period = input.period ?? currentQuarter();
  const { start, end } = periodBounds(period, orgSettings);
  const pipelineScope = quotaConfig.pipelineScope ?? [];

  const daysRemaining = Math.max(
    0,
    Math.ceil((end.getTime() - Date.now()) / (1000 * 60 * 60 * 24))
  );

  // Fetch open deals closing within the period
  // Exclude closed-won (hs_is_closed = true) and closed-lost (dealstage ending in 'closedlost')
  const rows = await client.unsafe<
    Array<{
      hubspot_id: string;
      deal_name: string;
      amount: string | null;
      probability: string | null;
      forecast_probability: string | null;
      close_date: string | null;
      stage: string | null;
      owner_id: string | null;
    }>
  >(
    `SELECT
      hubspot_id,
      properties->>'dealname' AS deal_name,
      (${dealAmountHomeCurrencySql()})::text AS amount,
      properties->>'hs_deal_stage_probability' AS probability,
      properties->>'hs_forecast_probability' AS forecast_probability,
      properties->>'closedate' AS close_date,
      properties->>'dealstage' AS stage,
      properties->>'hubspot_owner_id' AS owner_id
    FROM crm_objects
    WHERE object_type = 'deals'
      AND org_id = $1
      AND (properties->>'hs_is_closed' IS NULL OR properties->>'hs_is_closed' != 'true')
      AND properties->>'closedate' IS NOT NULL
      AND (properties->>'closedate')::date >= $2
      AND (properties->>'closedate')::date <= $3${pipelineScope.length > 0 ? " AND properties->>'pipeline' = ANY($4)" : ""}`,
    pipelineScope.length > 0
      ? [input.orgId, start.toISOString().slice(0, 10), end.toISOString().slice(0, 10), pipelineScope]
      : [input.orgId, start.toISOString().slice(0, 10), end.toISOString().slice(0, 10)]
  );

  const deals: CoverageDeal[] = [];
  let weightedTotal = 0;
  let rawTotal = 0;

  // Per-rep aggregation
  const repMap: Record<string, { weighted: number; raw: number; count: number }> = {};

  for (const row of rows) {
    const amount = parseFloat(row.amount ?? "0") || 0;
    // Probability: prefer hs_deal_stage_probability, fallback to hs_forecast_probability.
    // HubSpot stores 0-1 fractions; probabilityFraction tolerates 0-100 values too.
    const prob =
      row.probability !== null && row.probability !== ""
        ? probabilityFraction(parseFloat(row.probability))
        : row.forecast_probability !== null && row.forecast_probability !== ""
        ? probabilityFraction(parseFloat(row.forecast_probability))
        : 0;

    const weighted = amount * prob;

    deals.push({
      hubspotId: row.hubspot_id,
      dealName: row.deal_name ?? "Untitled Deal",
      amount,
      probability: prob * 100,
      weightedAmount: weighted,
      closeDate: row.close_date,
      stage: row.stage,
      ownerId: row.owner_id,
    });

    weightedTotal += weighted;
    rawTotal += amount;

    const ownerId = row.owner_id ?? "unknown";
    if (!repMap[ownerId]) repMap[ownerId] = { weighted: 0, raw: 0, count: 0 };
    repMap[ownerId].weighted += weighted;
    repMap[ownerId].raw += amount;
    repMap[ownerId].count += 1;
  }

  const teamQuota = input.teamQuota ?? 0;
  const coverageRatio = teamQuota > 0 ? weightedTotal / teamQuota : 0;

  const byRep: RepCoverage[] = Object.entries(repMap).map(([ownerId, agg]) => {
    const repQuota = input.repQuotas?.[ownerId] ?? 0;
    return {
      ownerId,
      weightedPipeline: agg.weighted,
      rawPipeline: agg.raw,
      quota: repQuota,
      coverageRatio: repQuota > 0 ? agg.weighted / repQuota : 0,
      dealCount: agg.count,
    };
  });

  return {
    weightedPipeline: weightedTotal,
    rawPipeline: rawTotal,
    quota: teamQuota,
    coverageRatio,
    daysRemaining,
    period,
    byRep,
    deals,
    dealCount: deals.length,
  };
}
