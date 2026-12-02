import { describe, it, expect } from "vitest";
import type { WaterfallSegment } from "./waterfall-chart";

/**
 * Unit tests for the waterfall chart data computation logic.
 * Tests the segment-to-bar transformation that converts WaterfallSegment[]
 * into base/value/color arrays for ECharts rendering.
 */

/** Simulates the data computation from the WaterfallChart component */
function computeWaterfallBars(data: WaterfallSegment[]) {
  const bases: number[] = [];
  const values: number[] = [];
  const types: ("total" | "increase" | "decrease")[] = [];
  let running = 0;

  for (const seg of data) {
    if (seg.type === "total") {
      bases.push(0);
      values.push(seg.value);
      types.push("total");
      running = seg.value;
    } else if (seg.type === "increase") {
      bases.push(running);
      values.push(seg.value);
      types.push("increase");
      running += seg.value;
    } else {
      running -= seg.value;
      bases.push(running);
      values.push(seg.value);
      types.push("decrease");
    }
  }

  return { bases, values, types, finalRunning: running };
}

describe("Waterfall chart data computation", () => {
  it("should handle a basic pipeline waterfall correctly", () => {
    const data: WaterfallSegment[] = [
      { name: "Starting Value", value: 1000000, type: "total" },
      { name: "New Deals", value: 500000, type: "increase" },
      { name: "Won", value: 300000, type: "decrease" },
      { name: "Lost", value: 100000, type: "decrease" },
      { name: "Ending Value", value: 1100000, type: "total" },
    ];

    const result = computeWaterfallBars(data);

    // Starting: base=0, value=1M, running becomes 1M
    expect(result.bases[0]).toBe(0);
    expect(result.values[0]).toBe(1000000);

    // New Deals: base=1M (running), value=500K, running becomes 1.5M
    expect(result.bases[1]).toBe(1000000);
    expect(result.values[1]).toBe(500000);

    // Won: running becomes 1.5M-300K=1.2M, base=1.2M
    expect(result.bases[2]).toBe(1200000);
    expect(result.values[2]).toBe(300000);

    // Lost: running becomes 1.2M-100K=1.1M, base=1.1M
    expect(result.bases[3]).toBe(1100000);
    expect(result.values[3]).toBe(100000);

    // Ending: base=0, value=1.1M (total type resets position)
    expect(result.bases[4]).toBe(0);
    expect(result.values[4]).toBe(1100000);
  });

  it("should let the base go negative when running goes negative from decreases, so consecutive bars stay connected", () => {
    const data: WaterfallSegment[] = [
      { name: "Start", value: 100, type: "total" },
      { name: "Loss", value: 200, type: "decrease" },
    ];

    const result = computeWaterfallBars(data);
    // running = 100 - 200 = -100; base must be the actual running total (-100),
    // not clamped to 0 — clamping would disconnect this bar from "Start".
    expect(result.bases[1]).toBe(-100);
    expect(result.values[1]).toBe(200);
    expect(result.finalRunning).toBe(-100);
  });

  it("should reconcile a scenario compare bridge whose starting total is negative", () => {
    // Mirrors scenario A's arrTotal is negative (e.g. heavy NRR
    // churn outpacing new bookings). Steps must sum to totalB - totalA
    // exactly, and every bar must connect to the previous one's endpoint.
    const totalA = -50000;
    const totalB = 30000;
    const data: WaterfallSegment[] = [
      { name: "Scenario A", value: totalA, type: "total" },
      { name: "Win Rate", value: 60000, type: "increase" },
      { name: "NRR", value: 20000, type: "increase" },
      { name: "Ending", value: totalB, type: "total" },
    ];

    const result = computeWaterfallBars(data);
    expect(result.bases[0]).toBe(0);
    expect(result.values[0]).toBe(totalA);

    // "Win Rate" bar starts exactly where Scenario A's total landed.
    expect(result.bases[1]).toBe(totalA);
    // Running after Win Rate: -50000 + 60000 = 10000
    expect(result.bases[2]).toBe(10000);
    // Running after NRR: 10000 + 20000 = 30000 — matches totalB.
    expect(result.finalRunning).toBe(30000);
    expect(totalB).toBe(result.finalRunning);
  });

  it("should handle empty data", () => {
    const result = computeWaterfallBars([]);
    expect(result.bases).toHaveLength(0);
    expect(result.values).toHaveLength(0);
    expect(result.finalRunning).toBe(0);
  });

  it("should stack increases correctly", () => {
    const data: WaterfallSegment[] = [
      { name: "Start", value: 0, type: "total" },
      { name: "Deal A", value: 100, type: "increase" },
      { name: "Deal B", value: 200, type: "increase" },
      { name: "Deal C", value: 50, type: "increase" },
    ];

    const result = computeWaterfallBars(data);
    expect(result.bases[0]).toBe(0); // total at 0
    expect(result.bases[1]).toBe(0); // increase from 0
    expect(result.bases[2]).toBe(100); // increase from 100
    expect(result.bases[3]).toBe(300); // increase from 300
    expect(result.finalRunning).toBe(350);
  });

  it("should assign correct types for color mapping", () => {
    const data: WaterfallSegment[] = [
      { name: "Start", value: 500, type: "total" },
      { name: "Added", value: 200, type: "increase" },
      { name: "Lost", value: 100, type: "decrease" },
      { name: "End", value: 600, type: "total" },
    ];

    const result = computeWaterfallBars(data);
    expect(result.types).toEqual(["total", "increase", "decrease", "total"]);
  });
});

describe("Waterfall data derivation from movement data", () => {
  /** Simulates the analytics page's waterfall data derivation */
  function deriveWaterfallFromMovement(weeks: {
    added: { value: number };
    won: { value: number };
    lost: { value: number };
    moved: { value: number };
  }[]) {
    if (!weeks.length) return [];
    const totalAdded = weeks.reduce((s, w) => s + w.added.value, 0);
    const totalWon = weeks.reduce((s, w) => s + w.won.value, 0);
    const totalLost = weeks.reduce((s, w) => s + w.lost.value, 0);
    const totalMoved = weeks.reduce((s, w) => s + w.moved.value, 0);

    const ending = totalAdded - totalLost + totalMoved;
    const starting = ending - totalAdded + totalLost;

    return [
      { name: "Starting Value", value: Math.abs(starting) || 0, type: "total" as const },
      { name: "New Deals", value: totalAdded, type: "increase" as const },
      { name: "Won", value: totalWon, type: "decrease" as const },
      { name: "Lost", value: totalLost, type: "decrease" as const },
      { name: "Ending Value", value: Math.abs(ending) || 0, type: "total" as const },
    ];
  }

  it("should derive correct values from weekly movement data", () => {
    const weeks = [
      { added: { value: 100000 }, won: { value: 30000 }, lost: { value: 10000 }, moved: { value: 5000 } },
      { added: { value: 50000 }, won: { value: 20000 }, lost: { value: 5000 }, moved: { value: -2000 } },
    ];

    const result = deriveWaterfallFromMovement(weeks);

    expect(result).toHaveLength(5);
    expect(result[1].value).toBe(150000); // total added
    expect(result[2].value).toBe(50000); // total won
    expect(result[3].value).toBe(15000); // total lost
  });

  it("should handle weeks with no activity", () => {
    const weeks = [
      { added: { value: 0 }, won: { value: 0 }, lost: { value: 0 }, moved: { value: 0 } },
    ];

    const result = deriveWaterfallFromMovement(weeks);
    expect(result[0].value).toBe(0); // starting
    expect(result[4].value).toBe(0); // ending
  });

  it("should return empty array for no weeks", () => {
    expect(deriveWaterfallFromMovement([])).toHaveLength(0);
  });
});
