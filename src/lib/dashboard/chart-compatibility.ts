// Chart type compatibility matrix and auto-selection logic

export type ChartType =
  | "metric_card"
  | "bar_chart"
  | "bar_chart_horizontal"
  | "line_chart"
  | "area_chart"
  | "pie_chart"
  | "donut_chart"
  | "scatter"
  | "funnel"
  | "leaderboard"
  | "data_table"
  | "pivot_table"
  | "stacked_bar"
  | "combo";

export interface ChartRequirement {
  needsDateGroupBy?: boolean;       // must have a date dimension as groupby
  needsCategoryGroupBy?: boolean;   // must have a string/category dimension
  needsNoGroupBy?: boolean;         // must have NO groupby (scalar only)
  needsGroupBy?: boolean;           // must have ANY groupby
  minMeasures?: number;             // minimum number of aggregations (default 1)
  maxMeasures?: number;             // maximum number of aggregations (default 1)
}

export const CHART_REQUIREMENTS: Record<ChartType, ChartRequirement> = {
  metric_card:          { needsNoGroupBy: true,       minMeasures: 1, maxMeasures: 1 },
  bar_chart:            { needsGroupBy: true,          minMeasures: 1, maxMeasures: 1 },
  bar_chart_horizontal: { needsGroupBy: true,          minMeasures: 1, maxMeasures: 1 },
  line_chart:           { needsDateGroupBy: true,      minMeasures: 1, maxMeasures: 3 },
  area_chart:           { needsDateGroupBy: true,      minMeasures: 1, maxMeasures: 3 },
  pie_chart:            { needsCategoryGroupBy: true,  minMeasures: 1, maxMeasures: 1 },
  donut_chart:          { needsCategoryGroupBy: true,  minMeasures: 1, maxMeasures: 1 },
  scatter:              { needsNoGroupBy: true,        minMeasures: 2, maxMeasures: 2 },
  funnel:               { needsCategoryGroupBy: true,  minMeasures: 1, maxMeasures: 1 },
  leaderboard:          { needsCategoryGroupBy: true,  minMeasures: 1, maxMeasures: 1 },
  data_table:           {},  // no constraints — always compatible
  pivot_table:          {},  // no constraints — pivots are configured inside the widget itself
  stacked_bar:          { needsGroupBy: true,          minMeasures: 1 },
  combo:                { needsDateGroupBy: true,      minMeasures: 2, maxMeasures: 2 },
};

export interface CompatibilityResult {
  compatible: boolean;
  reason?: string; // human-readable explanation of why NOT compatible
}

export interface CompatibilityConfig {
  groupByField: string | null;
  groupByFieldType: "date" | "string" | "number" | null;
  aggregationCount: number;
}

export function checkChartCompatibility(
  chartType: ChartType,
  config: CompatibilityConfig
): CompatibilityResult {
  const req = CHART_REQUIREMENTS[chartType];
  const { groupByField, groupByFieldType, aggregationCount } = config;

  if (req.needsNoGroupBy && groupByField) {
    return { compatible: false, reason: "Requires no group-by field. Remove the group-by to use this chart type." };
  }
  if (req.needsGroupBy && !groupByField) {
    return { compatible: false, reason: "Requires a group-by field. Add one above." };
  }
  if (req.needsDateGroupBy && groupByFieldType !== "date") {
    const actual = groupByFieldType ? `a ${groupByFieldType} field` : "no field";
    return { compatible: false, reason: `Requires a date field as the group-by. You have ${actual}. Switch to Close Date or Create Date.` };
  }
  if (req.needsCategoryGroupBy && groupByFieldType === "date") {
    return { compatible: false, reason: "Requires a category (text) field as the group-by, not a date. Use Stage, Owner, or Pipeline instead." };
  }
  if (req.minMeasures !== undefined && aggregationCount < req.minMeasures) {
    return { compatible: false, reason: `Requires at least ${req.minMeasures} measure${req.minMeasures > 1 ? "s" : ""}. Add an aggregation above.` };
  }
  if (req.maxMeasures !== undefined && aggregationCount > req.maxMeasures) {
    return { compatible: false, reason: `Supports at most ${req.maxMeasures} measure${req.maxMeasures > 1 ? "s" : ""}. Remove extra aggregations.` };
  }
  return { compatible: true };
}

export function autoSelectChartType(config: CompatibilityConfig): ChartType {
  const { groupByField, groupByFieldType, aggregationCount } = config;

  if (!groupByField) {
    if (aggregationCount >= 2) return "scatter";
    return "metric_card";
  }
  if (groupByFieldType === "date") {
    return "line_chart";
  }
  // string/category groupby
  return "bar_chart";
}
