// Backward-compatibility guard: every engine that now takes
// `policy: ForecastPolicy = FORECAST_POLICY_DEFAULTS` as an optional
// parameter must compute BYTE-IDENTICAL output whether called with no
// policy argument at all (today's existing call sites) or with an explicit
// FORECAST_POLICY_DEFAULTS (the orchestrator's call sites once
// `getForecastPolicy` resolves an org with no stored config). This is the
// fixture pinning the guarantee that an absent orgConfig.forecast yields a
// policy byte-identical to today's constants, and that all engine tests
// pass unchanged with the defaulted parameter.

import { describe, it, expect } from "vitest";
import { computeContractedRevenue } from "../contracted";
import { computePipelineRevenue } from "../pipeline";
import { computeCashFlow } from "../cash";
import { computeForecastedRevenue } from "../forecasted";
import { applyNRRToOutputs } from "../arr";
import { emptyOutput, monthRange } from "../utils";
import { FORECAST_POLICY_DEFAULTS } from "../../policy";
import { DEFAULT_REVENUE_CATEGORIES_CONFIG, DEFAULT_BOOKINGS_CONFIG } from "@/lib/config/registry";
import type {
  ForecastDeal,
  ScenarioAssumptions,
  PerformanceTarget,
  StaffingPlan,
  MonthlyOutput,
} from "../../types";

function makeClosedWonDeal(overrides: Partial<ForecastDeal> = {}): ForecastDeal {
  return {
    hubspotId: "deal-cw-1",
    dealAmount: 150000,
    dealAmountHomeCurrency: 150000,
    exchangeRate: 1,
    dealARR: 150000,
    dealMRR: 12500,
    closeDate: "2026-03-15",
    dealStage: "Closed Won (New Business)",
    pipeline: "New Business",
    dealProbability: 100,
    dealType: "New Business",
    marketSegment: "us",
    dealOwner: "owner-1",
    isClosedWon: true,
    isClosed: true,
    companyName: "Closed Corp",
    lineItems: [],
    ...overrides,
  };
}

function makeOpenDeal(overrides: Partial<ForecastDeal> = {}): ForecastDeal {
  return {
    hubspotId: "deal-open-1",
    dealAmount: 100000,
    dealAmountHomeCurrency: 100000,
    exchangeRate: 1,
    dealARR: 80000,
    dealMRR: 6666,
    closeDate: "2026-06-15",
    dealStage: "Demo (New Business)",
    pipeline: "New Business",
    dealProbability: 0, // no explicit probability — exercises the fallback chain
    dealType: "New Business",
    marketSegment: "us",
    dealOwner: "owner-1",
    isClosedWon: false,
    isClosed: false,
    companyName: "Open Corp",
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
    nrr: 1.05,
  },
];

const startMonth = "2026-01";
const endMonth = "2027-12";

describe("policy-defaults backward-compat guard", () => {
  it("computeContractedRevenue: no-policy-arg call equals explicit-FORECAST_POLICY_DEFAULTS call", () => {
    const deals = [makeClosedWonDeal()];
    const noArg = computeContractedRevenue(
      deals,
      startMonth,
      endMonth,
      1.05,
      DEFAULT_REVENUE_CATEGORIES_CONFIG,
      DEFAULT_BOOKINGS_CONFIG
    );
    const explicit = computeContractedRevenue(
      deals,
      startMonth,
      endMonth,
      1.05,
      DEFAULT_REVENUE_CATEGORIES_CONFIG,
      DEFAULT_BOOKINGS_CONFIG,
      FORECAST_POLICY_DEFAULTS
    );
    expect(serializeMap(explicit)).toEqual(serializeMap(noArg));
  });

  it("computePipelineRevenue: no-policy-arg call equals explicit-FORECAST_POLICY_DEFAULTS call (incl. stageMappings)", () => {
    const deals = [makeOpenDeal()];
    const noArg = computePipelineRevenue(
      deals,
      assumptions,
      startMonth,
      endMonth,
      DEFAULT_REVENUE_CATEGORIES_CONFIG,
      DEFAULT_BOOKINGS_CONFIG
    );
    const explicit = computePipelineRevenue(
      deals,
      assumptions,
      startMonth,
      endMonth,
      DEFAULT_REVENUE_CATEGORIES_CONFIG,
      DEFAULT_BOOKINGS_CONFIG,
      FORECAST_POLICY_DEFAULTS,
      {}
    );
    expect(serializeMap(explicit)).toEqual(serializeMap(noArg));
  });

  it("computeCashFlow: no-policy-arg call equals explicit-FORECAST_POLICY_DEFAULTS call", () => {
    const deals = [makeClosedWonDeal(), makeOpenDeal()];
    const noArg = computeCashFlow(deals, assumptions, startMonth, endMonth, DEFAULT_BOOKINGS_CONFIG);
    const explicit = computeCashFlow(
      deals,
      assumptions,
      startMonth,
      endMonth,
      DEFAULT_BOOKINGS_CONFIG,
      FORECAST_POLICY_DEFAULTS,
      {}
    );
    expect(serializeMap(explicit)).toEqual(serializeMap(noArg));
  });

  it("computeForecastedRevenue: no-policy-arg call equals explicit-FORECAST_POLICY_DEFAULTS call", () => {
    const perfTargets: PerformanceTarget[] = [
      { roleKey: "ae", segmentKey: "us", dealsPerMonth: 2, customersManaged: null },
    ];
    const staffingPlans: StaffingPlan[] = [
      { roleKey: "ae", segmentKey: "_all", headcountByMonth: { "2026-01": 2, "2026-06": 1 } },
    ];
    const now = new Date("2026-01-01T00:00:00Z");

    const noArg = computeForecastedRevenue(assumptions, perfTargets, staffingPlans, startMonth, endMonth, now);
    const explicit = computeForecastedRevenue(
      assumptions,
      perfTargets,
      staffingPlans,
      startMonth,
      endMonth,
      now,
      FORECAST_POLICY_DEFAULTS
    );
    expect(serializeMap(explicit)).toEqual(serializeMap(noArg));
  });

  it("applyNRRToOutputs: no-policy-arg call equals explicit-FORECAST_POLICY_DEFAULTS call", () => {
    function buildOutputs(): Map<string, Map<string, MonthlyOutput>> {
      const outputs = new Map<string, Map<string, MonthlyOutput>>();
      const monthMap = new Map<string, MonthlyOutput>();
      for (const month of monthRange(startMonth, endMonth)) {
        const out = emptyOutput(month, "us");
        out.arrForecasted = 50000;
        monthMap.set(month, out);
      }
      outputs.set("us", monthMap);
      return outputs;
    }

    const noArgOutputs = buildOutputs();
    applyNRRToOutputs(noArgOutputs, assumptions, startMonth, endMonth);

    const explicitOutputs = buildOutputs();
    applyNRRToOutputs(explicitOutputs, assumptions, startMonth, endMonth, FORECAST_POLICY_DEFAULTS);

    expect(serializeMap(explicitOutputs)).toEqual(serializeMap(noArgOutputs));
  });
});

describe("stage mappings never bypass the resolver's field-mapping fast-path", () => {
  it("a deal with an explicit dealProbability ignores a configured stage mapping entirely", () => {
    const deal = makeOpenDeal({ dealProbability: 90, dealStage: "some_stage" });
    const stageMappings = { some_stage: { probability: 0.01 } };

    const withMapping = computePipelineRevenue(
      [deal],
      assumptions,
      startMonth,
      endMonth,
      DEFAULT_REVENUE_CATEGORIES_CONFIG,
      DEFAULT_BOOKINGS_CONFIG,
      FORECAST_POLICY_DEFAULTS,
      stageMappings
    );
    const withoutMapping = computePipelineRevenue(
      [deal],
      assumptions,
      startMonth,
      endMonth,
      DEFAULT_REVENUE_CATEGORIES_CONFIG,
      DEFAULT_BOOKINGS_CONFIG,
      FORECAST_POLICY_DEFAULTS,
      {}
    );
    expect(serializeMap(withMapping)).toEqual(serializeMap(withoutMapping));
  });

  it("a deal with NO explicit probability picks up a configured stage mapping over the segment win rate", () => {
    const deal = makeOpenDeal({ dealProbability: 0, dealStage: "some_stage" });
    const stageMappings = { some_stage: { probability: 0.9 } };

    const withMapping = computePipelineRevenue(
      [deal],
      assumptions,
      startMonth,
      endMonth,
      DEFAULT_REVENUE_CATEGORIES_CONFIG,
      DEFAULT_BOOKINGS_CONFIG,
      FORECAST_POLICY_DEFAULTS,
      stageMappings
    );
    const withoutMapping = computePipelineRevenue(
      [deal],
      assumptions,
      startMonth,
      endMonth,
      DEFAULT_REVENUE_CATEGORIES_CONFIG,
      DEFAULT_BOOKINGS_CONFIG,
      FORECAST_POLICY_DEFAULTS,
      {}
    );
    expect(serializeMap(withMapping)).not.toEqual(serializeMap(withoutMapping));

    const closeMonth = "2026-06";
    const mappedOut = withMapping.get("us")!.get(closeMonth)!;
    const fallbackOut = withoutMapping.get("us")!.get(closeMonth)!;
    // stage mapping (0.9) weighted revenue is greater than the 0.3 segment fallback
    expect(mappedOut.bookingsSoftware!).toBeGreaterThan(fallbackOut.bookingsSoftware!);
  });
});

function serializeMap(map: Map<string, Map<string, unknown>>): unknown {
  return Array.from(map.entries()).map(([segment, monthMap]) => [
    segment,
    Array.from(monthMap.entries()),
  ]);
}
