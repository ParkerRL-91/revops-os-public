import { describe, it, expect } from "vitest";
import { computeForecastedRevenue } from "../forecasted";
import { FORECAST_POLICY_DEFAULTS } from "../../policy";
import type { ScenarioAssumptions, PerformanceTarget, StaffingPlan } from "../../types";
import type { RoleOverrideMap } from "../../role-overrides";

// Same worked-example fixture as forecasted.test.ts (2 AEs hired Jan 2026,
// 0.5 deals/month, 30% win rate, 6-month TTC, $120K avgARR).
const baseAssumptions: ScenarioAssumptions[] = [
  {
    segmentKey: "us",
    winRate: 0.3,
    avgDealSize: 120000,
    avgARR: 120000,
    avgServiceRevenue: 15000,
    timeToClose: 6,
    timeToCloseAdjusted: 6,
    nrr: 1.0,
  },
];

const baseTargets: PerformanceTarget[] = [
  { roleKey: "account_executive", segmentKey: "us", dealsPerMonth: 0.5, customersManaged: null },
];

const baseStaffing: StaffingPlan[] = [
  { roleKey: "account_executive", segmentKey: "_all", headcountByMonth: { "2026-01": 2 } },
];

// ─── Guard 1: backward-compat / defaults-equivalence ─────────────

describe("computeForecastedRevenue — role overrides backward-compat guard", () => {
  it("with no roleOverrides argument at all, output is byte-identical to the previous fixture", () => {
    const result = computeForecastedRevenue(baseAssumptions, baseTargets, baseStaffing, "2026-01", "2026-12");
    const usMap = result.get("us")!;
    expect(usMap.get("2026-08")?.arrForecasted).toBeCloseTo(18000, 0);
    expect(usMap.get("2026-09")?.arrForecasted).toBeCloseTo(54000, 0);
    expect(usMap.get("2026-10")?.arrForecasted).toBeCloseTo(90000, 0);
  });

  it("with an empty roleOverrides map, output is identical to omitting the argument", () => {
    const withEmptyMap = computeForecastedRevenue(
      baseAssumptions,
      baseTargets,
      baseStaffing,
      "2026-01",
      "2026-12",
      new Date(),
      FORECAST_POLICY_DEFAULTS,
      undefined,
      new Map()
    );
    const withoutArg = computeForecastedRevenue(baseAssumptions, baseTargets, baseStaffing, "2026-01", "2026-12");

    for (const month of ["2026-08", "2026-09", "2026-10"]) {
      expect(withEmptyMap.get("us")!.get(month)?.arrForecasted).toEqual(withoutArg.get("us")!.get(month)?.arrForecasted);
    }
  });

  it("a role present in the map with rampSchedule: null behaves identically to no entry", () => {
    const map: RoleOverrideMap = new Map([["account_executive", { rampSchedule: null, monthlyCost: 9999 }]]);
    const withNullRamp = computeForecastedRevenue(
      baseAssumptions,
      baseTargets,
      baseStaffing,
      "2026-01",
      "2026-12",
      new Date(),
      FORECAST_POLICY_DEFAULTS,
      undefined,
      map
    );
    const withoutArg = computeForecastedRevenue(baseAssumptions, baseTargets, baseStaffing, "2026-01", "2026-12");

    for (const month of ["2026-08", "2026-09", "2026-10"]) {
      expect(withNullRamp.get("us")!.get(month)?.arrForecasted).toEqual(withoutArg.get("us")!.get(month)?.arrForecasted);
    }
  });
});

// ─── A per-role ramp override changes the composite output ───────────

describe("computeForecastedRevenue — per-role ramp override changes output", () => {
  it("an instant 100%-from-hire ramp schedule accelerates pipeline vs. the default 0/50/100", () => {
    const map: RoleOverrideMap = new Map([["account_executive", { rampSchedule: [1.0], monthlyCost: null }]]);
    const overridden = computeForecastedRevenue(
      baseAssumptions,
      baseTargets,
      baseStaffing,
      "2026-01",
      "2026-12",
      new Date(),
      FORECAST_POLICY_DEFAULTS,
      undefined,
      map
    );
    const defaultRamp = computeForecastedRevenue(baseAssumptions, baseTargets, baseStaffing, "2026-01", "2026-12");

    // With instant ramp, January's cohort is already fully productive in
    // January (vs. 0% under the default schedule), so Jan pipeline (closing
    // in Jul, TTC=6) produces nonzero ARR by July — the default schedule's
    // July ARR is 0 (see forecasted.test.ts's zero-months assertion).
    expect(defaultRamp.get("us")!.get("2026-07")?.arrForecasted ?? 0).toBe(0);
    expect(overridden.get("us")!.get("2026-07")?.arrForecasted ?? 0).toBeGreaterThan(0);
  });

  it("an extended multi-month ramp schedule slows pipeline vs. the default", () => {
    const map: RoleOverrideMap = new Map([["account_executive", { rampSchedule: [0, 0, 0, 0.5, 1.0], monthlyCost: null }]]);
    const overridden = computeForecastedRevenue(
      baseAssumptions,
      baseTargets,
      baseStaffing,
      "2026-01",
      "2026-12",
      new Date(),
      FORECAST_POLICY_DEFAULTS,
      undefined,
      map
    );
    const defaultRamp = computeForecastedRevenue(baseAssumptions, baseTargets, baseStaffing, "2026-01", "2026-12");

    // Default schedule already produces $18K ARR by Aug (Feb cohort at 50%).
    // The slower override still has that cohort at 0% in Feb, so Aug ARR
    // under the override is strictly less than the default's.
    const defaultAug = defaultRamp.get("us")!.get("2026-08")?.arrForecasted ?? 0;
    const overriddenAug = overridden.get("us")!.get("2026-08")?.arrForecasted ?? 0;
    expect(overriddenAug).toBeLessThan(defaultAug);
  });
});
