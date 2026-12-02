/**
 * Rep Attainment Engine: config-driven basis, crediting, scope, lookback,
 * ramp handling, multi-cadence periods, declarative ramp schedules, roll-up
 * levels, calendar-day proration, and display tiers.
 *
 * Computes per-rep attainment by joining actuals (closed-won deal amounts,
 * or recognized rev-rec revenue) against the quotas table, over a rolling
 * lookback window sized to the org's quota cadence. Supports ramp-adjusted
 * quotas and rolling average attainment for forecast calibration.
 *
 * Key rules:
 *  - Deals are assigned to periods based on `closedate`, NOT `createdate`
 *  - Period format matches quotas.period for the org's cadence:
 *    "Q{N}-{YYYY}" (quarterly, e.g. "Q2-2026"), "{Mon}-{YYYY}" (monthly,
 *    e.g. "Jun-2026"), or "{YYYY}" (yearly) — resolved via
 *    `resolvePeriod` in src/lib/fiscal.ts (the previously quarterly-only
 *    resolution here was the source of the monthly/yearly cadence
 *    mismatch: a monthly or yearly quota was never matched because this
 *    engine only ever generated/queried "Q{N}-{YYYY}" periods)
 *  - Ramp adjustment: effectiveQuota = totalQuota * (rampCurrentMonth / rampMonths)
 *    (the linear branch, still the default — see `effectiveQuota` below for
 *    the declarative step-schedule branch)
 *  - Ramp reps are excluded from team average attainment by default
 *    (`quotaConfig.rampExcludedFromTeamAverage`)
 *  - Calibrated expected = current_period_quota * avg_attainment_pct
 */

import { client } from "@/lib/db";
import { resolvePeriod, DEFAULT_ORG_SETTINGS, type OrgSettings } from "@/lib/fiscal";
import { sanitizeField } from "@/lib/rules";
import { DEFAULT_QUOTA_CONFIG, type QuotaRollup, type QuotaTier } from "@/lib/config/registry";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";

// ─── Config ─────────────────────────────────────────────────────

/**
 * Resolved quota-attainment config. Optional and
 * defaulted so every pre-existing caller — and the pre-existing tests
 * compiles and behaves unchanged: `DEFAULT_QUOTA_CONFIG` reproduces exactly
 * today's hardcoded policy (closed-won basis, hubspot_owner_id crediting,
 * all pipelines, 4-quarter lookback, ramp excluded from team average).
 */
export interface QuotaAttainmentConfig {
  attainmentBasis: "closed_won" | "recognized_revenue";
  creditingProperty: string;
  pipelineScope: string[];
  lookbackPeriods: number;
  rampExcludedFromTeamAverage: boolean;
  calibrationMethod: "trailing_average";
  rollups: QuotaRollup[];
  prorationPolicy: "none" | "calendar_days";
  tiers: QuotaTier[];
}

// ─── Types ──────────────────────────────────────────────────────

export interface QuarterAttainment {
  period: string; // "Q2-2026"
  quota: number;
  effectiveQuota: number; // ramp-adjusted
  actual: number; // closed-won amount
  attainment: number; // actual / effectiveQuota (0-based, e.g. 0.93 = 93%)
  isRamp: boolean;
}

export interface RepAttainment {
  ownerId: string;
  quarters: QuarterAttainment[];
  avgAttainment: number; // rolling average across available quarters
  calibratedExpected: number | null; // current quarter quota * avg attainment
  isCurrentlyRamping: boolean; // true if latest quarter has ramp
}

export interface AttainmentResult {
  reps: RepAttainment[];
  teamAvgAttainment: number; // average across non-ramp reps
  periods: string[]; // ordered list of quarter labels returned
  rollups: RollupAttainment[]; //, [] when no rollups configured
}

/** A declarative ramp schedule step. */
export interface RampScheduleStep {
  month: number; // 1-indexed month of ramp
  percentOfQuota: number; // 0-100
}

/** Aggregated attainment for one configured roll-up group. */
export interface RollupAttainment {
  id: string;
  name: string;
  memberOwnerIds: string[];
  quota: number;
  actual: number;
  attainment: number;
}

// ─── Helpers ────────────────────────────────────────────────────

/**
 * Get the last N quarter period strings ending with the current quarter.
 * Returns in chronological order: ["Q1-2025", "Q2-2025", "Q3-2025", "Q4-2025"]
 */
export function getRecentQuarters(count: number, referenceDate?: Date): string[] {
  const now = referenceDate ?? new Date();
  const quarters: string[] = [];
  let year = now.getFullYear();
  let q = Math.ceil((now.getMonth() + 1) / 3); // 1-4

  for (let i = 0; i < count; i++) {
    quarters.unshift(`Q${q}-${year}`);
    q--;
    if (q === 0) {
      q = 4;
      year--;
    }
  }
  return quarters;
}

/**
 * Convert a quarter string like "Q2-2026" to a date range.
 */
export function quarterToDateRange(period: string): { start: string; end: string } {
  const match = period.match(/^Q(\d)-(\d{4})$/);
  if (!match) throw new Error(`Invalid quarter format: ${period}`);
  const q = Number(match[1]);
  const year = Number(match[2]);
  const startMonth = (q - 1) * 3; // 0-indexed: Q1=0, Q2=3, Q3=6, Q4=9
  const start = new Date(year, startMonth, 1);
  const end = new Date(year, startMonth + 3, 0); // last day of quarter
  return {
    start: start.toISOString().slice(0, 10),
    end: end.toISOString().slice(0, 10),
  };
}

const MONTH_ABBR = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/**
 * Get the last `count` period label strings ending with the current period,
 * for any of the three quota cadences. Labels match
 * exactly what quota-management-tab.tsx generates and stores as
 * `quotas.period` for each cadence — "Q{N}-{YYYY}" (quarterly, the only
 * cadence `getRecentQuarters` understood before this change), "{Mon}-{YYYY}"
 * (monthly), "{YYYY}" (yearly). `getRecentQuarters` is preserved unchanged
 * as the quarterly-only helper pre-existing callers use.
 */
export function getRecentPeriods(
  cadence: "quarterly" | "monthly" | "yearly",
  count: number,
  referenceDate?: Date
): string[] {
  if (cadence === "quarterly") return getRecentQuarters(count, referenceDate);

  const now = referenceDate ?? new Date();

  if (cadence === "yearly") {
    const year = now.getFullYear();
    const periods: string[] = [];
    for (let i = count - 1; i >= 0; i--) periods.push(String(year - i));
    return periods;
  }

  // monthly
  const periods: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    periods.push(`${MONTH_ABBR[d.getMonth()]}-${d.getFullYear()}`);
  }
  return periods;
}

// ─── Ramp, proration, rollups, tiers ─────────

/**
 * Derive the 1-indexed ramp month from a rep's start date and a reference
 * date (the period's end date, so a rep who started mid-period is already
 * one month into ramp by that period's close). Returns null when
 * `repStartDate` is missing or unparseable — callers fall back to the
 * legacy `rampCurrentMonth` counter in that case.
 */
export function deriveRampMonth(repStartDate: string | null, referenceDate: string): number | null {
  if (!repStartDate) return null;
  const start = new Date(repStartDate + "T00:00:00Z");
  const ref = new Date(referenceDate + "T00:00:00Z");
  if (Number.isNaN(start.getTime()) || Number.isNaN(ref.getTime())) return null;
  const months =
    (ref.getUTCFullYear() - start.getUTCFullYear()) * 12 +
    (ref.getUTCMonth() - start.getUTCMonth()) +
    1; // 1-indexed: the start month itself is ramp month 1
  return months < 1 ? null : months;
}

/**
 * Look up the percent-of-quota for a given ramp month in a declarative step
 * schedule. Steps are sorted by month; the lookup returns the last step
 * whose `month` is <= the given month (a step curve holds its value until
 * the next step), or 0 if the given month precedes every step, or 100 (full
 * quota) once the given month is past every step's month — a step schedule
 * is a ramp-UP curve, not a permanent discount.
 */
export function lookupRampScheduleStep(schedule: RampScheduleStep[], month: number): number {
  if (!Array.isArray(schedule) || schedule.length === 0) return 100;
  const sorted = [...schedule].sort((a, b) => a.month - b.month);
  if (month < sorted[0].month) return 0;
  if (month >= sorted[sorted.length - 1].month) return 100;
  let percent = sorted[0].percentOfQuota;
  for (const step of sorted) {
    if (step.month > month) break;
    percent = step.percentOfQuota;
  }
  return percent;
}

/**
 * Compute effective quota given today's linear ramp inputs (rampMonths /
 * rampCurrentMonth) OR a declarative step schedule + repStartDate. The step
 * branch is opt-in: it only applies when BOTH `rampSchedule` (a non-empty
 * array) and `repStartDate` are present on the row. Every existing quota row
 * has `rampSchedule`/`repStartDate` NULL, so this always falls through to
 * the pre-existing linear formula — the exact behavior before this change.
 */
export function effectiveQuotaWithRamp(
  totalQuota: number,
  legacy: { rampMonths: number | null; rampCurrentMonth: number | null },
  schedule: { rampSchedule: RampScheduleStep[] | null; repStartDate: string | null; referenceDate: string }
): { effectiveQuota: number; isRamp: boolean } {
  if (schedule.rampSchedule && schedule.rampSchedule.length > 0 && schedule.repStartDate) {
    const rampMonth = deriveRampMonth(schedule.repStartDate, schedule.referenceDate);
    if (rampMonth !== null) {
      const percent = lookupRampScheduleStep(schedule.rampSchedule, rampMonth);
      return { effectiveQuota: totalQuota * (percent / 100), isRamp: percent < 100 };
    }
  }

  const { rampMonths, rampCurrentMonth } = legacy;
  const isRamp = rampMonths !== null && rampCurrentMonth !== null && rampMonths > 0;
  const effectiveQuota = isRamp ? totalQuota * (rampCurrentMonth! / rampMonths!) : totalQuota;
  return { effectiveQuota, isRamp };
}

/**
 * Scale a quota by the fraction of the period the row was active, using
 * calendar-day counting between effectivity dates and the period's own date
 * range. `policy: "none"` (the default) never scales — returns `quota`
 * unchanged. `"calendar_days"` only scales when BOTH effectivity dates are
 * present; a row with no effectivity dates is treated as active for the
 * full period even under `"calendar_days"`, so an org that turns the policy
 * on but sets no effectivity dates anywhere sees no change.
 */
export function prorateQuota(
  quota: number,
  policy: "none" | "calendar_days",
  effectivity: { effectiveFrom: string | null; effectiveTo: string | null },
  periodRange: { start: string; end: string }
): number {
  if (policy !== "calendar_days") return quota;
  if (!effectivity.effectiveFrom && !effectivity.effectiveTo) return quota;

  const periodStart = new Date(periodRange.start + "T00:00:00Z");
  const periodEnd = new Date(periodRange.end + "T00:00:00Z");
  const totalDays = Math.round((periodEnd.getTime() - periodStart.getTime()) / 86_400_000) + 1;
  if (totalDays <= 0) return quota;

  const activeStart = effectivity.effectiveFrom
    ? new Date(Math.max(new Date(effectivity.effectiveFrom + "T00:00:00Z").getTime(), periodStart.getTime()))
    : periodStart;
  const activeEnd = effectivity.effectiveTo
    ? new Date(Math.min(new Date(effectivity.effectiveTo + "T00:00:00Z").getTime(), periodEnd.getTime()))
    : periodEnd;

  const activeDays = Math.round((activeEnd.getTime() - activeStart.getTime()) / 86_400_000) + 1;
  if (activeDays <= 0) return 0;
  if (activeDays >= totalDays) return quota;
  return quota * (activeDays / totalDays);
}

/**
 * Aggregate resolved rep attainment into configured roll-up groups, sitting
 * between the rep and org (`teamAvgAttainment`) levels. `[]` rollups (the
 * default) means this returns `[]` — callers keep today's exact two-level
 * rep/'team' hierarchy (the 'team' sentinel on the `quotas` table is never
 * touched by this function; it aggregates already-resolved rep rows, not
 * quota rows directly).
 */
export function aggregateRollups(
  reps: Array<{ ownerId: string; quota: number; actual: number }>,
  rollups: QuotaRollup[]
): RollupAttainment[] {
  return rollups.map((group) => {
    const members = reps.filter((r) => group.memberOwnerIds.includes(r.ownerId));
    const quota = members.reduce((sum, r) => sum + r.quota, 0);
    const actual = members.reduce((sum, r) => sum + r.actual, 0);
    return {
      id: group.id,
      name: group.name,
      memberOwnerIds: group.memberOwnerIds,
      quota,
      actual,
      attainment: quota > 0 ? actual / quota : 0,
    };
  });
}

/**
 * Classify an attainment ratio (0-based, e.g. 0.93 = 93%) against configured
 * display tiers. Tiers are sorted by `minAttainment` ascending; the returned
 * tier is the highest one whose `minAttainment` is <= the given attainment.
 * Returns null when no tiers are configured or none match — the UI's
 * pre-existing unconditional styling applies in that case. Presentation
 * only: never consumed by the computation itself, only by the UI.
 */
export function classifyAttainment(attainment: number, tiers: QuotaTier[]): QuotaTier | null {
  if (!Array.isArray(tiers) || tiers.length === 0) return null;
  const sorted = [...tiers].sort((a, b) => a.minAttainment - b.minAttainment);
  let match: QuotaTier | null = null;
  for (const tier of sorted) {
    if (tier.minAttainment <= attainment) match = tier;
    else break;
  }
  return match;
}

// ─── Engine ─────────────────────────────────────────────────────

/**
 * Deal-property SQL for the closed-won basis's crediting property, and the
 * matching column on `rev_rec_schedules` for the recognized_revenue basis
 * (which stores the same HubSpot owner id in its `owner` column — see
 * src/app/api/rev-rec/generate/route.ts). `field` is validated against the
 * same [a-z0-9_]+ allowlist as the config schema before interpolation, so
 * a config write with an invalid property can never reach this SQL (the
 * registry's Zod regex already rejects it at write time; this is a second,
 * defense-in-depth check for any value that reaches the engine directly).
 */
function creditingPropertyPath(field: string): string {
  const safe = sanitizeField(field).toLowerCase();
  return `properties->>'${safe || DEFAULT_QUOTA_CONFIG.creditingProperty}'`;
}

export async function computeRepAttainment(
  orgId: string,
  orgSettings: OrgSettings = DEFAULT_ORG_SETTINGS,
  quotaConfig: QuotaAttainmentConfig = DEFAULT_QUOTA_CONFIG
): Promise<AttainmentResult> {
  const cadence = orgSettings.quotaCadence ?? DEFAULT_ORG_SETTINGS.quotaCadence;
  const periods = getRecentPeriods(cadence, quotaConfig.lookbackPeriods);

  // Build date range spanning every requested period via the fiscal-aware
  // unified period service, falling back to the pre-existing quarterly-only
  // resolver only if resolvePeriod cannot parse a label (should not happen
  // for labels this module itself generates).
  const resolvedRanges = periods.map(
    (p) => resolvePeriod(p, orgSettings) ?? quarterToDateRange(p)
  );
  const earliestStart = resolvedRanges[0].start;
  const latestEnd = resolvedRanges[resolvedRanges.length - 1].end;

  const creditingPath = creditingPropertyPath(quotaConfig.creditingProperty);
  const pipelineScope = quotaConfig.pipelineScope ?? [];
  const pipelineFilter = pipelineScope.length > 0 ? ` AND properties->>'pipeline' = ANY($4)` : "";

  // ─── 1. Fetch actuals grouped by owner + period ────────────────
  // "closed_won": sum of closed-won deal amounts (today's only behavior).
  // pipelineScope applies here — the deal row itself carries `pipeline`.
  // "recognized_revenue": sum of recognized monthly allocations from
  // rev_rec_schedules, wired to the rev-rec engine's own output rather than
  // re-deriving recognition here. rev_rec_schedules carries no pipeline
  // column (schedules are generated per line item, not scoped to a
  // pipeline), so pipelineScope does not filter this basis — an org using
  // recognized_revenue with a non-empty pipelineScope gets all pipelines
  // for this basis, which is a documented limitation, not silent data loss.
  const dealRows =
    quotaConfig.attainmentBasis === "recognized_revenue"
      ? await client.unsafe<Array<{ owner_id: string | null; period_key: string; total_amount: string }>>(
          `SELECT
            rrs.owner AS owner_id,
            alloc->>'month' AS period_key,
            COALESCE(SUM((alloc->>'amount')::numeric), 0) AS total_amount
          FROM rev_rec_schedules rrs,
               jsonb_array_elements(rrs.monthly_schedule) AS alloc
          WHERE rrs.org_id = $1
            AND rrs.status IN ('active', 'projected')
            AND (alloc->>'recognized')::boolean = true
            AND alloc->>'month' >= $2
            AND alloc->>'month' <= $3
            AND rrs.owner IS NOT NULL
            AND rrs.owner != ''
          GROUP BY rrs.owner, period_key
          ORDER BY rrs.owner, period_key`,
          [orgId, earliestStart.slice(0, 7), latestEnd.slice(0, 7)]
        )
      : await client.unsafe<Array<{ owner_id: string | null; quarter: string; total_amount: string }>>(
          `SELECT
            ${creditingPath} AS owner_id,
            'Q' || EXTRACT(QUARTER FROM (properties->>'closedate')::date)::int
              || '-' || EXTRACT(YEAR FROM (properties->>'closedate')::date)::int AS quarter,
            COALESCE(SUM(${dealAmountHomeCurrencySql()}), 0) AS total_amount
          FROM crm_objects
          WHERE org_id = $1
            AND object_type = 'deals'
            AND properties->>'hs_is_closed_won' = 'true'
            AND properties->>'closedate' IS NOT NULL
            AND properties->>'closedate' != ''
            AND (properties->>'closedate')::date >= $2::date
            AND (properties->>'closedate')::date <= $3::date
            AND ${creditingPath} IS NOT NULL
            AND ${creditingPath} != ''${pipelineFilter}
          GROUP BY owner_id, quarter
          ORDER BY owner_id, quarter`,
          pipelineScope.length > 0
            ? [orgId, earliestStart, latestEnd, pipelineScope]
            : [orgId, earliestStart, latestEnd]
        );

  // Build a lookup: ownerId -> period-key -> amount. For the closed_won
  // basis the period key is already "Q{N}-{YYYY}"; for recognized_revenue
  // it's a "YYYY-MM" month that must be mapped onto whichever requested
  // period label contains it (quarterly/monthly/yearly).
  const actualMap = new Map<string, Map<string, number>>();
  if (quotaConfig.attainmentBasis === "recognized_revenue") {
    const monthToPeriod = new Map<string, string>();
    for (let i = 0; i < periods.length; i++) {
      const range = resolvedRanges[i];
      let cursor = range.start.slice(0, 7);
      const endMonth = range.end.slice(0, 7);
      while (cursor <= endMonth) {
        monthToPeriod.set(cursor, periods[i]);
        const [y, m] = cursor.split("-").map(Number);
        const next = new Date(y, m, 1); // m is 1-indexed already => next month
        cursor = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}`;
      }
    }
    for (const row of dealRows as Array<{ owner_id: string | null; period_key: string; total_amount: string }>) {
      if (!row.owner_id) continue;
      const period = monthToPeriod.get(row.period_key);
      if (!period) continue;
      if (!actualMap.has(row.owner_id)) actualMap.set(row.owner_id, new Map());
      const m = actualMap.get(row.owner_id)!;
      m.set(period, (m.get(period) ?? 0) + (Number(row.total_amount) || 0));
    }
  } else {
    for (const row of dealRows as Array<{ owner_id: string | null; quarter: string; total_amount: string }>) {
      if (!row.owner_id) continue;
      if (!actualMap.has(row.owner_id)) actualMap.set(row.owner_id, new Map());
      actualMap.get(row.owner_id)!.set(row.quarter, Number(row.total_amount) || 0);
    }
  }

  // ─── 2. Fetch quota rows for these periods ────────────────────
  // ramp_schedule/rep_start_date (declarative step ramp) and
  // effective_from/effective_to (calendar-day proration) are additive
  // columns from NULL on every pre-existing row, which
  // resolves to today's exact linear-ramp / never-prorated behavior below.
  const quotaRows = await client.unsafe<Array<{
    owner_id: string;
    period: string;
    total_quota: string;
    ramp_months: string | null;
    ramp_current_month: string | null;
    ramp_schedule: RampScheduleStep[] | null;
    rep_start_date: string | null;
    effective_from: string | null;
    effective_to: string | null;
  }>>(
    `SELECT owner_id, period, total_quota, ramp_months, ramp_current_month,
      ramp_schedule, rep_start_date, effective_from, effective_to
    FROM quotas
    WHERE org_id = $1
      AND owner_id != 'team'
      AND period = ANY($2)
    ORDER BY owner_id, period`,
    [orgId, periods]
  );

  // Build a lookup: ownerId -> period -> quota info
  const quotaMap = new Map<string, Map<string, {
    totalQuota: number;
    rampMonths: number | null;
    rampCurrentMonth: number | null;
    rampSchedule: RampScheduleStep[] | null;
    repStartDate: string | null;
    effectiveFrom: string | null;
    effectiveTo: string | null;
  }>>();
  for (const row of quotaRows) {
    if (!quotaMap.has(row.owner_id)) quotaMap.set(row.owner_id, new Map());
    quotaMap.get(row.owner_id)!.set(row.period, {
      totalQuota: Number(row.total_quota) || 0,
      rampMonths: row.ramp_months ? Number(row.ramp_months) : null,
      rampCurrentMonth: row.ramp_current_month ? Number(row.ramp_current_month) : null,
      rampSchedule: Array.isArray(row.ramp_schedule) ? row.ramp_schedule : null,
      repStartDate: row.rep_start_date ?? null,
      effectiveFrom: row.effective_from ?? null,
      effectiveTo: row.effective_to ?? null,
    });
  }

  // ─── 3. Collect all unique owner IDs from both deals and quotas ───
  const allOwnerIds = new Set<string>();
  for (const id of actualMap.keys()) allOwnerIds.add(id);
  for (const id of quotaMap.keys()) allOwnerIds.add(id);

  // Period label -> date range, for calendar-day proration.
  const periodRangeMap = new Map<string, { start: string; end: string }>();
  for (let i = 0; i < periods.length; i++) periodRangeMap.set(periods[i], resolvedRanges[i]);

  const prorationPolicy = quotaConfig.prorationPolicy ?? DEFAULT_QUOTA_CONFIG.prorationPolicy;

  // Effective quota for a resolved quota-row (ramp branch, then proration).
  // Factored out so both the per-quarter loop and the
  // calibratedExpected current-period branch share identical logic.
  function resolveEffectiveQuota(
    quotaInfo: {
      totalQuota: number;
      rampMonths: number | null;
      rampCurrentMonth: number | null;
      rampSchedule: RampScheduleStep[] | null;
      repStartDate: string | null;
      effectiveFrom: string | null;
      effectiveTo: string | null;
    },
    period: string
  ): { effectiveQuota: number; isRamp: boolean } {
    const range = periodRangeMap.get(period) ?? quarterToDateRange(period);
    const { effectiveQuota: rampAdjusted, isRamp } = effectiveQuotaWithRamp(
      quotaInfo.totalQuota,
      { rampMonths: quotaInfo.rampMonths, rampCurrentMonth: quotaInfo.rampCurrentMonth },
      { rampSchedule: quotaInfo.rampSchedule, repStartDate: quotaInfo.repStartDate, referenceDate: range.end }
    );
    const prorated = prorateQuota(
      rampAdjusted,
      prorationPolicy,
      { effectiveFrom: quotaInfo.effectiveFrom, effectiveTo: quotaInfo.effectiveTo },
      range
    );
    return { effectiveQuota: prorated, isRamp };
  }

  // ─── 4. Build per-rep attainment ──────────────────────────────
  const reps: RepAttainment[] = [];
  const repTotalsForRollup: Array<{ ownerId: string; quota: number; actual: number }> = [];
  const currentPeriod = periods[periods.length - 1];

  for (const ownerId of allOwnerIds) {
    const ownerActuals = actualMap.get(ownerId);
    const ownerQuotas = quotaMap.get(ownerId);

    const quarters: QuarterAttainment[] = [];
    let attainmentSum = 0;
    let attainmentCount = 0;
    let isCurrentlyRamping = false;

    for (const period of periods) {
      const actual = ownerActuals?.get(period) ?? 0;
      const quotaInfo = ownerQuotas?.get(period);
      const quota = quotaInfo?.totalQuota ?? 0;

      const { effectiveQuota, isRamp } = quotaInfo
        ? resolveEffectiveQuota(quotaInfo, period)
        : { effectiveQuota: 0, isRamp: false };

      const attainment = effectiveQuota > 0 ? actual / effectiveQuota : 0;

      if (period === currentPeriod && isRamp) {
        isCurrentlyRamping = true;
      }

      quarters.push({
        period,
        quota,
        effectiveQuota: Math.round(effectiveQuota),
        actual: Math.round(actual),
        attainment,
        isRamp,
      });

      // Only count quarters with a quota for rolling average
      if (effectiveQuota > 0) {
        attainmentSum += attainment;
        attainmentCount++;
      }
    }

    const avgAttainment = attainmentCount > 0 ? attainmentSum / attainmentCount : 0;

    // Calibrated expected = current quarter quota * avg attainment
    const currentQuotaInfo = ownerQuotas?.get(currentPeriod);
    let calibratedExpected: number | null = null;
    if (currentQuotaInfo && avgAttainment > 0) {
      const { effectiveQuota: currentEffective } = resolveEffectiveQuota(currentQuotaInfo, currentPeriod);
      calibratedExpected = Math.round(currentEffective * avgAttainment);
    }

    reps.push({
      ownerId,
      quarters,
      avgAttainment,
      calibratedExpected,
      isCurrentlyRamping,
    });

    const currentQuarter = quarters.find((q) => q.period === currentPeriod);
    repTotalsForRollup.push({
      ownerId,
      quota: currentQuarter?.effectiveQuota ?? 0,
      actual: currentQuarter?.actual ?? 0,
    });
  }

  // Sort reps: fully ramped first (by avgAttainment desc), then ramping
  reps.sort((a, b) => {
    if (a.isCurrentlyRamping !== b.isCurrentlyRamping) {
      return a.isCurrentlyRamping ? 1 : -1;
    }
    return b.avgAttainment - a.avgAttainment;
  });

  // ─── 5. Team average ───────────────────────────────────────────
  // rampExcludedFromTeamAverage=true (default) reproduces today's only
  // behavior: ramp reps excluded from the team average.
  const teamAverageCandidates = quotaConfig.rampExcludedFromTeamAverage
    ? reps.filter((r) => !r.isCurrentlyRamping && r.avgAttainment > 0)
    : reps.filter((r) => r.avgAttainment > 0);
  const teamAvgAttainment =
    teamAverageCandidates.length > 0
      ? teamAverageCandidates.reduce((sum, r) => sum + r.avgAttainment, 0) / teamAverageCandidates.length
      : 0;

  // ─── 6. Roll-up groups ────────────────────
  // [] rollups (the default) reproduces today's exact two-level rep/'team'
  // behavior — no group aggregation, empty array returned.
  const rollups = aggregateRollups(repTotalsForRollup, quotaConfig.rollups ?? DEFAULT_QUOTA_CONFIG.rollups);

  return { reps, teamAvgAttainment, periods, rollups };
}
