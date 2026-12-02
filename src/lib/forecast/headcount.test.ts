import { describe, it, expect } from "vitest";
import { computeMonthlyProjection, type StaffingRow } from "./headcount";
import { FORECAST_POLICY_DEFAULTS } from "./policy";
import type { RoleOverrideMap } from "./role-overrides";

const months = ["2026-01", "2026-02", "2026-03", "2026-04"];

const staffingPlans: StaffingRow[] = [
  { roleKey: "ae", segmentKey: "_all", headcountByMonth: { "2026-01": 2 } },
];

// ─── Guard 1: backward-compat / defaults-equivalence ─────────────

describe("computeMonthlyProjection — backward-compat guard", () => {
  it("with no optional arguments, reproduces today's hardcoded 3-month linear ramp and DEFAULT_ROLE_COSTS", () => {
    const result = computeMonthlyProjection(staffingPlans, months);

    // rampMonths=3 (org default): month0 ramp=1/3, month1=2/3, month2+=1.0
    expect(result[0].ramped).toBeCloseTo((2 * 1) / 3, 1);
    expect(result[1].ramped).toBeCloseTo((2 * 2) / 3, 1);
    expect(result[2].ramped).toBeCloseTo(2, 1);

    // DEFAULT_ROLE_COSTS.ae = 12000
    expect(result[0].costEstimate).toBe(2 * FORECAST_POLICY_DEFAULTS.headcount.roleCosts.ae);
  });

  it("with an empty roleOverrides map, output is identical to omitting the argument", () => {
    const withEmptyMap = computeMonthlyProjection(
      staffingPlans,
      months,
      FORECAST_POLICY_DEFAULTS.headcount.rampMonths,
      FORECAST_POLICY_DEFAULTS.headcount.roleCosts,
      new Map()
    );
    const withoutArg = computeMonthlyProjection(staffingPlans, months);
    expect(withEmptyMap).toEqual(withoutArg);
  });

  it("a role present in the map with both fields null behaves identically to no entry", () => {
    const map: RoleOverrideMap = new Map([["ae", { rampSchedule: null, monthlyCost: null }]]);
    const withNullEntry = computeMonthlyProjection(
      staffingPlans,
      months,
      FORECAST_POLICY_DEFAULTS.headcount.rampMonths,
      FORECAST_POLICY_DEFAULTS.headcount.roleCosts,
      map
    );
    const withoutArg = computeMonthlyProjection(staffingPlans, months);
    expect(withNullEntry).toEqual(withoutArg);
  });
});

// ─── A per-role ramp/cost override changes the composite output ──────

describe("computeMonthlyProjection — per-role overrides change output", () => {
  it("a rampSchedule override replaces the linear model for that role", () => {
    const map: RoleOverrideMap = new Map([["ae", { rampSchedule: [0, 1.0], monthlyCost: null }]]);
    const result = computeMonthlyProjection(
      staffingPlans,
      months,
      FORECAST_POLICY_DEFAULTS.headcount.rampMonths,
      FORECAST_POLICY_DEFAULTS.headcount.roleCosts,
      map
    );

    // rampSchedule [0, 1.0]: month0 (hire month) = 0%, month1+ = 100%
    expect(result[0].ramped).toBe(0);
    expect(result[1].ramped).toBe(2);
    expect(result[2].ramped).toBe(2);
  });

  it("a monthlyCost override replaces the org role cost for that role", () => {
    const map: RoleOverrideMap = new Map([["ae", { rampSchedule: null, monthlyCost: 20000 }]]);
    const result = computeMonthlyProjection(
      staffingPlans,
      months,
      FORECAST_POLICY_DEFAULTS.headcount.rampMonths,
      FORECAST_POLICY_DEFAULTS.headcount.roleCosts,
      map
    );

    expect(result[0].costEstimate).toBe(2 * 20000);
  });

  it("a monthlyCost override of 0 is honored (not treated as unset)", () => {
    const map: RoleOverrideMap = new Map([["ae", { rampSchedule: null, monthlyCost: 0 }]]);
    const result = computeMonthlyProjection(
      staffingPlans,
      months,
      FORECAST_POLICY_DEFAULTS.headcount.rampMonths,
      FORECAST_POLICY_DEFAULTS.headcount.roleCosts,
      map
    );

    expect(result[0].costEstimate).toBe(0);
  });
});
