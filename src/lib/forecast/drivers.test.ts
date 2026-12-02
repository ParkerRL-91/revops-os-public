import { describe, it, expect } from "vitest";
import {
  resolveDrivers,
  resolveSeasonalityWeights,
  applySeasonality,
  deriveSeasonalityFromActuals,
  FLAT_SEASONALITY_WEIGHTS,
  SYSTEM_DRIVER_KEYS,
  type DriverDefinition,
  type DriverValue,
} from "./drivers";
import { resolveConfigSection, CONFIG_REGISTRY, DEFAULT_FORECAST_CONFIG } from "@/lib/config/registry";
import type { ScenarioAssumptions } from "./types";

const assumptions: ScenarioAssumptions = {
  segmentKey: "us",
  winRate: 0.3,
  avgDealSize: 90000,
  avgARR: 75000,
  avgServiceRevenue: 15000,
  timeToClose: 12,
  timeToCloseAdjusted: 14,
  nrr: 1.05,
};

// ─── Guard 1: backward-compat / defaults-equivalence ─────────────

describe("resolveDrivers — backward-compat guard", () => {
  it("with no custom driver definitions, resolves to exactly the 7 system driver keys read from forecast_assumptions", () => {
    const resolved = resolveDrivers("us", assumptions, [], []);
    expect(Object.keys(resolved).sort()).toEqual([...SYSTEM_DRIVER_KEYS].sort());
    expect(resolved).toEqual({
      winRate: 0.3,
      avgDealSize: 90000,
      avgARR: 75000,
      avgServiceRevenue: 15000,
      timeToClose: 12,
      timeToCloseAdjusted: 14,
      nrr: 1.05,
    });
  });

  it("never mutates or reads anything beyond the passed-in ScenarioAssumptions object — same values in, same values out", () => {
    const first = resolveDrivers("us", assumptions, [], []);
    const second = resolveDrivers("us", { ...assumptions }, [], []);
    expect(second).toEqual(first);
  });

  it("omits system driver keys entirely when assumptions is undefined (segment not configured), rather than resolving to garbage", () => {
    const resolved = resolveDrivers("row", undefined, [], []);
    expect(resolved).toEqual({});
  });
});

describe("resolveSeasonalityWeights — backward-compat guard", () => {
  it("resolves to FLAT_SEASONALITY_WEIGHTS when curveKey is null", () => {
    expect(resolveSeasonalityWeights(null, {})).toEqual(FLAT_SEASONALITY_WEIGHTS);
  });

  it("resolves to FLAT_SEASONALITY_WEIGHTS when curveKey is unset (undefined)", () => {
    expect(resolveSeasonalityWeights(undefined, { q4_heavy: Array(12).fill(1) })).toEqual(
      FLAT_SEASONALITY_WEIGHTS
    );
  });

  it("resolves to FLAT_SEASONALITY_WEIGHTS when curveKey does not exist in curves", () => {
    expect(resolveSeasonalityWeights("missing", {})).toEqual(FLAT_SEASONALITY_WEIGHTS);
  });

  it("a curve of 12 equal weights (e.g. all 1s) normalizes to the identical flat distribution", () => {
    const flatNamed = resolveSeasonalityWeights("flat_named", { flat_named: Array(12).fill(1) });
    expect(flatNamed).toEqual(FLAT_SEASONALITY_WEIGHTS);

    const flatNamedFives = resolveSeasonalityWeights("flat_fives", { flat_fives: Array(12).fill(5) });
    expect(flatNamedFives).toEqual(FLAT_SEASONALITY_WEIGHTS);
  });

  it("applySeasonality with FLAT_SEASONALITY_WEIGHTS spreads a total evenly (today's identity distribution)", () => {
    const result = applySeasonality(1200, 2026);
    expect(result["2026-01"]).toBeCloseTo(100, 5);
    expect(result["2026-12"]).toBeCloseTo(100, 5);
    expect(Object.values(result).reduce((s, v) => s + v, 0)).toBeCloseTo(1200, 5);
  });
});

// ─── Guard 2: config round-trip / migration ──────────────────────

describe("resolveConfigSection — forecast.customMetrics / seasonalityCurves round-trip guard", () => {
  const def = CONFIG_REGISTRY.forecast;

  it("round-trips saved customMetrics and seasonalityCurves unchanged", () => {
    const saved = {
      ...DEFAULT_FORECAST_CONFIG,
      customMetrics: [
        { key: "expansion_efficiency", label: "Expansion Efficiency", formula: "arrTotal / dealCount", archived: false },
      ],
      seasonalityCurves: {
        q4_heavy: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 1, 2, 2, 3],
      },
    };
    const first = resolveConfigSection(def, saved);
    const second = resolveConfigSection(def, first);
    expect(second).toEqual(first);
    expect(first.customMetrics).toEqual(saved.customMetrics);
    expect(first.seasonalityCurves).toEqual(saved.seasonalityCurves);
  });

  it("absent customMetrics/seasonalityCurves resolves to the registered empty defaults ([] and {})", () => {
    const resolved = resolveConfigSection(def, { policy: DEFAULT_FORECAST_CONFIG.policy });
    expect(resolved.customMetrics).toEqual([]);
    expect(resolved.seasonalityCurves).toEqual({});
  });

  it("a legacy stored forecast shape (pre-, no customMetrics/seasonalityCurves keys) migrates additively at read time", () => {
    const legacyShape = {
      policy: DEFAULT_FORECAST_CONFIG.policy,
      stageMappings: { appointmentscheduled: { probability: 0.2 } },
      contractedNrr: 1.1,
    };
    const resolved = resolveConfigSection(def, legacyShape);
    expect(resolved.stageMappings).toEqual(legacyShape.stageMappings);
    expect(resolved.contractedNrr).toBe(1.1);
    expect(resolved.customMetrics).toEqual([]);
    expect(resolved.seasonalityCurves).toEqual({});
  });
});

// ─── Guard 3: config validation ───────────────────────────────────

describe("forecast.seasonalityCurves — config validation guard", () => {
  const def = CONFIG_REGISTRY.forecast;

  it("a curve with fewer than 12 weights fails schema validation and never reaches the resolver's default fallback silently", () => {
    const parsed = def.schema.safeParse({
      ...DEFAULT_FORECAST_CONFIG,
      seasonalityCurves: { too_short: [1, 1, 1] },
    });
    expect(parsed.success).toBe(false);
  });

  it("a curve with a negative weight fails schema validation", () => {
    const parsed = def.schema.safeParse({
      ...DEFAULT_FORECAST_CONFIG,
      seasonalityCurves: { negative: [-1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1] },
    });
    expect(parsed.success).toBe(false);
  });

  it("a curve of all-zero weights fails schema validation (no positive signal)", () => {
    const parsed = def.schema.safeParse({
      ...DEFAULT_FORECAST_CONFIG,
      seasonalityCurves: { all_zero: Array(12).fill(0) },
    });
    expect(parsed.success).toBe(false);
  });

  it("a malformed stored seasonalityCurves value degrades safely: resolveConfigSection falls back to the section defaults, never throws", () => {
    expect(() =>
      resolveConfigSection(def, { ...DEFAULT_FORECAST_CONFIG, seasonalityCurves: { bad: [1, 2, 3] } })
    ).not.toThrow();
    const resolved = resolveConfigSection(def, { ...DEFAULT_FORECAST_CONFIG, seasonalityCurves: { bad: [1, 2, 3] } });
    expect(resolved).toEqual(DEFAULT_FORECAST_CONFIG);
  });

  it("resolveSeasonalityWeights degrades safely (never throws) for a malformed curve length reaching it directly", () => {
    expect(() => resolveSeasonalityWeights("bad", { bad: [1, 2, 3] })).not.toThrow();
    expect(resolveSeasonalityWeights("bad", { bad: [1, 2, 3] })).toEqual(FLAT_SEASONALITY_WEIGHTS);
  });
});

// ─── Custom driver merging (non-guard functional coverage) ────────

describe("resolveDrivers — custom driver merging", () => {
  const definitions: DriverDefinition[] = [
    { id: "drv-1", key: "expansion_rate", label: "Expansion Rate", defaultValue: 0.1, archived: false },
    { id: "drv-2", key: "partner_sourced_pct", label: "Partner Sourced %", defaultValue: 0.2, archived: false },
  ];

  it("falls back to a driver's defaultValue when no value row exists", () => {
    const resolved = resolveDrivers("us", assumptions, definitions, []);
    expect(resolved.expansion_rate).toBe(0.1);
    expect(resolved.partner_sourced_pct).toBe(0.2);
  });

  it("a segment-specific value row overrides the default", () => {
    const values: DriverValue[] = [{ driverId: "drv-1", segmentKey: "us", value: 0.35 }];
    const resolved = resolveDrivers("us", assumptions, definitions, values);
    expect(resolved.expansion_rate).toBe(0.35);
  });

  it("an '_all' value row applies when no segment-specific row exists, but a segment-specific row wins over '_all'", () => {
    const values: DriverValue[] = [
      { driverId: "drv-1", segmentKey: "_all", value: 0.5 },
      { driverId: "drv-1", segmentKey: "us", value: 0.9 },
    ];
    expect(resolveDrivers("us", assumptions, definitions, values).expansion_rate).toBe(0.9);
    expect(resolveDrivers("row", assumptions, definitions, values).expansion_rate).toBe(0.5);
  });

  it("system driver keys and custom driver keys coexist without collision", () => {
    const values: DriverValue[] = [{ driverId: "drv-1", segmentKey: "_all", value: 0.4 }];
    const resolved = resolveDrivers("us", assumptions, definitions, values);
    expect(resolved.winRate).toBe(0.3);
    expect(resolved.expansion_rate).toBe(0.4);
    expect(resolved.partner_sourced_pct).toBe(0.2);
  });
});

describe("deriveSeasonalityFromActuals", () => {
  it("averages same-calendar-month values across years and normalizes to sum to 1", () => {
    const actuals: Record<string, number> = {
      "2024-01": 100,
      "2025-01": 200,
      "2024-12": 400,
      "2025-12": 800,
    };
    const derived = deriveSeasonalityFromActuals(actuals);
    expect(derived.reduce((s, w) => s + w, 0)).toBeCloseTo(1, 5);
    // Dec average (600) is 4x Jan average (150) — ratio preserved after normalization.
    expect(derived[11] / derived[0]).toBeCloseTo(4, 5);
  });

  it("returns FLAT_SEASONALITY_WEIGHTS when given no usable signal", () => {
    expect(deriveSeasonalityFromActuals({})).toEqual(FLAT_SEASONALITY_WEIGHTS);
    expect(deriveSeasonalityFromActuals({ "2026-01": 0, "2026-02": 0 })).toEqual(FLAT_SEASONALITY_WEIGHTS);
  });
});
