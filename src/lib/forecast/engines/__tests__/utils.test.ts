import { describe, it, expect } from "vitest";
import { roundTo, monthRange, emptyOutput, mergeOutputs, monthKeyUTC, addMonthsToKey, parseDateOnlyUTC } from "../utils";

describe("roundTo", () => {
  it("rounds to specified decimals", () => {
    expect(roundTo(1.23456, 2)).toBe(1.23);
    expect(roundTo(1.235, 2)).toBe(1.24);
    expect(roundTo(100.1, 0)).toBe(100);
  });

  it("handles zero", () => {
    expect(roundTo(0, 2)).toBe(0);
  });

  it("handles negative numbers", () => {
    expect(roundTo(-1.235, 2)).toBe(-1.24);
  });
});

describe("monthRange", () => {
  it("generates correct month range", () => {
    const range = monthRange("2026-01", "2026-03");
    expect(range).toEqual(["2026-01", "2026-02", "2026-03"]);
  });

  it("handles single month", () => {
    const range = monthRange("2026-06", "2026-06");
    expect(range).toEqual(["2026-06"]);
  });

  it("handles cross-year range", () => {
    const range = monthRange("2025-11", "2026-02");
    expect(range).toEqual(["2025-11", "2025-12", "2026-01", "2026-02"]);
  });

  it("generates 60 months for 5-year range", () => {
    const range = monthRange("2025-01", "2029-12");
    expect(range.length).toBe(60);
  });
});

// ─── TZ-safe month helpers (guard) ────────────────────────
//
// These are pure functions built on UTC-only Date getters / integer key
// arithmetic — no local-timezone read anywhere in their implementation — so
// their output must be identical no matter which `TZ` the test runner (or
// production server) is set to. This is the regression guard for the
// forecast/rev-rec month-arithmetic timezone bug (mixing UTC date
// construction with date-fns local format/startOfMonth/addMonths).

describe("monthKeyUTC", () => {
  it("derives the month key from UTC fields regardless of the instant's local representation", () => {
    // This instant is Jan 31 in negative-offset zones but Feb 1 in UTC
    // monthKeyUTC must always report "2026-02" since it never reads local fields.
    expect(monthKeyUTC(new Date("2026-02-01T00:00:00.000Z"))).toBe("2026-02");
  });

  it("pads single-digit months", () => {
    expect(monthKeyUTC(new Date("2026-01-15T12:00:00.000Z"))).toBe("2026-01");
    expect(monthKeyUTC(new Date("2026-09-30T23:59:59.999Z"))).toBe("2026-09");
  });

  it("handles a December instant without rolling into next year", () => {
    expect(monthKeyUTC(new Date("2026-12-31T23:59:59.999Z"))).toBe("2026-12");
  });
});

describe("addMonthsToKey", () => {
  it("adds months within the same year", () => {
    expect(addMonthsToKey("2026-01", 2)).toBe("2026-03");
  });

  it("rolls over a year boundary going forward", () => {
    expect(addMonthsToKey("2026-11", 3)).toBe("2027-02");
  });

  it("rolls over a year boundary going backward with negative n", () => {
    expect(addMonthsToKey("2026-01", -1)).toBe("2025-12");
  });

  it("handles multi-year offsets", () => {
    expect(addMonthsToKey("2026-04", 84)).toBe("2033-04");
  });

  it("is a no-op for n=0", () => {
    expect(addMonthsToKey("2026-06", 0)).toBe("2026-06");
  });
});

describe("parseDateOnlyUTC", () => {
  it("parses a YYYY-MM-DD string to UTC midnight of that calendar date", () => {
    const d = parseDateOnlyUTC("2026-03-15");
    expect(d.toISOString()).toBe("2026-03-15T00:00:00.000Z");
  });

  it("round-trips through monthKeyUTC to the same month regardless of TZ", () => {
    expect(monthKeyUTC(parseDateOnlyUTC("2026-01-31"))).toBe("2026-01");
  });
});

describe("emptyOutput", () => {
  it("creates output with all zeros", () => {
    const out = emptyOutput("2026-01", "us");
    expect(out.month).toBe("2026-01");
    expect(out.segment).toBe("us");
    expect(out.revenueTotal).toBe(0);
    expect(out.arrTotal).toBe(0);
    expect(out.cashTotal).toBe(0);
    expect(out.totalCustomers).toBe(0);
  });
});

describe("mergeOutputs", () => {
  it("merges partial outputs additively", () => {
    const base = new Map();
    base.set("us", new Map());
    base.get("us")!.set("2026-01", emptyOutput("2026-01", "us"));

    const layer = new Map();
    layer.set("us", new Map());
    layer.get("us")!.set("2026-01", { revenueTotal: 100, arrTotal: 200 });

    mergeOutputs(base, layer);
    expect(base.get("us")!.get("2026-01")!.revenueTotal).toBe(100);
    expect(base.get("us")!.get("2026-01")!.arrTotal).toBe(200);
  });

  it("adds new segments from layer", () => {
    const base = new Map();
    const layer = new Map();
    layer.set("row", new Map());
    layer.get("row")!.set("2026-01", { revenueTotal: 50 });

    mergeOutputs(base, layer);
    expect(base.has("row")).toBe(true);
    expect(base.get("row")!.get("2026-01")!.revenueTotal).toBe(50);
  });

  it("sums multiple merge calls", () => {
    const base = new Map();
    base.set("us", new Map());
    base.get("us")!.set("2026-01", emptyOutput("2026-01", "us"));

    const layer1 = new Map();
    layer1.set("us", new Map());
    layer1.get("us")!.set("2026-01", { revenueTotal: 100 });

    const layer2 = new Map();
    layer2.set("us", new Map());
    layer2.get("us")!.set("2026-01", { revenueTotal: 200 });

    mergeOutputs(base, layer1);
    mergeOutputs(base, layer2);
    expect(base.get("us")!.get("2026-01")!.revenueTotal).toBe(300);
  });
});
