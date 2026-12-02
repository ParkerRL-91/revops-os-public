import { describe, it, expect } from "vitest";
import {
  calculateAccuracy,
  calculateMAPE,
  calculateCategoryAccuracy,
  getCoverageHealth,
  calculateCoverage,
  computeAccuracyPercent,
} from "./accuracy";

describe("calculateAccuracy", () => {
  it("returns exact for perfect forecast", () => {
    const result = calculateAccuracy(100000, 100000);
    expect(result.error).toBe(0);
    expect(result.percentError).toBe(0);
    expect(result.direction).toBe("exact");
  });

  it("returns over for over-forecast", () => {
    const result = calculateAccuracy(120000, 100000);
    expect(result.error).toBe(20000);
    expect(result.percentError).toBe(20);
    expect(result.direction).toBe("over");
  });

  it("returns under for under-forecast", () => {
    const result = calculateAccuracy(80000, 100000);
    expect(result.error).toBe(-20000);
    expect(result.percentError).toBe(20);
    expect(result.direction).toBe("under");
  });

  it("handles zero actual", () => {
    const result = calculateAccuracy(50000, 0);
    expect(result.percentError).toBe(0); // avoid division by zero
  });
});

describe("computeAccuracyPercent", () => {
  it("returns 100% for perfect forecast", () => {
    expect(computeAccuracyPercent(100000, 100000)).toBe(100);
  });

  it("returns correct accuracy for over-forecast", () => {
    // 1 - |1200000 - 1100000| / 1100000 = 1 - 0.0909 = 90.91%
    expect(computeAccuracyPercent(1200000, 1100000)).toBeCloseTo(90.91, 1);
  });

  it("returns correct accuracy for under-forecast", () => {
    // 1 - |800000 - 1000000| / 1000000 = 1 - 0.2 = 80%
    expect(computeAccuracyPercent(800000, 1000000)).toBe(80);
  });

  it("caps at 0% for very large error", () => {
    // 1 - |0 - 100000| / 100000 = 1 - 1 = 0
    expect(computeAccuracyPercent(0, 100000)).toBe(0);
  });

  it("returns 0% when forecast is double actual", () => {
    // 1 - |200000 - 100000| / 100000 = 1 - 1 = 0%
    expect(computeAccuracyPercent(200000, 100000)).toBe(0);
  });

  it("handles zero actual with zero forecast as 100%", () => {
    expect(computeAccuracyPercent(0, 0)).toBe(100);
  });

  it("handles zero actual with non-zero forecast as 0%", () => {
    expect(computeAccuracyPercent(50000, 0)).toBe(0);
  });

  it("does not go below 0% for extreme over-forecast", () => {
    // 1 - |5000000 - 100000| / 100000 = 1 - 49 = -48 → capped at 0
    expect(computeAccuracyPercent(5000000, 100000)).toBe(0);
  });

  it("returns 90% for 10% error", () => {
    expect(computeAccuracyPercent(110000, 100000)).toBe(90);
  });
});

describe("calculateMAPE", () => {
  it("calculates average absolute percentage error", () => {
    const mape = calculateMAPE([
      { forecasted: 110000, actual: 100000 }, // 10% error
      { forecasted: 90000, actual: 100000 },  // 10% error
    ]);
    expect(mape).toBe(10);
  });

  it("skips zero actuals", () => {
    const mape = calculateMAPE([
      { forecasted: 110000, actual: 100000 }, // 10%
      { forecasted: 50000, actual: 0 },       // skipped
    ]);
    expect(mape).toBe(10);
  });

  it("returns 0 for empty input", () => {
    expect(calculateMAPE([])).toBe(0);
  });

  it("returns 0 when all actuals are zero", () => {
    expect(calculateMAPE([{ forecasted: 100, actual: 0 }])).toBe(0);
  });

  it("handles large errors", () => {
    const mape = calculateMAPE([
      { forecasted: 200000, actual: 100000 }, // 100% error
    ]);
    expect(mape).toBe(100);
  });
});

describe("calculateCategoryAccuracy", () => {
  it("computes per-category accuracy", () => {
    const result = calculateCategoryAccuracy(
      [
        { category: "COMMIT", forecasted: 110000 },
        { category: "BEST_CASE", forecasted: 150000 },
      ],
      [
        { category: "COMMIT", actual: 100000 },
        { category: "BEST_CASE", actual: 120000 },
      ]
    );
    expect(result).toHaveLength(2);
    expect(result[0].percentError).toBe(10); // |110k-100k|/100k = 10%
    expect(result[1].percentError).toBe(25); // |150k-120k|/120k = 25%
  });

  it("handles missing actual", () => {
    const result = calculateCategoryAccuracy(
      [{ category: "COMMIT", forecasted: 100000 }],
      []
    );
    expect(result[0].actual).toBe(0);
    expect(result[0].percentError).toBe(0);
  });
});

describe("getCoverageHealth", () => {
  it("returns red below 2x", () => {
    expect(getCoverageHealth(1.5)).toBe("red");
    expect(getCoverageHealth(0)).toBe("red");
  });

  it("returns yellow for 2-3x", () => {
    expect(getCoverageHealth(2)).toBe("yellow");
    expect(getCoverageHealth(2.5)).toBe("yellow");
  });

  it("returns green above 3x", () => {
    expect(getCoverageHealth(3)).toBe("green");
    expect(getCoverageHealth(4)).toBe("green");
  });
});

describe("calculateCoverage", () => {
  it("calculates ratio", () => {
    expect(calculateCoverage(300000, 100000)).toBe(3);
  });

  it("returns 0 for zero target", () => {
    expect(calculateCoverage(300000, 0)).toBe(0);
  });

  it("rounds to 2 decimal places", () => {
    expect(calculateCoverage(250000, 100000)).toBe(2.5);
  });
});
