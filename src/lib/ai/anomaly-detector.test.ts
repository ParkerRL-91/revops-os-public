import { describe, it, expect } from "vitest";
import { zScore } from "./anomaly-detector";

describe("zScore", () => {
  it("returns 0 when value equals mean", () => {
    expect(zScore(10, 10, 2)).toBe(0);
  });

  it("returns positive for value above mean", () => {
    expect(zScore(14, 10, 2)).toBe(2);
  });

  it("returns negative for value below mean", () => {
    expect(zScore(6, 10, 2)).toBe(-2);
  });

  it("returns 3 when stddev is 0 and value > mean", () => {
    expect(zScore(15, 10, 0)).toBe(3);
  });

  it("returns -3 when stddev is 0 and value < mean", () => {
    expect(zScore(5, 10, 0)).toBe(-3);
  });

  it("returns 0 when stddev is 0 and value equals mean", () => {
    expect(zScore(10, 10, 0)).toBe(0);
  });

  it("handles fractional z-scores", () => {
    const result = zScore(11, 10, 3);
    expect(result).toBeCloseTo(0.333, 2);
  });
});
