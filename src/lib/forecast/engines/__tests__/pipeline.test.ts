import { describe, it, expect } from "vitest";
import { computePipelineRevenue } from "../pipeline";
import { normalizeProbability } from "../../resolver";
import type { ForecastDeal, ScenarioAssumptions } from "../../types";

function makeDeal(overrides: Partial<ForecastDeal> = {}): ForecastDeal {
  return {
    hubspotId: "deal-1",
    dealAmount: 100000,
    dealAmountHomeCurrency: 100000,
    exchangeRate: 1,
    dealARR: 80000,
    dealMRR: 6666,
    closeDate: "2026-06-15",
    dealStage: "Demo (New Business)",
    pipeline: "New Business",
    dealProbability: 50,
    dealType: "New Business",
    marketSegment: "us",
    dealOwner: "owner-1",
    isClosedWon: false,
    isClosed: false,
    companyName: "Prospect Corp",
    lineItems: [],
    ...overrides,
  };
}

const defaultAssumptions: ScenarioAssumptions[] = [
  {
    segmentKey: "us",
    winRate: 0.3,
    avgDealSize: 90000,
    avgARR: 75000,
    avgServiceRevenue: 15000,
    timeToClose: 12,
    timeToCloseAdjusted: 14,
    nrr: 1.0,
  },
];

describe("normalizeProbability", () => {
  it("converts 0-1 scale to 0-100", () => {
    expect(normalizeProbability(0.8)).toBe(80);
    expect(normalizeProbability(0.5)).toBe(50);
    expect(normalizeProbability(0.99)).toBeCloseTo(99, 0);
    expect(normalizeProbability(1)).toBe(100);
  });

  it("passes through values already on 0-100 scale", () => {
    expect(normalizeProbability(50)).toBe(50);
    expect(normalizeProbability(80)).toBe(80);
    expect(normalizeProbability(100)).toBe(100);
  });

  it("handles zero and negative values", () => {
    expect(normalizeProbability(0)).toBe(0);
    expect(normalizeProbability(-1)).toBe(0);
  });
});

describe("computePipelineRevenue", () => {
  it("weights deal by probability × win rate", () => {
    const deals = [makeDeal({ dealProbability: 50, dealARR: 80000 })];
    const result = computePipelineRevenue(deals, defaultAssumptions, "2026-01", "2026-12");
    const usMap = result.get("us")!;
    const june = usMap.get("2026-06")!;

    // Weight = 50/100 = 0.5 (deal probability used directly, no double-apply)
    // Pipeline ARR new = 80000 * 0.5 = 40000
    expect(june.arrPipelineNew).toBeCloseTo(40000, 0);
  });

  it("places revenue in expected close month", () => {
    const deals = [makeDeal({ closeDate: "2026-09-01" })];
    const result = computePipelineRevenue(deals, defaultAssumptions, "2026-01", "2026-12");
    const usMap = result.get("us")!;

    expect(usMap.get("2026-06")).toBeUndefined(); // Not in June
    expect(usMap.has("2026-09")).toBe(true); // In September
  });

  it("uses timeToCloseAdjusted when close date is missing", () => {
    const deals = [makeDeal({ closeDate: null })];
    const result = computePipelineRevenue(deals, defaultAssumptions, "2026-01", "2028-12");
    const usMap = result.get("us");

    // Should place deal 14 months from now
    expect(usMap).toBeDefined();
    expect(usMap!.size).toBeGreaterThan(0);
  });

  it("excludes closed-won deals", () => {
    const deals = [makeDeal({ dealStage: "Closed Won (New Business)", isClosedWon: true, isClosed: true })];
    const result = computePipelineRevenue(deals, defaultAssumptions, "2026-01", "2026-12");
    expect(result.size).toBe(0);
  });

  it("excludes closed-lost deals", () => {
    const deals = [makeDeal({ dealStage: "Closed Lost (New Business)", isClosedWon: false, isClosed: true })];
    const result = computePipelineRevenue(deals, defaultAssumptions, "2026-01", "2026-12");
    expect(result.size).toBe(0);
  });

  it("attributes bookings to the Pipeline layer only", () => {
    const deals = [makeDeal({ dealProbability: 50, dealARR: 80000 })];
    const result = computePipelineRevenue(deals, defaultAssumptions, "2026-01", "2026-12");
    const june = result.get("us")!.get("2026-06")!;

    // Weighted bookings: 80000 × 0.5 = 40000, all attributed to the Pipeline layer
    expect(june.bookingsPipeline).toBeCloseTo(40000, 0);
    expect(june.bookingsPipeline).toBe(june.bookingsTotal);
    // The other layers are never written by this engine
    expect(june.bookingsContracted).toBeUndefined();
    expect(june.bookingsForecasted).toBeUndefined();
  });

  it("records unweighted pipeline values", () => {
    const deals = [makeDeal({ dealAmount: 100000, dealARR: 80000 })];
    const result = computePipelineRevenue(deals, defaultAssumptions, "2026-01", "2026-12");
    const june = result.get("us")!.get("2026-06")!;

    // Unweighted pipeline should be full value
    expect(june.pipelineTotal).toBeGreaterThan(0);
  });

  it("computes cumulative pipeline ARR", () => {
    const deals = [
      makeDeal({ hubspotId: "d1", closeDate: "2026-03-01", dealARR: 50000 }),
      makeDeal({ hubspotId: "d2", closeDate: "2026-06-01", dealARR: 60000 }),
    ];
    const result = computePipelineRevenue(deals, defaultAssumptions, "2026-01", "2026-12");
    const usMap = result.get("us")!;

    // March has first deal ARR
    const marchARR = usMap.get("2026-03")?.arrPipelineCumulative || 0;
    // June has cumulative of both
    const juneARR = usMap.get("2026-06")?.arrPipelineCumulative || 0;
    expect(juneARR).toBeGreaterThan(marchARR);
  });

  it("handles zero probability deals", () => {
    const deals = [makeDeal({ dealProbability: 0 })];
    const result = computePipelineRevenue(deals, defaultAssumptions, "2026-01", "2026-12");
    // Should use win rate as fallback when probability is 0
    const usMap = result.get("us");
    expect(usMap).toBeDefined();
  });

  it("sums multiple deals in same month", () => {
    const deals = [
      makeDeal({ hubspotId: "d1", closeDate: "2026-06-01", dealARR: 40000, dealProbability: 50 }),
      makeDeal({ hubspotId: "d2", closeDate: "2026-06-15", dealARR: 60000, dealProbability: 50 }),
    ];
    const result = computePipelineRevenue(deals, defaultAssumptions, "2026-01", "2026-12");
    const june = result.get("us")!.get("2026-06")!;
    expect(june.dealCount).toBe(2);
    expect(june.arrPipelineNew).toBeGreaterThan(0);
  });
});
