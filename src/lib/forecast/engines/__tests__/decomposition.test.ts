import { describe, it, expect } from "vitest";
import { decomposeScenarioDelta } from "../decomposition";
import type { ScenarioAssumptions, PerformanceTarget, StaffingPlan, ForecastDeal } from "../../types";

// ─── Hand-verified 2-assumption-difference case ─────────────────────────────
// Setup: 2 AEs hired Jan 2026, 1 deal/month capacity each in "us" segment.
// Scenario A: winRate=0.3, nrr=1.0  → arrTotal @ 2026-10 = 150,000
// Scenario B: winRate=0.5, nrr=1.1  → arrTotal @ 2026-10 = 275,000
// Total delta = 125,000
//
// Sequential attribution (winRate first, then nrr):
//   Step 1 — swap winRate only (0.3→0.5, nrr stays 1.0): arrTotal = 250,000
//            driver delta = 250,000 - 150,000 = 100,000
//   Step 2 — swap nrr only (1.0→1.1, winRate already 0.5): arrTotal = 275,000
//            driver delta = 275,000 - 250,000 = 25,000
//   Sum of driver deltas = 125,000 = total delta (reconciles exactly for a
//   2-driver diff, since no third driver interaction remains unaccounted for)
const targets: PerformanceTarget[] = [
  { roleKey: "account_executive", segmentKey: "us", dealsPerMonth: 1, customersManaged: null },
];
const staffing: StaffingPlan[] = [
  { roleKey: "account_executive", segmentKey: "_all", headcountByMonth: { "2026-01": 2 } },
];
const noDeals: ForecastDeal[] = [];

const scenarioA: ScenarioAssumptions[] = [
  { segmentKey: "us", winRate: 0.3, avgDealSize: 90000, avgARR: 100000, avgServiceRevenue: 0, timeToClose: 6, timeToCloseAdjusted: 6, nrr: 1.0 },
];
const scenarioB: ScenarioAssumptions[] = [
  { segmentKey: "us", winRate: 0.5, avgDealSize: 90000, avgARR: 100000, avgServiceRevenue: 0, timeToClose: 6, timeToCloseAdjusted: 6, nrr: 1.1 },
];

describe("decomposeScenarioDelta", () => {
  it("attributes the total ARR delta to winRate and nrr drivers, reconciling exactly for a 2-driver diff", () => {
    const result = decomposeScenarioDelta({
      deals: noDeals,
      assumptionsA: scenarioA,
      assumptionsB: scenarioB,
      performanceTargets: targets,
      staffingPlans: staffing,
      startMonth: "2026-01",
      endMonth: "2026-10",
      contractedNrr: 1.0,
    });

    expect(result.totalA).toBeCloseTo(150000, 0);
    expect(result.totalB).toBeCloseTo(275000, 0);
    expect(result.totalDelta).toBeCloseTo(125000, 0);

    const winRateStep = result.steps.find((s) => s.driver === "winRate");
    const nrrStep = result.steps.find((s) => s.driver === "nrr");
    expect(winRateStep?.delta).toBeCloseTo(100000, 0);
    expect(nrrStep?.delta).toBeCloseTo(25000, 0);

    // Other drivers are unchanged between A and B, so they contribute zero.
    for (const step of result.steps) {
      if (step.driver !== "winRate" && step.driver !== "nrr") {
        expect(step.delta).toBeCloseTo(0, 0);
      }
    }

    // Sequential steps must sum to the total delta exactly (order-dependence
    // is invisible when only 2 drivers actually differ).
    const sumOfSteps = result.steps.reduce((s, step) => s + step.delta, 0);
    expect(sumOfSteps).toBeCloseTo(result.totalDelta, 0);
  });

  it("returns zero-delta steps for every driver when assumptions are identical", () => {
    const result = decomposeScenarioDelta({
      deals: noDeals,
      assumptionsA: scenarioA,
      assumptionsB: scenarioA,
      performanceTargets: targets,
      staffingPlans: staffing,
      startMonth: "2026-01",
      endMonth: "2026-10",
      contractedNrr: 1.0,
    });

    expect(result.totalDelta).toBeCloseTo(0, 0);
    for (const step of result.steps) {
      expect(step.delta).toBeCloseTo(0, 0);
    }
  });
});
