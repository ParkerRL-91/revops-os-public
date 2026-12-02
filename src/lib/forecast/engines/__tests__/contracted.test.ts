import { describe, it, expect } from "vitest";
import { computeContractedRevenue } from "../contracted";
import type { ForecastDeal } from "../../types";

function makeDeal(overrides: Partial<ForecastDeal> = {}): ForecastDeal {
  return {
    hubspotId: "deal-1",
    dealAmount: 120000,
    dealAmountHomeCurrency: 120000,
    exchangeRate: 1,
    dealARR: 120000,
    dealMRR: 10000,
    closeDate: "2026-03-15",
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

describe("computeContractedRevenue", () => {
  it("spreads software ARR/12 monthly over 12 months", () => {
    const deals = [makeDeal({ dealARR: 120000 })];
    // contractedNrr=0 disables renewal projections so we only see the original contract
    const result = computeContractedRevenue(deals, "2026-01", "2027-12", 0);
    const usMap = result.get("us")!;

    // Monthly revenue = 120000 / 12 = 10000
    // Close date 2026-03-15 → effective start = first-of-next-month = 2026-04
    const aprilOutput = usMap.get("2026-04");
    expect(aprilOutput?.revenueSoftware).toBeCloseTo(10000, 0);
    expect(aprilOutput?.revenueContracted).toBeGreaterThan(0);

    // Revenue should be in close month and 11 months after
    let totalSoftware = 0;
    for (const [month, out] of usMap) {
      totalSoftware += out.revenueSoftware || 0;
    }
    // Should roughly equal ARR (within rounding)
    expect(totalSoftware).toBeCloseTo(120000, -1);
  });

  it("recognizes service revenue lump sum in effective start month", () => {
    const deals = [
      makeDeal({
        dealARR: 0,
        dealAmount: 50000,
        lineItems: [
          {
            hubspotId: "li-1",
            name: "Implementation",
            productType: "service",
            billingTerms: "",
            billingStartDate: null,
            annualContractValue: 50000,
            totalContractValue: 50000,
            price: 50000,
            quantity: 1,
          },
        ],
      }),
    ];

    const result = computeContractedRevenue(deals, "2026-01", "2026-12");
    const usMap = result.get("us")!;
    // Close date 2026-03-15 → effective start = first-of-next-month = 2026-04
    const april = usMap.get("2026-04");

    expect(april?.revenueServices).toBe(50000);
    expect(april?.bookingsServices).toBe(50000);
  });

  it("handles mixed deal with software + service line items", () => {
    const deals = [
      makeDeal({
        lineItems: [
          {
            hubspotId: "li-1",
            name: "Platform License",
            productType: "software",
            billingTerms: "P12M",
            billingStartDate: null,
            annualContractValue: 80000,
            totalContractValue: 80000,
            price: 80000,
            quantity: 1,
          },
          {
            hubspotId: "li-2",
            name: "Setup Fee",
            productType: "service",
            billingTerms: "",
            billingStartDate: null,
            annualContractValue: 15000,
            totalContractValue: 15000,
            price: 15000,
            quantity: 1,
          },
        ],
      }),
    ];

    // contractedNrr=0 disables renewal projections so we only see the original contract
    const result = computeContractedRevenue(deals, "2026-01", "2027-12", 0);
    const usMap = result.get("us")!;

    // Service in effective start month
    // Close date 2026-03-15 → effective start = first-of-next-month = 2026-04
    expect(usMap.get("2026-04")?.revenueServices).toBe(15000);

    // Software spread monthly
    let totalSoftware = 0;
    for (const [, out] of usMap) {
      totalSoftware += out.revenueSoftware || 0;
    }
    expect(totalSoftware).toBeCloseTo(80000, -1);
  });

  it("excludes deals without close date", () => {
    const deals = [makeDeal({ closeDate: null })];
    const result = computeContractedRevenue(deals, "2026-01", "2026-12");
    expect(result.size).toBe(0);
  });

  it("excludes non-closed-won deals", () => {
    const deals = [makeDeal({ dealStage: "Discovery (New Business)", isClosedWon: false, isClosed: false })];
    const result = computeContractedRevenue(deals, "2026-01", "2026-12");
    expect(result.size).toBe(0);
  });

  it("handles zero amount gracefully", () => {
    const deals = [makeDeal({ dealAmount: 0, dealARR: 0 })];
    const result = computeContractedRevenue(deals, "2026-01", "2026-12");
    // Should not error, may produce zero results
    expect(result).toBeDefined();
  });

  it("groups by market segment", () => {
    const deals = [
      makeDeal({ hubspotId: "d1", marketSegment: "us" }),
      makeDeal({ hubspotId: "d2", marketSegment: "row" }),
    ];
    const result = computeContractedRevenue(deals, "2026-01", "2027-12");
    expect(result.has("us")).toBe(true);
    expect(result.has("row")).toBe(true);
  });

  it("records bookings and deal count in close month", () => {
    const deals = [makeDeal()];
    const result = computeContractedRevenue(deals, "2026-01", "2026-12");
    const march = result.get("us")?.get("2026-03");
    expect(march?.newCustomers).toBe(1);
    expect(march?.dealCount).toBe(1);
    expect(march?.bookingsTotal).toBeGreaterThan(0);
  });

  it("attributes bookings to the Contracted layer only", () => {
    const deals = [makeDeal({ dealAmount: 120000, dealAmountHomeCurrency: 120000 })];
    const result = computeContractedRevenue(deals, "2026-01", "2026-12");
    const march = result.get("us")?.get("2026-03");

    // Layer field mirrors the TCV recognized in the close month...
    expect(march?.bookingsContracted).toBe(120000);
    expect(march?.bookingsContracted).toBe(march?.bookingsTotal);
    // ...and the other layers are never written by this engine
    expect(march?.bookingsPipeline).toBeUndefined();
    expect(march?.bookingsForecasted).toBeUndefined();
  });

  it("projects renewals indefinitely at 100% NRR (flat)", () => {
    // 12-month deal closes March 2026; with 100% NRR the contract renews continuously.
    // Revenue in each renewal month should equal the original MRR (10,000).
    const deals = [makeDeal({ dealARR: 120000 })];
    const result = computeContractedRevenue(deals, "2026-01", "2028-12", 1.0);
    const usMap = result.get("us")!;

    // Original contract and all renewals should carry the same MRR (10,000/mo)
    // Mid-way through original contract
    const originalMid = usMap.get("2026-06");
    expect(originalMid?.revenueSoftware).toBeCloseTo(10000, 0);

    // A month that must fall in the renewal window (after original 12-mo term)
    // The renewal starts ≈ April 2027; August 2027 must be covered
    const renewalMonth = usMap.get("2027-08");
    expect(renewalMonth?.revenueSoftware).toBeCloseTo(10000, 0);

    // Total should be substantially more than one contract (renewals add months)
    let total = 0;
    for (const [, out] of usMap) total += out.revenueSoftware || 0;
    expect(total).toBeGreaterThan(240000); // at least 2 full years of revenue
  });

  it("applies NRR growth to renewals (105%)", () => {
    // Use closeDate "2025-12-01" so effective start is January 2026 (clean boundary)
    // Original: Jan–Dec 2026 → MRR = 10,000
    // Renewal 1: Jan–Dec 2027 → MRR = 10,000 × 1.05 = 10,500
    const deals = [makeDeal({
      dealARR: 120000,
      closeDate: "2025-12-01",
    })];
    const result = computeContractedRevenue(deals, "2026-01", "2027-12", 1.05);
    const usMap = result.get("us")!;

    // Original contract MRR = 10,000
    expect(usMap.get("2026-06")?.revenueSoftware).toBeCloseTo(10000, 0);
    // Renewal month — MRR should be ≈ 10,500 (grows by NRR)
    // The renewal is in mid-2027; pick August which should always be in the renewal term
    const renewal = usMap.get("2027-08");
    expect(renewal?.revenueSoftware).toBeCloseTo(10500, 0);
  });

  it("adds contracted ARR from effective start month onward", () => {
    // Close date 2026-06-01 → effective start = first-of-next-month = 2026-07
    const deals = [makeDeal({ dealARR: 60000, closeDate: "2026-06-01" })];
    const result = computeContractedRevenue(deals, "2026-01", "2026-12");
    const usMap = result.get("us")!;

    // Before effective start: no ARR
    expect(usMap.get("2026-06")?.arrContracted || 0).toBe(0);
    // From effective start onward: ARR = 60000
    expect(usMap.get("2026-07")?.arrContracted).toBe(60000);
    expect(usMap.get("2026-12")?.arrContracted).toBe(60000);
  });

  it("clamps an oversized P###M line-item billing term to 84 months", () => {
    const deals = [
      makeDeal({
        dealARR: 0,
        lineItems: [
          {
            hubspotId: "li-1",
            name: "Platform License",
            productType: "software",
            billingTerms: "P600M",
            billingStartDate: null,
            annualContractValue: 120000,
            totalContractValue: 120000,
            price: 120000,
            quantity: 1,
          },
        ],
      }),
    ];

    // contractedNrr=0 disables renewal projections so we only see the original contract
    const result = computeContractedRevenue(deals, "2026-01", "2034-12", 0);
    const usMap = result.get("us")!;

    // Close date 2026-03-15 → effective start 2026-04.
    // ARR should run for exactly 84 months (clamped), not 600: 2026-04..2033-03.
    expect(usMap.get("2033-03")?.arrContracted).toBe(120000);
    expect(usMap.get("2033-04")?.arrContracted || 0).toBe(0);
  });

  it("clamps an oversized P###Y line-item billing term to 84 months", () => {
    const deals = [
      makeDeal({
        dealARR: 0,
        lineItems: [
          {
            hubspotId: "li-1",
            name: "Platform License",
            productType: "software",
            billingTerms: "P50Y",
            billingStartDate: null,
            annualContractValue: 120000,
            totalContractValue: 120000,
            price: 120000,
            quantity: 1,
          },
        ],
      }),
    ];

    const result = computeContractedRevenue(deals, "2026-01", "2034-12", 0);
    const usMap = result.get("us")!;

    // Close date 2026-03-15 → effective start 2026-04; clamped term runs
    // 2026-04..2033-03 (84 months).
    expect(usMap.get("2033-03")?.arrContracted).toBe(120000);
    expect(usMap.get("2033-04")?.arrContracted || 0).toBe(0);
  });

  it("clamps an oversized plain numeric line-item billing term to 84 months", () => {
    const deals = [
      makeDeal({
        dealARR: 0,
        lineItems: [
          {
            hubspotId: "li-1",
            name: "Platform License",
            productType: "software",
            billingTerms: "600",
            billingStartDate: null,
            annualContractValue: 120000,
            totalContractValue: 120000,
            price: 120000,
            quantity: 1,
          },
        ],
      }),
    ];

    const result = computeContractedRevenue(deals, "2026-01", "2034-12", 0);
    const usMap = result.get("us")!;

    // Close date 2026-03-15 → effective start 2026-04; clamped term runs
    // 2026-04..2033-03 (84 months).
    expect(usMap.get("2033-03")?.arrContracted).toBe(120000);
    expect(usMap.get("2033-04")?.arrContracted || 0).toBe(0);
  });
});
