import { describe, it, expect } from "vitest";

/**
 * Tests for Revenue Velocity calculation logic.
 *
 * Revenue Velocity = (# Opportunities × Avg Deal Size × Win Rate) / Avg Sales Cycle
 */

interface VelocityInput {
  wonCount: number;
  lostCount: number;
  avgDealSize: number;
  avgSalesCycleDays: number;
}

function computeVelocity(input: VelocityInput) {
  const totalClosed = input.wonCount + input.lostCount;
  const winRate = totalClosed > 0 ? input.wonCount / totalClosed : 0;
  const avgCycle = Math.max(input.avgSalesCycleDays, 1);
  const velocity = (input.wonCount * input.avgDealSize * winRate) / avgCycle;

  return { velocity, winRate, opportunities: input.wonCount };
}

describe("Revenue Velocity calculation", () => {
  it("should compute velocity correctly with standard inputs", () => {
    const result = computeVelocity({
      wonCount: 10,
      lostCount: 5,
      avgDealSize: 50000,
      avgSalesCycleDays: 30,
    });

    // Win rate = 10/15 = 0.6667
    // Velocity = (10 × 50000 × 0.6667) / 30 = 11111.11
    expect(result.winRate).toBeCloseTo(0.6667, 3);
    expect(Math.round(result.velocity)).toBeCloseTo(11111, 0);
  });

  it("should return 0 velocity when no deals", () => {
    const result = computeVelocity({
      wonCount: 0,
      lostCount: 0,
      avgDealSize: 0,
      avgSalesCycleDays: 30,
    });

    expect(result.velocity).toBe(0);
    expect(result.winRate).toBe(0);
  });

  it("should handle 100% win rate", () => {
    const result = computeVelocity({
      wonCount: 20,
      lostCount: 0,
      avgDealSize: 100000,
      avgSalesCycleDays: 60,
    });

    // Win rate = 20/20 = 1.0
    // Velocity = (20 × 100000 × 1.0) / 60 = 33333.33
    expect(result.winRate).toBe(1);
    expect(Math.round(result.velocity)).toBeCloseTo(33333, 0);
  });

  it("should not divide by zero when sales cycle is 0", () => {
    const result = computeVelocity({
      wonCount: 5,
      lostCount: 5,
      avgDealSize: 10000,
      avgSalesCycleDays: 0,
    });

    // Avg cycle is clamped to 1
    // Velocity = (5 × 10000 × 0.5) / 1 = 25000
    expect(result.velocity).toBe(25000);
  });

  it("should increase with more opportunities (all else equal)", () => {
    const base = computeVelocity({
      wonCount: 5,
      lostCount: 5,
      avgDealSize: 50000,
      avgSalesCycleDays: 30,
    });

    const more = computeVelocity({
      wonCount: 10,
      lostCount: 10,
      avgDealSize: 50000,
      avgSalesCycleDays: 30,
    });

    expect(more.velocity).toBeGreaterThan(base.velocity);
  });

  it("should decrease with longer sales cycle (all else equal)", () => {
    const fast = computeVelocity({
      wonCount: 10,
      lostCount: 5,
      avgDealSize: 50000,
      avgSalesCycleDays: 30,
    });

    const slow = computeVelocity({
      wonCount: 10,
      lostCount: 5,
      avgDealSize: 50000,
      avgSalesCycleDays: 90,
    });

    expect(slow.velocity).toBeLessThan(fast.velocity);
  });

  it("should increase with higher win rate", () => {
    const lowWin = computeVelocity({
      wonCount: 2,
      lostCount: 8,
      avgDealSize: 50000,
      avgSalesCycleDays: 30,
    });

    const highWin = computeVelocity({
      wonCount: 8,
      lostCount: 2,
      avgDealSize: 50000,
      avgSalesCycleDays: 30,
    });

    expect(highWin.velocity).toBeGreaterThan(lowWin.velocity);
  });
});

describe("Revenue Velocity trend calculation", () => {
  it("should compute per-month velocity correctly", () => {
    const months = [
      { wonCount: 5, lostCount: 3, avgDealSize: 40000, avgSalesCycleDays: 25 },
      { wonCount: 8, lostCount: 2, avgDealSize: 45000, avgSalesCycleDays: 28 },
      { wonCount: 3, lostCount: 5, avgDealSize: 35000, avgSalesCycleDays: 35 },
    ];

    const velocities = months.map(m => computeVelocity(m).velocity);

    // Each month should have a valid number
    velocities.forEach(v => {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(Number.isFinite(v)).toBe(true);
    });

    // Month 2 should have highest velocity (most wins, best win rate)
    expect(velocities[1]).toBeGreaterThan(velocities[0]);
    expect(velocities[1]).toBeGreaterThan(velocities[2]);
  });
});
