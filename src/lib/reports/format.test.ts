import { describe, it, expect } from "vitest";
import { columnHeader, describeFilters, formatReportValue, inferColumns } from "./format";

describe("formatReportValue (guided metric formats)", () => {
  it("formats percents, plain numbers, coverage multiples and quarters", () => {
    expect(formatReportValue("66.7", "percent", "EUR")).toBe("66.7%");
    expect(formatReportValue(87.5, "percent", "EUR")).toBe("87.5%");
    expect(formatReportValue("1234.56", "number", "EUR")).toBe("1,234.6");
    expect(formatReportValue("0.4", "multiple", "EUR")).toBe("0.40x");
    expect(formatReportValue("2026-04-01T00:00:00.000Z", "quarter", "EUR")).toBe("Q2 2026");
    expect(formatReportValue(null, "percent", "EUR")).toBe("");
    expect(formatReportValue("n/a", "percent", "EUR")).toBe("n/a");
  });
});

describe("formatReportValue", () => {
  it("formats currency in the home currency with no cents", () => {
    expect(formatReportValue("1234567.4", "currency", "USD")).toBe("$1,234,567");
    expect(formatReportValue(1234.6, "currency", "GBP")).toBe("£1,235");
  });

  it("rounds averages formatted as currency", () => {
    expect(formatReportValue("98765.333333333", "currency", "USD")).toBe("$98,765");
  });

  it("formats counts, days, months and outcomes", () => {
    expect(formatReportValue("1234", "count", "USD")).toBe("1,234");
    expect(formatReportValue("42.04", "days", "USD")).toBe("42.0 days");
    expect(formatReportValue("2026-03-01T00:00:00.000Z", "month", "USD")).toBe("Mar 2026");
    expect(formatReportValue("true", "outcome", "USD")).toBe("Won");
    expect(formatReportValue("false", "outcome", "USD")).toBe("Lost");
  });

  it("leaves blanks blank and passes non-numeric text through", () => {
    expect(formatReportValue(null, "currency", "USD")).toBe("");
    expect(formatReportValue("n/a", "currency", "USD")).toBe("n/a");
  });
});

describe("columnHeader", () => {
  it("appends the currency code to money columns only", () => {
    expect(columnHeader({ key: "v", label: "Open pipeline", format: "currency" }, "USD")).toBe("Open pipeline (USD)");
    expect(columnHeader({ key: "c", label: "Deals", format: "count" }, "USD")).toBe("Deals");
  });
});

describe("inferColumns", () => {
  it("treats numeric amount columns as currency and count columns as counts", () => {
    const cols = inferColumns([{ hubspot_owner_id: "1001", total_amount: "100.5", deal_count: "3" }]);
    expect(cols.map((c) => c.format)).toEqual(["text", "currency", "count"]);
    expect(cols[1].label).toBe("Total amount");
  });
});

describe("describeFilters", () => {
  it("names closed/won flags in plain language and walks nested groups", () => {
    expect(
      describeFilters({
        operator: "AND",
        rules: [
          { field: "deals.hs_is_closed", op: "eq", value: "false" },
          { operator: "OR", rules: [{ field: "deals.hs_is_closed_won", op: "eq", value: "true" }] },
          { field: "deals.amount", op: "gt", value: 100 },
        ],
      })
    ).toEqual(["deal is open", "deal is closed won", "amount is greater than 100"]);
  });

  it("returns nothing for a missing filter group", () => {
    expect(describeFilters(undefined)).toEqual([]);
  });
});
