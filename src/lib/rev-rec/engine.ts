import { addMonths, differenceInMonths } from "date-fns";
import { roundTo, monthKeyUTC, addMonthsToKey } from "@/lib/forecast/engines/utils";
import { evaluateInMemory, type FilterGroup } from "@/lib/rules";

// ─── Types ───────────────────────────────────────────────────────

export interface RevRecInput {
  totalAmount: number;
  startDate: Date;
  endDate?: Date;
  durationMonths?: number;
  /**
   * "straight_line" | "front_loaded" | "back_loaded" are the three built-in
   * methods with unchanged implementations. Any other string is treated as
   * the name of a custom curve — the caller resolves
   * that name to `curveWeights` via `resolveRecognitionMethod` before
   * calling this function; an unresolved custom name with no curveWeights
   * degrades safely to straight_line.
   */
  method?: string;
  /**
   * Monthly weights for a named custom curve, resolved by the caller via
   * `resolveRecognitionMethod` against `orgConfig.revRec.customCurves` — the
   * engine itself never reads org config, keeping it a pure function of its
   * inputs like the three built-in methods.
   */
  curveWeights?: number[];
  /**
   * Which month absorbs the rounding remainder so the schedule always sums
   * exactly to totalAmount. Defaults to "last_month",
   * today's only behavior — an unset caller (every pre-existing call site)
   * produces byte-identical schedules.
   */
  remainderPlacement?: "last_month" | "first_month";
  /**
   * Overrides the "now" used to split allocations into recognized vs.
   * not-yet-recognized. Defaults to `new Date()`,
   * today's only behavior.
   */
  asOfDate?: Date;
  /**
   * Daily proration of the first calendar month by day-count convention.
   * Undefined/disabled reproduces today's calendar-
   * month allocation (every month, including a mid-month start, gets a full
   * month's share). When enabled, the first month's share is scaled by the
   * fraction of that month remaining from `startDate` onward, and the
   * shortfall is added to the month that absorbs the rounding remainder
   * (per `remainderPlacement`) so the schedule still sums exactly to
   * totalAmount.
   */
  proration?: { enabled: boolean; dayCountConvention: "30/360" | "actual/actual" };
}

/**
 * Fraction of `startDate`'s calendar month remaining from startDate onward
 * (inclusive), by day-count convention. "30/360": every month treated as 30
 * days. "actual/actual": the month's real day count (28-31).
 */
function firstMonthProrationFraction(
  startDate: Date,
  dayCountConvention: "30/360" | "actual/actual"
): number {
  const day = startDate.getDate();
  if (dayCountConvention === "30/360") {
    const daysRemaining = Math.max(30 - day + 1, 0);
    return Math.min(daysRemaining / 30, 1);
  }
  const daysInMonth = new Date(startDate.getFullYear(), startDate.getMonth() + 1, 0).getDate();
  const daysRemaining = daysInMonth - day + 1;
  return Math.min(daysRemaining / daysInMonth, 1);
}

// ─── Recognition Method Resolution ────────────────────────────────

export interface RevRecConfig {
  defaultMethod: string;
  customCurves: Record<string, number[]>;
}

export interface ResolvedRecognitionMethod {
  method: string;
  curveWeights?: number[];
}

const BUILT_IN_METHODS = new Set(["straight_line", "front_loaded", "back_loaded"]);

/**
 * Resolve a recognition method name (an explicit override, or an org's
 * `revRec.defaultMethod`) against the three built-ins first, then a named
 * custom curve, so custom curves resolve after the 3
 * built-ins. An unrecognized name (neither a built-in nor a known
 * curve) degrades safely to `straight_line` rather than propagating a bad
 * method into the engine.
 */
export function resolveRecognitionMethod(
  config: RevRecConfig,
  methodOverride?: string
): ResolvedRecognitionMethod {
  const requested = methodOverride ?? config.defaultMethod;

  if (BUILT_IN_METHODS.has(requested)) {
    return { method: requested };
  }

  const curve = config.customCurves[requested];
  if (curve && curve.length > 0) {
    return { method: requested, curveWeights: curve };
  }

  return { method: "straight_line" };
}

// ─── Recognition Policy Scoping ──────────────

export interface RevRecPolicy {
  id: string;
  name: string;
  scope: FilterGroup;
  method: string;
}

/**
 * Resolve which method applies to a given deal/line-item record: the first
 * policy (in stored order) whose `scope` matches the record's properties,
 * via the shared rules module's in-memory evaluator — the same evaluator
 * deal classification and alert conditions use, so a policy's condition
 * behaves identically to every other filter in the app. No policies (the
 * default) or no match falls through to `fallbackMethod`
 * (`revRec.defaultMethod`, resolved by `resolveRecognitionMethod` exactly
 * as before policies existed).
 */
export function resolveRecognitionPolicy(
  policies: RevRecPolicy[],
  properties: Record<string, unknown>,
  fallbackMethod: string
): { method: string; policyId: string | null } {
  for (const policy of policies) {
    if (evaluateInMemory(properties, policy.scope)) {
      return { method: policy.method, policyId: policy.id };
    }
  }
  return { method: fallbackMethod, policyId: null };
}

export interface MonthlyAllocation {
  month: string; // "2026-01"
  amount: number;
  cumulative: number;
  percentOfTotal: number;
  recognized: boolean; // true if month is in the past
}

export interface RevRecSchedule {
  allocations: MonthlyAllocation[];
  totalAmount: number;
  totalMonths: number;
  monthlyAmount: number;
  recognizedToDate: number;
  remainingToRecognize: number;
  startMonth: string;
  endMonth: string;
}

// ─── Straight-Line Recognition ───────────────────────────────────

/**
 * Compute a straight-line (even) revenue recognition schedule.
 *
 * Takes a total amount and distributes it evenly across each month
 * from startDate to endDate (or startDate + durationMonths).
 *
 * The last month absorbs any rounding remainder so the total is exact.
 */
export function computeStraightLineSchedule(
  input: RevRecInput
): RevRecSchedule {
  const {
    totalAmount,
    startDate,
    method = "straight_line",
    curveWeights,
    remainderPlacement = "last_month",
    asOfDate,
  } = input;
  const isCustomCurve = method !== "straight_line" && method !== "front_loaded" && method !== "back_loaded";
  const remainderIsFirstMonth = remainderPlacement === "first_month";

  // Determine total months. A custom curve's own length is authoritative for
  // the schedule length (it is defined by its number of monthly weights)
  // it overrides any endDate/durationMonths on the input, matching how the
  // three built-ins are always driven by endDate/durationMonths, never by
  // an unrelated shape.
  let totalMonths: number;
  let endDate: Date;

  if (isCustomCurve && curveWeights && curveWeights.length > 0) {
    totalMonths = curveWeights.length;
    endDate = addMonths(startDate, totalMonths - 1);
  } else if (input.endDate) {
    endDate = input.endDate;
    totalMonths = differenceInMonths(endDate, startDate) + 1;
    if (totalMonths < 1) totalMonths = 1;
  } else if (input.durationMonths) {
    totalMonths = input.durationMonths;
    endDate = addMonths(startDate, totalMonths - 1);
  } else {
    // Default to 1 month (immediate recognition)
    totalMonths = 1;
    endDate = startDate;
  }

  const now = asOfDate ?? new Date();
  const currentMonth = monthKeyUTC(now);

  // Daily proration of the first month: disabled (the
  // default) leaves prorationFraction at 1 and prorationShortfall at 0, a
  // pure no-op. Proration only applies when there's a later month to absorb
  // the shortfall — a 1-month schedule is unaffected either way.
  const prorationEnabled = Boolean(input.proration?.enabled) && totalMonths > 1;
  const prorationFraction = prorationEnabled
    ? firstMonthProrationFraction(startDate, input.proration!.dayCountConvention)
    : 1;

  function amountForMonth(i: number): number {
    if (method === "straight_line") {
      return roundTo(totalAmount / totalMonths, 2);
    } else if (method === "front_loaded") {
      const weight = totalMonths - i;
      const totalWeight = (totalMonths * (totalMonths + 1)) / 2;
      return roundTo((totalAmount * weight) / totalWeight, 2);
    } else if (method === "back_loaded") {
      const weight = i + 1;
      const totalWeight = (totalMonths * (totalMonths + 1)) / 2;
      return roundTo((totalAmount * weight) / totalWeight, 2);
    } else if (curveWeights && curveWeights.length > 0) {
      const totalWeight = curveWeights.reduce((sum, w) => sum + w, 0);
      const weight = curveWeights[i] ?? 0;
      return totalWeight > 0 ? roundTo((totalAmount * weight) / totalWeight, 2) : 0;
    }
    // Unknown method with no curve resolved: degrade safely to
    // straight_line rather than throw (backward-compatibility safety net).
    return roundTo(totalAmount / totalMonths, 2);
  }

  const unproratedFirstMonth = amountForMonth(0);
  const proratedFirstMonth = roundTo(unproratedFirstMonth * prorationFraction, 2);
  const prorationShortfall = roundTo(unproratedFirstMonth - proratedFirstMonth, 2);

  // Compute allocations based on method. `remainderIsFirstMonth`
  // (default false) moves which single month absorbs the rounding
  // remainder from the last month to the first — every per-month amount
  // formula is unchanged, only the index treated as "the remainder month" and
  // the running `cumulative` used to size it move. Proration's shortfall (if
  // any) is folded into that same remainder month so the schedule still sums
  // exactly to totalAmount regardless of remainder placement.
  const allocations: MonthlyAllocation[] = [];
  let cumulative = 0;
  let remainderAmount = 0;
  if (remainderIsFirstMonth) {
    // Pre-compute the sum of every non-first month up front so the first
    // month's amount (totalAmount - that sum) can be emitted at i === 0,
    // before the running `cumulative` has accrued anything.
    let nonFirstSum = 0;
    for (let i = 1; i < totalMonths; i++) {
      nonFirstSum = roundTo(nonFirstSum + amountForMonth(i), 2);
    }
    remainderAmount = roundTo(totalAmount - nonFirstSum - prorationShortfall, 2);
  }

  const startMonthKey = monthKeyUTC(startDate);
  for (let i = 0; i < totalMonths; i++) {
    const month = addMonthsToKey(startMonthKey, i);

    const isRemainderMonth = remainderIsFirstMonth ? i === 0 : i === totalMonths - 1;
    let amount: number;
    if (i === 0 && prorationEnabled && !isRemainderMonth) {
      // First month prorated, and it isn't the month absorbing the
      // remainder — the remainder month (last month, by default) absorbs
      // the proration shortfall too via `totalAmount - cumulative` below,
      // since `cumulative` already reflects the smaller prorated amount.
      amount = proratedFirstMonth;
    } else if (isRemainderMonth) {
      amount = remainderIsFirstMonth ? remainderAmount : roundTo(totalAmount - cumulative, 2);
    } else {
      amount = amountForMonth(i);
    }

    cumulative = roundTo(cumulative + amount, 2);

    allocations.push({
      month,
      amount,
      cumulative,
      percentOfTotal: roundTo((cumulative / totalAmount) * 100, 1),
      recognized: month <= currentMonth,
    });
  }

  const recognizedToDate = allocations
    .filter((a) => a.recognized)
    .reduce((sum, a) => sum + a.amount, 0);

  return {
    allocations,
    totalAmount,
    totalMonths,
    monthlyAmount: roundTo(totalAmount / totalMonths, 2),
    recognizedToDate: roundTo(recognizedToDate, 2),
    remainingToRecognize: roundTo(totalAmount - recognizedToDate, 2),
    startMonth: allocations[0]?.month ?? "",
    endMonth: allocations[allocations.length - 1]?.month ?? "",
  };
}

// ─── Aggregate Across Schedules ──────────────────────────────────

export interface AggregatedMonth {
  month: string;
  recognized: number;
  deferred: number;
  newBookings: number;
  cumulative: number;
}

/**
 * Aggregate multiple rev rec schedules into a single monthly waterfall.
 */
export function aggregateSchedules(
  schedules: RevRecSchedule[]
): AggregatedMonth[] {
  const monthMap = new Map<string, { recognized: number; deferred: number; newBookings: number }>();

  for (const schedule of schedules) {
    for (const alloc of schedule.allocations) {
      const existing = monthMap.get(alloc.month) ?? {
        recognized: 0,
        deferred: 0,
        newBookings: 0,
      };

      if (alloc.recognized) {
        existing.recognized += alloc.amount;
      } else {
        existing.deferred += alloc.amount;
      }

      // First month of each schedule = new booking
      if (alloc.month === schedule.startMonth) {
        existing.newBookings += schedule.totalAmount;
      }

      monthMap.set(alloc.month, existing);
    }
  }

  // Sort by month and compute cumulative
  const sorted = Array.from(monthMap.entries())
    .sort(([a], [b]) => a.localeCompare(b));

  let cumulative = 0;
  return sorted.map(([month, data]) => {
    cumulative += data.recognized;
    return {
      month,
      recognized: roundTo(data.recognized, 2),
      deferred: roundTo(data.deferred, 2),
      newBookings: roundTo(data.newBookings, 2),
      cumulative: roundTo(cumulative, 2),
    };
  });
}

// ─── Billing Period Parser ───────────────────────────────────────

/**
 * Parse an ISO 8601 billing period duration into months.
 * Common HubSpot values: "P12M" (annual), "P1M" (monthly), "P3M" (quarterly).
 * Returns null for empty/invalid input.
 */
export function parseBillingPeriodMonths(
  period: string | null | undefined
): number | null {
  if (!period) return null;
  const match = period.match(/^P(\d+)M$/i);
  return match ? parseInt(match[1], 10) : null;
}

/**
 * Format an ISO 8601 billing period to a human-readable label.
 */
export function formatBillingPeriod(
  period: string | null | undefined
): string {
  if (!period) return "One-Time";
  const months = parseBillingPeriodMonths(period);
  if (months === null) return period;
  if (months === 1) return "Monthly";
  if (months === 3) return "Quarterly";
  if (months === 6) return "Semi-Annual";
  if (months === 12) return "Annual";
  return `${months}-Month`;
}

// ─── Projection Mode ────────────────────────────────────────────

/**
 * Project rev-rec schedules for hypothetical (not-yet-closed) deals.
 * Unlike the generate route which persists schedules to the database,
 * this returns in-memory schedules weighted by deal probability.
 *
 * Used by the Revenue Intelligence composition layer.
 */
export interface ProjectDealInput {
  dealId: string;
  dealName: string;
  amount: number;
  probability: number; // 0-100
  closeDate: Date;
  fxRate: number;
  billingPeriod?: string | null;
  termMonths?: number | null;
  billingStartDate?: string | null;
  lineItems?: {
    amount: number;
    billingPeriod?: string | null;
    billingStartDate?: string | null;
    termMonths?: number | null;
  }[];
}

export interface ProjectedSchedule {
  dealId: string;
  dealName: string;
  schedule: RevRecSchedule;
  probability: number;
  isWeighted: boolean;
}

export function projectForDeals(
  deals: ProjectDealInput[]
): ProjectedSchedule[] {
  const results: ProjectedSchedule[] = [];

  for (const deal of deals) {
    const weightMultiplier = deal.probability / 100;
    if (weightMultiplier <= 0) continue;

    if (deal.lineItems && deal.lineItems.length > 0) {
      for (const li of deal.lineItems) {
        if (li.amount === 0) continue;

        const durationMonths =
          li.termMonths ?? parseBillingPeriodMonths(li.billingPeriod) ?? 1;
        const isRecurring = durationMonths > 1;
        const tcv = isRecurring
          ? li.amount * deal.fxRate * (durationMonths / 12)
          : li.amount * deal.fxRate;
        const amount = tcv * weightMultiplier;

        let startDate: Date;
        if (li.billingStartDate) {
          // Parse YYYY-MM-DD as local date to avoid UTC midnight shifting to previous day
          const parts = li.billingStartDate.split("-").map(Number);
          const parsed = new Date(parts[0], parts[1] - 1, parts[2]);
          startDate = isNaN(parsed.getTime()) ? deal.closeDate : parsed;
        } else {
          // First of next month after close date (local time for date-fns compat)
          const cd = deal.closeDate;
          startDate = new Date(cd.getFullYear(), cd.getMonth() + 1, 1);
        }

        const schedule = computeStraightLineSchedule({
          totalAmount: Math.abs(amount),
          startDate,
          durationMonths,
        });

        // Negate allocations for negative amounts (discounts)
        if (amount < 0) {
          for (const alloc of schedule.allocations) {
            alloc.amount = -alloc.amount;
            alloc.cumulative = -alloc.cumulative;
          }
        }

        results.push({
          dealId: deal.dealId,
          dealName: deal.dealName,
          schedule,
          probability: deal.probability,
          isWeighted: deal.probability < 100,
        });
      }
    } else {
      // No line items — immediate recognition
      const amount = deal.amount * deal.fxRate * weightMultiplier;

      const schedule = computeStraightLineSchedule({
        totalAmount: amount,
        startDate: deal.closeDate,
        durationMonths: 1,
      });

      results.push({
        dealId: deal.dealId,
        dealName: deal.dealName,
        schedule,
        probability: deal.probability,
        isWeighted: deal.probability < 100,
      });
    }
  }

  return results;
}
