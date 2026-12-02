import type { RecipeConfig } from "@/types";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";
import type { ReportColumn } from "./format";

/**
 * Pre-built report definitions.
 * Each key corresponds to a `preBuiltKey` in the reports table.
 * The value is a RecipeConfig that the report run route can execute.
 *
 * buildRecipeQuery() (src/lib/recipes/engine.ts) expects groupBy entries,
 * filter/aggregation `field`s, and computed-field field args in the dotted
 * "<object>.<property>" form — see src/lib/recipes/defaults.ts for the
 * canonical examples. groupBy must NOT list computed-field aliases (e.g.
 * "close_month"); the engine appends those to GROUP BY automatically
 * whenever aggregations + computedFields are both present.
 *
 * Open, won and lost are decided from HubSpot's `hs_is_closed` and
 * `hs_is_closed_won` flags, never from stage IDs: portals with custom
 * pipelines use numeric stage IDs, so a `closedwon` literal matches nothing.
 * SUM/AVG over `deals.amount` resolve to the portal home currency
 * in the recipe engine.
 */

const OPEN = { field: "deals.hs_is_closed", op: "eq", value: "false" } as const;
const CLOSED = { field: "deals.hs_is_closed", op: "eq", value: "true" } as const;
const WON = { field: "deals.hs_is_closed_won", op: "eq", value: "true" } as const;

function makeConfig(partial: {
  baseObject: string;
  fields?: { object: string; property: string; alias: string }[];
  computedFields?: RecipeConfig["computedFields"];
  aggregations?: RecipeConfig["aggregations"];
  filters?: RecipeConfig["filters"];
  groupBy?: string[];
  orderBy?: { field: string; direction: "ASC" | "DESC" }[];
  sqlMode?: boolean;
  rawSql?: string;
}): RecipeConfig {
  return {
    baseObject: partial.baseObject,
    joins: [],
    fields: partial.fields || [],
    computedFields: partial.computedFields || [],
    filters: partial.filters || { operator: "AND", rules: [] },
    groupBy: partial.groupBy || [],
    orderBy: partial.orderBy || [],
    aggregations: partial.aggregations || [],
    having: null,
    limit: null,
    schedule: null,
    changeAlertThreshold: null,
    sqlMode: partial.sqlMode,
    rawSql: partial.rawSql,
  };
}

export const PRE_BUILT_REPORTS: Record<
  string,
  { name: string; description: string; config: RecipeConfig; columns: ReportColumn[] }
> = {
  pipeline_by_stage: {
    name: "Pipeline by Stage",
    description: "Open pipeline value grouped by deal stage",
    config: makeConfig({
      baseObject: "deals",
      fields: [{ object: "deals", property: "dealstage", alias: "stage" }],
      aggregations: [
        { function: "SUM", field: "deals.amount", alias: "total_value" },
        { function: "COUNT", field: "deals.hs_object_id", alias: "deal_count" },
        { function: "AVG", field: "deals.amount", alias: "avg_deal_size" },
      ],
      filters: {
        operator: "AND",
        rules: [
          OPEN,
        ],
      },
      groupBy: ["deals.dealstage"],
      orderBy: [{ field: "total_value", direction: "DESC" }],
    }),
    columns: [
      { key: "dealstage", label: "Stage", format: "text" },
      { key: "total_value", label: "Open pipeline", format: "currency" },
      { key: "deal_count", label: "Open deals", format: "count" },
      { key: "avg_deal_size", label: "Average deal size", format: "currency" },
    ],
  },

  win_loss_analysis: {
    name: "Win/Loss Analysis",
    description: "Won vs lost deals with amounts and counts",
    config: makeConfig({
      baseObject: "deals",
      fields: [],
      computedFields: [
        {
          alias: "close_month",
          expression: "DATE_TRUNC('month', closedate)",
          sqlFunction: "DATE_TRUNC",
          args: [
            { type: "field", value: "closedate", object: "deals" },
            { type: "literal", value: "month" },
          ],
        },
      ],
      aggregations: [
        { function: "SUM", field: "deals.amount", alias: "total_value" },
        { function: "COUNT", field: "deals.hs_object_id", alias: "deal_count" },
        { function: "AVG", field: "deals.amount", alias: "avg_deal_size" },
      ],
      filters: {
        operator: "AND",
        rules: [
          CLOSED,
        ],
      },
      groupBy: ["deals.hs_is_closed_won"],
      orderBy: [{ field: "close_month", direction: "DESC" }],
    }),
    columns: [
      { key: "close_month", label: "Close month", format: "month" },
      { key: "hs_is_closed_won", label: "Outcome", format: "outcome" },
      { key: "total_value", label: "Closed value", format: "currency" },
      { key: "deal_count", label: "Deals", format: "count" },
      { key: "avg_deal_size", label: "Average deal size", format: "currency" },
    ],
  },

  deal_velocity: {
    name: "Deal Velocity",
    description: "Average days to close by deal stage and rep",
    // Raw SQL: averaging "days to close" is a computed expression
    // (closedate - createdate), and buildRecipeQuery's aggregation builder
    // can only aggregate real crm_objects properties, not computed-field
    // aliases — so this can't be expressed with the structured builder.
    config: makeConfig({
      baseObject: "deals",
      sqlMode: true,
      rawSql: `SELECT
    crm_objects.properties->>'dealstage' AS "stage",
    crm_objects.properties->>'hubspot_owner_id' AS "owner",
    ROUND(AVG(
      EXTRACT(EPOCH FROM (
        (NULLIF(crm_objects.properties->>'closedate', ''))::timestamp
        - (NULLIF(crm_objects.properties->>'createdate', ''))::timestamp
      )) / 86400
    )::numeric, 1) AS "avg_days",
    COUNT(*) AS "deal_count",
    SUM(${dealAmountHomeCurrencySql("crm_objects")}) AS "total_value"
  FROM crm_objects
  WHERE crm_objects.object_type = 'deals'
    AND crm_objects.properties->>'hs_is_closed_won' = 'true'
    AND crm_objects.properties->>'closedate' IS NOT NULL
    AND crm_objects.properties->>'closedate' != ''
    AND crm_objects.properties->>'createdate' IS NOT NULL
    AND crm_objects.properties->>'createdate' != ''
  GROUP BY crm_objects.properties->>'dealstage', crm_objects.properties->>'hubspot_owner_id'
  ORDER BY "avg_days" ASC`,
    }),
    columns: [
      { key: "stage", label: "Stage", format: "text" },
      { key: "owner", label: "Owner", format: "text" },
      { key: "avg_days", label: "Average days to close", format: "days" },
      { key: "deal_count", label: "Won deals", format: "count" },
      { key: "total_value", label: "Won value", format: "currency" },
    ],
  },

  revenue_waterfall: {
    name: "Revenue Waterfall",
    description: "Monthly revenue from closed-won deals",
    config: makeConfig({
      baseObject: "deals",
      fields: [],
      computedFields: [
        {
          alias: "close_month",
          expression: "DATE_TRUNC('month', closedate)",
          sqlFunction: "DATE_TRUNC",
          args: [
            { type: "field", value: "closedate", object: "deals" },
            { type: "literal", value: "month" },
          ],
        },
      ],
      aggregations: [
        { function: "SUM", field: "deals.amount", alias: "revenue" },
        { function: "COUNT", field: "deals.hs_object_id", alias: "deals_closed" },
        { function: "AVG", field: "deals.amount", alias: "avg_deal_size" },
      ],
      filters: {
        operator: "AND",
        rules: [
          WON,
        ],
      },
      groupBy: [],
      orderBy: [{ field: "close_month", direction: "ASC" }],
    }),
    columns: [
      { key: "close_month", label: "Close month", format: "month" },
      { key: "revenue", label: "Closed-won value", format: "currency" },
      { key: "deals_closed", label: "Won deals", format: "count" },
      { key: "avg_deal_size", label: "Average deal size", format: "currency" },
    ],
  },

  closed_deals_by_month: {
    name: "Closed Deals by Month",
    description:
      "Won and lost deal counts and amounts grouped by month. For real forecast-vs-actual accuracy (comparing submitted/overridden forecasts to what actually closed), use the Forecast Accuracy view on the Forecast page instead — it reads forecast_submissions and forecast_outputs directly and cannot be expressed as a recipe query over crm_objects alone.",
    config: makeConfig({
      baseObject: "deals",
      fields: [],
      computedFields: [
        {
          alias: "close_month",
          expression: "DATE_TRUNC('month', closedate)",
          sqlFunction: "DATE_TRUNC",
          args: [
            { type: "field", value: "closedate", object: "deals" },
            { type: "literal", value: "month" },
          ],
        },
      ],
      aggregations: [
        { function: "SUM", field: "deals.amount", alias: "total_amount" },
        { function: "COUNT", field: "deals.hs_object_id", alias: "deal_count" },
      ],
      filters: {
        operator: "AND",
        rules: [
          CLOSED,
        ],
      },
      groupBy: ["deals.hs_is_closed_won"],
      orderBy: [{ field: "close_month", direction: "DESC" }],
    }),
    columns: [
      { key: "close_month", label: "Close month", format: "month" },
      { key: "hs_is_closed_won", label: "Outcome", format: "outcome" },
      { key: "total_amount", label: "Closed value", format: "currency" },
      { key: "deal_count", label: "Deals", format: "count" },
    ],
  },

  rep_activity_summary: {
    name: "Rep Activity Summary",
    description: "Open deal count and open pipeline value per sales rep",
    config: makeConfig({
      baseObject: "deals",
      fields: [
        { object: "deals", property: "hubspot_owner_id", alias: "rep" },
      ],
      aggregations: [
        { function: "COUNT", field: "deals.hs_object_id", alias: "total_deals" },
        { function: "SUM", field: "deals.amount", alias: "total_pipeline" },
        { function: "AVG", field: "deals.amount", alias: "avg_deal_size" },
      ],
      filters: { operator: "AND", rules: [OPEN] },
      groupBy: ["deals.hubspot_owner_id"],
      orderBy: [{ field: "total_pipeline", direction: "DESC" }],
    }),
    columns: [
      { key: "hubspot_owner_id", label: "Owner", format: "text" },
      { key: "total_deals", label: "Open deals", format: "count" },
      { key: "total_pipeline", label: "Open pipeline", format: "currency" },
      { key: "avg_deal_size", label: "Average deal size", format: "currency" },
    ],
  },
};
