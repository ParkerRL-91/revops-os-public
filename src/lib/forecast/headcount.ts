/**
 * Headcount Planning Model
 *
 * Computes headcount projections from staffing plans:
 * - Total headcount per month
 * - Fully-ramped capacity (with configurable ramp period)
 * - Capacity utilization percentage
 * - Cost projection based on role-level cost
 */

import { client } from "@/lib/db";
import { FORECAST_POLICY_DEFAULTS, getForecastPolicy } from "./policy";
import { loadRoleOverrides, resolveRoleCost, EMPTY_ROLE_OVERRIDES, type RoleOverrideMap } from "./role-overrides";

// ─── Types ──────────────────────────────────────────────────────

export interface HeadcountMonth {
  month: string;
  headcount: number;
  ramped: number;
  capacity: number;  // 0-100 percentage
  costEstimate: number;
}

export interface HeadcountProjection {
  months: HeadcountMonth[];
  summary: {
    totalCurrentHeadcount: number;
    totalPlannedHires: number;
    avgCapacity: number;
    totalCost: number;
  };
}

export interface StaffingRow {
  roleKey: string;
  segmentKey: string;
  headcountByMonth: Record<string, number>;
}

// ─── Configuration ──────────────────────────────────────────────
//
// ramp period and role costs now live in
// `FORECAST_POLICY_DEFAULTS.headcount` (src/lib/forecast/policy.ts);
// `orgConfig.forecast.policy.headcount` overrides them per org via
// `getForecastPolicy`. These constants remain as the literal fallback used
// when no policy is passed (e.g. existing unit tests).
const DEFAULT_RAMP_MONTHS = FORECAST_POLICY_DEFAULTS.headcount.rampMonths;
const DEFAULT_ROLE_COSTS: Record<string, number> = FORECAST_POLICY_DEFAULTS.headcount.roleCosts;

// ─── Core Computation ───────────────────────────────────────────

function getRoleCost(
  roleKey: string,
  roleCosts: Record<string, number>,
  roleOverrides: RoleOverrideMap = EMPTY_ROLE_OVERRIDES
): number {
  const merged = { ...roleCosts, default: roleCosts.default ?? DEFAULT_ROLE_COSTS.default };
  return resolveRoleCost(roleKey, roleOverrides, merged);
}

/**
 * Ramp factor for a cohort `monthsSinceHire` months after hire.
 *
 * With no per-role override (every pre-existing `forecast_roles` row), uses
 * today's hardcoded linear model: 1/rampMonths at month 0, ramping to 1.0 by
 * month `rampMonths - 1`. A role with a `rampSchedule` override
 * instead indexes directly into that array (same discrete
 * semantics as forecasted.ts's computeRampedHeadcount / hireRampFactors
 * any month beyond the array's length uses the last entry).
 */
function rampFactorFor(monthsSinceHire: number, rampMonths: number, rampSchedule: number[] | null): number {
  if (rampSchedule && rampSchedule.length > 0) {
    return rampSchedule[Math.min(monthsSinceHire, rampSchedule.length - 1)];
  }
  return Math.min(1, (monthsSinceHire + 1) / rampMonths);
}

/**
 * Given hiring events per month, compute cumulative headcount, ramped FTEs, and cost.
 * Ramp: Month 0 = 33% productive, Month 1 = 67%, Month 2+ = 100% (today's
 * default linear model, absent any per-role rampSchedule override).
 */
export function computeMonthlyProjection(
  staffingPlans: StaffingRow[],
  months: string[],
  rampMonths: number = DEFAULT_RAMP_MONTHS,
  roleCosts: Record<string, number> = DEFAULT_ROLE_COSTS,
  roleOverrides: RoleOverrideMap = EMPTY_ROLE_OVERRIDES
): HeadcountMonth[] {
  // Aggregate hiring events by month across all roles/segments
  const monthlyHires: Record<string, { total: number; byRole: Record<string, number> }> = {};
  for (const m of months) {
    monthlyHires[m] = { total: 0, byRole: {} };
  }

  for (const plan of staffingPlans) {
    for (const m of months) {
      const hires = plan.headcountByMonth[m] ?? 0;
      if (hires !== 0) {
        monthlyHires[m].total += hires;
        monthlyHires[m].byRole[plan.roleKey] = (monthlyHires[m].byRole[plan.roleKey] ?? 0) + hires;
      }
    }
  }

  // Track running headcount and per-cohort ramp
  let runningHeadcount = 0;
  // Each cohort: { monthIndex, count, roleKey }
  const cohorts: Array<{ monthIndex: number; count: number; roleKey: string }> = [];

  return months.map((month, monthIdx) => {
    const entry = monthlyHires[month];
    runningHeadcount += entry.total;

    // Record new cohorts
    for (const [roleKey, count] of Object.entries(entry.byRole)) {
      if (count > 0) {
        cohorts.push({ monthIndex: monthIdx, count, roleKey });
      }
    }

    // Calculate ramped FTEs
    let rampedFTEs = 0;
    let totalCost = 0;

    for (const cohort of cohorts) {
      const monthsSinceHire = monthIdx - cohort.monthIndex;
      const rampSchedule = roleOverrides.get(cohort.roleKey)?.rampSchedule ?? null;
      const rampFactor = rampFactorFor(monthsSinceHire, rampMonths, rampSchedule);
      rampedFTEs += cohort.count * rampFactor;
      totalCost += cohort.count * getRoleCost(cohort.roleKey, roleCosts, roleOverrides);
    }

    const capacity = runningHeadcount > 0
      ? (rampedFTEs / runningHeadcount) * 100
      : 0;

    return {
      month,
      headcount: Math.max(0, runningHeadcount),
      ramped: Math.round(rampedFTEs * 10) / 10,
      capacity: Math.round(capacity * 10) / 10,
      costEstimate: Math.round(totalCost),
    };
  });
}

// ─── Main Export ─────────────────────────────────────────────────

export async function computeHeadcountPlan(
  orgId: string,
  scenarioId?: string
): Promise<HeadcountProjection> {
  // Load staffing plans from database. Staffing plans are scoped by scenario
  // (there is no org_id column); org isolation comes from joining scenarios.
  let query = `
    SELECT sp.role_key AS "roleKey", sp.segment_key AS "segmentKey",
           sp.headcount_by_month AS "headcountByMonth"
    FROM forecast_staffing_plans sp
    JOIN forecast_scenarios s ON sp.scenario_id = s.id
    WHERE s.org_id = $1
  `;
  const params: unknown[] = [orgId];

  if (scenarioId) {
    query += ` AND sp.scenario_id = $2`;
    params.push(scenarioId);
  }

  const [rows, policy, roleOverrides] = await Promise.all([
    client.unsafe(query, params as string[]) as unknown as Promise<StaffingRow[]>,
    getForecastPolicy(orgId),
    loadRoleOverrides(orgId),
  ]);

  // Generate 24 months of projections (matches the Staffing UI's window
  // see forecasted.ts's identical STAFFING_HORIZON_MONTHS anchoring)
  const now = new Date();
  const months: string[] = [];
  for (let i = 0; i < policy.staffing.horizonMonths; i++) {
    const year = now.getFullYear() + Math.floor((now.getMonth() + i) / 12);
    const month = ((now.getMonth() + i) % 12) + 1;
    months.push(`${year}-${String(month).padStart(2, "0")}`);
  }

  const monthlyData = computeMonthlyProjection(
    rows,
    months,
    policy.headcount.rampMonths,
    policy.headcount.roleCosts,
    roleOverrides
  );

  // Compute summary
  const totalPlannedHires = rows.reduce((sum, r) => {
    return sum + Object.values(r.headcountByMonth).reduce((a, b) => a + Math.max(0, b), 0);
  }, 0);

  const lastMonth = monthlyData[monthlyData.length - 1];
  const avgCapacity = monthlyData.length > 0
    ? monthlyData.reduce((sum, m) => sum + m.capacity, 0) / monthlyData.length
    : 0;
  const totalCost = monthlyData.reduce((sum, m) => sum + m.costEstimate, 0);

  return {
    months: monthlyData,
    summary: {
      totalCurrentHeadcount: lastMonth?.headcount ?? 0,
      totalPlannedHires,
      avgCapacity: Math.round(avgCapacity * 10) / 10,
      totalCost,
    },
  };
}
