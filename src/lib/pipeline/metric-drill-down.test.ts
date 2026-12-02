import { describe, it, expect } from "vitest";
import {
  cardFiltersToAdvanced,
  toDrillDownRows,
  summarizeDrillDown,
  aggregationLabel,
  describeFilters,
  isCurrencyField,
} from "./metric-drill-down";

describe("cardFiltersToAdvanced", () => {
  it("defaults a plain value with no op to equality", () => {
    expect(cardFiltersToAdvanced([{ field: "hs_is_closed", value: "false" }])).toEqual([
      { field: "hs_is_closed", op: "eq", value: "false" },
    ]);
  });

  it("converts an array value with no op to 'in' instead of comma-joined equality", () => {
    // Fixture for the original bug: the card query joined ["a","b"] into "a,b"
    // and matched properties->>'dealstage' = 'a,b', which never matches a real
    // stage ID — silently zeroing the card.
    expect(
      cardFiltersToAdvanced([{ field: "dealstage", value: ["stage-a", "stage-b"] }])
    ).toEqual([{ field: "dealstage", op: "in", value: ["stage-a", "stage-b"] }]);
  });

  it("preserves an explicit operator instead of degrading it to equality", () => {
    // Fixture for the original bug: op was dropped, so "not equals" ran as "=".
    expect(
      cardFiltersToAdvanced([{ field: "dealstage", op: "neq", value: "closedlost" }])
    ).toEqual([{ field: "dealstage", op: "neq", value: "closedlost" }]);
  });

  it("keeps null-check operators that have no value", () => {
    // Fixture for the original bug: `if (f.value)` dropped is_null filters entirely.
    expect(cardFiltersToAdvanced([{ field: "closedate", op: "is_null", value: "" }])).toEqual([
      { field: "closedate", op: "is_null", value: "" },
    ]);
  });

  it("drops value-requiring filters whose value is empty", () => {
    expect(
      cardFiltersToAdvanced([
        { field: "dealstage", op: "eq", value: "" },
        { field: "dealstage", op: "in", value: [] },
      ])
    ).toEqual([]);
  });
});

describe("toDrillDownRows", () => {
  const sumCard = { field: "amount", aggregation: "sum" } as const;

  it("converts amounts via hs_exchange_rate to match the API's SUM", () => {
    const rows = toDrillDownRows(
      [
        { hubspot_id: "1", dealname: "FX Deal", amount: "1000", hs_exchange_rate: "0.75" },
        { hubspot_id: "2", dealname: "USD Deal", amount: "500" },
      ],
      sumCard
    );
    expect(rows.find((r) => r.hubspotId === "1")?.amount).toBe(750);
    expect(rows.find((r) => r.hubspotId === "2")?.amount).toBe(500);
  });

  it("returns null amount for missing or empty amount values", () => {
    const rows = toDrillDownRows(
      [{ hubspot_id: "1", dealname: "No Amount", amount: "" }],
      sumCard
    );
    expect(rows[0].amount).toBeNull();
    expect(rows[0].metricValue).toBeNull();
  });

  it("computes weighted value from 0-1 fraction probabilities (HubSpot's native scale) with hs_forecast_probability fallback", () => {
    const card = { field: "amount", aggregation: "weighted_pipeline" } as const;
    const rows = toDrillDownRows(
      [
        { hubspot_id: "1", dealname: "Stage Prob", amount: "1000", hs_deal_stage_probability: "0.4", hs_forecast_probability: "0.9" },
        { hubspot_id: "2", dealname: "Forecast Prob", amount: "1000", hs_forecast_probability: "0.2" },
        { hubspot_id: "3", dealname: "No Prob", amount: "1000" },
        { hubspot_id: "4", dealname: "No Amount", hs_deal_stage_probability: "0.5" },
      ],
      card
    );
    const byId = new Map(rows.map((r) => [r.hubspotId, r]));
    expect(byId.get("1")?.metricValue).toBe(400);
    expect(byId.get("2")?.metricValue).toBe(200);
    expect(byId.get("3")?.metricValue).toBe(0);
    // NULL amount contributes nothing to the SQL SUM
    expect(byId.get("4")?.metricValue).toBe(0);
  });

  it("tolerates 0-100 percent-scale probabilities (regression: 0-1 fractions were divided by 100 again)", () => {
    const card = { field: "amount", aggregation: "weighted_pipeline" } as const;
    const rows = toDrillDownRows(
      [
        { hubspot_id: "1", dealname: "Percent Scale", amount: "1000", hs_deal_stage_probability: "40" },
        { hubspot_id: "2", dealname: "Fraction Scale", amount: "1000", hs_deal_stage_probability: "0.4" },
        { hubspot_id: "3", dealname: "Certain (fraction)", amount: "1000", hs_deal_stage_probability: "1" },
      ],
      card
    );
    const byId = new Map(rows.map((r) => [r.hubspotId, r]));
    // Both scales weight identically — the exact 100x-understatement bug shape
    expect(byId.get("1")?.metricValue).toBe(400);
    expect(byId.get("2")?.metricValue).toBe(400);
    // 1 is a fraction (100%), matching resolver.ts's normalizeProbability
    expect(byId.get("3")?.metricValue).toBe(1000);
  });

  it("fx-converts currency metric fields but not plain numeric fields", () => {
    const arrRows = toDrillDownRows(
      [{ hubspot_id: "1", dealname: "ARR Deal", amount: "100", hs_arr: "1200", hs_exchange_rate: "0.5" }],
      { field: "hs_arr", aggregation: "sum" }
    );
    expect(arrRows[0].metricValue).toBe(600);

    const daysRows = toDrillDownRows(
      [{ hubspot_id: "1", dealname: "Slow Deal", amount: "100", days_to_close: "30", hs_exchange_rate: "0.5" }],
      { field: "days_to_close", aggregation: "avg" }
    );
    expect(daysRows[0].metricValue).toBe(30);
  });

  it("sorts rows by metric contribution, largest first, nulls last", () => {
    const rows = toDrillDownRows(
      [
        { hubspot_id: "small", dealname: "Small", amount: "100" },
        { hubspot_id: "none", dealname: "None" },
        { hubspot_id: "big", dealname: "Big", amount: "9000" },
      ],
      sumCard
    );
    expect(rows.map((r) => r.hubspotId)).toEqual(["big", "small", "none"]);
  });

  it("counts every row as 1 for count cards", () => {
    const rows = toDrillDownRows(
      [{ hubspot_id: "1", dealname: "A" }, { hubspot_id: "2", dealname: "B", amount: "10" }],
      { field: "amount", aggregation: "count" }
    );
    expect(rows.every((r) => r.metricValue === 1)).toBe(true);
  });
});

describe("summarizeDrillDown", () => {
  const mk = (values: (number | null)[]) =>
    values.map((v, i) => ({
      hubspotId: String(i),
      dealName: `Deal ${i}`,
      amount: v,
      metricValue: v,
      stageId: null,
      ownerId: null,
      closeDate: null,
    }));

  it("sums non-null values like SQL SUM", () => {
    expect(summarizeDrillDown(mk([100, null, 50]), "sum")).toEqual({
      dealCount: 3,
      value: 150,
    });
  });

  it("averages over the non-null count like SQL AVG, not the row count", () => {
    // Fixture: dividing by all 3 rows would give 50 and disagree with the card.
    expect(summarizeDrillDown(mk([100, null, 50]), "avg")).toEqual({
      dealCount: 3,
      value: 75,
    });
  });

  it("counts every row including those with null values like COUNT(*)", () => {
    expect(summarizeDrillDown(mk([null, null, 10]), "count")).toEqual({
      dealCount: 3,
      value: 3,
    });
  });

  it("computes min and max over non-null values", () => {
    expect(summarizeDrillDown(mk([5, null, 12]), "min").value).toBe(5);
    expect(summarizeDrillDown(mk([5, null, 12]), "max").value).toBe(12);
  });

  it("returns null when rows exist but every value is unavailable (RBAC-stripped)", () => {
    expect(summarizeDrillDown(mk([null, null]), "sum").value).toBeNull();
  });

  it("returns 0 for an empty result set, matching COALESCE(SUM(...), 0)", () => {
    expect(summarizeDrillDown([], "sum")).toEqual({ dealCount: 0, value: 0 });
    expect(summarizeDrillDown([], "count")).toEqual({ dealCount: 0, value: 0 });
  });
});

describe("aggregationLabel", () => {
  it("describes each aggregation with the field label", () => {
    expect(aggregationLabel({ field: "amount", aggregation: "sum" })).toBe("Sum of Amount");
    expect(aggregationLabel({ field: "amount", aggregation: "count" })).toBe("Deal count");
    expect(aggregationLabel({ field: "hs_arr", aggregation: "avg" })).toBe("Average ARR");
    expect(aggregationLabel({ field: "amount", aggregation: "weighted_pipeline" })).toBe(
      "Weighted pipeline (amount × probability)"
    );
  });
});

describe("describeFilters", () => {
  it("renders field label, operator phrase, and resolved values", () => {
    const lines = describeFilters(
      [
        { field: "hs_is_closed", op: "neq", value: "true" },
        { field: "dealstage", op: "in", value: ["s1", "s2"] },
        { field: "closedate", op: "date_gte", value: "2026-01-01" },
        { field: "closedate", op: "is_not_null", value: "" },
      ],
      (field, value) => (field === "dealstage" ? `Stage ${value}` : value)
    );
    expect(lines).toEqual([
      "Is Closed is not true",
      "Deal Stage is any of Stage s1, Stage s2",
      "Close Date on or after 2026-01-01",
      "Close Date is not empty",
    ]);
  });
});

describe("isCurrencyField", () => {
  it("matches the API's CURRENCY_FIELDS set", () => {
    for (const f of ["amount", "hs_mrr", "hs_arr", "hs_tcv", "hs_acv"]) {
      expect(isCurrencyField(f)).toBe(true);
    }
    expect(isCurrencyField("days_to_close")).toBe(false);
  });
});
