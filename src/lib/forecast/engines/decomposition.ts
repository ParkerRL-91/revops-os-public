import { computeContractedRevenue } from "./contracted";
import { computePipelineRevenue } from "./pipeline";
import { computeForecastedRevenue } from "./forecasted";
import { applyNRRToOutputs, computeCumulativeCustomers } from "./arr";
import { mergeOutputs, flattenOutputs, emptyOutput, monthRange } from "./utils";
import type {
  ForecastDeal,
  MonthlyOutput,
  ScenarioAssumptions,
  PerformanceTarget,
  StaffingPlan,
} from "../types";

/**
 * Attribution order for sequential/waterfall decomposition.
 *.md — this
 * order is a modeling choice, not a neutral default. Only fields actually
 * consumed by the compute engines are listed (avgDealSize and the unadjusted
 * timeToClose are not read by any engine, so they cannot show up as drivers).
 */
export const ATTRIBUTION_ORDER: ReadonlyArray<{
  driver: keyof ScenarioAssumptions;
  label: string;
}> = [
  { driver: "winRate", label: "Win Rate" },
  { driver: "avgARR", label: "Avg ARR" },
  { driver: "avgServiceRevenue", label: "Avg Service Revenue" },
  { driver: "timeToCloseAdjusted", label: "Time to Close" },
  { driver: "nrr", label: "NRR" },
];

export interface DecompositionInput {
  deals: ForecastDeal[];
  assumptionsA: ScenarioAssumptions[];
  assumptionsB: ScenarioAssumptions[];
  performanceTargets: PerformanceTarget[];
  staffingPlans: StaffingPlan[];
  startMonth: string;
  endMonth: string;
  contractedNrr: number;
}

export interface DecompositionStep {
  driver: keyof ScenarioAssumptions;
  label: string;
  /** Cumulative arrTotal (at endMonth) after this driver's swap is applied. */
  runningTotal: number;
  /** This driver's contribution to the total delta (runningTotal - previous runningTotal). */
  delta: number;
}

export interface DecompositionResult {
  totalA: number;
  totalB: number;
  totalDelta: number;
  steps: DecompositionStep[];
}

/**
 * Pure (non-persisting) recompute of aggregate arrTotal at endMonth for a
 * given assumptions set. Mirrors the engine sequence in
 * src/lib/forecast/engines/orchestrator.ts but skips DB reads/writes so it
 * can be invoked many times per compare request with an arbitrary
 * assumptions object (orchestrator.computeForecast only accepts a persisted
 * scenarioId and always writes to forecastOutputs — not safe to call here).
 */
function recomputeArrTotal(
  deals: ForecastDeal[],
  assumptions: ScenarioAssumptions[],
  performanceTargets: PerformanceTarget[],
  staffingPlans: StaffingPlan[],
  startMonth: string,
  endMonth: string,
  contractedNrr: number
): number {
  const contractedLayer = computeContractedRevenue(deals, startMonth, endMonth, contractedNrr);
  const pipelineLayer = computePipelineRevenue(deals, assumptions, startMonth, endMonth);
  const forecastedLayer = computeForecastedRevenue(
    assumptions,
    performanceTargets,
    staffingPlans,
    startMonth,
    endMonth
  );

  const combined = new Map<string, Map<string, MonthlyOutput>>();
  const allSegments = new Set<string>();
  for (const map of [contractedLayer, pipelineLayer, forecastedLayer]) {
    for (const seg of map.keys()) allSegments.add(seg);
  }
  for (const segment of allSegments) {
    combined.set(segment, new Map());
    for (const month of monthRange(startMonth, endMonth)) {
      combined.get(segment)!.set(month, emptyOutput(month, segment));
    }
  }

  mergeOutputs(combined, contractedLayer);
  mergeOutputs(combined, pipelineLayer);
  mergeOutputs(combined, forecastedLayer);

  applyNRRToOutputs(combined, assumptions, startMonth, endMonth);
  computeCumulativeCustomers(combined, startMonth, endMonth);

  const outputs = flattenOutputs(combined, startMonth, endMonth);
  const totalRows = outputs.filter((o) => o.segment === "_total");
  return totalRows[totalRows.length - 1]?.arrTotal ?? 0;
}

/**
 * Merge scenario B's value for one segment/driver into a copy of the
 * assumptions array, keyed by segmentKey. Segments present only in B (or
 * only in A) are left as-is in the base array — decomposition only swaps
 * values for segments that exist in both.
 */
function withDriverSwapped(
  base: ScenarioAssumptions[],
  target: ScenarioAssumptions[],
  driver: keyof ScenarioAssumptions
): ScenarioAssumptions[] {
  const targetMap = new Map(target.map((a) => [a.segmentKey, a]));
  return base.map((a) => {
    const t = targetMap.get(a.segmentKey);
    if (!t) return a;
    return { ...a, [driver]: t[driver] };
  });
}

/**
 * Sequential/waterfall attribution of the total arrTotal delta between two
 * scenarios' assumptions. Starting from scenario A, swaps in scenario B's
 * value for one driver at a time (in ATTRIBUTION_ORDER), recomputing
 * arrTotal after each swap and attributing that step's delta to the driver
 * just swapped.
 *
 * This is order-dependent when drivers interact non-linearly.
 */
export function decomposeScenarioDelta(input: DecompositionInput): DecompositionResult {
  const {
    deals,
    assumptionsA,
    assumptionsB,
    performanceTargets,
    staffingPlans,
    startMonth,
    endMonth,
    contractedNrr,
  } = input;

  const totalA = recomputeArrTotal(
    deals,
    assumptionsA,
    performanceTargets,
    staffingPlans,
    startMonth,
    endMonth,
    contractedNrr
  );
  const totalB = recomputeArrTotal(
    deals,
    assumptionsB,
    performanceTargets,
    staffingPlans,
    startMonth,
    endMonth,
    contractedNrr
  );

  let current = assumptionsA;
  let runningTotal = totalA;
  const steps: DecompositionStep[] = [];

  for (const { driver, label } of ATTRIBUTION_ORDER) {
    const swapped = withDriverSwapped(current, assumptionsB, driver);
    const newTotal = recomputeArrTotal(
      deals,
      swapped,
      performanceTargets,
      staffingPlans,
      startMonth,
      endMonth,
      contractedNrr
    );
    steps.push({
      driver,
      label,
      runningTotal: newTotal,
      delta: newTotal - runningTotal,
    });
    runningTotal = newTotal;
    current = swapped;
  }

  return {
    totalA,
    totalB,
    totalDelta: totalB - totalA,
    steps,
  };
}
