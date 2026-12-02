import { describe, it, expect } from "vitest";
import { staleThreshold, isStale, compareRiskUrgency, DEFAULT_STALE_DAYS, STALE_BENCHMARK_MULTIPLIER } from "./risk-flags";

describe("staleThreshold", () => {
  it("uses benchmark x 1.5 when a benchmark exists", () => {
    expect(staleThreshold(10)).toBe(15);
  });

  it("falls back to the flat 14-day rule when there is no benchmark", () => {
    expect(staleThreshold(null)).toBe(DEFAULT_STALE_DAYS);
  });

  it("falls back to the flat 14-day rule when the benchmark is zero", () => {
    expect(staleThreshold(0)).toBe(DEFAULT_STALE_DAYS);
  });

  it("matches the stage-velocity 'stuck' multiplier exactly", () => {
    expect(staleThreshold(20)).toBe(20 * STALE_BENCHMARK_MULTIPLIER);
  });
});

describe("isStale", () => {
  it("is not stale at or below the benchmark threshold", () => {
    expect(isStale(15, 10)).toBe(false); // exactly 1.5x
  });

  it("is stale just above the benchmark threshold", () => {
    expect(isStale(16, 10)).toBe(true);
  });

  it("uses the flat 14-day rule when there is no benchmark data", () => {
    expect(isStale(14, null)).toBe(false);
    expect(isStale(15, null)).toBe(true);
  });
});

describe("compareRiskUrgency", () => {
  it("sorts more risk flags before fewer", () => {
    const a = { flags: ["stale", "slipped"], daysInStage: 5 };
    const b = { flags: ["stale"], daysInStage: 100 };
    expect(compareRiskUrgency(a, b)).toBeLessThan(0); // a sorts first
  });

  it("breaks ties by days in stage descending", () => {
    const a = { flags: ["stale"], daysInStage: 50 };
    const b = { flags: ["stale"], daysInStage: 20 };
    expect(compareRiskUrgency(a, b)).toBeLessThan(0); // a (more days) sorts first
  });

  it("treats equal flags and days as a tie", () => {
    const a = { flags: ["stale"], daysInStage: 20 };
    const b = { flags: ["slipped"], daysInStage: 20 };
    expect(compareRiskUrgency(a, b)).toBe(0);
  });
});
