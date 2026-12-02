import { describe, it, expect } from "vitest";
import { getQuarterMonthRange, sumWeightedPipeline } from "./weekly-snapshot";

describe("getQuarterMonthRange", () => {
  it("returns the three months of Q1", () => {
    expect(getQuarterMonthRange("2026-Q1")).toEqual(["2026-01", "2026-02", "2026-03"]);
  });

  it("returns the three months of Q4", () => {
    expect(getQuarterMonthRange("2026-Q4")).toEqual(["2026-10", "2026-11", "2026-12"]);
  });
});

describe("sumWeightedPipeline", () => {
  it("sums bookingsTotal for _total segment rows within the period's months", () => {
    const outputs = [
      { periodMonth: "2026-01", segmentKey: "_total", bookingsTotal: 40000 },
      { periodMonth: "2026-02", segmentKey: "_total", bookingsTotal: 60000 },
      { periodMonth: "2026-03", segmentKey: "_total", bookingsTotal: 25000 },
      { periodMonth: "2026-04", segmentKey: "_total", bookingsTotal: 99999 }, // outside Q1
    ];
    expect(sumWeightedPipeline(outputs, ["2026-01", "2026-02", "2026-03"])).toBe(125000);
  });

  it("ignores non-_total segment rows to avoid double-counting", () => {
    const outputs = [
      { periodMonth: "2026-01", segmentKey: "_total", bookingsTotal: 40000 },
      { periodMonth: "2026-01", segmentKey: "us", bookingsTotal: 20000 },
      { periodMonth: "2026-01", segmentKey: "emea", bookingsTotal: 20000 },
    ];
    expect(sumWeightedPipeline(outputs, ["2026-01"])).toBe(40000);
  });

  it("returns 0 when there are no matching output rows", () => {
    expect(sumWeightedPipeline([], ["2026-01", "2026-02", "2026-03"])).toBe(0);
  });
});
