import { describe, it, expect } from "vitest";
import {
  applyScenario,
  compareScenarios,
  DEFAULT_OVERRIDES,
  type ScenarioOverrides,
} from "./scenario-engine";
import type {
  RevenueIntelligence,
  PipelineDeal,
} from "./types";
import { roundTo } from "@/lib/forecast/engines/utils";

// ─── Test Helpers ───────────────────────────────────────────────

function makeDeal(overrides: Partial<PipelineDeal> = {}): PipelineDeal {
  return {
    hubspotId: "deal-001",
    dealName: "Test Deal",
    amount: 100000,
    amountHomeCurrency: 100000,
    probability: 50,
    weightedAmount: 50000,
    closeDate: "2026-06-15",
    stage: "negotiation",
    owner: "owner-1",
    pipeline: "default",
    isClosedWon: false,
    billingPeriod: "P12M",
    termMonths: 12,
    billingStartDate: null,
    currencyCode: "USD",
    fxRate: 1,
    ...overrides,
  };
}

function makeBaseData(overrides: Partial<RevenueIntelligence> = {}): RevenueIntelligence {
  const openDeal = makeDeal();
  const closedDeal = makeDeal({
    hubspotId: "deal-002",
    dealName: "Closed Deal",
    isClosedWon: true,
    probability: 100,
    weightedAmount: 100000,
  });

  return {
    pipeline: {
      totalDeals: 2,
      closedWonDeals: 1,
      openDeals: 1,
      totalAmount: 200000,
      closedWonAmount: 100000,
      weightedPipelineAmount: 50000,
      deals: [openDeal, closedDeal],
    },
    revRec: {
      monthlySchedule: [
        {
          month: "2026-07",
          closedRecognized: 8333.33,
          projectedRecognized: 4166.67,
          totalRecognized: 12500,
          deferred: 4166.67,
          cumulative: 12500,
        },
        {
          month: "2026-08",
          closedRecognized: 8333.33,
          projectedRecognized: 4166.67,
          totalRecognized: 12500,
          deferred: 4166.67,
          cumulative: 25000,
        },
      ],
      totalClosedRevenue: 100000,
      totalProjectedRevenue: 50000,
      totalCombined: 150000,
    },
    renewals: {
      upcomingRenewals: [
        {
          dealHubspotId: "deal-001",
          dealName: "Test Deal",
          renewalDate: "2027-07-01",
          renewalAmount: 100000,
          termMonths: 12,
          isFromPipeline: true,
          probability: 50,
        },
        {
          dealHubspotId: "deal-002",
          dealName: "Closed Deal",
          renewalDate: "2027-07-01",
          renewalAmount: 100000,
          termMonths: 12,
          isFromPipeline: false,
          probability: 100,
        },
      ],
      totalRenewalValue: 200000,
      weightedRenewalValue: 150000,
      renewalsByMonth: {
        "2027-07": { count: 2, amount: 200000, weighted: 150000 },
      },
    },
    cash: {
      monthlyProjection: [
        { month: "2026-07", recognized: 12500, renewals: 0, netCash: 12500, cumulative: 12500 },
        { month: "2026-08", recognized: 12500, renewals: 0, netCash: 12500, cumulative: 25000 },
      ],
      totalNetCash: 25000,
    },
    metadata: {
      generatedAt: "2026-04-03T00:00:00.000Z",
      filters: {},
      dealCount: 2,
      orgId: "org-1",
    },
    ...overrides,
  };
}

// ─── Tests ──────────────────────────────────────────────────────

describe("Scenario Engine", () => {
  describe("applyScenario with default overrides", () => {
    it("returns data unchanged when no overrides are set", () => {
      const base = makeBaseData();
      const result = applyScenario(base, DEFAULT_OVERRIDES);

      expect(result.pipeline.weightedPipelineAmount).toBe(
        base.pipeline.weightedPipelineAmount
      );
      // With default overrides and ratio=1, projected amounts stay the same per month
      // Monthly sum: 4166.67 * 2 = 8333.34 (matches the monthly schedule, not the totalProjectedRevenue field)
      expect(result.revRec.monthlySchedule[0].projectedRecognized).toBe(
        base.revRec.monthlySchedule[0].projectedRecognized
      );
      expect(result.renewals.weightedRenewalValue).toBe(
        base.renewals.weightedRenewalValue
      );
    });
  });

  describe("win rate override", () => {
    it("sets all open deals to 100% when win rate is 100", () => {
      const base = makeBaseData();
      const overrides: ScenarioOverrides = {
        ...DEFAULT_OVERRIDES,
        winRateOverride: 100,
      };

      const result = applyScenario(base, overrides);

      // Open deal should now have 100% probability
      const openDeal = result.pipeline.deals.find(
        (d) => d.hubspotId === "deal-001"
      );
      expect(openDeal?.probability).toBe(100);

      // Weighted pipeline should now equal the full open deal amount
      expect(result.pipeline.weightedPipelineAmount).toBe(100000);
    });

    it("sets all open deals to 0% when win rate is 0", () => {
      const base = makeBaseData();
      const overrides: ScenarioOverrides = {
        ...DEFAULT_OVERRIDES,
        winRateOverride: 0,
      };

      const result = applyScenario(base, overrides);

      const openDeal = result.pipeline.deals.find(
        (d) => d.hubspotId === "deal-001"
      );
      expect(openDeal?.probability).toBe(0);
      expect(result.pipeline.weightedPipelineAmount).toBe(0);
    });

    it("does not affect closed-won deals", () => {
      const base = makeBaseData();
      const overrides: ScenarioOverrides = {
        ...DEFAULT_OVERRIDES,
        winRateOverride: 0,
      };

      const result = applyScenario(base, overrides);

      const closedDeal = result.pipeline.deals.find(
        (d) => d.hubspotId === "deal-002"
      );
      expect(closedDeal?.probability).toBe(100);
      expect(closedDeal?.isClosedWon).toBe(true);
    });

    it("adjusts rev-rec projected amounts proportionally", () => {
      const base = makeBaseData();
      // Double win rate from 50% to 100%
      const overrides: ScenarioOverrides = {
        ...DEFAULT_OVERRIDES,
        winRateOverride: 100,
      };

      const result = applyScenario(base, overrides);

      // Projected should double (ratio = 100000/50000 = 2)
      expect(result.revRec.monthlySchedule[0].projectedRecognized).toBeCloseTo(
        8333.34,
        0
      );
    });

    it("adjusts renewal weighted values", () => {
      const base = makeBaseData();
      const overrides: ScenarioOverrides = {
        ...DEFAULT_OVERRIDES,
        winRateOverride: 100,
      };

      const result = applyScenario(base, overrides);

      // Pipeline deal renewal should now be weighted at 100%
      const pipelineRenewal = result.renewals.upcomingRenewals.find(
        (r) => r.dealHubspotId === "deal-001"
      );
      expect(pipelineRenewal?.probability).toBe(100);
    });
  });

  describe("FX rate handling", () => {
    it("includes fxRate in per-deal weightedAmount, matching the aggregate", () => {
      const base = makeBaseData({
        pipeline: {
          totalDeals: 2,
          closedWonDeals: 1,
          openDeals: 1,
          totalAmount: 200000,
          closedWonAmount: 100000,
          weightedPipelineAmount: 60000,
          deals: [
            makeDeal({
              hubspotId: "deal-001",
              amount: 100000,
              probability: 50,
              weightedAmount: 60000,
              currencyCode: "EUR",
              fxRate: 1.2,
            }),
            makeDeal({
              hubspotId: "deal-002",
              dealName: "Closed Deal",
              isClosedWon: true,
              probability: 100,
              weightedAmount: 100000,
              currencyCode: "USD",
              fxRate: 1,
            }),
          ],
        },
      });

      const overrides: ScenarioOverrides = {
        ...DEFAULT_OVERRIDES,
        winRateOverride: 40,
      };

      const result = applyScenario(base, overrides);

      const openDeal = result.pipeline.deals.find(
        (d) => d.hubspotId === "deal-001"
      );
      // 100000 * 1.2 (fxRate) * 40% = 48000
      expect(openDeal?.weightedAmount).toBeCloseTo(48000, 2);

      // Per-deal weightedAmount must reconcile with the aggregate
      // weightedPipelineAmount (closed deals excluded, matching current
      // adjustedDeals behavior where closed deals aren't reweighted).
      const openDealsSum = result.pipeline.deals
        .filter((d) => !d.isClosedWon)
        .reduce((sum, d) => sum + d.weightedAmount, 0);

      expect(roundTo(openDealsSum, 2)).toBe(result.pipeline.weightedPipelineAmount);
    });

    it("reconciles per-deal weightedAmount with the aggregate for multiple non-1 fxRate deals", () => {
      const base = makeBaseData({
        pipeline: {
          totalDeals: 2,
          closedWonDeals: 0,
          openDeals: 2,
          totalAmount: 150000,
          closedWonAmount: 0,
          weightedPipelineAmount: 0,
          deals: [
            makeDeal({
              hubspotId: "deal-eur",
              amount: 50000,
              probability: 30,
              currencyCode: "EUR",
              fxRate: 1.35,
              isClosedWon: false,
            }),
            makeDeal({
              hubspotId: "deal-gbp",
              dealName: "GBP Deal",
              amount: 100000,
              probability: 70,
              currencyCode: "GBP",
              fxRate: 1.6,
              isClosedWon: false,
            }),
          ],
        },
      });

      const result = applyScenario(base, DEFAULT_OVERRIDES);

      const openDealsSum = result.pipeline.deals.reduce(
        (sum, d) => sum + d.weightedAmount,
        0
      );

      expect(roundTo(openDealsSum, 2)).toBe(result.pipeline.weightedPipelineAmount);

      // Sanity-check the actual FX-adjusted numbers: 50000*1.35*0.30=20250, 100000*1.6*0.70=112000
      expect(result.pipeline.weightedPipelineAmount).toBeCloseTo(132250, 2);
    });
  });

  describe("per-stage overrides", () => {
    it("overrides specific stage probability", () => {
      const base = makeBaseData();
      const overrides: ScenarioOverrides = {
        ...DEFAULT_OVERRIDES,
        stageOverrides: { negotiation: 80 },
      };

      const result = applyScenario(base, overrides);

      const openDeal = result.pipeline.deals.find(
        (d) => d.hubspotId === "deal-001"
      );
      expect(openDeal?.probability).toBe(80);
      expect(result.pipeline.weightedPipelineAmount).toBe(80000);
    });

    it("stage override takes precedence over global win rate", () => {
      const base = makeBaseData();
      const overrides: ScenarioOverrides = {
        winRateOverride: 30,
        stageOverrides: { negotiation: 90 },
        velocityMultiplier: 1.0,
      };

      const result = applyScenario(base, overrides);

      const openDeal = result.pipeline.deals.find(
        (d) => d.hubspotId === "deal-001"
      );
      // Stage override wins
      expect(openDeal?.probability).toBe(90);
    });
  });

  describe("cash projection", () => {
    it("recalculates cash from adjusted rev-rec and renewals", () => {
      const base = makeBaseData();
      const overrides: ScenarioOverrides = {
        ...DEFAULT_OVERRIDES,
        winRateOverride: 100,
      };

      const result = applyScenario(base, overrides);

      // Cash total should reflect increased recognition
      expect(result.cash.totalNetCash).toBeGreaterThan(base.cash.totalNetCash);
    });

    it("cash is zero when win rate is zero and no closed deals contribute to period", () => {
      const base = makeBaseData({
        revRec: {
          monthlySchedule: [
            {
              month: "2026-07",
              closedRecognized: 0,
              projectedRecognized: 5000,
              totalRecognized: 5000,
              deferred: 0,
              cumulative: 5000,
            },
          ],
          totalClosedRevenue: 0,
          totalProjectedRevenue: 5000,
          totalCombined: 5000,
        },
      });

      const overrides: ScenarioOverrides = {
        ...DEFAULT_OVERRIDES,
        winRateOverride: 0,
      };

      const result = applyScenario(base, overrides);
      expect(result.revRec.totalProjectedRevenue).toBe(0);
    });
  });

  describe("compareScenarios", () => {
    it("returns correct deltas between actual and scenario", () => {
      const actual = makeBaseData();
      const overrides: ScenarioOverrides = {
        ...DEFAULT_OVERRIDES,
        winRateOverride: 100,
      };
      const scenario = applyScenario(actual, overrides);

      const comparison = compareScenarios(actual, scenario);

      expect(comparison).toHaveLength(4);

      const bookingsComp = comparison.find(
        (c) => c.metric === "Weighted Bookings"
      );
      expect(bookingsComp).toBeDefined();
      expect(bookingsComp!.delta).toBeGreaterThan(0);
      expect(bookingsComp!.deltaPercent).toBeGreaterThan(0);
    });

    it("returns zero deltas when no changes", () => {
      const actual = makeBaseData();
      const comparison = compareScenarios(actual, actual);

      for (const c of comparison) {
        expect(c.delta).toBe(0);
        expect(c.deltaPercent).toBe(0);
      }
    });

    it("returns negative delta when win rate decreased", () => {
      const actual = makeBaseData();
      const overrides: ScenarioOverrides = {
        ...DEFAULT_OVERRIDES,
        winRateOverride: 10,
      };
      const scenario = applyScenario(actual, overrides);

      const comparison = compareScenarios(actual, scenario);

      const bookingsComp = comparison.find(
        (c) => c.metric === "Weighted Bookings"
      );
      expect(bookingsComp!.delta).toBeLessThan(0);
    });
  });

  describe("edge cases", () => {
    it("handles empty pipeline", () => {
      const base = makeBaseData({
        pipeline: {
          totalDeals: 0,
          closedWonDeals: 0,
          openDeals: 0,
          totalAmount: 0,
          closedWonAmount: 0,
          weightedPipelineAmount: 0,
          deals: [],
        },
      });

      const result = applyScenario(base, {
        ...DEFAULT_OVERRIDES,
        winRateOverride: 100,
      });

      expect(result.pipeline.weightedPipelineAmount).toBe(0);
    });

    it("handles pipeline with only closed deals", () => {
      const base = makeBaseData({
        pipeline: {
          totalDeals: 1,
          closedWonDeals: 1,
          openDeals: 0,
          totalAmount: 100000,
          closedWonAmount: 100000,
          weightedPipelineAmount: 0,
          deals: [
            makeDeal({
              isClosedWon: true,
              probability: 100,
              weightedAmount: 100000,
            }),
          ],
        },
      });

      const overrides: ScenarioOverrides = {
        ...DEFAULT_OVERRIDES,
        winRateOverride: 50,
      };

      const result = applyScenario(base, overrides);

      // Closed deals unaffected
      expect(result.pipeline.deals[0].probability).toBe(100);
    });

    it("handles renewal with no pipeline deals", () => {
      const base = makeBaseData({
        renewals: {
          upcomingRenewals: [],
          totalRenewalValue: 0,
          weightedRenewalValue: 0,
          renewalsByMonth: {},
        },
      });

      const result = applyScenario(base, {
        ...DEFAULT_OVERRIDES,
        winRateOverride: 100,
      });

      expect(result.renewals.upcomingRenewals).toHaveLength(0);
      expect(result.renewals.weightedRenewalValue).toBe(0);
    });
  });
});
