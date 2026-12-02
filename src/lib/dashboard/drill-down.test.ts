import { describe, it, expect } from "vitest";
import { buildDrillDownQuery, buildDateRangeFilters, getDrillDownFields } from "./drill-down";

describe("buildDateRangeFilters", () => {
  it("builds day range", () => {
    const filters = buildDateRangeFilters("closedate", "2026-03-15", "day");
    expect(filters).toHaveLength(2);
    expect(filters[0]).toEqual({ field: "closedate", op: "date_gte", value: "2026-03-15" });
    expect(filters[1]).toEqual({ field: "closedate", op: "date_lte", value: "2026-03-15" });
  });

  it("builds week range", () => {
    const filters = buildDateRangeFilters("closedate", "2026-03-09", "week");
    expect(filters).toHaveLength(2);
    expect(filters[0]).toEqual({ field: "closedate", op: "date_gte", value: "2026-03-09" });
    expect(filters[1]).toEqual({ field: "closedate", op: "date_lte", value: "2026-03-15" });
  });

  it("builds month range", () => {
    const filters = buildDateRangeFilters("closedate", "2026-03-01", "month");
    expect(filters).toHaveLength(2);
    expect(filters[0]).toEqual({ field: "closedate", op: "date_gte", value: "2026-03-01" });
    expect(filters[1]).toEqual({ field: "closedate", op: "date_lte", value: "2026-03-31" });
  });

  it("builds quarter range", () => {
    const filters = buildDateRangeFilters("closedate", "2026-01-01", "quarter");
    expect(filters).toHaveLength(2);
    expect(filters[0]).toEqual({ field: "closedate", op: "date_gte", value: "2026-01-01" });
    expect(filters[1]).toEqual({ field: "closedate", op: "date_lte", value: "2026-03-31" });
  });

  it("builds year range", () => {
    const filters = buildDateRangeFilters("closedate", "2026-01-01", "year");
    expect(filters).toHaveLength(2);
    expect(filters[0]).toEqual({ field: "closedate", op: "date_gte", value: "2026-01-01" });
    expect(filters[1]).toEqual({ field: "closedate", op: "date_lte", value: "2026-12-31" });
  });

  it("handles invalid date gracefully", () => {
    const filters = buildDateRangeFilters("closedate", "not-a-date", "month");
    expect(filters).toHaveLength(1);
    expect(filters[0]).toEqual({ field: "closedate", op: "eq", value: "not-a-date" });
  });
});

describe("buildDrillDownQuery", () => {
  it("builds category filter for bar chart click", () => {
    const query = buildDrillDownQuery({
      widgetId: "w1",
      widgetTitle: "Deals by Stage",
      groupByField: "dealstage",
      groupByValue: "closedwon",
      groupByLabel: "Closed Won",
      dataSource: "builtin",
      objectType: "deals",
    });
    expect(query.objectType).toBe("deals");
    expect(query.filters).toEqual([{ field: "dealstage", op: "eq", value: "closedwon" }]);
    expect(query.limit).toBe(100);
  });

  it("builds date range filter for line chart click", () => {
    const query = buildDrillDownQuery({
      widgetId: "w2",
      widgetTitle: "Revenue by Month",
      groupByField: "closedate",
      groupByValue: "2026-03-01",
      groupByLabel: "Mar 2026",
      dateGranularity: "month",
      dataSource: "builtin",
      objectType: "deals",
    });
    expect(query.filters).toHaveLength(2);
    expect(query.filters[0].op).toBe("date_gte");
    expect(query.filters[1].op).toBe("date_lte");
  });

  it("preserves existing filters", () => {
    const query = buildDrillDownQuery({
      widgetId: "w3",
      widgetTitle: "Pipeline",
      groupByField: "dealstage",
      groupByValue: "qualifiedtobuy",
      groupByLabel: "Qualified",
      dataSource: "builtin",
      objectType: "deals",
      existingFilters: [{ field: "pipeline", op: "eq", value: "default" }],
    });
    expect(query.filters).toHaveLength(2);
    expect(query.filters[0]).toEqual({ field: "pipeline", op: "eq", value: "default" });
    expect(query.filters[1]).toEqual({ field: "dealstage", op: "eq", value: "qualifiedtobuy" });
  });

  it("handles metric card with no groupBy", () => {
    const query = buildDrillDownQuery({
      widgetId: "w4",
      widgetTitle: "Total Revenue",
      groupByField: "",
      groupByValue: "",
      groupByLabel: "All records",
      dataSource: "builtin",
      objectType: "deals",
    });
    expect(query.filters).toEqual([]);
  });

  it("defaults to deals object type", () => {
    const query = buildDrillDownQuery({
      widgetId: "w5",
      widgetTitle: "Test",
      groupByField: "dealstage",
      groupByValue: "x",
      groupByLabel: "X",
      dataSource: "builtin",
    });
    expect(query.objectType).toBe("deals");
  });
});

describe("getDrillDownFields", () => {
  it("returns deal fields for deals", () => {
    const fields = getDrillDownFields("deals");
    expect(fields).toContain("dealname");
    expect(fields).toContain("amount");
    expect(fields).toContain("dealstage");
  });

  it("returns contact fields for contacts", () => {
    const fields = getDrillDownFields("contacts");
    expect(fields).toContain("firstname");
    expect(fields).toContain("email");
  });

  it("returns company fields for companies", () => {
    const fields = getDrillDownFields("companies");
    expect(fields).toContain("name");
    expect(fields).toContain("industry");
  });

  it("returns ticket fields for tickets", () => {
    const fields = getDrillDownFields("tickets");
    expect(fields).toContain("subject");
  });

  it("falls back to deal fields for unknown type", () => {
    const fields = getDrillDownFields("unknown");
    expect(fields).toContain("dealname");
  });
});

import { deriveDrillDownColumns } from "./drill-down";

describe("deriveDrillDownColumns", () => {
  it("uses record keys for dataset drill-downs, excluding the segment sentinel", () => {
    const cols = deriveDrillDownColumns({ dataSource: "dataset" }, [
      { industry: "SOFTWARE", total_amount: "1234567", __drilldown_segment__: "" },
    ]);
    expect(cols).toEqual(["industry", "total_amount"]);
  });

  it("returns no columns for a dataset drill-down with no records", () => {
    expect(deriveDrillDownColumns({ dataSource: "dataset" }, [])).toEqual([]);
  });

  it("keeps the curated CRM field list for builtin drill-downs regardless of records", () => {
    const cols = deriveDrillDownColumns({ dataSource: "builtin", objectType: "companies" }, [
      { anything: 1 },
    ]);
    expect(cols).toContain("name");
    expect(cols).toContain("industry");
  });

  it("defaults builtin drill-downs without an objectType to deal fields", () => {
    expect(deriveDrillDownColumns({ dataSource: "builtin" }, [])).toContain("dealname");
  });
});
