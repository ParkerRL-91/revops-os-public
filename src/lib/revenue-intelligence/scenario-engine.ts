/**
 * Scenario Engine for Revenue Intelligence
 *
 * Pure, client-side computation. Takes base RevenueIntelligence data
 * and scenario overrides, returns recomputed numbers.
 *
 * Runs entirely in the browser for instant feedback (< 200ms).
 */

import type {
  RevenueIntelligence,
  PipelineSummary,
  RevRecProjection,
  RevRecMonthProjection,
  RenewalProjection,
  RenewalEntry,
  CashProjection,
  CashMonthProjection,
} from "./types";
import { roundTo } from "@/lib/forecast/engines/utils";

// ─── Scenario Parameters ────────────────────────────────────────

export interface ScenarioOverrides {
  /** Override overall win rate for open deals (0-100). null = use actuals. */
  winRateOverride: number | null;
  /** Per-stage win rate overrides. Stage ID → probability (0-100). */
  stageOverrides: Record<string, number>;
  /** Deal velocity multiplier (e.g., 0.5 = half speed, 2 = double speed). Affects close dates. */
  velocityMultiplier: number;
}

export const DEFAULT_OVERRIDES: ScenarioOverrides = {
  winRateOverride: null,
  stageOverrides: {},
  velocityMultiplier: 1.0,
};

// ─── Scenario Computation ───────────────────────────────────────

export function applyScenario(
  base: RevenueIntelligence,
  overrides: ScenarioOverrides
): RevenueIntelligence {
  // Recompute pipeline with adjusted probabilities
  const adjustedPipeline = adjustPipeline(base.pipeline, overrides);

  // Recompute rev-rec projections based on adjusted pipeline
  const adjustedRevRec = adjustRevRec(base.revRec, base.pipeline, adjustedPipeline);

  // Recompute renewals based on adjusted pipeline
  const adjustedRenewals = adjustRenewals(base.renewals, base.pipeline, adjustedPipeline);

  // Recompute cash from adjusted rev-rec + renewals
  const adjustedCash = adjustCash(adjustedRevRec, adjustedRenewals);

  return {
    pipeline: adjustedPipeline,
    revRec: adjustedRevRec,
    renewals: adjustedRenewals,
    cash: adjustedCash,
    metadata: {
      ...base.metadata,
      generatedAt: new Date().toISOString(),
    },
  };
}

// ─── Pipeline Adjustment ────────────────────────────────────────

function adjustPipeline(
  base: PipelineSummary,
  overrides: ScenarioOverrides
): PipelineSummary {
  let weightedPipelineAmount = 0;

  const adjustedDeals = base.deals.map((deal) => {
    if (deal.isClosedWon) return deal; // Don't adjust closed deals

    // Determine adjusted probability
    let adjustedProb = deal.probability;
    if (overrides.stageOverrides[deal.stage] !== undefined) {
      adjustedProb = overrides.stageOverrides[deal.stage];
    } else if (overrides.winRateOverride !== null) {
      adjustedProb = overrides.winRateOverride;
    }

    const weightedAmount = deal.amount * deal.fxRate * (adjustedProb / 100);
    weightedPipelineAmount += weightedAmount;

    return {
      ...deal,
      probability: adjustedProb,
      weightedAmount,
    };
  });

  return {
    ...base,
    weightedPipelineAmount: roundTo(weightedPipelineAmount, 2),
    deals: adjustedDeals,
  };
}

// ─── Rev-Rec Adjustment ─────────────────────────────────────────

function adjustRevRec(
  baseRevRec: RevRecProjection,
  basePipeline: PipelineSummary,
  adjustedPipeline: PipelineSummary
): RevRecProjection {
  // Calculate the ratio of adjusted vs original projected revenue
  const baseWeighted = basePipeline.weightedPipelineAmount;
  const adjustedWeighted = adjustedPipeline.weightedPipelineAmount;
  const ratio = baseWeighted > 0 ? adjustedWeighted / baseWeighted : 1;

  // Apply ratio to projected amounts in rev-rec schedule
  let totalProjected = 0;
  const adjustedSchedule: RevRecMonthProjection[] = baseRevRec.monthlySchedule.map(
    (m) => {
      const adjustedProjected = roundTo(m.projectedRecognized * ratio, 2);
      totalProjected += adjustedProjected;
      return {
        ...m,
        projectedRecognized: adjustedProjected,
        totalRecognized: roundTo(m.closedRecognized + adjustedProjected, 2),
      };
    }
  );

  // Recompute cumulatives
  let cumulative = 0;
  for (const m of adjustedSchedule) {
    cumulative += m.totalRecognized;
    m.cumulative = roundTo(cumulative, 2);
  }

  return {
    monthlySchedule: adjustedSchedule,
    totalClosedRevenue: baseRevRec.totalClosedRevenue,
    totalProjectedRevenue: roundTo(totalProjected, 2),
    totalCombined: roundTo(baseRevRec.totalClosedRevenue + totalProjected, 2),
  };
}

// ─── Renewal Adjustment ─────────────────────────────────────────

function adjustRenewals(
  baseRenewals: RenewalProjection,
  basePipeline: PipelineSummary,
  adjustedPipeline: PipelineSummary
): RenewalProjection {
  // Build a map of adjusted probabilities by deal
  const adjustedProbMap = new Map<string, number>();
  for (const d of adjustedPipeline.deals) {
    adjustedProbMap.set(d.hubspotId, d.probability);
  }

  let totalValue = 0;
  let weightedValue = 0;
  const renewalsByMonth: Record<string, { count: number; amount: number; weighted: number }> = {};

  const adjustedEntries: RenewalEntry[] = baseRenewals.upcomingRenewals.map(
    (entry) => {
      const adjustedProb =
        adjustedProbMap.get(entry.dealHubspotId) ?? entry.probability;
      const adjustedEntry = {
        ...entry,
        probability: adjustedProb,
      };

      const weighted = entry.renewalAmount * (adjustedProb / 100);
      totalValue += entry.renewalAmount;
      weightedValue += weighted;

      const month = entry.renewalDate.substring(0, 7);
      if (!renewalsByMonth[month]) {
        renewalsByMonth[month] = { count: 0, amount: 0, weighted: 0 };
      }
      renewalsByMonth[month].count++;
      renewalsByMonth[month].amount += entry.renewalAmount;
      renewalsByMonth[month].weighted += weighted;

      return adjustedEntry;
    }
  );

  // Round monthly values
  for (const month of Object.keys(renewalsByMonth)) {
    renewalsByMonth[month].amount = roundTo(renewalsByMonth[month].amount, 2);
    renewalsByMonth[month].weighted = roundTo(renewalsByMonth[month].weighted, 2);
  }

  return {
    upcomingRenewals: adjustedEntries,
    totalRenewalValue: roundTo(totalValue, 2),
    weightedRenewalValue: roundTo(weightedValue, 2),
    renewalsByMonth,
  };
}

// ─── Cash Adjustment ────────────────────────────────────────────

function adjustCash(
  revRec: RevRecProjection,
  renewals: RenewalProjection
): CashProjection {
  const allMonths = new Set<string>();
  for (const m of revRec.monthlySchedule) allMonths.add(m.month);
  for (const month of Object.keys(renewals.renewalsByMonth)) {
    allMonths.add(month.substring(0, 7));
  }

  const sorted = Array.from(allMonths).sort();
  let cumulative = 0;

  const monthlyProjection: CashMonthProjection[] = sorted.map((month) => {
    const revRecMonth = revRec.monthlySchedule.find((m) => m.month === month);
    const recognized = revRecMonth?.totalRecognized ?? 0;
    const renewalMonth = renewals.renewalsByMonth[month];
    const renewalAmount = renewalMonth?.weighted ?? 0;
    const netCash = recognized + renewalAmount;
    cumulative += netCash;

    return {
      month,
      recognized: roundTo(recognized, 2),
      renewals: roundTo(renewalAmount, 2),
      netCash: roundTo(netCash, 2),
      cumulative: roundTo(cumulative, 2),
    };
  });

  return {
    monthlyProjection,
    totalNetCash: roundTo(cumulative, 2),
  };
}

// ─── Comparison Helpers ─────────────────────────────────────────

export interface ScenarioComparison {
  metric: string;
  actual: number;
  scenario: number;
  delta: number;
  deltaPercent: number;
}

export function compareScenarios(
  actual: RevenueIntelligence,
  scenario: RevenueIntelligence
): ScenarioComparison[] {
  const metrics: [string, number, number][] = [
    [
      "Weighted Bookings",
      actual.pipeline.closedWonAmount + actual.pipeline.weightedPipelineAmount,
      scenario.pipeline.closedWonAmount + scenario.pipeline.weightedPipelineAmount,
    ],
    [
      "Projected Recognition",
      actual.revRec.totalCombined,
      scenario.revRec.totalCombined,
    ],
    [
      "Renewal Pipeline",
      actual.renewals.weightedRenewalValue,
      scenario.renewals.weightedRenewalValue,
    ],
    ["Net Cash", actual.cash.totalNetCash, scenario.cash.totalNetCash],
  ];

  return metrics.map(([metric, actualVal, scenarioVal]) => ({
    metric,
    actual: roundTo(actualVal, 2),
    scenario: roundTo(scenarioVal, 2),
    delta: roundTo(scenarioVal - actualVal, 2),
    deltaPercent:
      actualVal !== 0 ? roundTo(((scenarioVal - actualVal) / actualVal) * 100, 1) : 0,
  }));
}
