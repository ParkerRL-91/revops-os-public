import { describe, it, expect } from "vitest";
import { computeContractedRevenue } from "../contracted";
import { computePipelineRevenue } from "../pipeline";
import { computeForecastedRevenue } from "../forecasted";
import { mergeOutputs, emptyOutput, monthRange } from "../utils";
import type {
  ForecastDeal,
  MonthlyOutput,
  ScenarioAssumptions,
  PerformanceTarget,
  StaffingPlan,
} from "../../types";

// ─── regression: Bookings layer split ────────────────────────────────
// Before the fix, MonthlyOutput had a single additive bookingsTotal written
// into by all three engines, so Live mode could not exclude the Forecasted
// (staffing-model) layer from Bookings the way it already could for
// revenue/arr/cash. This fixture runs all three engines over one closed-won
// deal, one open deal, and a staffing plan, merges them like the
// orchestrator does, and asserts the per-layer fields both isolate each
// engine's contribution and reconcile exactly to bookingsTotal.

const START = "2026-01";
const END = "2026-12";
// Fixed so the forecasted engine's planning horizon never clips this window
const FIXED_NOW = new Date(2026, 6, 1);

function makeClosedWonDeal(): ForecastDeal {
  return {
    hubspotId: "deal-won",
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
    companyName: "Won Corp",
    lineItems: [],
  };
}

function makeOpenDeal(): ForecastDeal {
  return {
    hubspotId: "deal-open",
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
  };
}

const assumptions: ScenarioAssumptions[] = [
  {
    segmentKey: "us",
    winRate: 0.3,
    avgDealSize: 120000,
    avgARR: 120000,
    avgServiceRevenue: 15000,
    timeToClose: 6,
    timeToCloseAdjusted: 6,
    nrr: 1.0,
  },
];

const targets: PerformanceTarget[] = [
  { roleKey: "account_executive", segmentKey: "us", dealsPerMonth: 0.5, customersManaged: null },
];

const staffing: StaffingPlan[] = [
  { roleKey: "account_executive", segmentKey: "_all", headcountByMonth: { "2026-01": 2 } },
];

function computeMerged(): Map<string, MonthlyOutput> {
  const deals = [makeClosedWonDeal(), makeOpenDeal()];
  const contracted = computeContractedRevenue(deals, START, END, 1.0);
  const pipeline = computePipelineRevenue(deals, assumptions, START, END);
  const forecasted = computeForecastedRevenue(assumptions, targets, staffing, START, END, FIXED_NOW);

  const combined = new Map<string, Map<string, MonthlyOutput>>();
  combined.set("us", new Map());
  for (const month of monthRange(START, END)) {
    combined.get("us")!.set(month, emptyOutput(month, "us"));
  }
  mergeOutputs(combined, contracted);
  mergeOutputs(combined, pipeline);
  mergeOutputs(combined, forecasted);
  return combined.get("us")!;
}

describe("bookings layer split across merged engines", () => {
  it("reconciles bookingsContracted + bookingsPipeline + bookingsForecasted to bookingsTotal in every month", () => {
    const usMap = computeMerged();
    for (const month of monthRange(START, END)) {
      const out = usMap.get(month)!;
      expect(
        out.bookingsContracted + out.bookingsPipeline + out.bookingsForecasted,
        `${month} layer sum should equal bookingsTotal`
      ).toBeCloseTo(out.bookingsTotal, 1);
    }
  });

  it("isolates each engine's contribution to its own layer field", () => {
    const usMap = computeMerged();

    // March: closed-won TCV lands in Contracted only
    const march = usMap.get("2026-03")!;
    expect(march.bookingsContracted).toBe(120000);
    expect(march.bookingsPipeline).toBe(0);
    expect(march.bookingsForecasted).toBe(0);

    // June: weighted open deal (80000 × 0.5) lands in Pipeline only
    const june = usMap.get("2026-06")!;
    expect(june.bookingsPipeline).toBeCloseTo(40000, 0);
    expect(june.bookingsContracted).toBe(0);
    expect(june.bookingsForecasted).toBe(0);

    // August: staffing-model closings land in Forecasted only
    // (0.15 won × $120K software + 0.15 × $15K services = $20,250)
    const aug = usMap.get("2026-08")!;
    expect(aug.bookingsForecasted).toBeCloseTo(20250, 0);
    expect(aug.bookingsContracted).toBe(0);
    expect(aug.bookingsPipeline).toBe(0);
  });

  it("supports Live mode's exclusion of the Forecasted layer: contracted + pipeline < total when the staffing model books deals", () => {
    const usMap = computeMerged();
    const aug = usMap.get("2026-08")!;

    const liveBookings = aug.bookingsContracted + aug.bookingsPipeline;
    expect(liveBookings).toBe(0);
    expect(aug.bookingsTotal).toBeGreaterThan(0);
  });
});

// ─── bookingsByType / bookingsByRevenueCategory ──────────
// Only contracted.ts and pipeline.ts populate these two additive dimensions
// (forecasted.ts's staffing-model layer is out of scope here), so the
// reconciliation target here is bookingsContracted + bookingsPipeline, not
// the full bookingsTotal (which also includes the untagged Forecasted layer)
// — this mirrors the existing per-layer isolation pattern above exactly.

describe("bookingsByType / bookingsByRevenueCategory reconciliation", () => {
  it("bookingsByType sums to bookingsContracted + bookingsPipeline in every month with bookings", () => {
    const usMap = computeMerged();
    for (const month of monthRange(START, END)) {
      const out = usMap.get(month)!;
      const taggedTotal = out.bookingsContracted + out.bookingsPipeline;
      const byTypeSum = Object.values(out.bookingsByType || {}).reduce((s, v) => s + v, 0);
      expect(byTypeSum, `${month} bookingsByType sum should equal tagged bookings`).toBeCloseTo(taggedTotal, 1);
    }
  });

  it("bookingsByRevenueCategory sums to bookingsContracted + bookingsPipeline in every month with bookings", () => {
    const usMap = computeMerged();
    for (const month of monthRange(START, END)) {
      const out = usMap.get(month)!;
      const taggedTotal = out.bookingsContracted + out.bookingsPipeline;
      const byCategorySum = Object.values(out.bookingsByRevenueCategory || {}).reduce((s, v) => s + v, 0);
      expect(byCategorySum, `${month} bookingsByRevenueCategory sum should equal tagged bookings`).toBeCloseTo(taggedTotal, 1);
    }
  });

  it("classifies the closed-won March deal's booking type as new_business under the default taxonomy", () => {
    const usMap = computeMerged();
    const march = usMap.get("2026-03")!;
    expect(march.bookingsByType?.new_business).toBeCloseTo(120000, 0);
    expect(march.bookingsByType?.renewal ?? 0).toBe(0);
  });

  it("classifies the no-line-item June pipeline deal entirely as software (dealARR takes precedence over the 80/20 split)", () => {
    const usMap = computeMerged();
    const june = usMap.get("2026-06")!;
    // Open deal: dealARR 80000 (nonzero) is used as-is, so the 80/20
    // no-line-item split never triggers — matches pipeline.ts's pre-existing
    // precedence (dealARR > 0 short-circuits before the split branch).
    expect(june.bookingsByRevenueCategory?.software).toBeCloseTo(40000, 0);
    expect(june.bookingsByRevenueCategory?.services ?? 0).toBe(0);
  });

  it("applies the configurable 80/20 no-line-item split when dealARR is zero", () => {
    const noArrDeal: ForecastDeal = {
      ...makeOpenDeal(),
      hubspotId: "deal-open-no-arr",
      dealARR: 0,
      dealAmount: 100000,
      closeDate: "2026-09-15",
    };
    const pipeline = computePipelineRevenue([noArrDeal], assumptions, START, END);
    const sep = pipeline.get("us")?.get("2026-09");
    // dealAmount 100000 split 80/20 recurring/one-time, then weighted by 0.5
    // (dealProbability 50): software 80000*0.5=40000, services 20000*0.5=10000.
    expect(sep?.bookingsByRevenueCategory?.software).toBeCloseTo(40000, 0);
    expect(sep?.bookingsByRevenueCategory?.services).toBeCloseTo(10000, 0);
  });

  it("emits empty bookingsByType/bookingsByRevenueCategory objects (not undefined) for a month with no bookings", () => {
    const usMap = computeMerged();
    const december = usMap.get("2026-12")!;
    expect(december.bookingsByType).toEqual({});
    expect(december.bookingsByRevenueCategory).toEqual({});
  });
});
