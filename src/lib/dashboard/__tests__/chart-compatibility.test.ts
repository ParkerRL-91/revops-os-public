import { describe, it, expect } from "vitest";
import { checkChartCompatibility, autoSelectChartType } from "../chart-compatibility";

describe("checkChartCompatibility", () => {
  it("metric_card is compatible with no groupby and 1 measure", () => {
    const result = checkChartCompatibility("metric_card", {
      groupByField: null, groupByFieldType: null, aggregationCount: 1
    });
    expect(result.compatible).toBe(true);
  });

  it("metric_card is incompatible with a groupby field", () => {
    const result = checkChartCompatibility("metric_card", {
      groupByField: "dealstage", groupByFieldType: "string", aggregationCount: 1
    });
    expect(result.compatible).toBe(false);
    expect(result.reason).toContain("no group-by");
  });

  it("line_chart requires date groupby", () => {
    const result = checkChartCompatibility("line_chart", {
      groupByField: "dealstage", groupByFieldType: "string", aggregationCount: 1
    });
    expect(result.compatible).toBe(false);
    expect(result.reason).toContain("date field");
  });

  it("line_chart is compatible with date groupby", () => {
    const result = checkChartCompatibility("line_chart", {
      groupByField: "closedate", groupByFieldType: "date", aggregationCount: 1
    });
    expect(result.compatible).toBe(true);
  });

  it("pie_chart is incompatible with date groupby", () => {
    const result = checkChartCompatibility("pie_chart", {
      groupByField: "closedate", groupByFieldType: "date", aggregationCount: 1
    });
    expect(result.compatible).toBe(false);
    expect(result.reason).toContain("category (text) field");
  });

  it("bar_chart requires a groupby field", () => {
    const result = checkChartCompatibility("bar_chart", {
      groupByField: null, groupByFieldType: null, aggregationCount: 1
    });
    expect(result.compatible).toBe(false);
    expect(result.reason).toContain("group-by field");
  });

  it("data_table is always compatible regardless of config", () => {
    const configs = [
      { groupByField: null, groupByFieldType: null as null, aggregationCount: 0 },
      { groupByField: "closedate", groupByFieldType: "date" as const, aggregationCount: 1 },
      { groupByField: "dealstage", groupByFieldType: "string" as const, aggregationCount: 2 },
    ];
    configs.forEach((config) => {
      expect(checkChartCompatibility("data_table", config).compatible).toBe(true);
    });
  });

  it("scatter requires exactly 2 measures and no groupby", () => {
    expect(checkChartCompatibility("scatter", { groupByField: null, groupByFieldType: null, aggregationCount: 2 }).compatible).toBe(true);
    expect(checkChartCompatibility("scatter", { groupByField: null, groupByFieldType: null, aggregationCount: 1 }).compatible).toBe(false);
    expect(checkChartCompatibility("scatter", { groupByField: "dealstage", groupByFieldType: "string", aggregationCount: 2 }).compatible).toBe(false);
  });
});

describe("autoSelectChartType", () => {
  it("selects metric_card with no groupby and 1 measure", () => {
    expect(autoSelectChartType({ groupByField: null, groupByFieldType: null, aggregationCount: 1 }))
      .toBe("metric_card");
  });

  it("selects line_chart with date groupby", () => {
    expect(autoSelectChartType({ groupByField: "closedate", groupByFieldType: "date", aggregationCount: 1 }))
      .toBe("line_chart");
  });

  it("selects bar_chart with category groupby", () => {
    expect(autoSelectChartType({ groupByField: "dealstage", groupByFieldType: "string", aggregationCount: 1 }))
      .toBe("bar_chart");
  });

  it("selects scatter with no groupby and 2 measures", () => {
    expect(autoSelectChartType({ groupByField: null, groupByFieldType: null, aggregationCount: 2 }))
      .toBe("scatter");
  });
});
