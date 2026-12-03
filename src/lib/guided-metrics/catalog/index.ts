/**
 * The guided metrics catalog: every template, plus the metrics that
 * live on existing pages because a recipe cannot read their tables.
 */
import type { LinkedMetric, MetricTemplate } from "../types";
import { PIPELINE_TEMPLATES } from "./pipeline";
import { REVENUE_TEMPLATES } from "./revenue";
import { MARKETING_TEMPLATES } from "./marketing";
import { DATA_QUALITY_TEMPLATES } from "./data-quality";

export const METRIC_TEMPLATES: MetricTemplate[] = [
  ...PIPELINE_TEMPLATES,
  ...REVENUE_TEMPLATES,
  ...MARKETING_TEMPLATES,
  ...DATA_QUALITY_TEMPLATES,
];

const BY_ID = new Map(METRIC_TEMPLATES.map((t) => [t.id, t]));

export function getTemplate(id: string): MetricTemplate | undefined {
  return BY_ID.get(id);
}

/** Bumped when a template's meaning changes, so saved reports can tell which catalog built them. */
export const CATALOG_VERSION = 1;

/**
 * Metrics whose engines read tables a recipe cannot (quotas, forecast
 * submissions, rev-rec schedules, change history). The guide lists them with
 * a link to the page that already computes them; they are not report types.
 */
export const LINKED_METRICS: LinkedMetric[] = [
  {
    id: "rep_quota_attainment",
    name: "Quota attainment by rep",
    description: "Each rep's won value against their own quota, with ramp handling.",
    help: "Reads per-rep quotas from Quota Management, so it lives on the Team page rather than in a report.",
    area: "pipeline",
    goals: ["reps_help", "hit_number"],
    keywords: ["quota", "attainment", "rep", "target"],
    href: "/team",
    pageLabel: "Team",
    needs: "quotas",
  },
  {
    id: "forecast_vs_actual",
    name: "Forecast versus actual",
    description: "How close submitted forecasts came to what actually closed.",
    help: "Compares forecast submissions with closed results, so it lives on the Forecast accuracy page.",
    area: "data_quality",
    goals: ["trust_data", "hit_number"],
    keywords: ["forecast accuracy", "forecast vs actual", "submissions"],
    href: "/forecast/accuracy",
    pageLabel: "Forecast accuracy",
    needs: "forecast_submissions",
  },
  {
    id: "revenue_recognized",
    name: "Revenue recognized",
    description: "Revenue recognized month by month from your contracts.",
    help: "Built from revenue recognition schedules, so it lives on the Rev Rec page.",
    area: "revenue",
    goals: ["revenue_trend"],
    keywords: ["revenue recognition", "recognized revenue", "rev rec", "GAAP"],
    href: "/rev-rec",
    pageLabel: "Rev Rec",
    needs: "line_items",
  },
  {
    id: "arr_waterfall",
    name: "ARR movement (waterfall)",
    description: "Starting ARR, new, expansion, contraction, churn and ending ARR.",
    help: "Built from active subscriptions over time, so it lives on the Subscriptions page.",
    area: "revenue",
    goals: ["revenue_trend", "renewals"],
    keywords: ["ARR waterfall", "ARR bridge", "net new ARR", "subscriptions"],
    href: "/subscriptions",
    pageLabel: "Subscriptions",
    needs: "line_items",
  },
  {
    id: "pushed_close_dates",
    name: "Deals whose close date was pushed",
    description: "Deals whose close date moved later, and how many times.",
    help: "Reads the close date change history, so it lives on the Pipeline page's Slipping deals tab.",
    area: "pipeline",
    goals: ["deals_stuck", "trust_data"],
    keywords: ["pushed", "slipping", "close date changes", "slippage"],
    href: "/pipeline",
    pageLabel: "Pipeline, Slipping deals",
    needs: "deals",
  },
];
