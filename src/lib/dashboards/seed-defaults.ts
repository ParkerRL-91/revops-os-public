/**
 * Default Dashboard Seeding
 *
 * Creates 3 pre-built dashboards with ~10 widgets each, powered by a mix of
 * built-in CRM widgets and recipe-backed dataset widgets.
 *
 * Flow: create recipes → execute each → collect dataset IDs → create dashboards
 */

import type { RecipeConfig } from "@/types";
import { db, client } from "@/lib/db";
import { recipes, recipeResults, dashboards } from "@/lib/db/schema";
import { buildRecipeQuery, describeRecipeSqlError } from "@/lib/recipes/engine";
import { executeRecipeQuery } from "@/lib/recipes/execute";
import { parseRecipeConfig } from "@/lib/recipes/config-schema";
import { upsertRecipeResult, deriveRecipeRowLimit } from "@/lib/recipes/results-store";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";
import { eq, and } from "drizzle-orm";

// ═══════════════════════════════════════════════════════════════════════
// RECIPE CONFIGS — 14 new recipes for dashboard widgets
// ═══════════════════════════════════════════════════════════════════════

const closedWonByMonth: RecipeConfig = {
  baseObject: "deals",
  joins: [],
  fields: [],
  computedFields: [
    {
      alias: "close_month",
      expression: "",
      sqlFunction: "DATE_TRUNC",
      args: [
        { type: "field", value: "closedate", object: "deals" },
        { type: "literal", value: "month" },
      ],
    },
  ],
  filters: {
    operator: "AND",
    rules: [
      { field: "deals.hs_is_closed_won", op: "eq", value: "true" },
      { field: "deals.amount", op: "is_not_null", value: "" },
      { field: "deals.amount", op: "neq", value: "" },
    ],
  },
  groupBy: [],
  orderBy: [{ field: "close_month", direction: "ASC" }],
  aggregations: [
    { field: "deals.amount", function: "SUM", alias: "revenue" },
    { field: "deals.hs_object_id", function: "COUNT", alias: "deal_count" },
  ],
  having: null,
  limit: null,
  schedule: null,
  changeAlertThreshold: null,
};

const winRate: RecipeConfig = {
  baseObject: "deals",
  joins: [],
  fields: [],
  computedFields: [],
  filters: {
    operator: "AND",
    rules: [
      { field: "deals.hs_is_closed", op: "eq", value: "true" },
    ],
  },
  groupBy: ["deals.hs_is_closed_won"],
  orderBy: [],
  aggregations: [
    { field: "deals.hs_object_id", function: "COUNT", alias: "deal_count" },
  ],
  having: null,
  limit: null,
  schedule: null,
  changeAlertThreshold: null,
};

const topOpenDeals: RecipeConfig = {
  baseObject: "deals",
  joins: [],
  fields: [
    { object: "deals", property: "dealname", alias: "dealname" },
    { object: "deals", property: "amount", alias: "amount", sqlFunction: "CAST", sqlFunctionArgs: ["numeric"] },
    { object: "deals", property: "dealstage", alias: "dealstage" },
    { object: "deals", property: "closedate", alias: "closedate" },
    { object: "deals", property: "hubspot_owner_id", alias: "hubspot_owner_id" },
  ],
  computedFields: [],
  filters: {
    operator: "AND",
    rules: [
      { field: "deals.hs_is_closed", op: "neq", value: "true" },
      { field: "deals.amount", op: "is_not_null", value: "" },
      { field: "deals.amount", op: "neq", value: "" },
      { field: "deals.amount", op: "gt", value: "0" },
    ],
  },
  groupBy: [],
  orderBy: [{ field: "amount", direction: "DESC" }],
  aggregations: [],
  having: null,
  limit: 10,
  schedule: null,
  changeAlertThreshold: null,
};

const avgDealSize: RecipeConfig = {
  baseObject: "deals",
  joins: [],
  fields: [],
  computedFields: [],
  filters: {
    operator: "AND",
    rules: [
      { field: "deals.hs_is_closed", op: "neq", value: "true" },
      { field: "deals.amount", op: "is_not_null", value: "" },
      { field: "deals.amount", op: "neq", value: "" },
      { field: "deals.amount", op: "gt", value: "0" },
    ],
  },
  groupBy: [],
  orderBy: [],
  aggregations: [
    { field: "deals.amount", function: "AVG", alias: "avg_amount" },
    { field: "deals.hs_object_id", function: "COUNT", alias: "deal_count" },
  ],
  having: null,
  limit: null,
  schedule: null,
  changeAlertThreshold: null,
};

const avgDaysToClose: RecipeConfig = {
  baseObject: "deals",
  joins: [],
  fields: [],
  computedFields: [],
  filters: {
    operator: "AND",
    rules: [
      { field: "deals.hs_is_closed_won", op: "eq", value: "true" },
      { field: "deals.days_to_close", op: "is_not_null", value: "" },
      { field: "deals.days_to_close", op: "neq", value: "" },
      { field: "deals.days_to_close", op: "gt", value: "0" },
    ],
  },
  groupBy: [],
  orderBy: [],
  aggregations: [
    { field: "deals.days_to_close", function: "AVG", alias: "avg_days" },
    { field: "deals.hs_object_id", function: "COUNT", alias: "deal_count" },
  ],
  having: null,
  limit: null,
  schedule: null,
  changeAlertThreshold: null,
};

// Actionable stale deals table — shows which deals to act on, not just a count
const staleDealsTable: RecipeConfig = {
  baseObject: "deals",
  joins: [],
  fields: [],
  computedFields: [],
  filters: { operator: "AND", rules: [] },
  groupBy: [],
  orderBy: [],
  aggregations: [],
  having: null,
  limit: 25,
  schedule: null,
  changeAlertThreshold: null,
  sqlMode: true,
  rawSql: `SELECT
    crm_objects.properties->>'dealname' AS "dealname",
    ${dealAmountHomeCurrencySql("crm_objects")} AS "amount",
    crm_objects.properties->>'dealstage' AS "dealstage",
    crm_objects.properties->>'hubspot_owner_id' AS "owner",
    ROUND(EXTRACT(EPOCH FROM (NOW() - (NULLIF(crm_objects.properties->>'hs_lastmodifieddate', ''))::timestamp)) / 86400) AS "days_stale"
  FROM crm_objects
  WHERE crm_objects.object_type = 'deals'
    AND crm_objects.properties->>'hs_is_closed' IS DISTINCT FROM 'true'
    AND crm_objects.properties->>'hs_lastmodifieddate' IS NOT NULL
    AND crm_objects.properties->>'hs_lastmodifieddate' != ''
  ORDER BY "days_stale" DESC`,
};

const dealAgingByStage: RecipeConfig = {
  baseObject: "deals",
  joins: [],
  fields: [],
  computedFields: [],
  filters: { operator: "AND", rules: [] },
  groupBy: [],
  orderBy: [],
  aggregations: [],
  having: null,
  limit: null,
  schedule: null,
  changeAlertThreshold: null,
  sqlMode: true,
  rawSql: `SELECT
    crm_objects.properties->>'dealstage' AS "dealstage",
    ROUND(AVG(
      EXTRACT(EPOCH FROM (NOW() - (NULLIF(crm_objects.properties->>'hs_lastmodifieddate', ''))::timestamp)) / 86400
    )::numeric, 1) AS "avg_days_in_stage",
    COUNT(*) AS "deal_count"
  FROM crm_objects
  WHERE crm_objects.object_type = 'deals'
    AND crm_objects.properties->>'hs_is_closed' IS DISTINCT FROM 'true'
    AND crm_objects.properties->>'dealstage' IS NOT NULL
    AND crm_objects.properties->>'dealstage' != ''
    AND crm_objects.properties->>'hs_lastmodifieddate' IS NOT NULL
    AND crm_objects.properties->>'hs_lastmodifieddate' != ''
  GROUP BY crm_objects.properties->>'dealstage'
  ORDER BY "avg_days_in_stage" DESC`,
};

// Last 12 months only — avoids cramming 10 years into a small chart
const monthlyNewPipeline: RecipeConfig = {
  baseObject: "deals",
  joins: [],
  fields: [],
  computedFields: [],
  filters: { operator: "AND", rules: [] },
  groupBy: [],
  orderBy: [],
  aggregations: [],
  having: null,
  limit: null,
  schedule: null,
  changeAlertThreshold: null,
  sqlMode: true,
  rawSql: `SELECT
    DATE_TRUNC('month', (NULLIF(crm_objects.properties->>'createdate', ''))::timestamp) AS "create_month",
    SUM(${dealAmountHomeCurrencySql("crm_objects")}) AS "pipeline_created",
    COUNT(*) AS "deal_count"
  FROM crm_objects
  WHERE crm_objects.object_type = 'deals'
    AND crm_objects.properties->>'createdate' IS NOT NULL
    AND crm_objects.properties->>'createdate' != ''
    AND (NULLIF(crm_objects.properties->>'createdate', ''))::timestamp >= NOW() - INTERVAL '12 months'
    AND NULLIF(crm_objects.properties->>'amount', '') IS NOT NULL
  GROUP BY DATE_TRUNC('month', (NULLIF(crm_objects.properties->>'createdate', ''))::timestamp)
  ORDER BY "create_month" ASC`,
};

// Open pipeline value by rep — actionable: see which reps carry the most pipeline
const openPipelineByRep: RecipeConfig = {
  baseObject: "deals",
  joins: [],
  fields: [],
  computedFields: [],
  filters: {
    operator: "AND",
    rules: [
      { field: "deals.hs_is_closed", op: "neq", value: "true" },
      { field: "deals.amount", op: "is_not_null", value: "" },
      { field: "deals.amount", op: "neq", value: "" },
    ],
  },
  groupBy: ["deals.hubspot_owner_id"],
  orderBy: [{ field: "pipeline_value", direction: "DESC" }],
  aggregations: [
    { field: "deals.amount", function: "SUM", alias: "pipeline_value" },
    { field: "deals.hs_object_id", function: "COUNT", alias: "deal_count" },
  ],
  having: null,
  limit: null,
  schedule: null,
  changeAlertThreshold: null,
};

const totalMeetings: RecipeConfig = {
  baseObject: "meetings",
  joins: [],
  fields: [],
  computedFields: [],
  filters: {
    operator: "AND",
    rules: [],
  },
  groupBy: [],
  orderBy: [],
  aggregations: [
    { field: "meetings.hs_object_id", function: "COUNT", alias: "meeting_count" },
  ],
  having: null,
  limit: null,
  schedule: null,
  changeAlertThreshold: null,
};

const revenueByRep: RecipeConfig = {
  baseObject: "deals",
  joins: [],
  fields: [],
  computedFields: [],
  filters: {
    operator: "AND",
    rules: [
      { field: "deals.hs_is_closed_won", op: "eq", value: "true" },
      { field: "deals.amount", op: "is_not_null", value: "" },
      { field: "deals.amount", op: "neq", value: "" },
    ],
  },
  groupBy: ["deals.hubspot_owner_id"],
  orderBy: [{ field: "total_revenue", direction: "DESC" }],
  aggregations: [
    { field: "deals.amount", function: "SUM", alias: "total_revenue" },
    { field: "deals.hs_object_id", function: "COUNT", alias: "deals_won" },
  ],
  having: null,
  limit: null,
  schedule: null,
  changeAlertThreshold: null,
};

const dealsByProduct: RecipeConfig = {
  baseObject: "line_items",
  joins: [
    { object: "deals", via: "associations", joinType: "LEFT" },
  ],
  fields: [],
  computedFields: [],
  filters: {
    operator: "AND",
    rules: [
      { field: "line_items.amount", op: "is_not_null", value: "" },
      { field: "line_items.amount", op: "neq", value: "" },
    ],
  },
  groupBy: ["line_items.name"],
  orderBy: [{ field: "total_value", direction: "DESC" }],
  aggregations: [
    { field: "line_items.amount", function: "SUM", alias: "total_value" },
    { field: "line_items.hs_object_id", function: "COUNT", alias: "line_count" },
  ],
  having: null,
  limit: 15,
  schedule: null,
  changeAlertThreshold: null,
};

const productsSoldCount: RecipeConfig = {
  baseObject: "line_items",
  joins: [
    { object: "deals", via: "associations", joinType: "INNER" },
  ],
  fields: [],
  computedFields: [],
  filters: {
    operator: "AND",
    rules: [
      { field: "deals.hs_is_closed_won", op: "eq", value: "true" },
    ],
  },
  groupBy: [],
  orderBy: [],
  aggregations: [
    { field: "line_items.hs_object_id", function: "COUNT", alias: "items_sold" },
    { field: "line_items.amount", function: "SUM", alias: "total_value" },
  ],
  having: null,
  limit: null,
  schedule: null,
  changeAlertThreshold: null,
};

const repWinRate: RecipeConfig = {
  baseObject: "deals",
  joins: [],
  fields: [],
  computedFields: [],
  filters: {
    operator: "AND",
    rules: [
      { field: "deals.hs_is_closed", op: "eq", value: "true" },
    ],
  },
  groupBy: ["deals.hubspot_owner_id", "deals.hs_is_closed_won"],
  orderBy: [],
  aggregations: [
    { field: "deals.hs_object_id", function: "COUNT", alias: "deal_count" },
  ],
  having: null,
  limit: null,
  schedule: null,
  changeAlertThreshold: null,
};

// ═══════════════════════════════════════════════════════════════════════
// RECIPE DEFINITIONS (name + description + config)
// ═══════════════════════════════════════════════════════════════════════

interface RecipeDef {
  name: string;
  description: string;
  config: RecipeConfig;
}

const DASHBOARD_RECIPES: RecipeDef[] = [
  { name: "Closed Won by Month", description: "Monthly closed-won revenue trend with deal counts.", config: closedWonByMonth },
  { name: "Win Rate", description: "Count of closed-won vs closed-lost deals for win rate calculation.", config: winRate },
  { name: "Top 10 Open Deals", description: "Largest open deals by amount with company and owner.", config: topOpenDeals },
  { name: "Average Deal Size", description: "Average amount across all open deals with non-zero value.", config: avgDealSize },
  { name: "Average Days to Close", description: "Average sales cycle length for closed-won deals.", config: avgDaysToClose },
  { name: "Stale Deals (Top 25)", description: "Most stale open deals with days inactive, amount, stage, and owner — actionable list.", config: staleDealsTable },
  { name: "Deal Aging by Stage", description: "Average days in stage for open deals, grouped by pipeline stage.", config: dealAgingByStage },
  { name: "Monthly New Pipeline", description: "Monthly pipeline creation trend — deals created by month.", config: monthlyNewPipeline },
  { name: "Open Pipeline by Rep", description: "Open pipeline value and deal count by sales rep.", config: openPipelineByRep },
  { name: "Total Meetings", description: "Count of all meeting activities.", config: totalMeetings },
  { name: "Revenue by Rep", description: "Closed-won revenue and deal count grouped by sales rep.", config: revenueByRep },
  { name: "Deals by Product", description: "Line item revenue grouped by product name.", config: dealsByProduct },
  { name: "Products Sold (Closed Won)", description: "Total line items and value from closed-won deals.", config: productsSoldCount },
  { name: "Rep Win Rate", description: "Deal counts by rep and stage (closedwon/closedlost) for win rate analysis.", config: repWinRate },
];

// ═══════════════════════════════════════════════════════════════════════
// DASHBOARD BUILDER HELPERS
// ═══════════════════════════════════════════════════════════════════════

interface WidgetDef {
  id: string;
  type: string;
  title: string;
  col: number;
  row: number;
  width: number;
  height: number;
  // Builtin CRM source
  dataSource?: "builtin" | "dataset";
  objectType?: string;
  groupBy?: string;
  aggregation?: string;
  // Dataset source (recipe name → resolved to datasetId at seed time)
  recipeName?: string;
  xField?: string;
  yField?: string;
  groupByField?: string;
  dataAggregation?: "sum" | "count" | "count_distinct" | "avg" | "min" | "max";
  dateGranularity?: string;
  formatting?: Record<string, unknown>;
}

function buildWidgets(
  defs: WidgetDef[],
  datasetMap: Record<string, string>,
): Record<string, unknown>[] {
  return defs.map((d) => {
    const widget: Record<string, unknown> = {
      id: d.id,
      type: d.type,
      title: d.title,
      col: d.col,
      row: d.row,
      width: d.width,
      height: d.height,
    };

    if (d.dataSource === "builtin") {
      widget.dataSource = "builtin";
      widget.objectType = d.objectType;
      widget.groupBy = d.groupBy;
      widget.aggregation = d.aggregation;
    } else if (d.recipeName) {
      widget.dataSource = "dataset";
      widget.datasetId = datasetMap[d.recipeName];
      widget.xField = d.xField;
      widget.yField = d.yField;
      if (d.groupByField) widget.groupByField = d.groupByField;
      widget.dataAggregation = d.dataAggregation ?? "sum";
    }

    if (d.dateGranularity) widget.dateGranularity = d.dateGranularity;
    if (d.formatting) widget.formatting = d.formatting;

    return widget;
  });
}

// ═══════════════════════════════════════════════════════════════════════
// DASHBOARD DEFINITIONS
// ═══════════════════════════════════════════════════════════════════════

function salesExecutiveWidgets(): WidgetDef[] {
  return [
    // Row 0: 4 metric cards
    { id: "se-1", type: "metric_card", title: "Total Open Pipeline", col: 0, row: 0, width: 3, height: 2,
      dataSource: "builtin", objectType: "deals", groupBy: "dealstage", aggregation: "sum:amount",
      formatting: { prefix: "$", compact: true } },
    { id: "se-2", type: "metric_card", title: "Open Deals", col: 3, row: 0, width: 3, height: 2,
      dataSource: "builtin", objectType: "deals", groupBy: "dealstage", aggregation: "count" },
    { id: "se-3", type: "metric_card", title: "Closed Won Revenue", col: 6, row: 0, width: 3, height: 2,
      recipeName: "Closed Won by Month", xField: "close_month", yField: "revenue", dataAggregation: "sum",
      formatting: { prefix: "$", compact: true } },
    { id: "se-4", type: "metric_card", title: "Win Rate", col: 9, row: 0, width: 3, height: 2,
      recipeName: "Win Rate", xField: "deals_hs_is_closed_won", yField: "deal_count", dataAggregation: "sum" },

    // Row 2: Pipeline funnel + Pipeline by rep
    { id: "se-5", type: "funnel", title: "Pipeline by Stage", col: 0, row: 2, width: 6, height: 4,
      dataSource: "builtin", objectType: "deals", groupBy: "dealstage", aggregation: "count" },
    { id: "se-6", type: "stacked_bar", title: "Pipeline by Rep", col: 6, row: 2, width: 6, height: 4,
      dataSource: "builtin", objectType: "deals", groupBy: "hubspot_owner_id", aggregation: "sum:amount",
      formatting: { prefix: "$", compact: true } },

    // Row 6: Monthly revenue trend + Win/Loss
    { id: "se-7", type: "line_chart", title: "Monthly Closed Won Trend", col: 0, row: 6, width: 6, height: 4,
      recipeName: "Closed Won by Month", xField: "close_month", yField: "revenue", dataAggregation: "sum",
      dateGranularity: "month", formatting: { prefix: "$", compact: true } },
    { id: "se-8", type: "pie_chart", title: "Pipeline by Source", col: 6, row: 6, width: 6, height: 4,
      dataSource: "builtin", objectType: "deals", groupBy: "hs_analytics_source", aggregation: "count" },

    // Row 10: Top deals table
    { id: "se-9", type: "data_table", title: "Top 10 Deals by Value", col: 0, row: 10, width: 12, height: 5,
      recipeName: "Top 10 Open Deals", xField: "dealname", yField: "amount", dataAggregation: "sum" },
  ];
}

function pipelineOpsWidgets(): WidgetDef[] {
  return [
    // Row 0: 4 metric cards — all showing $ or actionable numbers
    { id: "po-1", type: "metric_card", title: "Avg Deal Size", col: 0, row: 0, width: 3, height: 2,
      recipeName: "Average Deal Size", xField: "avg_amount", yField: "avg_amount", dataAggregation: "avg",
      formatting: { prefix: "$", compact: true } },
    { id: "po-2", type: "metric_card", title: "Avg Days to Close", col: 3, row: 0, width: 3, height: 2,
      recipeName: "Average Days to Close", xField: "avg_days", yField: "avg_days", dataAggregation: "avg",
      formatting: { suffix: " days" } },
    { id: "po-3", type: "metric_card", title: "Products Sold", col: 6, row: 0, width: 3, height: 2,
      recipeName: "Products Sold (Closed Won)", xField: "items_sold", yField: "items_sold", dataAggregation: "sum" },
    { id: "po-4", type: "metric_card", title: "Total Products Revenue", col: 9, row: 0, width: 3, height: 2,
      recipeName: "Products Sold (Closed Won)", xField: "total_value", yField: "total_value", dataAggregation: "sum",
      formatting: { prefix: "$", compact: true } },

    // Row 2: Deal aging by stage + Pipeline value by type
    { id: "po-5", type: "bar_chart_horizontal", title: "Deal Aging by Stage (Avg Days)", col: 0, row: 2, width: 6, height: 4,
      recipeName: "Deal Aging by Stage", xField: "dealstage", yField: "avg_days_in_stage", dataAggregation: "sum",
      formatting: { suffix: " days" } },
    { id: "po-6", type: "bar_chart", title: "Open Pipeline by Type", col: 6, row: 2, width: 6, height: 4,
      dataSource: "builtin", objectType: "deals", groupBy: "pipeline", aggregation: "sum:amount",
      formatting: { prefix: "$", compact: true } },

    // Row 6: Monthly new pipeline (last 12mo) + Pipeline by rep
    { id: "po-7", type: "area_chart", title: "Monthly New Pipeline (Last 12mo)", col: 0, row: 6, width: 6, height: 4,
      recipeName: "Monthly New Pipeline", xField: "create_month", yField: "pipeline_created", dataAggregation: "sum",
      dateGranularity: "month", formatting: { prefix: "$", compact: true } },
    { id: "po-8", type: "bar_chart_horizontal", title: "Open Pipeline by Rep", col: 6, row: 6, width: 6, height: 4,
      recipeName: "Open Pipeline by Rep", xField: "deals_hubspot_owner_id", yField: "pipeline_value", dataAggregation: "sum",
      formatting: { prefix: "$", compact: true } },

    // Row 10: Stale deals table — full width, actionable
    { id: "po-9", type: "data_table", title: "Stale Deals — Needs Attention", col: 0, row: 10, width: 12, height: 5,
      recipeName: "Stale Deals (Top 25)", xField: "dealname", yField: "days_stale", dataAggregation: "sum" },
  ];
}

function teamPerformanceWidgets(): WidgetDef[] {
  return [
    // Row 0: 4 metric cards
    { id: "tp-1", type: "metric_card", title: "Total Closed Won", col: 0, row: 0, width: 3, height: 2,
      recipeName: "Revenue by Rep", xField: "deals_hubspot_owner_id", yField: "total_revenue", dataAggregation: "sum",
      formatting: { prefix: "$", compact: true } },
    { id: "tp-2", type: "metric_card", title: "Deals Won", col: 3, row: 0, width: 3, height: 2,
      recipeName: "Revenue by Rep", xField: "deals_hubspot_owner_id", yField: "deals_won", dataAggregation: "sum" },
    { id: "tp-3", type: "metric_card", title: "Avg Deal Size", col: 6, row: 0, width: 3, height: 2,
      recipeName: "Average Deal Size", xField: "avg_amount", yField: "avg_amount", dataAggregation: "avg",
      formatting: { prefix: "$", compact: true } },
    { id: "tp-4", type: "metric_card", title: "Total Meetings", col: 9, row: 0, width: 3, height: 2,
      recipeName: "Total Meetings", xField: "meeting_count", yField: "meeting_count", dataAggregation: "sum" },

    // Row 2: Revenue by rep + Rep win rate
    { id: "tp-5", type: "bar_chart_horizontal", title: "Revenue by Rep", col: 0, row: 2, width: 6, height: 5,
      recipeName: "Revenue by Rep", xField: "deals_hubspot_owner_id", yField: "total_revenue", dataAggregation: "sum",
      formatting: { prefix: "$", compact: true } },
    { id: "tp-6", type: "bar_chart", title: "Rep Win Rate", col: 6, row: 2, width: 6, height: 4,
      recipeName: "Rep Win Rate", xField: "deals_hubspot_owner_id", yField: "win_rate_pct", dataAggregation: "sum" },

    // Row 7: Open pipeline per rep + Contact funnel
    { id: "tp-7", type: "bar_chart", title: "Open Pipeline per Rep", col: 0, row: 7, width: 6, height: 4,
      dataSource: "builtin", objectType: "deals", groupBy: "hubspot_owner_id", aggregation: "sum:amount",
      formatting: { prefix: "$", compact: true } },
    { id: "tp-8", type: "funnel", title: "Contact Lifecycle Funnel", col: 6, row: 7, width: 6, height: 4,
      recipeName: "Contact Lifecycle Funnel", xField: "contacts_lifecyclestage", yField: "contact_count", dataAggregation: "sum" },

    // Row 11: Deals by product + Rep leaderboard
    { id: "tp-9", type: "bar_chart", title: "Revenue by Product", col: 0, row: 11, width: 8, height: 4,
      recipeName: "Deals by Product", xField: "line_items_name", yField: "total_value", dataAggregation: "sum",
      formatting: { prefix: "$", compact: true } },
    { id: "tp-10", type: "leaderboard", title: "Rep Revenue Leaderboard", col: 8, row: 11, width: 4, height: 5,
      recipeName: "Revenue by Rep", xField: "deals_hubspot_owner_id", yField: "total_revenue", dataAggregation: "sum",
      formatting: { prefix: "$", compact: true } },
  ];
}

// ═══════════════════════════════════════════════════════════════════════
// SEED ORCHESTRATOR
// ═══════════════════════════════════════════════════════════════════════

export interface SeedResult {
  recipesCreated: number;
  recipesRun: number;
  recipesErrored: string[];
  dashboardsCreated: string[];
}

/**
 * Seed default dashboards for an organization.
 *
 * 1. Creates 14 new recipes (skips if name already exists)
 * 2. Runs each recipe to generate dataset results
 * 3. Finds existing default recipes (Pipeline by Industry, etc.) and runs them too
 * 4. Creates 3 dashboards with widgets referencing the dataset UUIDs
 */
export async function seedDefaultDashboards(orgId: string): Promise<SeedResult> {
  const result: SeedResult = {
    recipesCreated: 0,
    recipesRun: 0,
    recipesErrored: [],
    dashboardsCreated: [],
  };

  // ── Step 1: Create recipes (skip duplicates) ──

  const existingRecipes = await db.query.recipes.findMany({
    where: eq(recipes.orgId, orgId),
  });
  const existingNames = new Set(existingRecipes.map((r) => r.name));

  const recipeIdMap: Record<string, string> = {};
  // Map existing recipes by name
  for (const r of existingRecipes) {
    recipeIdMap[r.name] = r.id;
  }

  for (const def of DASHBOARD_RECIPES) {
    if (existingNames.has(def.name)) {
      // Update config if recipe already exists (fixes config bugs on re-seed)
      const existingId = recipeIdMap[def.name];
      if (existingId) {
        await db
          .update(recipes)
          .set({ config: def.config, updatedAt: new Date() })
          .where(eq(recipes.id, existingId));
      }
      continue;
    }

    const [inserted] = await db
      .insert(recipes)
      .values({
        orgId,
        name: def.name,
        description: def.description,
        config: def.config,
        schedule: "0 8 * * *",
      })
      .returning();

    recipeIdMap[inserted.name] = inserted.id;
    result.recipesCreated++;
  }

  // ── Step 2: Run all recipes to get dataset IDs ──

  const datasetMap: Record<string, string> = {};

  // Check for existing recipe results
  const existingResults = await db.query.recipeResults.findMany({
    where: eq(recipeResults.orgId, orgId),
  });
  for (const r of existingResults) {
    // Find recipe name by ID
    const recipe = existingRecipes.find((rec) => rec.id === r.recipeId);
    if (recipe) datasetMap[recipe.name] = r.id;
  }

  // Run all recipes (always re-run to pick up config updates)
  const allRecipeNames = [
    ...DASHBOARD_RECIPES.map((r) => r.name),
    // Also need existing default recipes for dashboard widgets
    "Contact Lifecycle Funnel",
    "Stale Deals (oldest first)",
  ];

  for (const name of allRecipeNames) {
    const recipeId = recipeIdMap[name];
    if (!recipeId) continue;

    try {
      // Fetch recipe config
      const recipe = await db.query.recipes.findFirst({
        where: and(eq(recipes.id, recipeId), eq(recipes.orgId, orgId)),
      });
      if (!recipe) continue;

      // Same path as the recipe routes: parse the stored config,
      // then run through the shared executor, which applies the statement
      // timeout and runs raw SQL in the restricted, org-scoped role. Some of
      // these names are user-editable, so the stored config is untrusted.
      const parsed = parseRecipeConfig(recipe.config);
      if (!parsed.ok) {
        throw new Error(`Invalid recipe config: ${parsed.errors.join("; ")}`);
      }
      const built = buildRecipeQuery(parsed.config, orgId);
      const startTime = Date.now();
      let rows: Record<string, unknown>[];
      try {
        rows = await executeRecipeQuery(client, built, orgId);
      } catch (queryError) {
        const msg = queryError instanceof Error ? queryError.message : String(queryError);
        throw new Error(
          describeRecipeSqlError(msg, { sqlMode: parsed.config.sqlMode === true, baseObject: parsed.config.baseObject })
        );
      }
      const durationMs = Date.now() - startTime;

      // Same ordered upsert as the run and cron routes: keeps the
      // dataset UUID, and a run that started later is never overwritten.
      const resultRow = await upsertRecipeResult({
        recipeId,
        orgId,
        data: rows,
        rowCount: rows.length,
        truncated: rows.length >= deriveRecipeRowLimit(parsed.config),
        executedAt: new Date(startTime),
      });

      // Update recipe metadata
      await db
        .update(recipes)
        .set({
          lastRunAt: new Date(),
          lastRunStatus: "success",
          lastRunDurationMs: durationMs,
          lastRunError: null,
          updatedAt: new Date(),
        })
        .where(eq(recipes.id, recipeId));

      datasetMap[name] = resultRow.id;
      result.recipesRun++;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      result.recipesErrored.push(`${name}: ${message}`);

      await db
        .update(recipes)
        .set({
          lastRunAt: new Date(),
          lastRunStatus: "error",
          lastRunError: message,
          updatedAt: new Date(),
        })
        .where(eq(recipes.id, recipeId));
    }
  }

  // ── Step 3: Create dashboards ──

  // Default global filters — auto-apply to all widgets with matching fields
  const defaultFilters = [
    { id: "gf-close-date", name: "Close Date", type: "date_range", field: "closedate", objectType: "deals" },
    { id: "gf-create-date", name: "Create Date", type: "date_range", field: "createdate", objectType: "deals" },
    { id: "gf-owner", name: "Rep", type: "category", field: "hubspot_owner_id", objectType: "deals" },
    { id: "gf-stage", name: "Deal Stage", type: "category", field: "dealstage", objectType: "deals" },
    { id: "gf-pipeline", name: "Pipeline", type: "category", field: "pipeline", objectType: "deals" },
  ];

  // Team dashboard gets additional activity-relevant filters
  const teamFilters = [
    ...defaultFilters,
    { id: "gf-lifecycle", name: "Lifecycle Stage", type: "category", field: "lifecyclestage", objectType: "contacts" },
  ];

  const dashboardDefs = [
    {
      name: "Sales Executive Overview",
      description: "High-level pipeline health, revenue trends, and top deals for executive review.",
      widgets: salesExecutiveWidgets(),
      filters: defaultFilters,
    },
    {
      name: "Pipeline Health & Operations",
      description: "Deal flow health, aging analysis, forecast accuracy, and pipeline creation trends.",
      widgets: pipelineOpsWidgets(),
      filters: defaultFilters,
    },
    {
      name: "Team & Activity Performance",
      description: "Rep productivity, activity metrics, revenue attribution, and team comparisons.",
      widgets: teamPerformanceWidgets(),
      filters: teamFilters,
    },
  ];

  // Upsert dashboards — create if new, update config if existing
  const existingDashboards = await db.query.dashboards.findMany({
    where: eq(dashboards.orgId, orgId),
  });
  const existingDashboardByName = new Map(existingDashboards.map((d) => [d.name, d.id]));

  for (const def of dashboardDefs) {
    const widgets = buildWidgets(def.widgets, datasetMap);
    const config = { widgets, filters: def.filters ?? [] };
    const existingId = existingDashboardByName.get(def.name);

    if (existingId) {
      // Update existing dashboard config (fixes widget dataset references + adds default filters)
      await db
        .update(dashboards)
        .set({ config, updatedAt: new Date() })
        .where(eq(dashboards.id, existingId));
      result.dashboardsCreated.push(existingId);
    } else {
      const [created] = await db
        .insert(dashboards)
        .values({
          orgId,
          name: def.name,
          description: def.description,
          config,
          isDefault: true,
        })
        .returning();
      result.dashboardsCreated.push(created.id);
    }
  }

  return result;
}
