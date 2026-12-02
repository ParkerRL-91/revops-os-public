import type { MonthlyOutput } from "../types";

// The two additive `Record<string, number>` dimensions on MonthlyOutput.
// Excluded up front (rather than filtered
// structurally) because they're optional fields: indexing a mapped type at
// an optional key's position yields `| undefined` even when that key's own
// mapped value is `never`, which would otherwise widen NumericOutputKey.
type RecordDimensionKey = "bookingsByType" | "bookingsByRevenueCategory";
const RECORD_OUTPUT_KEYS: readonly RecordDimensionKey[] = ["bookingsByType", "bookingsByRevenueCategory"];

type NumericOutputKey = {
  [K in Exclude<keyof MonthlyOutput, RecordDimensionKey>]: MonthlyOutput[K] extends number ? K : never;
}[Exclude<keyof MonthlyOutput, RecordDimensionKey>];

/** Additively merge a partial `Record<string, number>` dimension into `target` (in-place). */
function mergeRecordField(
  target: Record<string, number>,
  partial: Record<string, number> | undefined
): Record<string, number> {
  if (!partial) return target;
  const merged = { ...target };
  for (const [k, v] of Object.entries(partial)) {
    merged[k] = roundTo((merged[k] || 0) + v, 2);
  }
  return merged;
}

export function roundTo(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

/**
 * Derive a "YYYY-MM" month key from a Date using UTC fields exclusively.
 *
 * date-fns `format`/`startOfMonth` read the LOCAL timezone, so the same Date
 * instant produces a different month key depending on the host's `TZ` (e.g. a
 * UTC-midnight instant reads as the previous day/month in a negative-offset
 * zone). Every month key in the forecast/rev-rec engines must be derived the
 * same way regardless of host timezone, so this is the only sanctioned way to
 * turn a Date into a month key.
 */
export function monthKeyUTC(date: Date): string {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  return `${year}-${String(month).padStart(2, "0")}`;
}

/**
 * Add `n` months to a "YYYY-MM" key using pure integer arithmetic — no Date
 * object involved, so it is inherently timezone-independent.
 */
export function addMonthsToKey(key: string, n: number): string {
  const [yearStr, monthStr] = key.split("-");
  const totalMonths = parseInt(yearStr, 10) * 12 + (parseInt(monthStr, 10) - 1) + n;
  const year = Math.floor(totalMonths / 12);
  const month = (totalMonths % 12) + 1;
  return `${year}-${String(month).padStart(2, "0")}`;
}

/**
 * Parse a "YYYY-MM-DD" (or "YYYY-MM") date-only string into UTC midnight of
 * that calendar date. Unlike `new Date(dateString)`/date-fns `parseISO`
 * (which read the local timezone for date-only strings in some engines'
 * usage patterns), this always yields the same UTC instant for the same
 * calendar date regardless of host `TZ`.
 */
export function parseDateOnlyUTC(dateStr: string): Date {
  const [year, month, day] = dateStr.split("-").map((s) => parseInt(s, 10));
  return new Date(Date.UTC(year, (month || 1) - 1, day || 1));
}

export function monthRange(startMonth: string, endMonth: string): string[] {
  const months: string[] = [];
  let current = startMonth;

  while (current <= endMonth) {
    months.push(current);
    current = addMonthsToKey(current, 1);
  }

  return months;
}

export function emptyOutput(month: string, segment: string): MonthlyOutput {
  return {
    month,
    segment,
    revenueSoftware: 0,
    revenueServices: 0,
    revenueContracted: 0,
    revenuePipeline: 0,
    revenueForecasted: 0,
    revenueTotal: 0,
    arrContracted: 0,
    arrPipelineNew: 0,
    arrPipelineCumulative: 0,
    arrForecasted: 0,
    arrNrrChange: 0,
    arrTotal: 0,
    bookingsSoftware: 0,
    bookingsServices: 0,
    bookingsContracted: 0,
    bookingsPipeline: 0,
    bookingsForecasted: 0,
    bookingsTotal: 0,
    bookingsByType: {},
    bookingsByRevenueCategory: {},
    pipelineSoftware: 0,
    pipelineServices: 0,
    pipelineTotal: 0,
    cashContracted: 0,
    cashPipelineRenewal: 0,
    cashPipelineNewBusiness: 0,
    cashForecasted: 0,
    cashTotal: 0,
    totalCustomers: 0,
    newCustomers: 0,
    dealCount: 0,
  };
}

/**
 * Merge partial outputs into a full output map.
 * Additive merge — all numeric fields are summed.
 */
export function mergeOutputs(
  base: Map<string, Map<string, MonthlyOutput>>,
  layer: Map<string, Map<string, Partial<MonthlyOutput>>>
): void {
  for (const [segment, monthMap] of layer) {
    if (!base.has(segment)) base.set(segment, new Map());
    const baseSegment = base.get(segment)!;

    for (const [month, partial] of monthMap) {
      if (!baseSegment.has(month)) {
        baseSegment.set(month, emptyOutput(month, segment));
      }
      const out = baseSegment.get(month)!;

      for (const [key, value] of Object.entries(partial)) {
        if (typeof value === "number" && key !== "month" && key !== "segment") {
          const numKey = key as NumericOutputKey;
          out[numKey] = roundTo((out[numKey] || 0) + value, 2);
        }
      }

      for (const recordKey of RECORD_OUTPUT_KEYS) {
        out[recordKey] = mergeRecordField(out[recordKey] || {}, partial[recordKey]);
      }
    }
  }
}

/**
 * Flatten output map to array, adding totals row per month.
 */
export function flattenOutputs(
  outputs: Map<string, Map<string, MonthlyOutput>>,
  startMonth: string,
  endMonth: string
): MonthlyOutput[] {
  const months = monthRange(startMonth, endMonth);
  const result: MonthlyOutput[] = [];

  for (const [segment, monthMap] of outputs) {
    for (const month of months) {
      result.push(monthMap.get(month) || emptyOutput(month, segment));
    }
  }

  // Add "_total" rows
  for (const month of months) {
    const total = emptyOutput(month, "_total");
    for (const [segment, monthMap] of outputs) {
      const segOut = monthMap.get(month);
      if (!segOut) continue;
      for (const [key, value] of Object.entries(segOut)) {
        if (typeof value === "number" && key !== "month" && key !== "segment") {
          const numKey = key as NumericOutputKey;
          total[numKey] = roundTo((total[numKey] || 0) + value, 2);
        }
      }

      for (const recordKey of RECORD_OUTPUT_KEYS) {
        total[recordKey] = mergeRecordField(total[recordKey] || {}, segOut[recordKey]);
      }
    }
    result.push(total);
  }

  // Ensure integer fields are always whole numbers (they can become fractional
  // when segment redistribution divides values like 1 deal / 3 segments = 0.33)
  const integerFields = new Set<NumericOutputKey>(["totalCustomers", "newCustomers", "dealCount"]);
  for (const row of result) {
    for (const field of integerFields) {
      if (field in row) {
        row[field] = Math.round(row[field]);
      }
    }
  }

  return result;
}
