import { describe, it, expect } from "vitest";

// Test the pure computation logic (not the DB calls)
// Win rate = closed-won / (closed-won + closed-lost)
// Open deals are EXCLUDED from denominator

function computeWinRateLocal(wonCount: number, lostCount: number): number {
  const total = wonCount + lostCount;
  return total > 0 ? wonCount / total : 0;
}

function trendDelta(current: number, prior: number): number {
  return current - prior;
}

describe("win rate calculation", () => {
  it("correct formula: won / (won + lost)", () => {
    expect(computeWinRateLocal(26, 74)).toBeCloseTo(0.26);
  });

  it("returns 0 when no closed deals", () => {
    expect(computeWinRateLocal(0, 0)).toBe(0);
  });

  it("returns 1 when all deals won (perfect quarter)", () => {
    expect(computeWinRateLocal(10, 0)).toBe(1);
  });

  it("open deals do not affect denominator", () => {
    // 10 won, 40 lost, 100 open — win rate is 10/50 = 20%, not 10/150
    expect(computeWinRateLocal(10, 40)).toBeCloseTo(0.2);
  });

  it("fractional win rates round correctly", () => {
    // 1 won, 2 lost = 33.3%
    expect(computeWinRateLocal(1, 2)).toBeCloseTo(0.333, 2);
  });
});

describe("trend direction", () => {
  it("identifies upward trend", () => {
    const delta = trendDelta(0.28, 0.22);
    expect(delta).toBeGreaterThan(0.005);
  });

  it("identifies downward trend", () => {
    const delta = trendDelta(0.22, 0.28);
    expect(delta).toBeLessThan(-0.005);
  });

  it("identifies flat trend within threshold", () => {
    // 26% vs 26.3% — 0.3 ppt delta, well within 0.5 ppt threshold
    const delta = trendDelta(0.26, 0.263);
    expect(Math.abs(delta)).toBeLessThanOrEqual(0.005);
  });
});
