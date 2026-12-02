import { describe, it, expect } from "vitest";
import { computeCashFlow } from "../cash";
import type { ForecastDeal, ScenarioAssumptions } from "../../types";

function makeDeal(overrides: Partial<ForecastDeal> = {}): ForecastDeal {
  const dealAmount = overrides.dealAmount ?? 120000;
  const exchangeRate = overrides.exchangeRate ?? 1;
  return {
    hubspotId: "deal-1",
    dealAmount,
    dealAmountHomeCurrency: dealAmount * exchangeRate,
    exchangeRate,
    dealARR: 120000,
    dealMRR: 10000,
    closeDate: "2026-03-01",
    dealStage: "Closed Won (New Business)",
    pipeline: "New Business",
    dealProbability: 100,
    dealType: "New Business",
    marketSegment: "us",
    dealOwner: "owner-1",
    isClosedWon: true,
    isClosed: true,
    companyName: "Test Corp",
    lineItems: [],
    ...overrides,
  };
}

const assumptions: ScenarioAssumptions[] = [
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

describe("computeCashFlow", () => {
  it("defaults to annual billing — full cash in close month", () => {
    const deals = [makeDeal({ dealAmount: 100000 })];
    const result = computeCashFlow(deals, assumptions, "2026-01", "2026-12");
    const march = result.get("us")?.get("2026-03");

    expect(march?.cashContracted).toBe(100000);
  });

  it("spreads quarterly billing across 4 payments", () => {
    const deals = [
      makeDeal({
        dealAmount: 40000,
        lineItems: [
          {
            hubspotId: "li-1",
            name: "License",
            productType: "software",
            billingTerms: "P3M",
            billingStartDate: "2026-03-01",
            annualContractValue: 40000,
            totalContractValue: 40000,
            price: 40000,
            quantity: 1,
          },
        ],
      }),
    ];

    const result = computeCashFlow(deals, assumptions, "2026-01", "2027-12");
    const usMap = result.get("us")!;

    // 4 payments of 10000 each, 3 months apart
    expect(usMap.get("2026-03")?.cashContracted).toBe(10000);
    expect(usMap.get("2026-06")?.cashContracted).toBe(10000);
    expect(usMap.get("2026-09")?.cashContracted).toBe(10000);
    expect(usMap.get("2026-12")?.cashContracted).toBe(10000);
  });

  it("spreads monthly billing across 12 payments", () => {
    const deals = [
      makeDeal({
        dealAmount: 12000,
        lineItems: [
          {
            hubspotId: "li-1",
            name: "License",
            productType: "software",
            billingTerms: "P1M",
            billingStartDate: "2026-01-01",
            annualContractValue: 12000,
            totalContractValue: 12000,
            price: 12000,
            quantity: 1,
          },
        ],
      }),
    ];

    const result = computeCashFlow(deals, assumptions, "2026-01", "2026-12");
    const usMap = result.get("us")!;

    // 12 payments of 1000 each
    for (let m = 1; m <= 12; m++) {
      const month = `2026-${String(m).padStart(2, "0")}`;
      expect(usMap.get(month)?.cashContracted).toBe(1000);
    }
  });

  it("weights pipeline cash by probability", () => {
    const deals = [
      makeDeal({
        dealStage: "Demo (New Business)",
        isClosedWon: false,
        isClosed: false,
        dealProbability: 50,
        dealAmount: 100000,
      }),
    ];

    const result = computeCashFlow(deals, assumptions, "2026-01", "2026-12");
    const march = result.get("us")?.get("2026-03");

    // Deal-level probability (50%) takes precedence over segment winRate (0.3)
    // Weight = 50/100 = 0.5
    // Pipeline cash = 100000 * 0.5 = 50000
    expect(march?.cashPipelineNewBusiness).toBeCloseTo(50000, 0);
  });

  it("falls back to segment winRate when deal-level probability is absent", () => {
    const deals = [
      makeDeal({
        dealStage: "Demo (New Business)",
        isClosedWon: false,
        isClosed: false,
        dealProbability: 0,
        dealAmount: 100000,
      }),
    ];

    const result = computeCashFlow(deals, assumptions, "2026-01", "2026-12");
    const march = result.get("us")?.get("2026-03");

    // No deal-level probability — fall back to segment winRate = 0.3
    // Pipeline cash = 100000 * 0.3 = 30000
    expect(march?.cashPipelineNewBusiness).toBeCloseTo(30000, 0);
  });

  it("separates pipeline renewal from new business cash", () => {
    const deals = [
      makeDeal({
        dealStage: "Renewal QBR (Renewal)",
        isClosedWon: false,
        isClosed: false,
        dealType: "Renewal",
        dealProbability: 80,
        dealAmount: 50000,
      }),
    ];

    const result = computeCashFlow(deals, assumptions, "2026-01", "2026-12");
    const march = result.get("us")?.get("2026-03");

    expect(march?.cashPipelineRenewal).toBeGreaterThan(0);
    expect(march?.cashPipelineNewBusiness || 0).toBe(0);
  });

  it("excludes closed-lost deals", () => {
    const deals = [makeDeal({ dealStage: "Closed Lost (New Business)", isClosedWon: false, isClosed: true })];
    const result = computeCashFlow(deals, assumptions, "2026-01", "2026-12");
    expect(result.size).toBe(0);
  });

  it("handles deal with no close date", () => {
    const deals = [makeDeal({ closeDate: null })];
    const result = computeCashFlow(deals, assumptions, "2026-01", "2026-12");
    expect(result.size).toBe(0); // Should skip
  });

  it("handles zero amount deal without error", () => {
    const deals = [makeDeal({ dealAmount: 0, dealARR: 0 })];
    const result = computeCashFlow(deals, assumptions, "2026-01", "2026-12");
    // Should not error
    expect(result).toBeDefined();
  });

  it("combines schedules from multiple line items with different billing cadences", () => {
    const deals = [
      makeDeal({
        dealAmount: 24000,
        lineItems: [
          {
            hubspotId: "li-1",
            name: "Annual License",
            productType: "software",
            billingTerms: "P12M",
            billingStartDate: "2026-03-01",
            annualContractValue: 12000,
            totalContractValue: 12000,
            price: 12000,
            quantity: 1,
          },
          {
            hubspotId: "li-2",
            name: "Monthly Add-on",
            productType: "software",
            billingTerms: "P1M",
            billingStartDate: "2026-03-01",
            annualContractValue: 12000,
            totalContractValue: 12000,
            price: 12000,
            quantity: 1,
          },
        ],
      }),
    ];

    const result = computeCashFlow(deals, assumptions, "2026-01", "2026-12");
    const usMap = result.get("us")!;

    // Annual line item (50% of TCV = 12000) pays in full in March.
    // Monthly line item (50% of TCV = 12000) pays 1000/month for 12 months starting March.
    expect(usMap.get("2026-03")?.cashContracted).toBe(13000);
    expect(usMap.get("2026-04")?.cashContracted).toBe(1000);
    expect(usMap.get("2026-09")?.cashContracted).toBe(1000);
  });

  it("converts non-home-currency deal amounts to home currency using dealAmountHomeCurrency", () => {
    const deals = [
      makeDeal({
        dealAmount: 100000,
        dealAmountHomeCurrency: 137000,
        exchangeRate: 1.37,
      }),
    ];

    const result = computeCashFlow(deals, assumptions, "2026-01", "2026-12");
    const march = result.get("us")?.get("2026-03");

    expect(march?.cashContracted).toBe(137000);
  });

  it("falls back to dealAmount * exchangeRate when dealAmountHomeCurrency is absent", () => {
    const deals = [
      makeDeal({
        dealAmount: 100000,
        dealAmountHomeCurrency: 0,
        exchangeRate: 1.37,
      }),
    ];

    const result = computeCashFlow(deals, assumptions, "2026-01", "2026-12");
    const march = result.get("us")?.get("2026-03");

    expect(march?.cashContracted).toBe(137000);
  });
});
