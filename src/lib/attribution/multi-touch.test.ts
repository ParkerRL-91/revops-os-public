import { describe, it, expect } from "vitest";
import {
  computeMultiTouchAttribution,
  type MultiTouchDeal,
  type MultiTouchModel,
} from "./multi-touch";

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

function makeDeal(overrides: Partial<MultiTouchDeal> = {}): MultiTouchDeal {
  return {
    id: "deal-1",
    amount: 10000,
    closeDate: "2026-03-15",
    pipeline: "default",
    firstSource: "ORGANIC_SEARCH",
    lastSource: "DIRECT_TRAFFIC",
    allSources: ["ORGANIC_SEARCH", "PAID_SOCIAL", "DIRECT_TRAFFIC"],
    touchTimestamps: ["2026-01-01", "2026-02-01", "2026-03-01"],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// First Touch
// ---------------------------------------------------------------------------

describe("first-touch attribution", () => {
  it("gives 100% credit to firstSource", () => {
    const deals = [makeDeal()];
    const result = computeMultiTouchAttribution(deals, "first-touch");

    expect(result.model).toBe("first-touch");
    expect(result.totalDeals).toBe(1);
    expect(result.channels).toHaveLength(1);
    expect(result.channels[0].channel).toBe("ORGANIC_SEARCH");
    expect(result.channels[0].revenue).toBe(10000);
  });

  it("falls back to allSources[0] when firstSource is null", () => {
    const deals = [makeDeal({ firstSource: null })];
    const result = computeMultiTouchAttribution(deals, "first-touch");

    expect(result.channels).toHaveLength(1);
    expect(result.channels[0].channel).toBe("ORGANIC_SEARCH");
  });

  it("returns no channels for a deal with no sources", () => {
    const deals = [
      makeDeal({
        firstSource: null,
        lastSource: null,
        allSources: [],
        touchTimestamps: [],
      }),
    ];
    const result = computeMultiTouchAttribution(deals, "first-touch");
    expect(result.channels).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Last Touch
// ---------------------------------------------------------------------------

describe("last-touch attribution", () => {
  it("gives 100% credit to lastSource", () => {
    const deals = [makeDeal()];
    const result = computeMultiTouchAttribution(deals, "last-touch");

    expect(result.channels).toHaveLength(1);
    expect(result.channels[0].channel).toBe("DIRECT_TRAFFIC");
    expect(result.channels[0].revenue).toBe(10000);
  });

  it("falls back to last allSources when lastSource is null", () => {
    const deals = [makeDeal({ lastSource: null })];
    const result = computeMultiTouchAttribution(deals, "last-touch");

    expect(result.channels[0].channel).toBe("DIRECT_TRAFFIC");
  });

  it("falls back to firstSource when allSources is empty and lastSource is null", () => {
    const deals = [
      makeDeal({
        lastSource: null,
        allSources: [],
        touchTimestamps: [],
      }),
    ];
    const result = computeMultiTouchAttribution(deals, "last-touch");
    expect(result.channels[0].channel).toBe("ORGANIC_SEARCH");
  });
});

// ---------------------------------------------------------------------------
// Linear
// ---------------------------------------------------------------------------

describe("linear attribution", () => {
  it("splits credit evenly across all unique sources", () => {
    const deals = [makeDeal()];
    const result = computeMultiTouchAttribution(deals, "linear");

    expect(result.channels).toHaveLength(3);
    const total = result.channels.reduce((s, c) => s + c.revenue, 0);
    expect(total).toBeCloseTo(10000, 0);

    // Each should get roughly 1/3
    for (const ch of result.channels) {
      expect(ch.revenue).toBeCloseTo(3333.33, 0);
    }
  });

  it("handles a single source", () => {
    const deals = [
      makeDeal({
        allSources: ["EMAIL_MARKETING"],
        lastSource: null,
        touchTimestamps: ["2026-02-01"],
      }),
    ];
    const result = computeMultiTouchAttribution(deals, "linear");
    // firstSource + allSources[0] = 2 unique, but since firstSource is different...
    // Actually firstSource is "ORGANIC_SEARCH" and allSources is ["EMAIL_MARKETING"]
    expect(result.channels).toHaveLength(2); // ORGANIC_SEARCH + EMAIL_MARKETING
  });

  it("deduplicates sources", () => {
    const deals = [
      makeDeal({
        firstSource: "ORGANIC_SEARCH",
        lastSource: "ORGANIC_SEARCH",
        allSources: ["ORGANIC_SEARCH", "ORGANIC_SEARCH"],
        touchTimestamps: ["2026-01-01", "2026-02-01"],
      }),
    ];
    const result = computeMultiTouchAttribution(deals, "linear");
    expect(result.channels).toHaveLength(1);
    expect(result.channels[0].revenue).toBe(10000);
  });
});

// ---------------------------------------------------------------------------
// Time Decay
// ---------------------------------------------------------------------------

describe("time-decay attribution", () => {
  it("gives more credit to touches closer to close date", () => {
    const deals = [makeDeal()];
    const result = computeMultiTouchAttribution(deals, "time-decay", {
      halfLifeDays: 14,
    });

    expect(result.channels.length).toBeGreaterThan(0);

    // DIRECT_TRAFFIC is 14 days before close (2026-03-01 -> 2026-03-15)
    // ORGANIC_SEARCH is 73 days before close
    // So DIRECT_TRAFFIC should have more credit
    const directTraffic = result.channels.find(
      (c) => c.channel === "DIRECT_TRAFFIC"
    );
    const organicSearch = result.channels.find(
      (c) => c.channel === "ORGANIC_SEARCH"
    );

    expect(directTraffic).toBeDefined();
    expect(organicSearch).toBeDefined();
    expect(directTraffic!.revenue).toBeGreaterThan(organicSearch!.revenue);
  });

  it("with a single source gives 100% credit", () => {
    const deals = [
      makeDeal({
        firstSource: "REFERRAL",
        lastSource: null,
        allSources: [],
        touchTimestamps: [],
      }),
    ];
    const result = computeMultiTouchAttribution(deals, "time-decay");
    expect(result.channels).toHaveLength(1);
    expect(result.channels[0].revenue).toBe(10000);
  });

  it("respects custom half-life", () => {
    const deals = [makeDeal()];
    const shortHalfLife = computeMultiTouchAttribution(deals, "time-decay", {
      halfLifeDays: 7,
    });
    const longHalfLife = computeMultiTouchAttribution(deals, "time-decay", {
      halfLifeDays: 60,
    });

    // Shorter half-life = more concentration on recent touches
    const shortDirect = shortHalfLife.channels.find(
      (c) => c.channel === "DIRECT_TRAFFIC"
    );
    const longDirect = longHalfLife.channels.find(
      (c) => c.channel === "DIRECT_TRAFFIC"
    );

    // With shorter half-life, DIRECT_TRAFFIC (closest to close) should get MORE credit
    expect(shortDirect!.revenue).toBeGreaterThan(longDirect!.revenue);
  });

  it("normalizes weights to sum to 1", () => {
    const deals = [makeDeal()];
    const result = computeMultiTouchAttribution(deals, "time-decay");
    const totalRevenue = result.channels.reduce((s, c) => s + c.revenue, 0);
    expect(totalRevenue).toBeCloseTo(10000, 0);
  });
});

// ---------------------------------------------------------------------------
// Multiple deals
// ---------------------------------------------------------------------------

describe("multiple deals", () => {
  it("aggregates across deals correctly", () => {
    const deals = [
      makeDeal({ id: "d1", amount: 5000, firstSource: "ORGANIC_SEARCH" }),
      makeDeal({ id: "d2", amount: 15000, firstSource: "PAID_SOCIAL" }),
    ];
    const result = computeMultiTouchAttribution(deals, "first-touch");

    expect(result.totalDeals).toBe(2);
    expect(result.totalRevenue).toBe(20000);

    const organic = result.channels.find(
      (c) => c.channel === "ORGANIC_SEARCH"
    );
    const paid = result.channels.find((c) => c.channel === "PAID_SOCIAL");
    expect(organic!.revenue).toBe(5000);
    expect(paid!.revenue).toBe(15000);
  });

  it("computes avgDealSize correctly", () => {
    const deals = [
      makeDeal({ id: "d1", amount: 10000 }),
      makeDeal({ id: "d2", amount: 20000 }),
    ];
    const result = computeMultiTouchAttribution(deals, "first-touch");

    // Both go to ORGANIC_SEARCH (first touch), dealCount = 2
    const ch = result.channels.find((c) => c.channel === "ORGANIC_SEARCH");
    expect(ch!.dealCount).toBe(2);
    expect(ch!.avgDealSize).toBe(15000);
  });
});

// ---------------------------------------------------------------------------
// Edge cases
// ---------------------------------------------------------------------------

describe("edge cases", () => {
  it("handles empty deals array", () => {
    const result = computeMultiTouchAttribution([], "linear");
    expect(result.channels).toHaveLength(0);
    expect(result.totalDeals).toBe(0);
    expect(result.totalRevenue).toBe(0);
  });

  it("handles deals with zero amount", () => {
    const deals = [makeDeal({ amount: 0 })];
    const result = computeMultiTouchAttribution(deals, "first-touch");
    expect(result.channels[0].revenue).toBe(0);
  });

  it("handles missing touch timestamps gracefully in time-decay", () => {
    const deals = [
      makeDeal({
        touchTimestamps: [null, null, null],
      }),
    ];
    const result = computeMultiTouchAttribution(deals, "time-decay");
    expect(result.channels.length).toBeGreaterThan(0);
    const total = result.channels.reduce((s, c) => s + c.revenue, 0);
    expect(total).toBeCloseTo(10000, 0);
  });
});
