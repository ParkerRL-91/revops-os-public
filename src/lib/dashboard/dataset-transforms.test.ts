import { describe, it, expect } from "vitest";
import {
  aggregateDatasetRows,
  aggregateDatasetStackedRows,
  mapDatasetToScatter,
  filterDatasetRows,
  truncateDate,
  filterAppliesToWidget,
  toFiniteNumber,
  aggregateDatasetTotal,
  filterRowsForSegment,
  datasetStalenessMessage,
  missingWidgetColumns,
  type DashboardFilterDef,
  type ActiveFilterValues,
} from "./dataset-transforms";

// ─── Characterization: clean numeric data (unchanged by the fixes) ───────────

describe("aggregateDatasetRows — clean numeric data (characterization)", () => {
  const rows = [
    { stage: "A", amount: 100 },
    { stage: "A", amount: 300 },
    { stage: "B", amount: 50 },
  ];

  it("sum groups by xField and sums yField, sorted by value desc", () => {
    expect(aggregateDatasetRows(rows, "stage", "amount", "sum")).toEqual([
      { name: "A", value: 400 },
      { name: "B", value: 50 },
    ]);
  });

  it("avg divides sum by group size", () => {
    expect(aggregateDatasetRows(rows, "stage", "amount", "avg")).toEqual([
      { name: "A", value: 200 },
      { name: "B", value: 50 },
    ]);
  });

  it("count counts rows per group", () => {
    const res = aggregateDatasetRows(rows, "stage", "amount", "count");
    expect(res).toContainEqual({ name: "A", value: 2 });
    expect(res).toContainEqual({ name: "B", value: 1 });
  });

  it("min/max reduce over the group", () => {
    expect(aggregateDatasetRows(rows, "stage", "amount", "min")).toContainEqual({ name: "A", value: 100 });
    expect(aggregateDatasetRows(rows, "stage", "amount", "max")).toContainEqual({ name: "A", value: 300 });
  });

  it("count_distinct counts distinct raw yField values", () => {
    const dup = [
      { stage: "A", amount: 100 },
      { stage: "A", amount: 100 },
      { stage: "A", amount: 300 },
    ];
    expect(aggregateDatasetRows(dup, "stage", "amount", "count_distinct")).toEqual([{ name: "A", value: 2 }]);
  });

  it("date-grouped results sort chronologically by bucket key", () => {
    const dated = [
      { d: "2026-03-15", v: 5 },
      { d: "2026-01-10", v: 3 },
      { d: "2026-02-20", v: 7 },
    ];
    const res = aggregateDatasetRows(dated, "d", "v", "sum", "month");
    expect(res.map((r) => r.value)).toEqual([3, 7, 5]);
  });
});

describe("aggregateDatasetStackedRows — clean numeric data (characterization)", () => {
  const rows = [
    { stage: "A", owner: "X", amount: 10 },
    { stage: "A", owner: "Y", amount: 20 },
    { stage: "B", owner: "X", amount: 30 },
  ];
  it("builds categories and series matrices", () => {
    const res = aggregateDatasetStackedRows(rows, "stage", "owner", "amount", "sum");
    expect(res.categories).toEqual(["A", "B"]);
    const x = res.series.find((s) => s.name === "X")!;
    const y = res.series.find((s) => s.name === "Y")!;
    expect(x.data).toEqual([10, 30]);
    expect(y.data).toEqual([20, 0]);
  });
});

describe("mapDatasetToScatter — clean numeric data (characterization)", () => {
  it("maps numeric x/y and drops non-numeric points", () => {
    const rows = [
      { x: 1, y: 2 },
      { x: 3, y: 4 },
      { x: "nope", y: 5 },
    ];
    expect(mapDatasetToScatter(rows, "x", "y")).toEqual([
      { name: "1", x: 1, y: 2 },
      { name: "3", x: 3, y: 4 },
    ]);
  });

  it("coerces numeric strings from JSONB", () => {
    const rows = [{ x: "10", y: "20.5" }];
    expect(mapDatasetToScatter(rows, "x", "y")).toEqual([
      { name: "10", x: 10, y: 20.5 },
    ]);
  });
});

describe("mapDatasetToScatter drops null-axis rows instead of plotting (0,0)", () => {
  it("excludes rows with a null/empty/missing axis rather than coercing to 0", () => {
    const rows = [
      { x: 5, y: 10 },
      { x: null, y: 10 }, // null X — previously plotted at (0, 10)
      { x: 5, y: null }, // null Y — previously plotted at (5, 0)
      { x: "", y: 3 }, // empty string — NULLIF semantics
      { y: 7 }, // missing X entirely
    ];
    expect(mapDatasetToScatter(rows, "x", "y")).toEqual([{ name: "5", x: 5, y: 10 }]);
  });

  it("keeps a legitimate zero value (0 is finite, not null)", () => {
    const rows = [{ x: 0, y: 0 }];
    expect(mapDatasetToScatter(rows, "x", "y")).toEqual([{ name: "0", x: 0, y: 0 }]);
  });
});

describe("filterAppliesToWidget (characterization)", () => {
  it("cross-object fields match any widget", () => {
    expect(filterAppliesToWidget("hubspot_owner_id", "deals", { dataSource: "dataset" })).toBe(true);
  });
  it("builtin widget matches its own object-type fields", () => {
    expect(filterAppliesToWidget("dealstage", "deals", { dataSource: "builtin", objectType: "deals" })).toBe(true);
  });
  it("dataset widget matches configured x/y/groupBy fields only", () => {
    const w = { dataSource: "dataset" as const, xField: "region", yField: "arr" };
    expect(filterAppliesToWidget("region", "deals", w)).toBe(true);
    expect(filterAppliesToWidget("industry", "deals", w)).toBe(false);
  });
});

describe("filterDatasetRows — clean data passthrough (characterization)", () => {
  it("returns rows unchanged when no filters defined", () => {
    const rows = [{ a: 1 }, { a: 2 }];
    expect(filterDatasetRows(rows, {}, [], {})).toBe(rows);
  });

  it("category filter keeps matching rows for present columns", () => {
    const rows = [{ region: "US" }, { region: "EU" }];
    const filters: DashboardFilterDef[] = [
      { id: "f1", name: "Region", type: "category", field: "region", objectType: "deals" },
    ];
    const active: ActiveFilterValues = { f1: ["US"] };
    const w = { dataSource: "dataset" as const, xField: "region" };
    expect(filterDatasetRows(rows, w, filters, active)).toEqual([{ region: "US" }]);
  });

  it("number_range excludes out-of-range and passes non-numeric", () => {
    const rows = [{ n: 5 }, { n: 50 }, { n: "x" }];
    const filters: DashboardFilterDef[] = [
      { id: "f1", name: "N", type: "number_range", field: "n", objectType: "deals" },
    ];
    const w = { dataSource: "dataset" as const, xField: "n" };
    expect(filterDatasetRows(rows, w, filters, { f1: { min: 10 } })).toEqual([{ n: 50 }, { n: "x" }]);
  });

  // Number(null) and Number("") are 0, so a blank cell was filtered
  // as if it were 0. A cell with no finite value is kept (like "x" above);
  // only a real number is compared with the range.
  it("number_range keeps null, blank and non-numeric cells and compares only real numbers", () => {
    const rows = [{ n: null }, { n: "" }, { n: "N/A" }, { n: "0" }, { n: "50" }, { n: undefined }];
    const filters: DashboardFilterDef[] = [
      { id: "f1", name: "N", type: "number_range", field: "n", objectType: "deals" },
    ];
    const w = { dataSource: "dataset" as const, xField: "n" };
    expect(filterDatasetRows(rows, w, filters, { f1: { min: 10 } })).toEqual([
      { n: null },
      { n: "" },
      { n: "N/A" },
      { n: "50" },
      { n: undefined },
    ]);
    expect(filterDatasetRows(rows, w, filters, { f1: { min: -5, max: 5 } })).toEqual([
      { n: null },
      { n: "" },
      { n: "N/A" },
      { n: "0" },
      { n: undefined },
    ]);
  });
});

// ─── D-F3: widget-drawer preview uses the shared function with the real Y ────
// Old preview aggregated Number(row[xField]) (the X column) and omitted yField
// entirely, so sum/avg/min/max previews were NaN/garbage vs. the saved widget.
// The drawer now calls aggregateDatasetRows(rows, xField, yField, agg).slice(0,10),
// so preview output === widget render output for the same config.

describe("D-F3: preview aggregates yField and matches the widget renderer", () => {
  const rows = [
    { stage: "A", amount: 100 },
    { stage: "A", amount: 300 },
    { stage: "B", amount: 50 },
  ];
  // Replicates exactly what PreviewPanel now runs.
  const preview = (agg: string) => aggregateDatasetRows(rows, "stage", "amount", agg).slice(0, 10);

  for (const agg of ["sum", "avg", "min", "max", "count"]) {
    it(`preview(${agg}) equals aggregateDatasetRows(${agg})`, () => {
      expect(preview(agg)).toEqual(aggregateDatasetRows(rows, "stage", "amount", agg));
    });
  }

  it("sum uses yField, not xField (would be NaN under the old X-based preview)", () => {
    expect(preview("sum")).toEqual([
      { name: "A", value: 400 },
      { name: "B", value: 50 },
    ]);
  });
});

// ─── D-F20: preview sorts by value before slicing to the top 10 ──────────────
// Old preview did Array.from(groups).slice(0,10) THEN sorted, so the top-10
// shown could differ from the widget's real top-10. aggregateDatasetRows sorts
// desc first, so slice(0,10) yields the genuine top 10.

describe("D-F20: top-10 slice reflects the highest-value groups", () => {
  it("keeps the 10 largest groups, matching the widget", () => {
    const rows = Array.from({ length: 15 }, (_, i) => ({ g: `g${i}`, v: i + 1 }));
    const full = aggregateDatasetRows(rows, "g", "v", "sum");
    const preview = full.slice(0, 10);
    expect(preview).toHaveLength(10);
    // Highest value is g14=15; smallest kept is the 10th-largest (v=6, "g5").
    expect(preview[0]).toEqual({ name: "g14", value: 15 });
    expect(preview[9]).toEqual({ name: "g5", value: 6 });
    // Every kept group outranks every dropped group.
    const dropped = full.slice(10);
    const minKept = Math.min(...preview.map((p) => p.value));
    const maxDropped = Math.max(...dropped.map((p) => p.value));
    expect(minKept).toBeGreaterThan(maxDropped);
  });
});

// ─── D-F6: non-numeric / empty Y excluded (SQL NULLIF semantics) ─────────────
// Changed expectation vs. verbatim: old code did Number(x ?? 0) so "" → 0 and
// "abc" → NaN. Old sum was NaN; old avg divided by 4 (skewed low). New: sum 40,
// avg 20 (÷2 numeric values), count 4 (rows counted regardless).

describe("toFiniteNumber", () => {
  it("returns null for empty/non-numeric, number for numeric strings", () => {
    expect(toFiniteNumber("")).toBeNull();
    expect(toFiniteNumber("abc")).toBeNull();
    expect(toFiniteNumber(null)).toBeNull();
    expect(toFiniteNumber(undefined)).toBeNull();
    expect(toFiniteNumber("10")).toBe(10);
    expect(toFiniteNumber(30)).toBe(30);
  });
});

describe("D-F6: aggregateDatasetRows excludes non-finite Y values", () => {
  const rows = [
    { g: "A", v: "10" },
    { g: "A", v: "" },
    { g: "A", v: "abc" },
    { g: "A", v: "30" },
  ];
  it("sum ignores non-numeric/empty → 40", () => {
    expect(aggregateDatasetRows(rows, "g", "v", "sum")).toEqual([{ name: "A", value: 40 }]);
  });
  it("avg divides by numeric count only → 20", () => {
    expect(aggregateDatasetRows(rows, "g", "v", "avg")).toEqual([{ name: "A", value: 20 }]);
  });
  it("count counts all rows regardless → 4", () => {
    expect(aggregateDatasetRows(rows, "g", "v", "count")).toEqual([{ name: "A", value: 4 }]);
  });
  it("min/max ignore non-numeric → 10/30", () => {
    expect(aggregateDatasetRows(rows, "g", "v", "min")).toEqual([{ name: "A", value: 10 }]);
    expect(aggregateDatasetRows(rows, "g", "v", "max")).toEqual([{ name: "A", value: 30 }]);
  });
});

// ─── D-F5: date-range includes the end day for ISO timestamps ────────────────
// Changed expectation vs. verbatim: old code compared full ISO string
// "2026-07-02T14:00:00Z" > "2026-07-02" (lexically true) → excluded the end day.

describe("D-F5: date-range filter normalizes to date-only", () => {
  const filters: DashboardFilterDef[] = [
    { id: "f1", name: "Created", type: "date_range", field: "createdate", objectType: "deals" },
  ];
  const w = { dataSource: "dataset" as const, xField: "createdate" };

  it("timestamp on the end day passes the filter", () => {
    const rows = [{ createdate: "2026-07-02T14:00:00Z" }];
    const res = filterDatasetRows(rows, w, filters, { f1: { from: "2026-06-01", to: "2026-07-02" } });
    expect(res).toEqual(rows);
  });

  it("timestamp after the end day is still excluded", () => {
    const rows = [{ createdate: "2026-07-03T00:00:00Z" }];
    const res = filterDatasetRows(rows, w, filters, { f1: { from: "2026-06-01", to: "2026-07-02" } });
    expect(res).toEqual([]);
  });

  it("timestamp before the from day is excluded", () => {
    const rows = [{ createdate: "2026-05-31T23:00:00Z" }];
    const res = filterDatasetRows(rows, w, filters, { f1: { from: "2026-06-01", to: "2026-07-02" } });
    expect(res).toEqual([]);
  });
});

// ─── D-F4: category filter passes rows whose column is missing ───────────────
// Changed expectation vs. verbatim: old code did v.includes(String(row[field] ?? ""))
// so a missing column produced "" which never matches → the row was dropped.
// Cross-object filters apply to widgets that don't have that column at all.

describe("D-F4: category filter on a missing column passes the row", () => {
  it("rows without the filtered column are retained", () => {
    const rows = [{ region: "US" }, { other: "no-region-col" }];
    const filters: DashboardFilterDef[] = [
      { id: "f1", name: "Region", type: "category", field: "region", objectType: "deals" },
    ];
    const w = { dataSource: "dataset" as const, xField: "region" };
    const res = filterDatasetRows(rows, w, filters, { f1: ["US"] });
    expect(res).toEqual([{ region: "US" }, { other: "no-region-col" }]);
  });

  it("rows that HAVE the column but don't match are still excluded", () => {
    const rows = [{ region: "US" }, { region: "EU" }];
    const filters: DashboardFilterDef[] = [
      { id: "f1", name: "Region", type: "category", field: "region", objectType: "deals" },
    ];
    const w = { dataSource: "dataset" as const, xField: "region" };
    expect(filterDatasetRows(rows, w, filters, { f1: ["US"] })).toEqual([{ region: "US" }]);
  });
});

// ─── D-F8: week truncation is UTC-stable ─────────────────────────────────────
// Changed expectation vs. verbatim: old code mixed local getDay/getDate with
// toISOString (UTC), so a timestamp whose local and UTC day differ bucketed to
// the wrong Monday depending on the runner's timezone.

describe("D-F8: truncateDate week bucketing is computed purely in UTC", () => {
  it("late-UTC timestamp buckets to the UTC-week Monday", () => {
    // 2026-07-05T23:30:00Z is Sunday in UTC → week Monday is 2026-06-29.
    expect(truncateDate("2026-07-05T23:30:00Z", "week")).toBe("2026-06-29");
  });

  it("early-UTC timestamp on Monday stays on that Monday", () => {
    // 2026-06-29T00:30:00Z is Monday in UTC → Monday is itself.
    expect(truncateDate("2026-06-29T00:30:00Z", "week")).toBe("2026-06-29");
  });

  it("month/quarter/year use UTC components", () => {
    expect(truncateDate("2026-07-05T23:30:00Z", "month")).toBe("2026-07-01");
    expect(truncateDate("2026-07-05T23:30:00Z", "quarter")).toBe("2026-07-01");
    expect(truncateDate("2026-07-05T23:30:00Z", "year")).toBe("2026-01-01");
  });
});

// ─── aggregateDatasetTotal (D-F18: metric-card total mode, no groupBy) ────────

describe("aggregateDatasetTotal", () => {
  const rows = [
    { amount: 100 },
    { amount: 300 },
    { amount: "" },
    { amount: "bad" },
    { amount: 50 },
  ];

  it("sum reduces finite yField values, ignoring empty/non-numeric (NULLIF)", () => {
    expect(aggregateDatasetTotal(rows, "amount", "sum")).toBe(450);
  });

  it("avg divides sum by the numeric count only (not row count)", () => {
    expect(aggregateDatasetTotal(rows, "amount", "avg")).toBe(150);
  });

  it("count counts ALL rows and needs no yField", () => {
    expect(aggregateDatasetTotal(rows, "", "count")).toBe(5);
  });

  it("count_distinct counts distinct raw yField values", () => {
    expect(aggregateDatasetTotal([{ a: 1 }, { a: 1 }, { a: 2 }], "a", "count_distinct")).toBe(2);
  });

  it("min/max reduce over finite values", () => {
    expect(aggregateDatasetTotal(rows, "amount", "min")).toBe(50);
    expect(aggregateDatasetTotal(rows, "amount", "max")).toBe(300);
  });

  it("returns 0 when no finite values exist for a numeric aggregation", () => {
    expect(aggregateDatasetTotal([{ amount: "" }], "amount", "sum")).toBe(0);
    expect(aggregateDatasetTotal([], "amount", "avg")).toBe(0);
  });

  it("total-mode sum matches the sum of a grouped aggregate over the same rows", () => {
    const grouped = aggregateDatasetRows(rows, "amount", "amount", "sum");
    const groupedTotal = grouped.reduce((s, d) => s + d.value, 0);
    expect(aggregateDatasetTotal(rows, "amount", "sum")).toBe(groupedTotal);
  });
});

// ─── filterRowsForSegment (D-F16: drill-down producer) ────────────────────────

describe("filterRowsForSegment", () => {
  const rows = [
    { stage: "A", amount: 100 },
    { stage: "A", amount: 300 },
    { stage: "B", amount: 50 },
    { stage: null, amount: 5 },
  ];

  it("returns only rows whose xField equals the clicked category", () => {
    expect(filterRowsForSegment(rows, "stage", "A")).toEqual([
      { stage: "A", amount: 100 },
      { stage: "A", amount: 300 },
    ]);
  });

  it("matches the 'Unknown' bucket for null/undefined xField (mirrors aggregation)", () => {
    expect(filterRowsForSegment(rows, "stage", "Unknown")).toEqual([{ stage: null, amount: 5 }]);
  });

  it("returns [] when no row falls in the clicked segment", () => {
    expect(filterRowsForSegment(rows, "stage", "Z")).toEqual([]);
  });

  it("buckets dates with the same granularity the chart used", () => {
    const dated = [
      { d: "2026-01-05T09:00:00Z", v: 1 },
      { d: "2026-01-28T23:00:00Z", v: 2 },
      { d: "2026-02-02", v: 3 },
    ];
    // Clicking the "January" bar (raw bucket key 2026-01-01) returns both Jan rows.
    expect(filterRowsForSegment(dated, "d", "2026-01-01", "month")).toEqual([
      { d: "2026-01-05T09:00:00Z", v: 1 },
      { d: "2026-01-28T23:00:00Z", v: 2 },
    ]);
  });

  it("the clicked segment's rows re-aggregate to the segment's charted value", () => {
    // Invariant: producer(rows, key) fed back to the aggregator reproduces the bar height.
    const seg = filterRowsForSegment(rows, "stage", "A");
    const charted = aggregateDatasetRows(rows, "stage", "amount", "sum").find((d) => d.name === "A")!;
    const reAgg = aggregateDatasetRows(seg, "stage", "amount", "sum");
    expect(reAgg).toEqual([{ name: "A", value: charted.value }]);
  });
});

describe("datasetStalenessMessage", () => {
  it("returns null when the last run succeeded", () => {
    expect(
      datasetStalenessMessage({ lastRunStatus: "success", executedAt: "2026-07-03T12:00:00Z" }),
    ).toBeNull();
  });

  it("returns null for a never-run recipe (no status)", () => {
    expect(datasetStalenessMessage({ lastRunStatus: null, executedAt: null })).toBeNull();
  });

  it("returns null on error when there is no served data yet", () => {
    expect(
      datasetStalenessMessage({ lastRunStatus: "error", executedAt: null }),
    ).toBeNull();
  });

  it("explains a failed rerun over previously-successful data with the error", () => {
    const msg = datasetStalenessMessage({
      lastRunStatus: "error",
      lastRunError: "syntax error at or near GROUP",
      executedAt: "2026-07-03T12:00:00Z",
    });
    expect(msg).toContain("The most recent run failed");
    expect(msg).toContain("syntax error at or near GROUP");
    expect(msg).toContain("showing data from");
  });

  it("omits the parenthetical when no error text is present", () => {
    const msg = datasetStalenessMessage({
      lastRunStatus: "error",
      lastRunError: null,
      executedAt: "2026-07-03T12:00:00Z",
    })!;
    expect(msg.startsWith("The most recent run failed; showing data from")).toBe(true);
  });
});

// ─── Stale widget fields ──────────────────────────────────────────

describe("missingWidgetColumns", () => {
  const columns = ["dealstage", "total_amount", "owner"];

  it("returns nothing when every configured field is a dataset column", () => {
    expect(
      missingWidgetColumns({ dataSource: "dataset", xField: "dealstage", yField: "total_amount" }, columns)
    ).toEqual([]);
  });

  it("flags an xField that is no longer among the dataset's columns", () => {
    expect(
      missingWidgetColumns({ dataSource: "dataset", xField: "deal_stage_old", yField: "total_amount" }, columns)
    ).toEqual(["deal_stage_old"]);
  });

  it("flags yField and the stacked series field", () => {
    expect(
      missingWidgetColumns(
        { dataSource: "dataset", xField: "dealstage", yField: "amount_gone", groupByField: "series_gone" },
        columns
      )
    ).toEqual(["amount_gone", "series_gone"]);
  });

  it("flags pivot rows, cols and vals and widget filter fields, once each", () => {
    expect(
      missingWidgetColumns(
        {
          dataSource: "dataset",
          pivotConfig: { rows: ["owner", "pivot_gone"], cols: ["col_gone"], vals: ["pivot_gone"] },
          filters: [{ field: "filter_gone" }, { field: "owner" }, { field: "" }],
        },
        columns
      )
    ).toEqual(["pivot_gone", "col_gone", "filter_gone"]);
  });

  it("ignores empty fields", () => {
    expect(missingWidgetColumns({ dataSource: "dataset", xField: "", yField: undefined }, columns)).toEqual([]);
  });

  it("returns nothing when the columns are unknown (no rows yet), since unknown is not missing", () => {
    expect(missingWidgetColumns({ dataSource: "dataset", xField: "anything" }, [])).toEqual([]);
  });

  it("returns nothing for a builtin widget, whose fields are CRM properties", () => {
    expect(missingWidgetColumns({ dataSource: "builtin", xField: "anything" }, columns)).toEqual([]);
  });
});
