import { describe, it, expect } from "vitest";
import {
  computeWaterfallSegments,
  type SnapshotDeal,
} from "./waterfall-diff";

// ─── Helpers ───────────────────────────────────────────────────

function makeDeal(overrides: Partial<SnapshotDeal> & { deal_id: string }): SnapshotDeal {
  return {
    name: `Deal ${overrides.deal_id}`,
    amount: 10000,
    stage: "qualified",
    probability: 30,
    owner_id: "owner-1",
    close_date: "2026-04-15",
    pipeline: "default",
    forecast_category: "pipeline",
    is_closed: false,
    ...overrides,
  };
}

// ─── Segment Detection ─────────────────────────────────────────

describe("computeWaterfallSegments", () => {
  it("detects Created deals (in end but not start)", () => {
    const start: SnapshotDeal[] = [];
    const end = [makeDeal({ deal_id: "d1", amount: 50000 })];

    const result = computeWaterfallSegments(start, end);

    expect(result.segments.created.count).toBe(1);
    expect(result.segments.created.total).toBe(50000);
    expect(result.segments.created.deals[0].id).toBe("d1");
  });

  it("detects Won deals (open → closed-won)", () => {
    const start = [makeDeal({ deal_id: "d1", amount: 75000, is_closed: false })];
    const end = [makeDeal({ deal_id: "d1", amount: 75000, is_closed: true, probability: 100 })];

    const result = computeWaterfallSegments(start, end);

    expect(result.segments.won.count).toBe(1);
    expect(result.segments.won.total).toBe(75000);
  });

  it("detects Lost deals (open → closed, not won)", () => {
    const start = [makeDeal({ deal_id: "d1", amount: 60000, is_closed: false })];
    const end = [makeDeal({ deal_id: "d1", amount: 60000, is_closed: true, probability: 0 })];

    const result = computeWaterfallSegments(start, end);

    expect(result.segments.lost.count).toBe(1);
    expect(result.segments.lost.total).toBe(60000);
  });

  it("detects Lost deals (in start but not in end)", () => {
    const start = [makeDeal({ deal_id: "d1", amount: 40000, is_closed: false })];
    const end: SnapshotDeal[] = [];

    const result = computeWaterfallSegments(start, end);

    expect(result.segments.lost.count).toBe(1);
    expect(result.segments.lost.total).toBe(40000);
  });

  it("detects Pushed Out (close date moved later)", () => {
    const start = [makeDeal({ deal_id: "d1", close_date: "2026-03-15" })];
    const end = [makeDeal({ deal_id: "d1", close_date: "2026-04-15" })];

    const result = computeWaterfallSegments(start, end);

    expect(result.segments.pushedOut.count).toBe(1);
    expect(result.segments.pushedOut.deals[0].previousCloseDate).toBe("2026-03-15");
  });

  it("detects Pulled In (close date moved earlier)", () => {
    const start = [makeDeal({ deal_id: "d1", close_date: "2026-04-15" })];
    const end = [makeDeal({ deal_id: "d1", close_date: "2026-03-15" })];

    const result = computeWaterfallSegments(start, end);

    expect(result.segments.pulledIn.count).toBe(1);
    expect(result.segments.pulledIn.deals[0].previousCloseDate).toBe("2026-04-15");
  });

  it("detects Value Increased (amount went up)", () => {
    const start = [makeDeal({ deal_id: "d1", amount: 50000 })];
    const end = [makeDeal({ deal_id: "d1", amount: 75000 })];

    const result = computeWaterfallSegments(start, end);

    expect(result.segments.valueIncreased.count).toBe(1);
    expect(result.segments.valueIncreased.total).toBe(25000);
    expect(result.segments.valueIncreased.deals[0].delta).toBe(25000);
  });

  it("detects Value Decreased (amount went down)", () => {
    const start = [makeDeal({ deal_id: "d1", amount: 75000 })];
    const end = [makeDeal({ deal_id: "d1", amount: 50000 })];

    const result = computeWaterfallSegments(start, end);

    expect(result.segments.valueDecreased.count).toBe(1);
    expect(result.segments.valueDecreased.total).toBe(25000);
    expect(result.segments.valueDecreased.deals[0].delta).toBe(-25000);
  });

  // ─── Multi-Change Detection ──────────────────────────────────

  it("detects both Pulled In AND Value Increased on same deal", () => {
    const start = [makeDeal({ deal_id: "d1", amount: 50000, close_date: "2026-04-15" })];
    const end = [makeDeal({ deal_id: "d1", amount: 75000, close_date: "2026-03-15" })];

    const result = computeWaterfallSegments(start, end);

    expect(result.segments.pulledIn.count).toBe(1);
    expect(result.segments.valueIncreased.count).toBe(1);
    expect(result.segments.valueIncreased.total).toBe(25000);
  });

  it("detects both Pushed Out AND Value Decreased on same deal", () => {
    const start = [makeDeal({ deal_id: "d1", amount: 100000, close_date: "2026-03-15" })];
    const end = [makeDeal({ deal_id: "d1", amount: 60000, close_date: "2026-05-01" })];

    const result = computeWaterfallSegments(start, end);

    expect(result.segments.pushedOut.count).toBe(1);
    expect(result.segments.valueDecreased.count).toBe(1);
    expect(result.segments.valueDecreased.total).toBe(40000);
  });

  // ─── Edge Cases ──────────────────────────────────────────────

  it("handles empty snapshots gracefully", () => {
    const result = computeWaterfallSegments([], []);

    expect(result.startingValue).toBe(0);
    expect(result.endingValue).toBe(0);
    for (const seg of Object.values(result.segments)) {
      expect(seg.count).toBe(0);
      expect(seg.total).toBe(0);
    }
  });

  it("handles deals with null/zero amount", () => {
    const start: SnapshotDeal[] = [];
    const end = [makeDeal({ deal_id: "d1", amount: 0 })];

    const result = computeWaterfallSegments(start, end);

    expect(result.segments.created.count).toBe(1);
    expect(result.segments.created.total).toBe(0);
  });

  it("ignores already-closed deals in created segment", () => {
    const start: SnapshotDeal[] = [];
    const end = [makeDeal({ deal_id: "d1", amount: 50000, is_closed: true })];

    const result = computeWaterfallSegments(start, end);

    // A new closed deal is not "created" for pipeline purposes
    expect(result.segments.created.count).toBe(0);
  });

  it("ignores already-closed deals in start that were also closed in end", () => {
    const start = [makeDeal({ deal_id: "d1", amount: 50000, is_closed: true })];
    const end = [makeDeal({ deal_id: "d1", amount: 50000, is_closed: true })];

    const result = computeWaterfallSegments(start, end);

    // Already closed in both — no movement
    expect(result.segments.won.count).toBe(0);
    expect(result.segments.lost.count).toBe(0);
  });

  it("does not detect value change when amounts are equal", () => {
    const start = [makeDeal({ deal_id: "d1", amount: 50000 })];
    const end = [makeDeal({ deal_id: "d1", amount: 50000 })];

    const result = computeWaterfallSegments(start, end);

    expect(result.segments.valueIncreased.count).toBe(0);
    expect(result.segments.valueDecreased.count).toBe(0);
  });

  it("does not detect close date movement when dates are equal", () => {
    const start = [makeDeal({ deal_id: "d1", close_date: "2026-04-15" })];
    const end = [makeDeal({ deal_id: "d1", close_date: "2026-04-15" })];

    const result = computeWaterfallSegments(start, end);

    expect(result.segments.pulledIn.count).toBe(0);
    expect(result.segments.pushedOut.count).toBe(0);
  });

  // ─── Mathematical Integrity ──────────────────────────────────

  it("starting + positive segments - negative segments ≈ ending", () => {
    const start = [
      makeDeal({ deal_id: "d1", amount: 100000, close_date: "2026-03-15" }),
      makeDeal({ deal_id: "d2", amount: 50000, close_date: "2026-04-01" }),
      makeDeal({ deal_id: "d3", amount: 75000, close_date: "2026-03-20" }),
    ];
    const end = [
      // d1: pushed out + value decreased
      makeDeal({ deal_id: "d1", amount: 80000, close_date: "2026-05-15" }),
      // d2: stayed the same (unchanged)
      makeDeal({ deal_id: "d2", amount: 50000, close_date: "2026-04-01" }),
      // d3: won
      makeDeal({ deal_id: "d3", amount: 75000, is_closed: true, probability: 100 }),
      // d4: new
      makeDeal({ deal_id: "d4", amount: 60000 }),
    ];

    const result = computeWaterfallSegments(start, end);

    // Starting: d1(100K) + d2(50K) + d3(75K) = 225K
    expect(result.startingValue).toBe(225000);
    // Ending: d1(80K) + d2(50K) + d4(60K) = 190K (d3 closed, excluded)
    expect(result.endingValue).toBe(190000);

    // Segments:
    expect(result.segments.created.total).toBe(60000);    // d4
    expect(result.segments.won.total).toBe(75000);         // d3
    expect(result.segments.valueDecreased.total).toBe(20000); // d1: 100K→80K = -20K
    expect(result.segments.pushedOut.count).toBe(1);       // d1: close date moved later
  });

  it("complex scenario with many simultaneous changes", () => {
    const start = [
      makeDeal({ deal_id: "d1", amount: 100000, close_date: "2026-04-01" }),
      makeDeal({ deal_id: "d2", amount: 200000, close_date: "2026-05-01" }),
      makeDeal({ deal_id: "d3", amount: 50000, close_date: "2026-03-15" }),
      makeDeal({ deal_id: "d4", amount: 80000, close_date: "2026-06-01" }),
      makeDeal({ deal_id: "d5", amount: 30000, close_date: "2026-04-15" }),
    ];
    const end = [
      // d1: value increased 100K→150K
      makeDeal({ deal_id: "d1", amount: 150000, close_date: "2026-04-01" }),
      // d2: pulled in + value decreased
      makeDeal({ deal_id: "d2", amount: 180000, close_date: "2026-03-15" }),
      // d3: won
      makeDeal({ deal_id: "d3", amount: 50000, close_date: "2026-03-15", is_closed: true, probability: 100 }),
      // d4: lost (disappeared)
      // d5: unchanged
      makeDeal({ deal_id: "d5", amount: 30000, close_date: "2026-04-15" }),
      // d6: new deal
      makeDeal({ deal_id: "d6", amount: 120000, close_date: "2026-05-01" }),
    ];

    const result = computeWaterfallSegments(start, end);

    // Created: d6
    expect(result.segments.created.count).toBe(1);
    expect(result.segments.created.total).toBe(120000);

    // Value Increased: d1 (100K→150K = +50K)
    expect(result.segments.valueIncreased.count).toBe(1);
    expect(result.segments.valueIncreased.total).toBe(50000);

    // Pulled In: d2 (close date moved earlier)
    expect(result.segments.pulledIn.count).toBe(1);

    // Value Decreased: d2 (200K→180K = -20K)
    expect(result.segments.valueDecreased.count).toBe(1);
    expect(result.segments.valueDecreased.total).toBe(20000);

    // Won: d3
    expect(result.segments.won.count).toBe(1);
    expect(result.segments.won.total).toBe(50000);

    // Lost: d4 (disappeared from end snapshot)
    expect(result.segments.lost.count).toBe(1);
    expect(result.segments.lost.total).toBe(80000);
  });

  it("sorts deals within segments by amount descending", () => {
    const start: SnapshotDeal[] = [];
    const end = [
      makeDeal({ deal_id: "d1", amount: 10000 }),
      makeDeal({ deal_id: "d2", amount: 50000 }),
      makeDeal({ deal_id: "d3", amount: 30000 }),
    ];

    const result = computeWaterfallSegments(start, end);

    expect(result.segments.created.deals[0].id).toBe("d2");
    expect(result.segments.created.deals[1].id).toBe("d3");
    expect(result.segments.created.deals[2].id).toBe("d1");
  });

  it("includes deal metadata (name, previousAmount, previousCloseDate)", () => {
    const start = [makeDeal({ deal_id: "d1", name: "Big Deal", amount: 50000, close_date: "2026-04-01" })];
    const end = [makeDeal({ deal_id: "d1", name: "Big Deal", amount: 75000, close_date: "2026-03-15" })];

    const result = computeWaterfallSegments(start, end);

    const pulledDeal = result.segments.pulledIn.deals[0];
    expect(pulledDeal.name).toBe("Big Deal");
    expect(pulledDeal.previousCloseDate).toBe("2026-04-01");

    const increasedDeal = result.segments.valueIncreased.deals[0];
    expect(increasedDeal.previousAmount).toBe(50000);
    expect(increasedDeal.delta).toBe(25000);
  });

  // ─── Close Date Range Filter ─────────────────────────────────

  describe("with closeDateRange filter", () => {
    const Q1 = { from: "2026-01-01", to: "2026-03-31" };

    it("scopes starting and ending values to deals within the range", () => {
      const start = [
        makeDeal({ deal_id: "d1", amount: 100000, close_date: "2026-02-15" }), // in Q1
        makeDeal({ deal_id: "d2", amount: 50000, close_date: "2026-05-01" }),   // out of Q1
      ];
      const end = [
        makeDeal({ deal_id: "d1", amount: 100000, close_date: "2026-02-15" }),
        makeDeal({ deal_id: "d2", amount: 50000, close_date: "2026-05-01" }),
      ];

      const result = computeWaterfallSegments(start, end, { closeDateRange: Q1 });

      // Only d1 is in Q1
      expect(result.startingValue).toBe(100000);
      expect(result.endingValue).toBe(100000);
    });

    it("detects pushed out of close date range", () => {
      const start = [
        makeDeal({ deal_id: "d1", amount: 80000, close_date: "2026-03-15" }), // in Q1
      ];
      const end = [
        makeDeal({ deal_id: "d1", amount: 80000, close_date: "2026-04-15" }), // moved to Q2
      ];

      const result = computeWaterfallSegments(start, end, { closeDateRange: Q1 });

      expect(result.startingValue).toBe(80000);
      expect(result.endingValue).toBe(0); // no longer in Q1
      expect(result.segments.pushedOut.count).toBe(1);
      expect(result.segments.pushedOut.total).toBe(80000);
      expect(result.segments.pushedOut.deals[0].id).toBe("d1");
    });

    it("detects pulled in to close date range", () => {
      const start = [
        makeDeal({ deal_id: "d1", amount: 60000, close_date: "2026-05-01" }), // Q2
      ];
      const end = [
        makeDeal({ deal_id: "d1", amount: 60000, close_date: "2026-03-01" }), // moved to Q1
      ];

      const result = computeWaterfallSegments(start, end, { closeDateRange: Q1 });

      expect(result.startingValue).toBe(0);  // d1 was not in Q1 at start
      expect(result.endingValue).toBe(60000); // now in Q1
      expect(result.segments.pulledIn.count).toBe(1);
      expect(result.segments.pulledIn.total).toBe(60000);
    });

    it("excludes deals outside range from created segment", () => {
      const start: SnapshotDeal[] = [];
      const end = [
        makeDeal({ deal_id: "d1", amount: 50000, close_date: "2026-02-15" }), // in Q1
        makeDeal({ deal_id: "d2", amount: 40000, close_date: "2026-06-01" }), // out of Q1
      ];

      const result = computeWaterfallSegments(start, end, { closeDateRange: Q1 });

      expect(result.segments.created.count).toBe(1);
      expect(result.segments.created.total).toBe(50000);
      expect(result.segments.created.deals[0].id).toBe("d1");
    });

    it("excludes deals outside range from lost segment", () => {
      const start = [
        makeDeal({ deal_id: "d1", amount: 70000, close_date: "2026-03-01" }), // in Q1
        makeDeal({ deal_id: "d2", amount: 30000, close_date: "2026-07-01" }), // out of Q1
      ];
      const end: SnapshotDeal[] = []; // both disappeared

      const result = computeWaterfallSegments(start, end, { closeDateRange: Q1 });

      // Only d1 was in scope, so only d1 counts as lost
      expect(result.segments.lost.count).toBe(1);
      expect(result.segments.lost.total).toBe(70000);
    });

    it("detects value changes only for in-scope deals", () => {
      const start = [
        makeDeal({ deal_id: "d1", amount: 50000, close_date: "2026-02-15" }), // in Q1
        makeDeal({ deal_id: "d2", amount: 80000, close_date: "2026-06-01" }), // out of Q1
      ];
      const end = [
        makeDeal({ deal_id: "d1", amount: 75000, close_date: "2026-02-15" }), // still in Q1, value up
        makeDeal({ deal_id: "d2", amount: 120000, close_date: "2026-06-01" }), // still out, value up
      ];

      const result = computeWaterfallSegments(start, end, { closeDateRange: Q1 });

      // Only d1's value change matters
      expect(result.segments.valueIncreased.count).toBe(1);
      expect(result.segments.valueIncreased.total).toBe(25000);
    });

    it("detects won/lost only for in-scope deals", () => {
      const start = [
        makeDeal({ deal_id: "d1", amount: 90000, close_date: "2026-03-15" }), // in Q1
        makeDeal({ deal_id: "d2", amount: 40000, close_date: "2026-05-01" }), // out of Q1
      ];
      const end = [
        makeDeal({ deal_id: "d1", amount: 90000, close_date: "2026-03-15", is_closed: true, probability: 100 }), // won
        makeDeal({ deal_id: "d2", amount: 40000, close_date: "2026-05-01", is_closed: true, probability: 100 }), // won but out of scope
      ];

      const result = computeWaterfallSegments(start, end, { closeDateRange: Q1 });

      expect(result.segments.won.count).toBe(1);
      expect(result.segments.won.total).toBe(90000);
    });

    it("maintains mathematical integrity with close date filter", () => {
      const start = [
        makeDeal({ deal_id: "d1", amount: 100000, close_date: "2026-02-01" }), // in Q1
        makeDeal({ deal_id: "d2", amount: 50000, close_date: "2026-03-15" }),   // in Q1
        makeDeal({ deal_id: "d3", amount: 80000, close_date: "2026-05-01" }),   // Q2 (out)
        makeDeal({ deal_id: "d4", amount: 60000, close_date: "2026-01-15" }),   // in Q1
      ];
      const end = [
        // d1: still in Q1, value increased to 120K
        makeDeal({ deal_id: "d1", amount: 120000, close_date: "2026-02-01" }),
        // d2: pushed out to Q2
        makeDeal({ deal_id: "d2", amount: 50000, close_date: "2026-04-15" }),
        // d3: pulled into Q1
        makeDeal({ deal_id: "d3", amount: 80000, close_date: "2026-03-01" }),
        // d4: won
        makeDeal({ deal_id: "d4", amount: 60000, close_date: "2026-01-15", is_closed: true, probability: 100 }),
        // d5: new deal in Q1
        makeDeal({ deal_id: "d5", amount: 30000, close_date: "2026-03-20" }),
      ];

      const result = computeWaterfallSegments(start, end, { closeDateRange: Q1 });

      // Starting: d1(100K) + d2(50K) + d4(60K) = 210K (d3 is out of Q1 at start)
      expect(result.startingValue).toBe(210000);
      // Ending: d1(120K) + d3(80K) + d5(30K) = 230K (d2 pushed to Q2, d4 won/closed)
      expect(result.endingValue).toBe(230000);

      // Verify segments
      expect(result.segments.created.total).toBe(30000);       // d5
      expect(result.segments.pulledIn.total).toBe(80000);       // d3 entered Q1
      expect(result.segments.valueIncreased.total).toBe(20000); // d1: 100K→120K
      expect(result.segments.pushedOut.total).toBe(50000);      // d2 left Q1
      expect(result.segments.won.total).toBe(60000);            // d4

      // Math check: starting + created + pulledIn + valueIncreased - pushedOut - won = ending
      const computed =
        result.startingValue +
        result.segments.created.total +
        result.segments.pulledIn.total +
        result.segments.valueIncreased.total -
        result.segments.pushedOut.total -
        result.segments.valueDecreased.total -
        result.segments.won.total -
        result.segments.lost.total;
      expect(computed).toBe(result.endingValue);
    });

    it("handles deals with no close date as out of scope", () => {
      const start = [
        makeDeal({ deal_id: "d1", amount: 50000, close_date: null }),
      ];
      const end = [
        makeDeal({ deal_id: "d1", amount: 50000, close_date: null }),
      ];

      const result = computeWaterfallSegments(start, end, { closeDateRange: Q1 });

      expect(result.startingValue).toBe(0);
      expect(result.endingValue).toBe(0);
    });

    it("still works as normal when no closeDateRange is provided", () => {
      const start = [
        makeDeal({ deal_id: "d1", amount: 100000, close_date: "2026-06-01" }),
      ];
      const end = [
        makeDeal({ deal_id: "d1", amount: 100000, close_date: "2026-09-01" }),
      ];

      // Without filter — standard behavior
      const result = computeWaterfallSegments(start, end);

      expect(result.startingValue).toBe(100000);
      expect(result.endingValue).toBe(100000);
      expect(result.segments.pushedOut.count).toBe(1); // standard date movement
    });

    it("close date movement within range still counts as pushed out / pulled in", () => {
      const start = [
        makeDeal({ deal_id: "d1", amount: 70000, close_date: "2026-02-01" }), // in Q1
      ];
      const end = [
        makeDeal({ deal_id: "d1", amount: 70000, close_date: "2026-03-15" }), // still in Q1, but date moved later
      ];

      const result = computeWaterfallSegments(start, end, { closeDateRange: Q1 });

      // Both in scope — standard date movement: pushed out (date moved later)
      expect(result.segments.pushedOut.count).toBe(1);
      expect(result.segments.pushedOut.deals[0].previousCloseDate).toBe("2026-02-01");
    });
  });

  // ─── Weighted Mode ───────────────────────────────────────────

  describe("with weighted: true", () => {
    it("scales starting and ending values by probability", () => {
      // 50% probability deal
      const start = [makeDeal({ deal_id: "d1", amount: 100000, probability: 50 })];
      const end = [makeDeal({ deal_id: "d1", amount: 100000, probability: 50 })];

      const result = computeWaterfallSegments(start, end, { weighted: true });

      expect(result.startingValue).toBe(50000);
      expect(result.endingValue).toBe(50000);
    });

    it("created segment reflects probability-weighted amount", () => {
      const start: SnapshotDeal[] = [];
      const end = [makeDeal({ deal_id: "d1", amount: 80000, probability: 25 })];

      const result = computeWaterfallSegments(start, end, { weighted: true });

      expect(result.segments.created.total).toBe(20000); // 80K * 25%
    });

    it("won segment reflects starting weighted amount (probability at start)", () => {
      const start = [makeDeal({ deal_id: "d1", amount: 100000, probability: 60 })];
      const end = [makeDeal({ deal_id: "d1", amount: 100000, is_closed: true, probability: 100 })];

      const result = computeWaterfallSegments(start, end, { weighted: true });

      // Won: what expected value was removed from the weighted pipeline at start
      expect(result.segments.won.total).toBe(60000); // 100K * 60%
    });

    it("lost segment reflects starting weighted amount", () => {
      const start = [makeDeal({ deal_id: "d1", amount: 50000, probability: 40 })];
      const end = [makeDeal({ deal_id: "d1", amount: 50000, is_closed: true, probability: 0 })];

      const result = computeWaterfallSegments(start, end, { weighted: true });

      expect(result.segments.lost.total).toBe(20000); // 50K * 40%
    });

    it("detects value change when probability changes (same amount)", () => {
      // Same amount but probability increased: weighted value increased
      const start = [makeDeal({ deal_id: "d1", amount: 100000, probability: 20 })];
      const end = [makeDeal({ deal_id: "d1", amount: 100000, probability: 70 })];

      const result = computeWaterfallSegments(start, end, { weighted: true });

      // 70K - 20K = +50K weighted increase
      expect(result.segments.valueIncreased.total).toBe(50000);
      expect(result.segments.valueDecreased.count).toBe(0);
    });

    it("closed deals are excluded from totals in weighted mode", () => {
      const start = [
        makeDeal({ deal_id: "d1", amount: 100000, probability: 50, is_closed: true }),
        makeDeal({ deal_id: "d2", amount: 50000, probability: 80 }),
      ];
      const end = [
        makeDeal({ deal_id: "d1", amount: 100000, probability: 50, is_closed: true }),
        makeDeal({ deal_id: "d2", amount: 50000, probability: 80 }),
      ];

      const result = computeWaterfallSegments(start, end, { weighted: true });

      // d1 closed → excluded. Only d2: 50K * 80% = 40K
      expect(result.startingValue).toBe(40000);
      expect(result.endingValue).toBe(40000);
    });

    it("null probability deals get 0% weight in weighted mode", () => {
      const start: SnapshotDeal[] = [];
      const end = [makeDeal({ deal_id: "d1", amount: 100000, probability: null })];

      const result = computeWaterfallSegments(start, end, { weighted: true });

      expect(result.segments.created.total).toBe(0); // null prob → 0%
    });

    it("unweighted mode is unchanged when weighted is false or omitted", () => {
      const start: SnapshotDeal[] = [];
      const end = [makeDeal({ deal_id: "d1", amount: 100000, probability: 30 })];

      const plain = computeWaterfallSegments(start, end);
      const explicit = computeWaterfallSegments(start, end, { weighted: false });

      expect(plain.segments.created.total).toBe(100000);
      expect(explicit.segments.created.total).toBe(100000);
    });
  });
});
