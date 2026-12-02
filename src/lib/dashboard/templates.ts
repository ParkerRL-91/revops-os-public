/**
 * Dashboard template definitions and instantiation.
 *
 * Templates are code-defined configurations that create pre-populated
 * dashboards when selected. Each template targets a specific RevOps use case.
 */

export interface TemplateWidget {
  type: string;
  title: string;
  objectType: string;
  groupBy?: string;
  aggregation: string;
  dateGranularity?: string;
  col: number;
  row: number;
  width: number;
  height: number;
}

export interface TemplateFilter {
  name: string;
  field: string;
  type: "date_range" | "category" | "number_range";
  objectType: string;
}

export interface DashboardTemplate {
  id: string;
  name: string;
  description: string;
  category: string;
  icon: string;
  widgets: TemplateWidget[];
  filters: TemplateFilter[];
}

export interface InstantiatedConfig {
  widgets: Array<TemplateWidget & { id: string; dataSource: "builtin" }>;
  filters: Array<TemplateFilter & { id: string }>;
}

// ─── Template definitions ────────────────────────────────────────

export const DASHBOARD_TEMPLATES: DashboardTemplate[] = [
  {
    id: "pipeline_health",
    name: "Pipeline Health",
    description: "Track pipeline value, deal stages, and stale deals",
    category: "pipeline",
    icon: "BarChart3",
    widgets: [
      { type: "metric_card", title: "Total Pipeline Value", objectType: "deals", aggregation: "sum:amount", col: 0, row: 0, width: 3, height: 2 },
      { type: "metric_card", title: "Deal Count", objectType: "deals", aggregation: "count", col: 3, row: 0, width: 3, height: 2 },
      { type: "metric_card", title: "Avg Deal Size", objectType: "deals", aggregation: "avg:amount", col: 6, row: 0, width: 3, height: 2 },
      { type: "metric_card", title: "Unique Owners", objectType: "deals", aggregation: "count_distinct:hubspot_owner_id", col: 9, row: 0, width: 3, height: 2 },
      { type: "bar_chart", title: "Deals by Stage", objectType: "deals", groupBy: "dealstage", aggregation: "sum:amount", col: 0, row: 2, width: 6, height: 4 },
      { type: "pie_chart", title: "Pipeline by Owner", objectType: "deals", groupBy: "hubspot_owner_id", aggregation: "sum:amount", col: 6, row: 2, width: 6, height: 4 },
    ],
    filters: [
      { name: "Close Date", field: "closedate", type: "date_range", objectType: "deals" },
      { name: "Pipeline", field: "pipeline", type: "category", objectType: "deals" },
    ],
  },
  {
    id: "sales_performance",
    name: "Sales Performance",
    description: "Rep leaderboard, win rates, and revenue trends",
    category: "sales",
    icon: "Trophy",
    widgets: [
      { type: "metric_card", title: "Total Revenue", objectType: "deals", aggregation: "sum:amount", col: 0, row: 0, width: 3, height: 2 },
      { type: "metric_card", title: "Deals Won", objectType: "deals", aggregation: "count", col: 3, row: 0, width: 3, height: 2 },
      { type: "metric_card", title: "Avg Deal Size", objectType: "deals", aggregation: "avg:amount", col: 6, row: 0, width: 3, height: 2 },
      { type: "metric_card", title: "Unique Reps", objectType: "deals", aggregation: "count_distinct:hubspot_owner_id", col: 9, row: 0, width: 3, height: 2 },
      { type: "leaderboard", title: "Rep Leaderboard", objectType: "deals", groupBy: "hubspot_owner_id", aggregation: "sum:amount", col: 0, row: 2, width: 4, height: 5 },
      { type: "bar_chart", title: "Revenue by Rep", objectType: "deals", groupBy: "hubspot_owner_id", aggregation: "sum:amount", col: 4, row: 2, width: 8, height: 5 },
    ],
    filters: [
      { name: "Close Date", field: "closedate", type: "date_range", objectType: "deals" },
      { name: "Owner", field: "hubspot_owner_id", type: "category", objectType: "deals" },
    ],
  },
  {
    id: "revenue_overview",
    name: "Revenue Overview",
    description: "Monthly revenue trends, deal distribution, and totals",
    category: "revenue",
    icon: "TrendingUp",
    widgets: [
      { type: "metric_card", title: "Total Revenue", objectType: "deals", aggregation: "sum:amount", col: 0, row: 0, width: 4, height: 2 },
      { type: "metric_card", title: "Deal Count", objectType: "deals", aggregation: "count", col: 4, row: 0, width: 4, height: 2 },
      { type: "metric_card", title: "Avg Amount", objectType: "deals", aggregation: "avg:amount", col: 8, row: 0, width: 4, height: 2 },
      { type: "line_chart", title: "Revenue by Month", objectType: "deals", groupBy: "closedate", aggregation: "sum:amount", dateGranularity: "month", col: 0, row: 2, width: 8, height: 4 },
      { type: "pie_chart", title: "Revenue by Owner", objectType: "deals", groupBy: "hubspot_owner_id", aggregation: "sum:amount", col: 8, row: 2, width: 4, height: 4 },
      { type: "funnel", title: "Deal Count by Stage", objectType: "deals", groupBy: "dealstage", aggregation: "count", col: 0, row: 6, width: 6, height: 4 },
    ],
    filters: [
      { name: "Close Date", field: "closedate", type: "date_range", objectType: "deals" },
      { name: "Pipeline", field: "pipeline", type: "category", objectType: "deals" },
    ],
  },
  {
    id: "forecast_accuracy",
    name: "Forecast Accuracy",
    description: "Forecast category breakdown and pipeline coverage",
    category: "forecast",
    icon: "Target",
    widgets: [
      { type: "metric_card", title: "Weighted Pipeline", objectType: "deals", aggregation: "sum:amount", col: 0, row: 0, width: 4, height: 2 },
      { type: "metric_card", title: "Total Deals", objectType: "deals", aggregation: "count", col: 4, row: 0, width: 4, height: 2 },
      { type: "metric_card", title: "Unique Stages", objectType: "deals", aggregation: "count_distinct:dealstage", col: 8, row: 0, width: 4, height: 2 },
      { type: "pie_chart", title: "Forecast Category Distribution", objectType: "deals", groupBy: "hs_forecast_category", aggregation: "count", col: 0, row: 2, width: 6, height: 4 },
      { type: "bar_chart", title: "Pipeline by Forecast Category", objectType: "deals", groupBy: "hs_forecast_category", aggregation: "sum:amount", col: 6, row: 2, width: 6, height: 4 },
      { type: "line_chart", title: "Pipeline Trend", objectType: "deals", groupBy: "closedate", aggregation: "sum:amount", dateGranularity: "month", col: 0, row: 6, width: 12, height: 4 },
    ],
    filters: [
      { name: "Close Date", field: "closedate", type: "date_range", objectType: "deals" },
      { name: "Forecast Category", field: "hs_forecast_category", type: "category", objectType: "deals" },
    ],
  },
  {
    id: "deal_flow",
    name: "Deal Flow",
    description: "New vs closed deals, flow over time, and cycle metrics",
    category: "pipeline",
    icon: "ArrowRight",
    widgets: [
      { type: "metric_card", title: "New Deals", objectType: "deals", aggregation: "count", col: 0, row: 0, width: 4, height: 2 },
      { type: "metric_card", title: "Total Amount", objectType: "deals", aggregation: "sum:amount", col: 4, row: 0, width: 4, height: 2 },
      { type: "metric_card", title: "Avg Amount", objectType: "deals", aggregation: "avg:amount", col: 8, row: 0, width: 4, height: 2 },
      { type: "line_chart", title: "Deals by Close Month", objectType: "deals", groupBy: "closedate", aggregation: "count", dateGranularity: "month", col: 0, row: 2, width: 6, height: 4 },
      { type: "bar_chart", title: "Deals by Stage", objectType: "deals", groupBy: "dealstage", aggregation: "count", col: 6, row: 2, width: 6, height: 4 },
    ],
    filters: [
      { name: "Close Date", field: "closedate", type: "date_range", objectType: "deals" },
      { name: "Owner", field: "hubspot_owner_id", type: "category", objectType: "deals" },
    ],
  },
  {
    id: "customer_health",
    name: "Customer Health",
    description: "ARR tracking, revenue by owner, and MRR trends",
    category: "revenue",
    icon: "Heart",
    widgets: [
      { type: "metric_card", title: "Total ARR", objectType: "deals", aggregation: "sum:hs_arr", col: 0, row: 0, width: 4, height: 2 },
      { type: "metric_card", title: "Total MRR", objectType: "deals", aggregation: "sum:hs_mrr", col: 4, row: 0, width: 4, height: 2 },
      { type: "metric_card", title: "Accounts", objectType: "deals", aggregation: "count", col: 8, row: 0, width: 4, height: 2 },
      { type: "bar_chart", title: "ARR by Owner", objectType: "deals", groupBy: "hubspot_owner_id", aggregation: "sum:hs_arr", col: 0, row: 2, width: 6, height: 4 },
      { type: "line_chart", title: "MRR Trend", objectType: "deals", groupBy: "closedate", aggregation: "sum:hs_mrr", dateGranularity: "month", col: 6, row: 2, width: 6, height: 4 },
      { type: "pie_chart", title: "ARR Distribution", objectType: "deals", groupBy: "hubspot_owner_id", aggregation: "sum:hs_arr", col: 0, row: 6, width: 6, height: 4 },
    ],
    filters: [
      { name: "Close Date", field: "closedate", type: "date_range", objectType: "deals" },
      { name: "Owner", field: "hubspot_owner_id", type: "category", objectType: "deals" },
    ],
  },
  {
    id: "team_activity",
    name: "Team Activity",
    description: "Per-rep deal distribution, pipeline ownership, and rankings",
    category: "team",
    icon: "Users",
    widgets: [
      { type: "bar_chart", title: "Deals by Owner", objectType: "deals", groupBy: "hubspot_owner_id", aggregation: "count", col: 0, row: 0, width: 6, height: 4 },
      { type: "leaderboard", title: "Top Reps by Revenue", objectType: "deals", groupBy: "hubspot_owner_id", aggregation: "sum:amount", col: 6, row: 0, width: 4, height: 5 },
      { type: "metric_card", title: "Unique Reps", objectType: "deals", aggregation: "count_distinct:hubspot_owner_id", col: 10, row: 0, width: 2, height: 2 },
      { type: "bar_chart", title: "Pipeline Value by Owner", objectType: "deals", groupBy: "hubspot_owner_id", aggregation: "sum:amount", col: 0, row: 4, width: 6, height: 4 },
      { type: "data_table", title: "Owner Activity Table", objectType: "deals", groupBy: "hubspot_owner_id", aggregation: "count", col: 6, row: 5, width: 6, height: 4 },
    ],
    filters: [
      { name: "Owner", field: "hubspot_owner_id", type: "category", objectType: "deals" },
      { name: "Close Date", field: "closedate", type: "date_range", objectType: "deals" },
    ],
  },
  {
    id: "qbr",
    name: "Quarterly Business Review",
    description: "Quarter revenue, deal count, top deals, and win rate",
    category: "executive",
    icon: "Calendar",
    widgets: [
      { type: "metric_card", title: "Quarter Revenue", objectType: "deals", aggregation: "sum:amount", col: 0, row: 0, width: 3, height: 2 },
      { type: "metric_card", title: "Quarter Deal Count", objectType: "deals", aggregation: "count", col: 3, row: 0, width: 3, height: 2 },
      { type: "metric_card", title: "Avg Deal Size", objectType: "deals", aggregation: "avg:amount", col: 6, row: 0, width: 3, height: 2 },
      { type: "metric_card", title: "Unique Owners", objectType: "deals", aggregation: "count_distinct:hubspot_owner_id", col: 9, row: 0, width: 3, height: 2 },
      { type: "line_chart", title: "Revenue by Month", objectType: "deals", groupBy: "closedate", aggregation: "sum:amount", dateGranularity: "month", col: 0, row: 2, width: 6, height: 4 },
      { type: "funnel", title: "Pipeline by Stage", objectType: "deals", groupBy: "dealstage", aggregation: "count", col: 6, row: 2, width: 6, height: 4 },
    ],
    filters: [
      { name: "Close Date", field: "closedate", type: "date_range", objectType: "deals" },
    ],
  },
  {
    id: "executive_summary",
    name: "Executive Summary",
    description: "High-level revenue, pipeline, and performance overview",
    category: "executive",
    icon: "Briefcase",
    widgets: [
      { type: "metric_card", title: "Total Revenue", objectType: "deals", aggregation: "sum:amount", col: 0, row: 0, width: 3, height: 2 },
      { type: "metric_card", title: "Pipeline Value", objectType: "deals", aggregation: "sum:amount", col: 3, row: 0, width: 3, height: 2 },
      { type: "metric_card", title: "Deal Count", objectType: "deals", aggregation: "count", col: 6, row: 0, width: 3, height: 2 },
      { type: "metric_card", title: "Avg Deal Size", objectType: "deals", aggregation: "avg:amount", col: 9, row: 0, width: 3, height: 2 },
      { type: "line_chart", title: "Revenue Trend", objectType: "deals", groupBy: "closedate", aggregation: "sum:amount", dateGranularity: "month", col: 0, row: 2, width: 8, height: 4 },
      { type: "bar_chart", title: "Pipeline by Stage", objectType: "deals", groupBy: "dealstage", aggregation: "sum:amount", col: 8, row: 2, width: 4, height: 4 },
      { type: "data_table", title: "Top Deals", objectType: "deals", groupBy: "hubspot_owner_id", aggregation: "sum:amount", col: 0, row: 6, width: 12, height: 4 },
    ],
    filters: [
      { name: "Close Date", field: "closedate", type: "date_range", objectType: "deals" },
    ],
  },
  {
    id: "blank",
    name: "Blank Dashboard",
    description: "Start from scratch with an empty canvas",
    category: "blank",
    icon: "Plus",
    widgets: [],
    filters: [
      { name: "Close Date", field: "closedate", type: "date_range", objectType: "deals" },
    ],
  },
];

// ─── Instantiation ───────────────────────────────────────────────

/**
 * Instantiate a template into a valid dashboard config.
 * Generates unique IDs for all widgets and filters.
 */
export function instantiateTemplate(template: DashboardTemplate): InstantiatedConfig {
  return {
    widgets: template.widgets.map((w) => ({
      ...w,
      id: crypto.randomUUID(),
      dataSource: "builtin" as const,
    })),
    filters: template.filters.map((f) => ({
      ...f,
      id: crypto.randomUUID(),
    })),
  };
}

/**
 * Get a template by ID.
 */
export function getTemplateById(id: string): DashboardTemplate | undefined {
  return DASHBOARD_TEMPLATES.find((t) => t.id === id);
}
