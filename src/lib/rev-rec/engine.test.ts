import { describe, it, expect } from "vitest";
import {
  computeStraightLineSchedule,
  aggregateSchedules,
  parseBillingPeriodMonths,
  formatBillingPeriod,
  projectForDeals,
  resolveRecognitionMethod,
  resolveRecognitionPolicy,
  type ProjectDealInput,
  type RevRecConfig,
  type RevRecPolicy,
} from "./engine";

describe("Revenue Recognition Engine", () => {
  describe("computeStraightLineSchedule", () => {
    it("distributes revenue evenly across months", () => {
      const result = computeStraightLineSchedule({
        totalAmount: 120000,
        startDate: new Date(2026, 0, 1),
        durationMonths: 12,
      });

      expect(result.totalMonths).toBe(12);
      expect(result.monthlyAmount).toBe(10000);
      expect(result.allocations).toHaveLength(12);
      expect(result.allocations[0].month).toBe("2026-01");
      expect(result.allocations[11].month).toBe("2026-12");
    });

    it("sums allocations exactly to total amount (no rounding error)", () => {
      const result = computeStraightLineSchedule({
        totalAmount: 100000,
        startDate: new Date(2026, 0, 1),
        durationMonths: 7,
      });

      const sum = result.allocations.reduce((s, a) => s + a.amount, 0);
      expect(Math.round(sum * 100) / 100).toBe(100000);
    });

    it("handles odd amounts with remainder absorbed by last month", () => {
      const result = computeStraightLineSchedule({
        totalAmount: 100,
        startDate: new Date(2026, 0, 1),
        durationMonths: 3,
      });

      // 100 / 3 = 33.33 per month, last month absorbs remainder
      expect(result.allocations[0].amount).toBeCloseTo(33.33, 1);
      expect(result.allocations[1].amount).toBeCloseTo(33.33, 1);
      const sum = result.allocations.reduce((s, a) => s + a.amount, 0);
      expect(Math.round(sum * 100) / 100).toBe(100);
    });

    it("uses endDate when provided instead of duration", () => {
      const result = computeStraightLineSchedule({
        totalAmount: 60000,
        startDate: new Date(2026, 0, 1),
        endDate: new Date(2026, 5, 1),
      });

      expect(result.totalMonths).toBe(6);
      expect(result.monthlyAmount).toBe(10000);
    });

    it("defaults to 1 month if no endDate or duration", () => {
      const result = computeStraightLineSchedule({
        totalAmount: 50000,
        startDate: new Date(2026, 2, 1),
      });

      expect(result.totalMonths).toBe(1);
      expect(result.allocations).toHaveLength(1);
      expect(result.allocations[0].amount).toBe(50000);
    });

    it("tracks cumulative amounts correctly", () => {
      const result = computeStraightLineSchedule({
        totalAmount: 40000,
        startDate: new Date(2026, 0, 1),
        durationMonths: 4,
      });

      expect(result.allocations[0].cumulative).toBe(10000);
      expect(result.allocations[1].cumulative).toBe(20000);
      expect(result.allocations[2].cumulative).toBe(30000);
      expect(result.allocations[3].cumulative).toBe(40000);
    });

    it("computes percentOfTotal correctly", () => {
      const result = computeStraightLineSchedule({
        totalAmount: 40000,
        startDate: new Date(2026, 0, 1),
        durationMonths: 4,
      });

      expect(result.allocations[0].percentOfTotal).toBe(25);
      expect(result.allocations[3].percentOfTotal).toBe(100);
    });

    it("supports front_loaded method", () => {
      const result = computeStraightLineSchedule({
        totalAmount: 120000,
        startDate: new Date(2026, 0, 1),
        durationMonths: 4,
        method: "front_loaded",
      });

      // Front-loaded: first month should be highest
      expect(result.allocations[0].amount).toBeGreaterThan(
        result.allocations[3].amount
      );
      const sum = result.allocations.reduce((s, a) => s + a.amount, 0);
      expect(Math.round(sum * 100) / 100).toBe(120000);
    });

    it("supports back_loaded method", () => {
      const result = computeStraightLineSchedule({
        totalAmount: 120000,
        startDate: new Date(2026, 0, 1),
        durationMonths: 4,
        method: "back_loaded",
      });

      // Back-loaded: last month should be highest
      expect(result.allocations[3].amount).toBeGreaterThan(
        result.allocations[0].amount
      );
      const sum = result.allocations.reduce((s, a) => s + a.amount, 0);
      expect(Math.round(sum * 100) / 100).toBe(120000);
    });
  });

  describe("parseBillingPeriodMonths", () => {
    it("parses P12M as 12", () => {
      expect(parseBillingPeriodMonths("P12M")).toBe(12);
    });
    it("parses P1M as 1", () => {
      expect(parseBillingPeriodMonths("P1M")).toBe(1);
    });
    it("parses P3M as 3", () => {
      expect(parseBillingPeriodMonths("P3M")).toBe(3);
    });
    it("returns null for null", () => {
      expect(parseBillingPeriodMonths(null)).toBeNull();
    });
    it("returns null for empty string", () => {
      expect(parseBillingPeriodMonths("")).toBeNull();
    });
    it("returns null for invalid format", () => {
      expect(parseBillingPeriodMonths("12months")).toBeNull();
    });
  });

  describe("formatBillingPeriod", () => {
    it("formats P12M as Annual", () => {
      expect(formatBillingPeriod("P12M")).toBe("Annual");
    });
    it("formats P1M as Monthly", () => {
      expect(formatBillingPeriod("P1M")).toBe("Monthly");
    });
    it("formats P3M as Quarterly", () => {
      expect(formatBillingPeriod("P3M")).toBe("Quarterly");
    });
    it("formats null as One-Time", () => {
      expect(formatBillingPeriod(null)).toBe("One-Time");
    });
    it("formats P6M as Semi-Annual", () => {
      expect(formatBillingPeriod("P6M")).toBe("Semi-Annual");
    });
  });

  describe("aggregateSchedules", () => {
    it("combines multiple schedules into monthly waterfall", () => {
      const schedule1 = computeStraightLineSchedule({
        totalAmount: 12000,
        startDate: new Date(2026, 0, 1),
        durationMonths: 3,
      });
      const schedule2 = computeStraightLineSchedule({
        totalAmount: 6000,
        startDate: new Date(2026, 1, 1),
        durationMonths: 3,
      });

      const aggregated = aggregateSchedules([schedule1, schedule2]);

      // Jan: only schedule1 (4000)
      expect(aggregated[0].month).toBe("2026-01");
      // Feb: schedule1 (4000) + schedule2 (2000) recognized or deferred
      const feb = aggregated.find((a) => a.month === "2026-02");
      expect(feb).toBeDefined();
    });

    it("tracks new bookings in the start month", () => {
      const schedule = computeStraightLineSchedule({
        totalAmount: 60000,
        startDate: new Date(2026, 2, 1),
        durationMonths: 6,
      });

      const aggregated = aggregateSchedules([schedule]);
      const mar = aggregated.find((a) => a.month === "2026-03");
      expect(mar?.newBookings).toBe(60000);
    });

    it("sorts months chronologically", () => {
      const s1 = computeStraightLineSchedule({
        totalAmount: 10000,
        startDate: new Date(2026, 5, 1),
        durationMonths: 2,
      });
      const s2 = computeStraightLineSchedule({
        totalAmount: 10000,
        startDate: new Date(2026, 0, 1),
        durationMonths: 2,
      });

      const aggregated = aggregateSchedules([s1, s2]);
      expect(aggregated[0].month).toBe("2026-01");
      expect(aggregated[aggregated.length - 1].month).toBe("2026-07");
    });

    it("computes cumulative recognized total", () => {
      const schedule = computeStraightLineSchedule({
        totalAmount: 30000,
        startDate: new Date(2025, 0, 1), // in the past so recognized = true
        durationMonths: 3,
      });

      const aggregated = aggregateSchedules([schedule]);
      const last = aggregated[aggregated.length - 1];
      expect(last.cumulative).toBe(30000);
    });
  });

  describe("projectForDeals", () => {
    function makeProjDeal(overrides: Partial<ProjectDealInput> = {}): ProjectDealInput {
      return {
        dealId: "deal-001",
        dealName: "Test Deal",
        amount: 120000,
        probability: 50,
        closeDate: new Date(2026, 5, 15), // June 15 2026
        fxRate: 1,
        billingPeriod: "P12M",
        termMonths: 12,
        billingStartDate: null,
        ...overrides,
      };
    }

    it("generates schedules for a deal with line items", () => {
      const deal = makeProjDeal({
        lineItems: [
          { amount: 60000, billingPeriod: "P12M", billingStartDate: null, termMonths: 12 },
          { amount: 60000, billingPeriod: "P12M", billingStartDate: null, termMonths: 12 },
        ],
      });

      const results = projectForDeals([deal]);
      expect(results).toHaveLength(2);
      expect(results[0].probability).toBe(50);
      expect(results[0].isWeighted).toBe(true);
    });

    it("applies probability weighting to amounts", () => {
      const deal = makeProjDeal({
        probability: 50,
        lineItems: [
          { amount: 100000, billingPeriod: "P12M", billingStartDate: null, termMonths: 12 },
        ],
      });

      const results = projectForDeals([deal]);
      // TCV = 100000 * 1 * (12/12) = 100000, weighted = 100000 * 0.5 = 50000
      expect(results[0].schedule.totalAmount).toBe(50000);
    });

    it("generates immediate recognition for deals without line items", () => {
      const deal = makeProjDeal({
        probability: 100,
        lineItems: undefined,
      });

      const results = projectForDeals([deal]);
      expect(results).toHaveLength(1);
      expect(results[0].schedule.totalMonths).toBe(1);
      expect(results[0].schedule.totalAmount).toBe(120000);
    });

    it("skips deals with zero probability", () => {
      const deal = makeProjDeal({ probability: 0 });
      const results = projectForDeals([deal]);
      expect(results).toHaveLength(0);
    });

    it("marks 100% probability deals as not weighted", () => {
      const deal = makeProjDeal({ probability: 100 });
      const results = projectForDeals([deal]);
      expect(results[0].isWeighted).toBe(false);
    });

    it("handles negative amounts (discounts)", () => {
      const deal = makeProjDeal({
        probability: 100,
        lineItems: [
          { amount: -10000, billingPeriod: "P12M", billingStartDate: null, termMonths: 12 },
        ],
      });

      const results = projectForDeals([deal]);
      expect(results[0].schedule.allocations[0].amount).toBeLessThan(0);
    });

    it("handles line items with custom billing start date", () => {
      const deal = makeProjDeal({
        probability: 100,
        lineItems: [
          {
            amount: 12000,
            billingPeriod: "P12M",
            billingStartDate: "2026-09-01",
            termMonths: 12,
          },
        ],
      });

      const results = projectForDeals([deal]);
      expect(results[0].schedule.startMonth).toBe("2026-09");
    });

    it("handles one-time line items (term = 1 month)", () => {
      const deal = makeProjDeal({
        probability: 100,
        lineItems: [
          { amount: 5000, billingPeriod: null, billingStartDate: null, termMonths: 1 },
        ],
      });

      const results = projectForDeals([deal]);
      // One-time: TCV = 5000 * 1 (not divided by 12)
      expect(results[0].schedule.totalAmount).toBe(5000);
      expect(results[0].schedule.totalMonths).toBe(1);
    });

    it("handles multiple deals", () => {
      const deals = [
        makeProjDeal({ dealId: "d1", probability: 80 }),
        makeProjDeal({ dealId: "d2", probability: 30 }),
      ];

      const results = projectForDeals(deals);
      expect(results).toHaveLength(2);
      expect(results[0].dealId).toBe("d1");
      expect(results[1].dealId).toBe("d2");
    });

    it("skips zero-amount line items", () => {
      const deal = makeProjDeal({
        probability: 100,
        lineItems: [
          { amount: 0, billingPeriod: "P12M", billingStartDate: null, termMonths: 12 },
          { amount: 50000, billingPeriod: "P12M", billingStartDate: null, termMonths: 12 },
        ],
      });

      const results = projectForDeals([deal]);
      expect(results).toHaveLength(1);
    });
  });

  // ── recognition method resolution + custom curves ──

  describe("computeStraightLineSchedule — backward-compat guard (method wiring)", () => {
    // Fixture captured from the engine BEFORE calling with no
    // `method` (the generate route's pre-change hardcoded default) must
    // still produce byte-identical output now that the route resolves and
    // passes a method explicitly.
    const FIXTURE = {
      totalMonths: 3,
      monthlyAmount: 33.33,
      allocations: [
        { month: "2026-01", amount: 33.33, cumulative: 33.33 },
        { month: "2026-02", amount: 33.33, cumulative: 66.66 },
        { month: "2026-03", amount: 33.34, cumulative: 100 },
      ],
    };

    it("no method specified reproduces the pre-change straight_line fixture exactly", () => {
      const result = computeStraightLineSchedule({
        totalAmount: 100,
        startDate: new Date(2026, 0, 1),
        durationMonths: 3,
      });

      expect(result.totalMonths).toBe(FIXTURE.totalMonths);
      expect(result.monthlyAmount).toBe(FIXTURE.monthlyAmount);
      result.allocations.forEach((alloc, i) => {
        expect(alloc.month).toBe(FIXTURE.allocations[i].month);
        expect(alloc.amount).toBe(FIXTURE.allocations[i].amount);
        expect(alloc.cumulative).toBe(FIXTURE.allocations[i].cumulative);
      });
    });

    it("explicit method: 'straight_line' matches the no-method default byte-for-byte", () => {
      const withoutMethod = computeStraightLineSchedule({
        totalAmount: 100,
        startDate: new Date(2026, 0, 1),
        durationMonths: 3,
      });
      const withMethod = computeStraightLineSchedule({
        totalAmount: 100,
        startDate: new Date(2026, 0, 1),
        durationMonths: 3,
        method: "straight_line",
      });

      expect(withMethod).toEqual(withoutMethod);
    });

    it("resolveRecognitionMethod with default config resolves to straight_line with no curveWeights", () => {
      const config: RevRecConfig = { defaultMethod: "straight_line", customCurves: {} };
      const resolved = resolveRecognitionMethod(config);
      expect(resolved).toEqual({ method: "straight_line" });
    });
  });

  describe("resolveRecognitionMethod", () => {
    it("resolves a built-in method name without touching customCurves", () => {
      const config: RevRecConfig = {
        defaultMethod: "front_loaded",
        customCurves: { back_heavy: [1, 2, 3] },
      };
      expect(resolveRecognitionMethod(config)).toEqual({ method: "front_loaded" });
    });

    it("prefers an explicit override over the org default", () => {
      const config: RevRecConfig = { defaultMethod: "straight_line", customCurves: {} };
      expect(resolveRecognitionMethod(config, "back_loaded")).toEqual({ method: "back_loaded" });
    });

    it("resolves a named custom curve after checking the three built-ins", () => {
      const config: RevRecConfig = {
        defaultMethod: "ramp",
        customCurves: { ramp: [1, 2, 3, 4] },
      };
      expect(resolveRecognitionMethod(config)).toEqual({ method: "ramp", curveWeights: [1, 2, 3, 4] });
    });

    it("degrades safely to straight_line for an unknown method name with no matching curve", () => {
      const config: RevRecConfig = { defaultMethod: "not_a_real_method", customCurves: {} };
      expect(resolveRecognitionMethod(config)).toEqual({ method: "straight_line" });
    });

    it("degrades safely to straight_line when the named curve is empty", () => {
      const config: RevRecConfig = { defaultMethod: "ramp", customCurves: { ramp: [] } };
      expect(resolveRecognitionMethod(config)).toEqual({ method: "straight_line" });
    });
  });

  describe("computeStraightLineSchedule — custom curve", () => {
    it("normalizes weights to shares of the total, last month absorbs the rounding remainder", () => {
      const result = computeStraightLineSchedule({
        totalAmount: 100,
        startDate: new Date(2026, 0, 1),
        method: "ramp",
        curveWeights: [1, 1, 1],
      });

      // Equal weights behave identically to straight_line's remainder rule.
      expect(result.totalMonths).toBe(3);
      expect(result.allocations[0].amount).toBe(33.33);
      expect(result.allocations[1].amount).toBe(33.33);
      expect(result.allocations[2].amount).toBe(33.34);
      const sum = result.allocations.reduce((s, a) => s + a.amount, 0);
      expect(Math.round(sum * 100) / 100).toBe(100);
    });

    it("applies uneven curve weights proportionally", () => {
      const result = computeStraightLineSchedule({
        totalAmount: 120000,
        startDate: new Date(2026, 0, 1),
        method: "backend_heavy",
        curveWeights: [1, 2, 3, 4], // total weight 10
      });

      expect(result.totalMonths).toBe(4);
      expect(result.allocations[0].amount).toBe(12000); // 120000 * 1/10
      expect(result.allocations[1].amount).toBe(24000); // 120000 * 2/10
      expect(result.allocations[2].amount).toBe(36000); // 120000 * 3/10
      // Last month absorbs any rounding remainder rather than 120000 * 4/10.
      const sum = result.allocations.reduce((s, a) => s + a.amount, 0);
      expect(Math.round(sum * 100) / 100).toBe(120000);
    });

    it("curve length drives the schedule length, independent of durationMonths", () => {
      const result = computeStraightLineSchedule({
        totalAmount: 100,
        startDate: new Date(2026, 0, 1),
        durationMonths: 12,
        method: "short_ramp",
        curveWeights: [1, 1],
      });

      expect(result.totalMonths).toBe(2);
      expect(result.allocations).toHaveLength(2);
    });

    it("rejects negative weights at the config validation layer, not silently in the engine", () => {
      // Documents the contract: the engine trusts curveWeights are
      // non-negative (validated by the registry's Zod schema before they
      // ever reach the engine). A caller that bypasses validation and hands
      // the engine a negative weight gets a proportional (negative) share
      // rather than a thrown error — the registry is the enforcement point.
      const result = computeStraightLineSchedule({
        totalAmount: 100,
        startDate: new Date(2026, 0, 1),
        method: "unvalidated",
        curveWeights: [1, -1, 1],
      });
      expect(result.totalMonths).toBe(3);
    });

    it("falls back to straight_line when method is unrecognized and no curveWeights are provided", () => {
      const result = computeStraightLineSchedule({
        totalAmount: 90,
        startDate: new Date(2026, 0, 1),
        durationMonths: 3,
        method: "ramp",
      });

      // No curveWeights resolved: degrade safely to straight_line rather
      // than throw or silently emit zero amounts.
      expect(result.allocations[0].amount).toBe(30);
      expect(result.allocations[1].amount).toBe(30);
      expect(result.allocations[2].amount).toBe(30);
    });
  });

  // ── policy scoping, term/start/proration/rounding/as-of, leakage, period close ──

  describe("computeStraightLineSchedule — backward-compat guard (knobs unset)", () => {
    // Fixture captured from the engine BEFORE no remainderPlacement,
    // asOfDate, or proration passed must reproduce byte-identical output to
    // the engine, proving the new optional knobs are true no-ops
    // when absent (every pre-existing call site).
    const FIXTURE = {
      totalMonths: 3,
      monthlyAmount: 33.33,
      allocations: [
        { month: "2026-01", amount: 33.33, cumulative: 33.33 },
        { month: "2026-02", amount: 33.33, cumulative: 66.66 },
        { month: "2026-03", amount: 33.34, cumulative: 100 },
      ],
    };

    it("no knobs passed reproduces the pre-change straight_line fixture exactly", () => {
      const result = computeStraightLineSchedule({
        totalAmount: 100,
        startDate: new Date(2026, 0, 1),
        durationMonths: 3,
      });

      expect(result.totalMonths).toBe(FIXTURE.totalMonths);
      expect(result.monthlyAmount).toBe(FIXTURE.monthlyAmount);
      result.allocations.forEach((alloc, i) => {
        expect(alloc.month).toBe(FIXTURE.allocations[i].month);
        expect(alloc.amount).toBe(FIXTURE.allocations[i].amount);
        expect(alloc.cumulative).toBe(FIXTURE.allocations[i].cumulative);
      });
    });

    it("explicit remainderPlacement: 'last_month' matches the unset default byte-for-byte", () => {
      const withoutKnob = computeStraightLineSchedule({
        totalAmount: 100,
        startDate: new Date(2026, 0, 1),
        durationMonths: 3,
      });
      const withKnob = computeStraightLineSchedule({
        totalAmount: 100,
        startDate: new Date(2026, 0, 1),
        durationMonths: 3,
        remainderPlacement: "last_month",
      });

      expect(withKnob).toEqual(withoutKnob);
    });

    it("proration.enabled: false matches the unset default byte-for-byte", () => {
      const withoutKnob = computeStraightLineSchedule({
        totalAmount: 1200,
        startDate: new Date(2026, 0, 16),
        durationMonths: 12,
      });
      const withKnob = computeStraightLineSchedule({
        totalAmount: 1200,
        startDate: new Date(2026, 0, 16),
        durationMonths: 12,
        proration: { enabled: false, dayCountConvention: "30/360" },
      });

      expect(withKnob).toEqual(withoutKnob);
    });
  });

  describe("computeStraightLineSchedule — remainderPlacement", () => {
    it("moves the rounding remainder to the first month when configured", () => {
      const result = computeStraightLineSchedule({
        totalAmount: 100,
        startDate: new Date(2026, 0, 1),
        durationMonths: 3,
        remainderPlacement: "first_month",
      });

      // 100 / 3 = 33.33 for months 2-3, first month absorbs the remainder.
      expect(result.allocations[1].amount).toBe(33.33);
      expect(result.allocations[2].amount).toBe(33.33);
      expect(result.allocations[0].amount).toBe(33.34);
      const sum = result.allocations.reduce((s, a) => s + a.amount, 0);
      expect(Math.round(sum * 100) / 100).toBe(100);
    });

    it("sums exactly to totalAmount for front_loaded with first_month remainder", () => {
      const result = computeStraightLineSchedule({
        totalAmount: 120000,
        startDate: new Date(2026, 0, 1),
        durationMonths: 4,
        method: "front_loaded",
        remainderPlacement: "first_month",
      });

      const sum = result.allocations.reduce((s, a) => s + a.amount, 0);
      expect(Math.round(sum * 100) / 100).toBe(120000);
    });
  });

  describe("computeStraightLineSchedule — asOfDate", () => {
    it("pins the recognized/unrecognized boundary to an explicit date instead of now", () => {
      const result = computeStraightLineSchedule({
        totalAmount: 300,
        startDate: new Date(2025, 0, 1),
        durationMonths: 3,
        asOfDate: new Date(2025, 1, 15), // mid-February 2025
      });

      expect(result.allocations[0].recognized).toBe(true); // January
      expect(result.allocations[1].recognized).toBe(true); // February
      expect(result.allocations[2].recognized).toBe(false); // March
    });

    it("with no asOfDate falls back to the real current date", () => {
      const farFuture = computeStraightLineSchedule({
        totalAmount: 100,
        startDate: new Date(2099, 0, 1),
        durationMonths: 1,
      });
      expect(farFuture.allocations[0].recognized).toBe(false);
    });
  });

  describe("computeStraightLineSchedule — proration", () => {
    it("prorates the first month by 30/360 day-count and folds the shortfall into the last month", () => {
      const result = computeStraightLineSchedule({
        totalAmount: 1200,
        startDate: new Date(2026, 0, 16), // mid-month start, 15 days remaining of 30
        durationMonths: 12,
        proration: { enabled: true, dayCountConvention: "30/360" },
      });

      expect(result.allocations[0].amount).toBe(50); // 100 * 15/30
      expect(result.allocations[11].amount).toBe(150); // 100 + 50 shortfall
      const sum = result.allocations.reduce((s, a) => s + a.amount, 0);
      expect(Math.round(sum * 100) / 100).toBe(1200);
    });

    it("prorates by actual/actual day-count using the real days in the start month", () => {
      const result = computeStraightLineSchedule({
        totalAmount: 2800, // 100/month over 28 months isn't the point; use 2 months for a clean check
        startDate: new Date(2026, 1, 15), // Feb 2026 (28 days), 14 days remaining
        durationMonths: 2,
        proration: { enabled: true, dayCountConvention: "actual/actual" },
      });

      // 1400/month; Feb prorated by 14/28 = 50% => 700; remainder folded into month 2.
      expect(result.allocations[0].amount).toBe(700);
      const sum = result.allocations.reduce((s, a) => s + a.amount, 0);
      expect(Math.round(sum * 100) / 100).toBe(2800);
    });

    it("is a no-op for a single-month schedule (no later month to absorb the shortfall)", () => {
      const result = computeStraightLineSchedule({
        totalAmount: 500,
        startDate: new Date(2026, 0, 16),
        durationMonths: 1,
        proration: { enabled: true, dayCountConvention: "30/360" },
      });

      expect(result.allocations[0].amount).toBe(500);
    });

    it("has no effect when the start date is the first of the month (full fraction)", () => {
      const result = computeStraightLineSchedule({
        totalAmount: 1200,
        startDate: new Date(2026, 0, 1),
        durationMonths: 12,
        proration: { enabled: true, dayCountConvention: "30/360" },
      });

      expect(result.allocations[0].amount).toBe(100);
      expect(result.allocations[11].amount).toBe(100);
    });
  });

  describe("resolveRecognitionPolicy", () => {
    function policy(overrides: Partial<RevRecPolicy> = {}): RevRecPolicy {
      return {
        id: "policy-1",
        name: "Services policy",
        scope: { match: "all", rules: [{ field: "dealtype", operator: "eq", value: "services" }] },
        method: "back_loaded",
        ...overrides,
      };
    }

    it("applies the first matching policy's method", () => {
      const result = resolveRecognitionPolicy(
        [policy()],
        { dealtype: "services" },
        "straight_line"
      );
      expect(result).toEqual({ method: "back_loaded", policyId: "policy-1" });
    });

    it("falls back to the default method when no policy matches", () => {
      const result = resolveRecognitionPolicy(
        [policy()],
        { dealtype: "newbusiness" },
        "straight_line"
      );
      expect(result).toEqual({ method: "straight_line", policyId: null });
    });

    it("falls back to the default method when there are no policies at all", () => {
      const result = resolveRecognitionPolicy([], { dealtype: "services" }, "straight_line");
      expect(result).toEqual({ method: "straight_line", policyId: null });
    });

    it("applies policies in order, first match wins", () => {
      const first = policy({ id: "p-first", scope: { match: "all", rules: [] }, method: "front_loaded" });
      const second = policy({ id: "p-second", method: "back_loaded" });
      const result = resolveRecognitionPolicy([first, second], { dealtype: "services" }, "straight_line");
      expect(result).toEqual({ method: "front_loaded", policyId: "p-first" });
    });

    it("scopes by product family / line-item field, not just deal type", () => {
      const productPolicy = policy({
        id: "p-product",
        scope: { match: "all", rules: [{ field: "hs_product_id", operator: "eq", value: "prod-123" }] },
        method: "front_loaded",
      });
      const result = resolveRecognitionPolicy(
        [productPolicy],
        { hs_product_id: "prod-123" },
        "straight_line"
      );
      expect(result).toEqual({ method: "front_loaded", policyId: "p-product" });
    });
  });
});
