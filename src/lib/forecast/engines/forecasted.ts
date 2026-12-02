import type {
  MonthlyOutput,
  ScenarioAssumptions,
  PerformanceTarget,
  StaffingPlan,
} from "../types";
import { roundTo, monthRange, addMonthsToKey } from "./utils";
import { FORECAST_POLICY_DEFAULTS, type ForecastPolicy } from "../policy";
import { FLAT_SEASONALITY_WEIGHTS } from "../drivers";
import { EMPTY_ROLE_OVERRIDES, type RoleOverrideMap } from "../role-overrides";

/**
 * Compute forecasted revenue from staffing capacity × assumptions.
 *
 * Correct mental model:
 *   Headcount (cumulative, by role × market; "_all" fills markets without their own plan)
 *     × dealsPerMonth (capacity per role × segment)
 *     × rampFactor (0% / 50% / 100% based on hire cohort age)
 *   = New pipeline entering each month
 *
 *   [delayed by timeToCloseAdjusted months]
 *
 *   × winRate
 *   = Deals closed this month → Bookings
 *
 *   Running ARR balance += dealsWon × avgARR
 *   Monthly software revenue = arrBalance / 12
 *
 * Key invariants:
 * - Headcount inputs are DELTAS: +1 = one hire persisting forever, -1 = termination
 * - Running headcount = cumulative sum of all prior deltas
 * - New hire ramp: month 0 = 0%, month 1 = 50%, month 2+ = 100%
 * - ARR is a running balance — it never resets month to month
 * - Revenue = arrBalance / 12 (recognized every month from full subscription base)
 *
 * Planning horizon:
 * - The Staffing UI only exposes STAFFING_HORIZON_MONTHS (24) months of input
 *   columns, anchored at "now", but the orchestrator's compute window spans ~72
 *   months. Beyond that 24-month horizon, headcount holds at its last cumulative
 *   value forever (by design — see above), but new pipeline generation is frozen:
 *   capacity from a plateaued headcount no longer originates brand-new deal cohorts
 *   past the window the user can actually configure. Deals already won continue to
 *   be recognized (arrBalance keeps its running total; MRR keeps flowing from it)
 *   only NEW pipeline stops entering. See
 *
 *
 * `policy` is an optional defaulted parameter: with no
 * policy passed, it defaults to `FORECAST_POLICY_DEFAULTS`, whose
 * `staffing.horizonMonths` (24) and `staffing.hireRampFactors` ([0, 0.5, 1.0])
 * reproduce this function's and computeRampedHeadcount's pre-existing
 * hardcoded behavior bit-for-bit.
 *
 * `seasonalityWeights` is an optional defaulted parameter:
 * with no curve passed, it defaults to
 * `FLAT_SEASONALITY_WEIGHTS` (12 equal weights), applied in Phase 1 as a
 * per-calendar-month multiplier (weight × 12) on new pipeline entering that
 * month. A flat curve's multiplier is always exactly 1 for every month, so
 * this is a true no-op — the pre-existing `pipeline` value is unchanged
 * reproducing today's arithmetic bit-for-bit. A non-flat curve (opted into
 * by a scenario selecting a named curve — see src/lib/forecast/drivers.ts's
 * resolveSeasonalityWeights) skews which months' capacity originates new
 * deal cohorts, phasing the eventual bookings/revenue that close
 * `timeToCloseAdjusted` months later.
 *
 * `roleOverrides` is an optional defaulted parameter:
 * with no map passed (or a role absent from it), a role's cohorts ramp using
 * `policy.staffing.hireRampFactors` exactly as before this setting existed. A
 * role present in the map with a non-null `rampSchedule` ramps using that
 * array instead (see computeRampedHeadcount below), overriding the org-wide
 * policy for that role only.
 */
export function computeForecastedRevenue(
  assumptions: ScenarioAssumptions[],
  performanceTargets: PerformanceTarget[],
  staffingPlans: StaffingPlan[],
  startMonth: string,
  endMonth: string,
  now: Date = new Date(),
  policy: ForecastPolicy = FORECAST_POLICY_DEFAULTS,
  seasonalityWeights: number[] = FLAT_SEASONALITY_WEIGHTS,
  roleOverrides: RoleOverrideMap = EMPTY_ROLE_OVERRIDES
): Map<string, Map<string, Partial<MonthlyOutput>>> {
  const result = new Map<string, Map<string, Partial<MonthlyOutput>>>();
  const months = monthRange(startMonth, endMonth);
  const assumptionMap = new Map(assumptions.map((a) => [a.segmentKey, a]));

  // Planning horizon: last month of the Staffing UI's configurable window,
  // anchored the same way `staffing/page.tsx`'s generateMonthColumns() is
  // (calendar-year start of the current LOCAL year — `now.getFullYear()` is
  // intentionally local, mirroring the client-side page it must agree with
  // +horizonMonths). Month-key arithmetic from that anchor is UTC-safe pure
  // integer math so it can't drift under a different host TZ.
  const horizonStartKey = `${now.getFullYear()}-01`;
  const planningHorizon = addMonthsToKey(horizonStartKey, policy.staffing.horizonMonths - 1);

  // Build target lookup: roleKey_segmentKey → dealsPerMonth
  const targetMap = new Map(
    performanceTargets.map((t) => [`${t.roleKey}_${t.segmentKey}`, t.dealsPerMonth])
  );

  // The Staffing tab and guided setup save headcount per market, so a market's own
  // plan wins for that market and "_all" covers markets without one.
  const hiringEventsByRoleSegment = new Map<string, Map<string, Record<string, number>>>();
  for (const plan of staffingPlans) {
    let bySegment = hiringEventsByRoleSegment.get(plan.roleKey);
    if (!bySegment) {
      bySegment = new Map();
      hiringEventsByRoleSegment.set(plan.roleKey, bySegment);
    }
    bySegment.set(plan.segmentKey, plan.headcountByMonth);
  }

  // Collect segments from assumptions
  const segments = new Set<string>();
  for (const a of assumptions) segments.add(a.segmentKey);

  // Collect role keys from targets
  const roleKeys = new Set<string>();
  for (const t of performanceTargets) roleKeys.add(t.roleKey);

  // ─── Phase 1: Pre-compute new pipeline entering each month ───────────────
  // pipelineByMonth[month][segment] = new deals entering pipeline in that month
  const pipelineByMonth: Record<string, Record<string, number>> = {};

  for (const month of months) {
    pipelineByMonth[month] = {};

    // Past the planning horizon, headcount holds at its last value (for capacity
    // preview purposes elsewhere) but no new pipeline cohorts originate from it.
    const pastHorizon = month > planningHorizon;

    // Seasonality multiplier for this calendar month:
    // weight × 12 so a flat curve (every weight = 1/12) always multiplies by
    // exactly 1 — a true no-op reproducing today's arithmetic bit-for-bit.
    // A non-flat curve skews capacity toward/away from this calendar month.
    const monthOfYear = parseInt(month.slice(5, 7), 10) - 1;
    const seasonalityFactor = seasonalityWeights[monthOfYear] * 12;

    for (const segment of segments) {
      let pipeline = 0;
      if (!pastHorizon) {
        for (const roleKey of roleKeys) {
          const bySegment = hiringEventsByRoleSegment.get(roleKey);
          const hiringEvents = bySegment?.get(segment) ?? bySegment?.get("_all") ?? {};
          const rampFactors = roleOverrides.get(roleKey)?.rampSchedule ?? policy.staffing.hireRampFactors;
          const effectiveHC = computeRampedHeadcount(hiringEvents, month, months, rampFactors);
          const dealsPerMonth = targetMap.get(`${roleKey}_${segment}`) ?? 0;
          pipeline += effectiveHC * dealsPerMonth;
        }
        pipeline *= seasonalityFactor;
      }
      pipelineByMonth[month][segment] = pipeline;
    }
  }

  // ─── Phase 2: For each segment, apply TTC delay, accumulate ARR, compute MRR ──
  for (const segment of segments) {
    const segAssumptions = assumptionMap.get(segment);
    if (!segAssumptions) continue;

    const { winRate, avgARR, avgServiceRevenue, timeToCloseAdjusted } = segAssumptions;

    if (!result.has(segment)) result.set(segment, new Map());
    const segMap = result.get(segment)!;

    // Running ARR balance: accumulates as deals close; never resets
    let arrBalance = 0;
    let cumulativeCustomers = 0;

    for (const month of months) {
      const monthIdx = months.indexOf(month);

      // Which past month's pipeline closes this month?
      const pipelineMonthIdx = monthIdx - timeToCloseAdjusted;
      const pipelineMonth = pipelineMonthIdx >= 0 ? months[pipelineMonthIdx] : null;

      const newPipeline = pipelineMonth
        ? (pipelineByMonth[pipelineMonth]?.[segment] ?? 0)
        : 0;

      const dealsWon = roundTo(newPipeline * winRate, 2);
      const newARR = roundTo(dealsWon * avgARR, 2);

      // Accumulate ARR balance (running total — never resets)
      arrBalance = roundTo(arrBalance + newARR, 2);

      // Monthly software revenue = full ARR base / 12 (recognized each month)
      const revenueSoftware = roundTo(arrBalance / 12, 2);
      const revenueServices = roundTo(dealsWon * avgServiceRevenue, 2);

      // Bookings: lump-sum value of deals closed this month
      const bookingsSoftware = newARR;
      const bookingsServices = revenueServices;

      cumulativeCustomers += dealsWon;

      segMap.set(month, {
        arrForecasted: arrBalance,
        revenueSoftware,
        revenueServices,
        revenueForecasted: roundTo(revenueSoftware + revenueServices, 2),
        revenueTotal: roundTo(revenueSoftware + revenueServices, 2),
        bookingsSoftware,
        bookingsServices,
        bookingsForecasted: roundTo(bookingsSoftware + bookingsServices, 2),
        bookingsTotal: roundTo(bookingsSoftware + bookingsServices, 2),
        newCustomers: Math.round(dealsWon),
        totalCustomers: Math.round(cumulativeCustomers),
      });
    }
  }

  return result;
}

/**
 * Compute effective (ramped) headcount for a given month from delta-based hiring events.
 *
 * Each positive delta (a hire cohort) ramps independently according to
 * `rampFactors`, indexed by months-since-hire (0 = hire month). Any month
 * beyond the array's length uses the last entry. Default
 * `FORECAST_POLICY_DEFAULTS.staffing.hireRampFactors` ([0, 0.5, 1.0])
 * reproduces this function's pre-existing hardcoded schedule:
 *   - Month of hire (elapsed = 0):  0% productive
 *   - Month +1 (elapsed = 1):      50% productive
 *   - Month +2+ (elapsed ≥ 2):    100% productive
 *
 * Negative deltas (terminations) reduce headcount immediately at full value.
 * Pre-window hires (events before allMonths[0]) are treated as fully ramped.
 */
function computeRampedHeadcount(
  hiringEvents: Record<string, number>,
  currentMonth: string,
  allMonths: string[],
  rampFactors: number[] = FORECAST_POLICY_DEFAULTS.staffing.hireRampFactors
): number {
  const currentIdx = allMonths.indexOf(currentMonth);
  const windowStart = allMonths[0];

  // Pre-window events: fully ramped by the time the window opens
  let preWindowEffective = 0;
  for (const [month, delta] of Object.entries(hiringEvents)) {
    if (month < windowStart) {
      preWindowEffective += delta;
    }
  }
  preWindowEffective = Math.max(0, preWindowEffective);

  // In-window events: apply ramp to positive deltas, immediate reduction for negative
  let inWindowEffective = 0;
  for (let pastIdx = 0; pastIdx <= currentIdx; pastIdx++) {
    const pastMonth = allMonths[pastIdx];
    const delta = hiringEvents[pastMonth] ?? 0;

    if (delta > 0) {
      const monthsElapsed = currentIdx - pastIdx;
      const rampFactor = rampFactors[Math.min(monthsElapsed, rampFactors.length - 1)];
      inWindowEffective += delta * rampFactor;
    } else if (delta < 0) {
      // Terminations take effect immediately (no ramp applies)
      inWindowEffective += delta;
    }
  }

  return Math.max(0, preWindowEffective + inWindowEffective);
}
