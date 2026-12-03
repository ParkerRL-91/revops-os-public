/**
 * Guided metrics catalog: forecast and data quality.
 */
import type { FilterGroup } from "@/types";
import type { BuildContext, MetricTemplate, ObjectType } from "../types";
import { CLOSED, OPEN, WON, agg, all, col, count, percent, rule } from "./helpers";

/** Empty means missing or blank text. */
const missing = (object: ObjectType, property: string): FilterGroup => ({
  operator: "OR",
  rules: [rule(object, property, "is_null"), rule(object, property, "eq", "")],
});

/** Filled means present and not blank. */
const filled = (object: ObjectType, property: string): FilterGroup => ({
  operator: "AND",
  rules: [rule(object, property, "is_not_null"), rule(object, property, "neq", "")],
});

/** The forecast category property this org fills: the rep's manual call first, else HubSpot's. */
function forecastCategoryProperty(ctx: BuildContext): string {
  const populated = ctx.populated("deals");
  return populated.has("hs_manual_forecast_category") ? "hs_manual_forecast_category" : "hs_forecast_category";
}

function completeness(
  object: "deals" | "contacts" | "companies",
  param: "dealField" | "contactField" | "companyField",
  opts: { id: string; name: string; description: string; breakdowns: MetricTemplate["breakdowns"]; openOnly?: boolean }
): MetricTemplate {
  return {
    id: opts.id,
    name: opts.name,
    description: opts.description,
    help: `The share of ${opts.openOnly ? "open deals" : object} where the field you pick has a value. Use it to find the fields reps skip.`,
    area: "data_quality",
    goals: ["trust_data", "reps_help"],
    keywords: ["completeness", "fill rate", "missing", "data quality", "hygiene", "field"],
    object,
    breakdowns: opts.breakdowns,
    windowKind: "none",
    params: [param],
    requirements: [{ object }],
    format: "percent",
    additive: false,
    build: (ctx) => {
      const field = String(ctx.answers[param] ?? "");
      if (!field) throw new Error("Pick a field to check first");
      return {
        filters: opts.openOnly ? [OPEN] : [],
        aggregations: [count(object, "filled", filled(object, field)), count(object, "records")],
        ratios: [percent("completeness", "filled", "records")],
        primary: "completeness",
        columns: [col("completeness", "Filled in", "percent"), col("filled", "With a value", "count"), col("records", "Checked", "count")],
        definition: [`Field checked: ${field}.`],
      };
    },
  };
}

export const DATA_QUALITY_TEMPLATES: MetricTemplate[] = [
  {
    id: "commit_accuracy",
    name: "Commit accuracy",
    description: "Of the deals forecast as Commit that closed, the share that were won.",
    help: "Looks at closed deals whose forecast category is Commit (the rep's own call when your team sets it, otherwise HubSpot's) and checks how many were won. High accuracy means commit calls can be trusted.",
    area: "data_quality",
    goals: ["trust_data", "hit_number"],
    keywords: ["forecast accuracy", "commit", "forecast", "accuracy", "sandbagging"],
    object: "deals",
    breakdowns: ["none", "rep", "quarter"],
    windowKind: "past",
    defaultWindow: "last_quarter",
    dateProp: "closedate",
    params: [],
    requirements: [{ object: "deals", properties: [["hs_manual_forecast_category", "hs_forecast_category"], "hs_is_closed_won"] }],
    format: "percent",
    additive: false,
    build: (ctx) => {
      const prop = forecastCategoryProperty(ctx);
      return {
        filters: [CLOSED, rule("deals", prop, "eq", "COMMIT")],
        aggregations: [count("deals", "commit_won", all(WON)), count("deals", "commit_closed")],
        ratios: [percent("commit_accuracy", "commit_won", "commit_closed")],
        primary: "commit_accuracy",
        columns: [col("commit_accuracy", "Commit accuracy", "percent"), col("commit_won", "Commit deals won", "count"), col("commit_closed", "Commit deals closed", "count")],
        definition: [`Closed deals with ${prop === "hs_manual_forecast_category" ? "the rep's" : "HubSpot's"} forecast category Commit.`],
      };
    },
  },
  {
    id: "commit_pipeline",
    name: "Commit pipeline for the period",
    description: "Open deals forecast as Commit that close in the period, against your target.",
    help: "Open deals whose forecast category is Commit and whose close date is in the period, compared with the target you enter. Amounts are converted to your home currency.",
    area: "data_quality",
    goals: ["hit_number", "trust_data"],
    keywords: ["commit", "forecast", "call", "target"],
    object: "deals",
    breakdowns: ["none"],
    windowKind: "period",
    defaultWindow: "this_quarter",
    dateProp: "closedate",
    params: ["target"],
    requirements: [{ object: "deals", properties: [["hs_manual_forecast_category", "hs_forecast_category"], "amount"] }],
    format: "currency",
    additive: true,
    build: (ctx) => {
      const target = ctx.number("target") ?? 0;
      const prop = forecastCategoryProperty(ctx);
      return {
        filters: [OPEN, rule("deals", prop, "eq", "COMMIT")],
        aggregations: [agg("SUM", "deals", "amount", "commit_value"), count("deals", "commit_deals")],
        ratios: [{ alias: "share_of_target", numerator: "commit_value", denominatorValue: target, multiplier: 100, decimals: 1 }],
        primary: "commit_value",
        columns: [col("commit_value", "Commit value", "currency"), col("commit_deals", "Commit deals", "count"), col("share_of_target", "Share of target", "percent")],
        definition: [`Open deals in forecast category Commit; target ${target.toLocaleString("en-US")}.`],
      };
    },
  },
  {
    id: "missing_close_date",
    name: "Open deals with no close date",
    description: "Open deals nobody has given an expected close date.",
    help: "Open deals where Close date is empty. They drop out of every forecast and period report.",
    area: "data_quality",
    goals: ["trust_data", "reps_help"],
    keywords: ["missing close date", "close date", "hygiene", "data quality"],
    object: "deals",
    breakdowns: ["none", "rep", "stage"],
    windowKind: "none",
    params: [],
    requirements: [{ object: "deals", properties: ["hs_is_closed"] }],
    format: "count",
    additive: true,
    build: () => ({
      filters: [OPEN, missing("deals", "closedate")],
      aggregations: [count("deals", "deals_missing_close_date"), agg("SUM", "deals", "amount", "their_value")],
      primary: "deals_missing_close_date",
      columns: [col("deals_missing_close_date", "Deals with no close date", "count"), col("their_value", "Their value", "currency")],
      definition: ["Open deals whose Close date is empty."],
    }),
  },
  {
    id: "missing_amount",
    name: "Open deals with no amount",
    description: "Open deals with no deal value filled in.",
    help: "Open deals where Amount is empty. They count as zero in every pipeline and forecast number.",
    area: "data_quality",
    goals: ["trust_data", "reps_help"],
    keywords: ["missing amount", "amount", "deal value", "hygiene", "data quality"],
    object: "deals",
    breakdowns: ["none", "rep", "stage"],
    windowKind: "none",
    params: [],
    requirements: [{ object: "deals", properties: ["hs_is_closed"] }],
    format: "count",
    additive: true,
    build: () => ({
      filters: [OPEN, missing("deals", "amount")],
      aggregations: [count("deals", "deals_missing_amount")],
      primary: "deals_missing_amount",
      columns: [col("deals_missing_amount", "Deals with no amount", "count")],
      definition: ["Open deals whose Amount is empty."],
    }),
  },
  {
    id: "stale_deals",
    name: "Stale deals",
    description: "Open deals with no activity for longer than you allow.",
    help: "Open deals whose last activity date (or last modified date, if that is all you sync) is older than your limit. Stale deals inflate pipeline.",
    area: "data_quality",
    goals: ["trust_data", "deals_stuck", "reps_help"],
    keywords: ["stale", "inactive", "no activity", "zombie deals", "neglected"],
    object: "deals",
    breakdowns: ["none", "rep", "stage"],
    windowKind: "none",
    params: ["lastActivityProperty", "staleDays"],
    requirements: [{ object: "deals", properties: [{ param: "lastActivityProperty" }] }],
    format: "count",
    additive: true,
    build: (ctx) => {
      const days = ctx.number("staleDays") ?? 30;
      const prop = ctx.prop({ param: "lastActivityProperty" });
      return {
        filters: [OPEN, rule("deals", prop, "older_than_days", String(days))],
        aggregations: [count("deals", "stale_deals"), agg("SUM", "deals", "amount", "stale_value")],
        primary: "stale_deals",
        columns: [col("stale_deals", "Stale deals", "count"), col("stale_value", "Their value", "currency")],
        definition: [`Open deals with ${prop} more than ${days} days ago.`],
      };
    },
  },
  {
    id: "deals_without_owner",
    name: "Open deals with no owner",
    description: "Open deals nobody owns.",
    help: "Open deals where the deal owner is empty. Nobody is working them and they appear under no rep.",
    area: "data_quality",
    goals: ["trust_data"],
    keywords: ["no owner", "unassigned", "orphan deals", "owner"],
    object: "deals",
    breakdowns: ["none", "pipeline"],
    windowKind: "none",
    params: ["ownerProperty"],
    requirements: [{ object: "deals", properties: ["hs_is_closed"] }],
    format: "count",
    additive: true,
    build: (ctx) => {
      const prop = ctx.prop({ param: "ownerProperty" }) || "hubspot_owner_id";
      return {
        filters: [OPEN, missing("deals", prop)],
        aggregations: [count("deals", "unowned_deals"), agg("SUM", "deals", "amount", "their_value")],
        primary: "unowned_deals",
        columns: [col("unowned_deals", "Deals with no owner", "count"), col("their_value", "Their value", "currency")],
        definition: [`Open deals whose ${prop} is empty.`],
      };
    },
  },
  completeness("deals", "dealField", {
    id: "deal_field_completeness",
    name: "Deal field completeness",
    description: "The share of open deals where a field you choose is filled in.",
    breakdowns: ["none", "rep", "stage"],
    openOnly: true,
  }),
  completeness("contacts", "contactField", {
    id: "contact_field_completeness",
    name: "Contact field completeness",
    description: "The share of contacts where a field you choose is filled in.",
    breakdowns: ["none", "rep", "lifecycle"],
  }),
  completeness("companies", "companyField", {
    id: "company_field_completeness",
    name: "Company field completeness",
    description: "The share of companies where a field you choose is filled in.",
    breakdowns: ["none"],
  }),
  {
    id: "deals_without_contacts",
    name: "Open deals with no contacts",
    description: "Open deals with no contact attached.",
    help: "Uses HubSpot's Number of associated contacts. A deal with nobody attached is single-threaded at best.",
    area: "data_quality",
    goals: ["trust_data", "deals_stuck"],
    keywords: ["no contacts", "single threaded", "associations", "buying committee"],
    object: "deals",
    breakdowns: ["none", "rep", "pipeline"],
    windowKind: "none",
    params: [],
    requirements: [{ object: "deals", properties: ["num_associated_contacts"] }],
    format: "count",
    additive: true,
    build: () => ({
      filters: [OPEN, { operator: "OR", rules: [rule("deals", "num_associated_contacts", "eq", "0"), ...missing("deals", "num_associated_contacts").rules] }],
      aggregations: [count("deals", "deals_without_contacts")],
      primary: "deals_without_contacts",
      columns: [col("deals_without_contacts", "Deals with no contacts", "count")],
      definition: ["Open deals whose Number of associated contacts is 0 or empty."],
    }),
  },
  {
    id: "won_without_amount",
    name: "Won deals with no amount",
    description: "Deals marked won with an empty or zero amount.",
    help: "Won deals whose Amount is empty or 0. They understate bookings and revenue.",
    area: "data_quality",
    goals: ["trust_data"],
    keywords: ["won no amount", "zero amount", "bookings", "data quality"],
    object: "deals",
    breakdowns: ["none", "rep"],
    windowKind: "past",
    defaultWindow: "this_year",
    dateProp: "closedate",
    params: [],
    requirements: [{ object: "deals", properties: ["hs_is_closed_won"] }],
    format: "count",
    additive: true,
    build: () => ({
      filters: [WON, { operator: "OR", rules: [rule("deals", "amount", "eq", "0"), ...missing("deals", "amount").rules] }],
      aggregations: [count("deals", "won_without_amount")],
      primary: "won_without_amount",
      columns: [col("won_without_amount", "Won deals with no amount", "count")],
      definition: ["Closed-won deals whose Amount is empty or 0."],
    }),
  },
];
