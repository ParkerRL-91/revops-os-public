/**
 * Multi-method forecast registry
 *
 * Composes the pure per-method functions (weighted pipeline, scenario model,
 * submissions rollup, trend projection) according to
 * `orgConfig.forecast.multiMethod`. With no stored config,
 * `DEFAULT_MULTI_METHOD_CONFIG` enables exactly `weighted_pipeline` and
 * `scenario_model` — the two methods the pre-registry route always computed
 * — with the same confidence thresholds and the same current-quarter window,
 * so `/api/forecast/multi-method`'s response is byte-identical for an
 * unconfigured org (see multi-method.registry.test.ts's backward-compat guard).
 */

import { DEFAULT_MULTI_METHOD_CONFIG, type MultiMethodConfig, type MultiMethodKey } from "@/lib/config/registry";
import { weightedPipelineMethod } from "./weighted-pipeline";
import { scenarioModelMethod } from "./scenario-model";
import { submissionsRollupMethod } from "./submissions-rollup";
import { trendProjectionMethod } from "./trend-projection";
import type { MethodFn, MethodResult } from "./types";

export type { MethodResult, MultiMethodWindow } from "./types";
export { resolveWindow } from "./window";

export const METHOD_REGISTRY: Record<MultiMethodKey, MethodFn> = {
  weighted_pipeline: weightedPipelineMethod,
  scenario_model: scenarioModelMethod,
  submissions_rollup: submissionsRollupMethod,
  trend_projection: trendProjectionMethod,
};

export interface MultiMethodResponse {
  methods: MethodResult[];
  confidence: "high" | "medium" | "low";
  /** Weighted blend of every enabled method's value, by its configured weight. */
  blendedValue: number;
}

/**
 * Confidence is "high" when every pairwise diff (as a fraction of the larger
 * value) among enabled methods is below `thresholds.high`, "medium" when
 * below `thresholds.low`, else "low" — generalizing the pre-registry route's
 * two-method comparison to N methods via the worst (largest) pairwise diff.
 * With exactly two enabled methods (today's default), this is identical to
 * the original single-comparison logic.
 */
export function computeConfidence(
  values: number[],
  thresholds: MultiMethodConfig["confidenceThresholds"]
): "high" | "medium" | "low" {
  const positive = values.filter((v) => v > 0);
  if (positive.length < 2) return "low";

  let worstDiff = 0;
  for (let i = 0; i < positive.length; i++) {
    for (let j = i + 1; j < positive.length; j++) {
      const diff = Math.abs(positive[i] - positive[j]) / Math.max(positive[i], positive[j]);
      worstDiff = Math.max(worstDiff, diff);
    }
  }

  if (worstDiff < thresholds.high) return "high";
  if (worstDiff < thresholds.low) return "medium";
  return "low";
}

/**
 * Run every enabled method in `config.methods` and blend the results.
 * `config` defaults to `DEFAULT_MULTI_METHOD_CONFIG` — running with no
 * config produces the pre-registry route's exact two-method response.
 * `methodRegistry` is an optional defaulted parameter (defaults to the real
 * `METHOD_REGISTRY`) so tests can inject stub method functions without
 * hitting the database; no production call site overrides it.
 */
export async function runMultiMethodForecast(
  orgId: string,
  config: MultiMethodConfig = DEFAULT_MULTI_METHOD_CONFIG,
  methodRegistry: Record<MultiMethodKey, MethodFn> = METHOD_REGISTRY
): Promise<MultiMethodResponse> {
  const enabledKeys = (Object.keys(config.methods) as MultiMethodKey[]).filter(
    (key) => config.methods[key]?.enabled
  );

  const results = await Promise.all(
    enabledKeys.map(async (key) => ({ key, result: await methodRegistry[key]({ orgId, window: config.window }) }))
  );

  const methods = results.map((r) => r.result);
  const confidence = computeConfidence(
    methods.map((m) => m.value),
    config.confidenceThresholds
  );

  const totalWeight = results.reduce((sum, r) => sum + (config.methods[r.key]?.weight ?? 0), 0);
  const blendedValue =
    totalWeight > 0
      ? results.reduce((sum, r) => sum + r.result.value * (config.methods[r.key]?.weight ?? 0), 0) / totalWeight
      : 0;

  return { methods, confidence, blendedValue };
}
