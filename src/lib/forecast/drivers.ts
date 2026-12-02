/**
 * Custom assumption drivers + seasonality curve resolution.
 *
 * Two independent, additive concerns live here:
 *
 * 1. Drivers: the 7 SYSTEM drivers (winRate, avgDealSize, avgARR,
 *    avgServiceRevenue, timeToClose, timeToCloseAdjusted, nrr) continue to
 *    read/write `forecast_assumptions` completely unchanged — nothing in
 *    this module touches that table's rows. `resolveDrivers` merges those 7
 *    system values with org-defined CUSTOM drivers
 *    (`forecast_driver_definitions` + `forecast_driver_values`) into one
 *    flat key->value map, keyed by driver key, that a custom metric formula
 *    can reference (see the scenario GET route). An org with no custom
 *    driver definitions resolves to exactly the 7 system driver keys — the
 *    same values `ScenarioAssumptions` already exposed before this module
 *    existed.
 *
 * 2. Seasonality: `resolveSeasonalityWeights` looks up a named curve from
 *    `orgConfig.forecast.seasonalityCurves` and normalizes its 12 weights to
 *    shares of their own sum (so [1,1,...,1] — the flat/identity curve — and
 *    any other 12 EQUAL weights all resolve to the identical
 *    1/12-per-month distribution used by today's unphased arithmetic).
 *    `null`/unknown curve key resolves to the flat 12x(1/12) array, which is
 *    mathematically the no-op distribution: applying it to an amount that
 *    would otherwise land entirely in one month, spread evenly across 12,
 *    reproduces today's behavior only when a consumer OPTS IN to spreading
 *    at all — the forecasted/pipeline engines apply a curve only when a
 *    scenario has explicitly selected one, so an unset `seasonalityCurve`
 *    changes nothing.
 */

import type { ScenarioAssumptions } from "./types";
import type { ForecastConfig, CustomMetric } from "@/lib/config/registry";
import { evaluateFormula } from "@/lib/formula";

// ─── System drivers ──────────────────────────────────────────────

/**
 * The 7 system driver keys, in the same names `ScenarioAssumptions` already
 * uses. Kept as a const tuple so `resolveDrivers` can iterate it without
 * risking drift from the interface shape.
 */
export const SYSTEM_DRIVER_KEYS = [
  "winRate",
  "avgDealSize",
  "avgARR",
  "avgServiceRevenue",
  "timeToClose",
  "timeToCloseAdjusted",
  "nrr",
] as const;

export type SystemDriverKey = (typeof SYSTEM_DRIVER_KEYS)[number];

export interface DriverDefinition {
  id: string;
  key: string;
  label: string;
  defaultValue: number;
  archived: boolean;
}

export interface DriverValue {
  driverId: string;
  segmentKey: string;
  value: number;
}

/**
 * Resolve the flat driver map for one scenario/segment: the 7 system driver
 * values from `ScenarioAssumptions` (unchanged, still backed by
 * forecast_assumptions) merged with custom driver values. A custom driver
 * with no row for this segment falls back to its definition's
 * `defaultValue`; a segment-specific value (segmentKey matching `segment`)
 * takes precedence over a "_all" row.
 *
 * Never throws. `assumptions` may be undefined (segment not yet configured)
 * — system driver keys are simply omitted rather than resolving to garbage.
 */
export function resolveDrivers(
  segment: string,
  assumptions: ScenarioAssumptions | undefined,
  definitions: DriverDefinition[],
  values: DriverValue[]
): Record<string, number> {
  const resolved: Record<string, number> = {};

  if (assumptions) {
    resolved.winRate = assumptions.winRate;
    resolved.avgDealSize = assumptions.avgDealSize;
    resolved.avgARR = assumptions.avgARR;
    resolved.avgServiceRevenue = assumptions.avgServiceRevenue;
    resolved.timeToClose = assumptions.timeToClose;
    resolved.timeToCloseAdjusted = assumptions.timeToCloseAdjusted;
    resolved.nrr = assumptions.nrr;
  }

  const valuesByDriver = new Map<string, DriverValue[]>();
  for (const v of values) {
    const list = valuesByDriver.get(v.driverId) ?? [];
    list.push(v);
    valuesByDriver.set(v.driverId, list);
  }

  for (const def of definitions) {
    const rowsForDriver = valuesByDriver.get(def.id) ?? [];
    const segmentRow = rowsForDriver.find((v) => v.segmentKey === segment);
    const allRow = rowsForDriver.find((v) => v.segmentKey === "_all");
    resolved[def.key] = segmentRow?.value ?? allRow?.value ?? def.defaultValue;
  }

  return resolved;
}

// ─── Custom computed metrics ───────────────────────────────────────

/**
 * Evaluate every non-archived custom metric formula against one output row
 * (any object whose numeric-valued keys are exposed to the formula as
 * identifiers — in practice the 27 numeric MonthlyOutput/forecast_outputs
 * fields, plus resolved drivers passed in `drivers`) via the safe formula
 * DSL. Returns a flat `{ [metricKey]: value | null }` map — `null` when a
 * formula fails to parse/evaluate (unknown identifier, syntax error, etc.),
 * so a bad formula degrades to a visible null rather than throwing and
 * breaking the whole scenario response.
 *
 * Called ONLY when `metrics.length > 0` (see the scenario GET route) — an
 * org with no custom metrics never invokes this function at all, so the
 * response shape is byte-identical to before this module existed.
 */
export function evaluateCustomMetrics(
  output: Record<string, unknown>,
  drivers: Record<string, number>,
  metrics: CustomMetric[]
): Record<string, number | string | boolean | null> {
  const context: Record<string, unknown> = { ...drivers };
  for (const [key, value] of Object.entries(output)) {
    if (typeof value === "number") context[key] = value;
  }

  const result: Record<string, number | string | boolean | null> = {};
  for (const metric of metrics) {
    if (metric.archived) continue;
    const evaluated = evaluateFormula(metric.formula, context);
    result[metric.key] = evaluated.ok ? evaluated.value : null;
  }
  return result;
}

// ─── Seasonality ─────────────────────────────────────────────────

export const FLAT_SEASONALITY_WEIGHTS: number[] = Array(12).fill(1 / 12);

/**
 * Resolve a named curve's 12 weights, normalized to shares of their own sum
 * (so any 12 equal weights — including the [1,1,...,1] identity curve — are
 * mathematically indistinguishable from FLAT_SEASONALITY_WEIGHTS). Returns
 * FLAT_SEASONALITY_WEIGHTS when `curveKey` is null/undefined or not found in
 * `curves` (e.g. archived-by-removal, or a scenario referencing a curve an
 * org later deleted from config) — never throws, degrades to the identity
 * distribution.
 */
export function resolveSeasonalityWeights(
  curveKey: string | null | undefined,
  curves: ForecastConfig["seasonalityCurves"]
): number[] {
  if (!curveKey) return FLAT_SEASONALITY_WEIGHTS;
  const raw = curves[curveKey];
  if (!raw || raw.length !== 12) return FLAT_SEASONALITY_WEIGHTS;

  const sum = raw.reduce((s, w) => s + w, 0);
  if (sum <= 0) return FLAT_SEASONALITY_WEIGHTS;

  return raw.map((w) => w / sum);
}

/**
 * Derive a 12-weight curve from a set of historical monthly actuals
 * (e.g. trailing 12-36 months of bookings), by averaging same-calendar-month
 * values and normalizing to shares of their sum. `monthlyValues` is keyed by
 * "YYYY-MM"; months are bucketed by their calendar month (0=Jan..11=Dec)
 * across however many years of history are present. Returns
 * FLAT_SEASONALITY_WEIGHTS if there is no usable signal (empty input, or
 * every bucket sums to <= 0) so a caller can always apply the result safely.
 */
export function deriveSeasonalityFromActuals(monthlyValues: Record<string, number>): number[] {
  const buckets = Array(12).fill(0);
  const counts = Array(12).fill(0);

  for (const [month, value] of Object.entries(monthlyValues)) {
    const monthIdx = parseInt(month.slice(5, 7), 10) - 1;
    if (monthIdx < 0 || monthIdx > 11 || !Number.isFinite(value)) continue;
    buckets[monthIdx] += value;
    counts[monthIdx] += 1;
  }

  const averaged = buckets.map((total, i) => (counts[i] > 0 ? total / counts[i] : 0));
  const sum = averaged.reduce((s, w) => s + w, 0);
  if (sum <= 0) return FLAT_SEASONALITY_WEIGHTS;

  return averaged.map((w) => Math.max(0, w) / sum);
}

/**
 * Apply a resolved (already-normalized) 12-weight curve to redistribute a
 * total value across the 12 months starting at `anchorMonth` (inclusive),
 * calendar-month-aligned: `weights[0]` always lands on January regardless of
 * which month `anchorMonth` falls in, matching how a seasonality curve is
 * defined (Jan..Dec) rather than relative to an arbitrary start. Returns a
 * map of "YYYY-MM" -> allocated amount for exactly the 12 months of
 * `anchorMonth`'s calendar year. Passing FLAT_SEASONALITY_WEIGHTS distributes
 * `total` evenly across the 12 months (total / 12 each), which is a
 * DIFFERENT distribution than "the whole total in one month" — callers only
 * invoke this when a scenario has opted into seasonality; the default
 * (unphased) code path never calls this function at all.
 */
export function applySeasonality(
  total: number,
  anchorYear: number,
  weights: number[] = FLAT_SEASONALITY_WEIGHTS
): Record<string, number> {
  const out: Record<string, number> = {};
  for (let i = 0; i < 12; i++) {
    const month = `${anchorYear}-${String(i + 1).padStart(2, "0")}`;
    out[month] = total * weights[i];
  }
  return out;
}
