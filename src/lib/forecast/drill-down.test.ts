import { describe, it, expect } from "vitest";
import { buildForecastDrillDownFilters } from "./drill-down";
import { computeContractedRevenue } from "./engines/contracted";
import { computePipelineRevenue } from "./engines/pipeline";
import { DEFAULT_BOOKINGS_CONFIG } from "@/lib/config/registry";
import type { ForecastDeal, ScenarioAssumptions } from "./types";

describe("buildForecastDrillDownFilters", () => {
  it("scopes contracted layer to closed-won deals with close date in the period month", () => {
    const filters = buildForecastDrillDownFilters({
      layer: "contracted",
      periodMonth: "2026-03",
      segmentKey: "_total",
      fieldMappings: [],
    });

    expect(filters).toContainEqual({ field: "hs_is_closed_won", op: "eq", value: "true" });
    expect(filters).toContainEqual({ field: "closedate", op: "date_gte", value: "2026-03-01" });
    expect(filters).toContainEqual({ field: "closedate", op: "date_lte", value: "2026-03-31" });
  });

  it("scopes pipeline layer to open (not closed) deals with close date in the period month", () => {
    const filters = buildForecastDrillDownFilters({
      layer: "pipeline",
      periodMonth: "2026-03",
      segmentKey: "_total",
      fieldMappings: [],
    });

    expect(filters).toContainEqual({ field: "hs_is_closed", op: "neq", value: "true" });
    expect(filters).toContainEqual({ field: "closedate", op: "date_gte", value: "2026-03-01" });
    expect(filters).toContainEqual({ field: "closedate", op: "date_lte", value: "2026-03-31" });
  });

  it("omits the segment filter for the synthesized _total segment", () => {
    const filters = buildForecastDrillDownFilters({
      layer: "contracted",
      periodMonth: "2026-03",
      segmentKey: "_total",
      fieldMappings: [{ modelField: "market_segment", crmPropertyName: "market_segment_c" }],
    });

    expect(filters.some((f) => f.field === "market_segment_c")).toBe(false);
  });

  it("adds a segment filter using the mapped CRM property when a specific segment is selected", () => {
    const filters = buildForecastDrillDownFilters({
      layer: "contracted",
      periodMonth: "2026-03",
      segmentKey: "enterprise",
      fieldMappings: [{ modelField: "market_segment", crmPropertyName: "market_segment_c" }],
    });

    expect(filters).toContainEqual({ field: "market_segment_c", op: "eq", value: "enterprise" });
  });

  it("omits the segment filter when market_segment is not mapped, even for a specific segment", () => {
    const filters = buildForecastDrillDownFilters({
      layer: "contracted",
      periodMonth: "2026-03",
      segmentKey: "enterprise",
      fieldMappings: [],
    });

    expect(filters.some((f) => f.op === "eq" && f.value === "enterprise")).toBe(false);
  });

  it("resolves the close date filter field from the field mapping when configured", () => {
    const filters = buildForecastDrillDownFilters({
      layer: "contracted",
      periodMonth: "2026-03",
      segmentKey: "_total",
      fieldMappings: [{ modelField: "close_date", crmPropertyName: "custom_close_date" }],
    });

    expect(filters).toContainEqual({ field: "custom_close_date", op: "date_gte", value: "2026-03-01" });
    expect(filters).toContainEqual({ field: "custom_close_date", op: "date_lte", value: "2026-03-31" });
  });
});

// ─── Reconciliation ─────────────────────────────────────────────
// Proves the drill-down filters select exactly the deals the engines
// attributed to a given (segment, month, layer) cell's dealCount — the
// slice these drill-downs are scoped to reconcile against (see drill-down.ts
// scope note re: spread revenue).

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

/** Mirrors operatorToSql's eq/neq/date_gte/date_lte semantics against a deal's CRM properties. */
function dealMatchesFilters(
  properties: Record<string, string>,
  filters: { field: string; op: string; value: string | string[] }[]
): boolean {
  return filters.every((f) => {
    const raw = properties[f.field];
    switch (f.op) {
      case "eq":
        return raw === String(f.value);
      case "neq":
        return raw == null || raw !== String(f.value);
      case "date_gte":
        return raw != null && raw >= String(f.value);
      case "date_lte":
        return raw != null && raw.slice(0, 10) <= String(f.value);
      case "contains":
        return raw != null && raw.toLowerCase().includes(String(f.value).toLowerCase());
      default:
        return true;
    }
  });
}

function toCrmProperties(deal: ForecastDeal): Record<string, string> {
  return {
    closedate: deal.closeDate ?? "",
    hs_is_closed_won: String(deal.isClosedWon),
    hs_is_closed: String(deal.isClosed),
    market_segment_c: deal.marketSegment,
    hs_deal_type: deal.dealType,
  };
}

const assumptions: ScenarioAssumptions[] = [
  { segmentKey: "us", winRate: 0.3, avgDealSize: 90000, avgARR: 75000, avgServiceRevenue: 15000, timeToClose: 12, timeToCloseAdjusted: 14, nrr: 1.0 },
];

describe("forecast drill-down reconciliation", () => {
  it("contracted layer filter selects exactly the deals counted in that month's dealCount", () => {
    const deals = [
      makeDeal({ hubspotId: "won-march-1", closeDate: "2026-03-05" }),
      makeDeal({ hubspotId: "won-march-2", closeDate: "2026-03-20" }),
      makeDeal({ hubspotId: "won-april", closeDate: "2026-04-02" }),
      makeDeal({ hubspotId: "won-other-segment", closeDate: "2026-03-10", marketSegment: "emea" }),
      makeDeal({ hubspotId: "open-march", closeDate: "2026-03-12", isClosedWon: false, isClosed: false, dealStage: "Qualified" }),
    ];

    const result = computeContractedRevenue(deals, "2026-01", "2026-12", 0);
    const marchDealCount = result.get("us")?.get("2026-03")?.dealCount ?? 0;

    const filters = buildForecastDrillDownFilters({
      layer: "contracted",
      periodMonth: "2026-03",
      segmentKey: "us",
      fieldMappings: [{ modelField: "market_segment", crmPropertyName: "market_segment_c" }],
    });

    const matched = deals.filter((d) => dealMatchesFilters(toCrmProperties(d), filters));

    expect(matched.map((d) => d.hubspotId).sort()).toEqual(["won-march-1", "won-march-2"]);
    expect(matched.length).toBe(marchDealCount);
  });

  it("pipeline layer filter selects exactly the deals counted in that month's dealCount", () => {
    const deals = [
      makeDeal({ hubspotId: "open-march-1", closeDate: "2026-03-05", isClosedWon: false, isClosed: false, dealStage: "Qualified" }),
      makeDeal({ hubspotId: "open-march-2", closeDate: "2026-03-28", isClosedWon: false, isClosed: false, dealStage: "Negotiation" }),
      makeDeal({ hubspotId: "won-march", closeDate: "2026-03-10" }),
      makeDeal({ hubspotId: "open-april", closeDate: "2026-04-01", isClosedWon: false, isClosed: false, dealStage: "Qualified" }),
    ];

    const result = computePipelineRevenue(deals, assumptions, "2026-01", "2026-12");
    const marchDealCount = result.get("us")?.get("2026-03")?.dealCount ?? 0;

    const filters = buildForecastDrillDownFilters({
      layer: "pipeline",
      periodMonth: "2026-03",
      segmentKey: "_total",
      fieldMappings: [],
    });

    const matched = deals.filter((d) => dealMatchesFilters(toCrmProperties(d), filters));

    expect(matched.map((d) => d.hubspotId).sort()).toEqual(["open-march-1", "open-march-2"]);
    expect(matched.length).toBe(marchDealCount);
  });
});

// ─── bookingType drill-down parity ───────────────────────

describe("buildForecastDrillDownFilters — bookingType", () => {
  it("omits the booking-type filter when bookingType is not passed (byte-identical to before this parameter existed)", () => {
    const before = buildForecastDrillDownFilters({
      layer: "contracted",
      periodMonth: "2026-03",
      segmentKey: "_total",
      fieldMappings: [],
    });
    const after = buildForecastDrillDownFilters({
      layer: "contracted",
      periodMonth: "2026-03",
      segmentKey: "_total",
      fieldMappings: [],
      bookingsRules: DEFAULT_BOOKINGS_CONFIG.rules,
    });
    expect(after).toEqual(before);
  });

  it("adds the renewal rule's condition, resolved to hs_deal_type, when bookingType=renewal under the default taxonomy", () => {
    const filters = buildForecastDrillDownFilters({
      layer: "contracted",
      periodMonth: "2026-03",
      segmentKey: "_total",
      fieldMappings: [],
      bookingType: "renewal",
      bookingsRules: DEFAULT_BOOKINGS_CONFIG.rules,
    });

    expect(filters).toContainEqual({ field: "hs_deal_type", op: "contains", value: "renewal" });
  });

  it("resolves the booking-type filter's field through a custom deal_type mapping", () => {
    const filters = buildForecastDrillDownFilters({
      layer: "contracted",
      periodMonth: "2026-03",
      segmentKey: "_total",
      fieldMappings: [{ modelField: "deal_type", crmPropertyName: "custom_deal_type" }],
      bookingType: "renewal",
      bookingsRules: DEFAULT_BOOKINGS_CONFIG.rules,
    });

    expect(filters).toContainEqual({ field: "custom_deal_type", op: "contains", value: "renewal" });
  });

  it("omits the booking-type filter when the type id matches no rule (e.g. new_business, which has no explicit rule under the default taxonomy)", () => {
    const filters = buildForecastDrillDownFilters({
      layer: "contracted",
      periodMonth: "2026-03",
      segmentKey: "_total",
      fieldMappings: [],
      bookingType: "new_business",
      bookingsRules: DEFAULT_BOOKINGS_CONFIG.rules,
    });

    expect(filters.some((f) => f.field === "hs_deal_type")).toBe(false);
  });

  it("bookingType=renewal drill-down filter selects exactly the deals classified as renewal by classifyDeal, reconciling against bookingsByType", () => {
    const deals = [
      makeDeal({ hubspotId: "renewal-1", closeDate: "2026-03-05", dealType: "Renewal" }),
      makeDeal({ hubspotId: "new-biz-1", closeDate: "2026-03-08", dealType: "New Business" }),
      makeDeal({ hubspotId: "renewal-2", closeDate: "2026-03-20", dealType: "Contract Renewal" }),
    ];

    const filters = buildForecastDrillDownFilters({
      layer: "contracted",
      periodMonth: "2026-03",
      segmentKey: "_total",
      fieldMappings: [],
      bookingType: "renewal",
      bookingsRules: DEFAULT_BOOKINGS_CONFIG.rules,
    });

    const matched = deals.filter((d) => dealMatchesFilters(toCrmProperties(d), filters));
    expect(matched.map((d) => d.hubspotId).sort()).toEqual(["renewal-1", "renewal-2"]);
  });
});
