import { describe, it, expect } from "vitest";
import { buildChartSeries } from "./chart-data";

describe("buildChartSeries", () => {
  it("maps pipeline_by_stage-shaped rows (stage/total_value/deal_count)", () => {
    const rows = [
      { stage: "appointmentscheduled", total_value: "50000", deal_count: 3, avg_deal_size: "16666.67" },
      { stage: "qualifiedtobuy", total_value: "120000", deal_count: 5, avg_deal_size: "24000" },
    ];
    expect(buildChartSeries(rows)).toEqual([
      { name: "appointmentscheduled", value: 50000 },
      { name: "qualifiedtobuy", value: 120000 },
    ]);
  });

  it("maps win_loss_analysis-shaped rows (outcome/close_month/total_value)", () => {
    const rows = [
      { outcome: "closedwon", close_month: "2026-01-01", total_value: "80000", deal_count: 4 },
    ];
    expect(buildChartSeries(rows)).toEqual([{ name: "closedwon", value: 80000 }]);
  });

  it("returns empty array when the label column (e.g. a numeric owner ID) looks numeric too", () => {
    // rep_activity_summary's "rep" column is a HubSpot owner ID — a numeric-looking
    // string — so every column in this shape is numeric and there's no label column.
    const rows = [{ rep: "12345", total_deals: 10, total_pipeline: "250000", avg_deal_size: "25000" }];
    expect(buildChartSeries(rows)).toEqual([]);
  });

  it("maps rows where the label column is genuinely non-numeric text", () => {
    const rows = [{ rep_name: "Jane Doe", total_deals: 10, total_pipeline: "250000" }];
    expect(buildChartSeries(rows)).toEqual([{ name: "Jane Doe", value: 10 }]);
  });

  it("returns empty array for empty input", () => {
    expect(buildChartSeries([])).toEqual([]);
  });

  it("returns empty array when there is no numeric column", () => {
    expect(buildChartSeries([{ a: "x", b: "y" }])).toEqual([]);
  });

  it("returns empty array when every column is numeric (no label column)", () => {
    expect(buildChartSeries([{ a: 1, b: 2 }])).toEqual([]);
  });

  it("filters out rows with a null/undefined name value", () => {
    const rows = [
      { stage: null, total_value: 100 },
      { stage: "won", total_value: 200 },
    ];
    expect(buildChartSeries(rows)).toEqual([{ name: "won", value: 200 }]);
  });

  it("respects the limit parameter", () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({ stage: `s${i}`, total_value: i }));
    expect(buildChartSeries(rows, 5)).toHaveLength(5);
  });

  it("coerces numeric-looking strings to numbers", () => {
    const rows = [{ stage: "won", total_value: "1234.5" }];
    expect(buildChartSeries(rows)).toEqual([{ name: "won", value: 1234.5 }]);
  });
});
