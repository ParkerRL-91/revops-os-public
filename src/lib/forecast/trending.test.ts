import { describe, it, expect } from "vitest";
import {
  calculateStability,
  calculateDirection,
  getStabilityLabel,
  formatTrendingData,
} from "./trending";

describe("calculateStability", () => {
  it("returns 0 for single data point", () => {
    expect(calculateStability([100000])).toBe(0);
  });

  it("returns 0 for empty array", () => {
    expect(calculateStability([])).toBe(0);
  });

  it("returns 0 for constant series", () => {
    expect(calculateStability([100000, 100000, 100000])).toBe(0);
  });

  it("returns low value for stable series", () => {
    const stability = calculateStability([100000, 101000, 100500, 101500]);
    expect(stability).toBeLessThan(5);
  });

  it("returns high value for volatile series", () => {
    const stability = calculateStability([100000, 50000, 150000, 30000]);
    expect(stability).toBeGreaterThan(100);
  });

  it("handles two data points", () => {
    const stability = calculateStability([100000, 110000]);
    expect(stability).toBe(0); // single delta → stddev is 0
  });
});

describe("calculateDirection", () => {
  it("returns up for increasing series", () => {
    expect(calculateDirection([100000, 110000, 120000])).toBe("up");
  });

  it("returns down for decreasing series", () => {
    expect(calculateDirection([120000, 110000, 100000])).toBe("down");
  });

  it("returns flat for mixed series", () => {
    expect(calculateDirection([100000, 110000, 105000])).toBe("flat");
  });

  it("returns flat for single point", () => {
    expect(calculateDirection([100000])).toBe("flat");
  });

  it("returns flat for empty array", () => {
    expect(calculateDirection([])).toBe("flat");
  });

  it("uses last 3 points", () => {
    // First points go down, last 3 go up
    expect(calculateDirection([200000, 100000, 110000, 120000, 130000])).toBe("up");
  });
});

describe("getStabilityLabel", () => {
  it("returns Stable for low values", () => {
    expect(getStabilityLabel(3)).toEqual({ label: "Stable", color: "green" });
  });

  it("returns Converging for medium values", () => {
    expect(getStabilityLabel(10)).toEqual({ label: "Converging", color: "yellow" });
  });

  it("returns Volatile for high values", () => {
    expect(getStabilityLabel(20)).toEqual({ label: "Volatile", color: "red" });
  });
});

describe("formatTrendingData", () => {
  it("sorts by week number", () => {
    const data = formatTrendingData([
      { weekNumber: 3, weekStartDate: "2026-01-20", submittedTotal: 300, overriddenTotal: 300, weightedPipelineTotal: 0, categoryBreakdown: {} },
      { weekNumber: 1, weekStartDate: "2026-01-06", submittedTotal: 100, overriddenTotal: 100, weightedPipelineTotal: 0, categoryBreakdown: {} },
      { weekNumber: 2, weekStartDate: "2026-01-13", submittedTotal: 200, overriddenTotal: 200, weightedPipelineTotal: 0, categoryBreakdown: {} },
    ]);
    expect(data[0].weekNumber).toBe(1);
    expect(data[1].weekNumber).toBe(2);
    expect(data[2].weekNumber).toBe(3);
  });

  it("handles empty input", () => {
    expect(formatTrendingData([])).toHaveLength(0);
  });
});
