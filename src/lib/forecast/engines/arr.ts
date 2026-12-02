import type { MonthlyOutput, ScenarioAssumptions } from "../types";
import { roundTo, monthRange } from "./utils";
import { FORECAST_POLICY_DEFAULTS, type ForecastPolicy } from "../policy";

/**
 * Apply NRR changes to forecasted ARR.
 *
 * NRR is applied on a configurable cadence (quarterly by default): existing
 * ARR base × (NRR - 1) per cadence period.
 *
 * The base excludes `arrContracted` on purpose — contracted.ts already
 * compounds NRR into renewal `arrContracted` values via
 * Math.pow(contractedNrr, renewalN). Including arrContracted here would
 * double-count that same expansion economics. This adjustment only
 * applies to arrForecasted, which carries no NRR elsewhere.
 *
 * `policy` is an optional defaulted parameter: with no
 * policy passed, it defaults to `FORECAST_POLICY_DEFAULTS`, whose
 * `nrr.cadenceMonths` (3) reproduces this engine's pre-existing hardcoded
 * quarterly cadence bit-for-bit.
 */
export function applyNRRToOutputs(
  outputs: Map<string, Map<string, MonthlyOutput>>,
  assumptions: ScenarioAssumptions[],
  startMonth: string,
  endMonth: string,
  policy: ForecastPolicy = FORECAST_POLICY_DEFAULTS
): void {
  const months = monthRange(startMonth, endMonth);
  const assumptionMap = new Map(assumptions.map((a) => [a.segmentKey, a]));
  const cadenceMonths = policy.nrr.cadenceMonths;

  for (const [segment, monthMap] of outputs) {
    if (segment === "_total") continue;

    const segAssumptions = assumptionMap.get(segment);
    const nrr = segAssumptions?.nrr ?? 1.0;
    let cumulativeNRRChange = 0;

    for (let i = 0; i < months.length; i++) {
      const month = months[i];
      const out = monthMap.get(month);
      if (!out) continue;

      // Apply NRR on the configured cadence — only when NRR != 1.0
      // Base is arrForecasted only — arrContracted's NRR is already
      // compounded by contracted.ts and must not be re-applied here.
      if (nrr !== 1.0 && i > 0 && i % cadenceMonths === 0) {
        const forecastedBase = out.arrForecasted || 0;
        const quarterlyChange = roundTo(forecastedBase * (nrr - 1), 2);
        cumulativeNRRChange = roundTo(cumulativeNRRChange + quarterlyChange, 2);
      }

      out.arrNrrChange = cumulativeNRRChange;
      out.arrTotal = roundTo(
        (out.arrContracted || 0) +
        (out.arrPipelineCumulative || 0) +
        (out.arrForecasted || 0) +
        cumulativeNRRChange,
        2
      );
    }
  }
}

/**
 * Compute cumulative customer counts across months.
 */
export function computeCumulativeCustomers(
  outputs: Map<string, Map<string, MonthlyOutput>>,
  startMonth: string,
  endMonth: string,
  baseCustomers: number = 0
): void {
  const months = monthRange(startMonth, endMonth);

  for (const [segment, monthMap] of outputs) {
    if (segment === "_total") continue;

    let cumulative = baseCustomers;

    for (const month of months) {
      const out = monthMap.get(month);
      if (!out) continue;
      cumulative += out.newCustomers || 0;
      out.totalCustomers = cumulative;
    }
  }
}
