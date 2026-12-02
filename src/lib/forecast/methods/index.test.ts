import { describe, it, expect } from "vitest";
import { runMultiMethodForecast, computeConfidence } from "./index";
import { DEFAULT_MULTI_METHOD_CONFIG, resolveConfigSection, CONFIG_REGISTRY, DEFAULT_FORECAST_CONFIG } from "@/lib/config/registry";
import type { MethodFn } from "./types";

const stubMethod = (name: string, value: number, dealCount?: number): MethodFn =>
  async () => ({ name, value, dealCount });

// ─── Guard 1: backward-compat / defaults-equivalence ─────────────
//
// Fixture: the pre-registry route always computed exactly these two values
// (weightedPipeline=100000, scenarioValue=95000) with the pre-existing
// 10%/25% thresholds. This pins that output through the registry's default
// config so an unconfigured org's response never drifts.

describe("runMultiMethodForecast — backward-compat guard", () => {
  const fixtureRegistry = {
    weighted_pipeline: stubMethod("Weighted Pipeline", 100000, 12),
    scenario_model: stubMethod("Scenario Model", 95000),
    submissions_rollup: stubMethod("Submissions Rollup", 999999),
    trend_projection: stubMethod("Trend Projection", 999999),
  };

  it("with no config passed, runs exactly the two default-enabled methods (submissions/trend never invoked)", async () => {
    const result = await runMultiMethodForecast("org-1", undefined, fixtureRegistry);

    expect(result.methods).toEqual([
      { name: "Weighted Pipeline", value: 100000, dealCount: 12 },
      { name: "Scenario Model", value: 95000 },
    ]);
  });

  it("reproduces the pre-registry route's exact confidence classification on the fixture", async () => {
    const result = await runMultiMethodForecast("org-1", undefined, fixtureRegistry);
    // diff = |100000-95000| / 100000 = 0.05 < 0.1 -> "high"
    expect(result.confidence).toBe("high");
  });

  it("DEFAULT_MULTI_METHOD_CONFIG enables exactly weighted_pipeline and scenario_model", () => {
    expect(DEFAULT_MULTI_METHOD_CONFIG.methods.weighted_pipeline.enabled).toBe(true);
    expect(DEFAULT_MULTI_METHOD_CONFIG.methods.scenario_model.enabled).toBe(true);
    expect(DEFAULT_MULTI_METHOD_CONFIG.methods.submissions_rollup.enabled).toBe(false);
    expect(DEFAULT_MULTI_METHOD_CONFIG.methods.trend_projection.enabled).toBe(false);
    expect(DEFAULT_MULTI_METHOD_CONFIG.window).toBe("current_quarter");
    expect(DEFAULT_MULTI_METHOD_CONFIG.confidenceThresholds).toEqual({ high: 0.1, low: 0.25 });
  });

  it("resolveConfigSection resolves an empty forecast section's multiMethod to the default verbatim", () => {
    const resolved = resolveConfigSection(CONFIG_REGISTRY.forecast, {});
    expect(resolved.multiMethod).toEqual(DEFAULT_MULTI_METHOD_CONFIG);
    expect(resolved).toEqual(DEFAULT_FORECAST_CONFIG);
  });
});

// ─── computeConfidence (pure) ─────────────────────────────────────

describe("computeConfidence", () => {
  const thresholds = { high: 0.1, low: 0.25 };

  it("returns low with fewer than two positive values", () => {
    expect(computeConfidence([0], thresholds)).toBe("low");
    expect(computeConfidence([100], thresholds)).toBe("low");
  });

  it("returns high when the worst pairwise diff is below the high threshold", () => {
    expect(computeConfidence([100000, 96000], thresholds)).toBe("high");
  });

  it("returns medium when the worst pairwise diff is between thresholds", () => {
    expect(computeConfidence([100000, 85000], thresholds)).toBe("medium");
  });

  it("returns low when the worst pairwise diff exceeds the low threshold", () => {
    expect(computeConfidence([100000, 50000], thresholds)).toBe("low");
  });
});

// ─── Enabling/weighting methods changes the composite (opt-in behavior) ──

describe("runMultiMethodForecast — opt-in method blending", () => {
  const registry = {
    weighted_pipeline: stubMethod("Weighted Pipeline", 100000),
    scenario_model: stubMethod("Scenario Model", 200000),
    submissions_rollup: stubMethod("Submissions Rollup", 300000),
    trend_projection: stubMethod("Trend Projection", 400000),
  };

  it("enabling a third method changes both the methods list and the blended value", async () => {
    const config = {
      ...DEFAULT_MULTI_METHOD_CONFIG,
      methods: {
        ...DEFAULT_MULTI_METHOD_CONFIG.methods,
        submissions_rollup: { enabled: true, weight: 1 },
      },
    };
    const result = await runMultiMethodForecast("org-1", config, registry);
    expect(result.methods.map((m) => m.name)).toEqual(["Weighted Pipeline", "Scenario Model", "Submissions Rollup"]);
    // (100000 + 200000 + 300000) / 3
    expect(result.blendedValue).toBeCloseTo(200000, 5);
  });

  it("per-method weights change the blended value", async () => {
    const config = {
      ...DEFAULT_MULTI_METHOD_CONFIG,
      methods: {
        ...DEFAULT_MULTI_METHOD_CONFIG.methods,
        weighted_pipeline: { enabled: true, weight: 3 },
        scenario_model: { enabled: true, weight: 1 },
      },
    };
    const result = await runMultiMethodForecast("org-1", config, registry);
    // (100000*3 + 200000*1) / 4 = 125000
    expect(result.blendedValue).toBeCloseTo(125000, 5);
  });

  it("a custom window/threshold config is honored end to end", async () => {
    const config = {
      ...DEFAULT_MULTI_METHOD_CONFIG,
      confidenceThresholds: { high: 0.9, low: 0.99 },
    };
    const result = await runMultiMethodForecast("org-1", config, registry);
    // diff = |100000-200000|/200000 = 0.5, below the widened 0.9 "high" band
    expect(result.confidence).toBe("high");
  });
});

// ─── Guard 3: validation / safe-degradation ────────────────────────

describe("resolveConfigSection — multiMethod validation guard", () => {
  it("falls back to full forecast defaults on a malformed multiMethod shape", () => {
    const malformed = { multiMethod: { methods: "nope", window: "not-a-window" } };
    const result = resolveConfigSection(CONFIG_REGISTRY.forecast, malformed);
    expect(result).toEqual(DEFAULT_FORECAST_CONFIG);
  });

  it("rejects an unknown method key rather than silently accepting it", () => {
    const invalid = {
      multiMethod: {
        methods: { not_a_real_method: { enabled: true, weight: 1 } },
      },
    };
    const result = resolveConfigSection(CONFIG_REGISTRY.forecast, invalid);
    expect(result).toEqual(DEFAULT_FORECAST_CONFIG);
  });

  it("rejects a negative weight by degrading the whole section to defaults", () => {
    const invalid = {
      multiMethod: {
        methods: { weighted_pipeline: { enabled: true, weight: -1 } },
      },
    };
    const result = resolveConfigSection(CONFIG_REGISTRY.forecast, invalid);
    expect(result).toEqual(DEFAULT_FORECAST_CONFIG);
  });
});

// ─── Guard 2: config round-trip ─────────────────────────────────────

describe("resolveConfigSection — multiMethod round-trip guard", () => {
  it("round-trips a saved custom multiMethod config unchanged", () => {
    const saved = {
      ...DEFAULT_FORECAST_CONFIG,
      multiMethod: {
        methods: {
          weighted_pipeline: { enabled: true, weight: 2 },
          scenario_model: { enabled: false, weight: 1 },
          submissions_rollup: { enabled: true, weight: 1 },
          trend_projection: { enabled: false, weight: 1 },
        },
        window: "current_month" as const,
        confidenceThresholds: { high: 0.05, low: 0.2 },
      },
    };
    const first = resolveConfigSection(CONFIG_REGISTRY.forecast, saved);
    const second = resolveConfigSection(CONFIG_REGISTRY.forecast, first);
    expect(second).toEqual(first);
    expect(first.multiMethod.window).toBe("current_month");
    expect(first.multiMethod.methods.submissions_rollup.enabled).toBe(true);
  });
});
