/**
 * Contextual Help Registry
 *
 * Provides tooltip/popover content for metrics, features, and concepts
 * throughout the app. Displayed via MetricTooltip component.
 */

export interface HelpEntry {
  id: string;
  title: string;
  description: string;
  learnMoreUrl?: string;
  category: "metric" | "feature" | "concept";
}

export const HELP_ENTRIES: Record<string, HelpEntry> = {
  // ─── Pipeline Metrics ────────────────────────────────────────
  total_pipeline: {
    id: "total_pipeline",
    title: "Total Pipeline Value",
    description: "The sum of all open deal amounts in your active pipeline. Excludes closed-won and closed-lost deals.",
    category: "metric",
  },
  deal_count: {
    id: "deal_count",
    title: "Deal Count",
    description: "The number of active deals currently in your pipeline. Tracks how many opportunities are being worked.",
    category: "metric",
  },
  avg_deal_size: {
    id: "avg_deal_size",
    title: "Average Deal Size",
    description: "Mean deal amount across all pipeline deals. Useful for forecasting and capacity planning.",
    category: "metric",
  },
  win_rate: {
    id: "win_rate",
    title: "Win Rate",
    description: "Percentage of deals that close as won vs total closed deals. A key indicator of sales effectiveness.",
    category: "metric",
  },
  sales_velocity: {
    id: "sales_velocity",
    title: "Sales Velocity",
    description: "Revenue generated per day: (deal count × avg deal size × win rate) ÷ avg sales cycle. Higher is better.",
    category: "metric",
  },
  pipeline_coverage: {
    id: "pipeline_coverage",
    title: "Pipeline Coverage",
    description: "Ratio of pipeline value to quota. Industry standard is 3-4x coverage for predictable revenue.",
    category: "metric",
  },
  avg_sales_cycle: {
    id: "avg_sales_cycle",
    title: "Average Sales Cycle",
    description: "Mean number of days from deal creation to close. Shorter cycles indicate efficient sales processes.",
    category: "metric",
  },
  stage_conversion: {
    id: "stage_conversion",
    title: "Stage Conversion Rate",
    description: "Percentage of deals that advance from one stage to the next. Identifies bottlenecks in your funnel.",
    category: "metric",
  },
  forecast_accuracy: {
    id: "forecast_accuracy",
    title: "Forecast Accuracy",
    description: "How close your forecast predictions are to actual results, measured by MAPE (Mean Absolute Percentage Error).",
    category: "metric",
  },

  // ─── Features ────────────────────────────────────────────────
  pipeline_waterfall: {
    id: "pipeline_waterfall",
    title: "Pipeline Waterfall",
    description: "Visual breakdown of pipeline changes: new deals added, deals moved forward, deals lost, and net change.",
    category: "feature",
  },
  revenue_intelligence: {
    id: "revenue_intelligence",
    title: "Revenue Intelligence",
    description: "Unified view of pipeline-to-cash flow, including projected revenue recognition and renewal impact.",
    category: "feature",
  },
  ai_insights: {
    id: "ai_insights",
    title: "AI Insights",
    description: "AI-powered deal risk scoring, pipeline anomaly detection, and natural language querying of your data.",
    category: "feature",
  },
  data_quality: {
    id: "data_quality",
    title: "Data Quality",
    description: "Automated checks for missing fields, duplicates, and inconsistencies in your CRM data.",
    category: "feature",
  },

  recipes: {
    id: "recipes",
    title: "Data Recipes",
    description:
      "A recipe is a saved query over your synced CRM data that produces a reusable dataset. It requires HubSpot to be connected and your CRM data to have finished syncing before it can return rows.",
    category: "feature",
  },
  datasets: {
    id: "datasets",
    title: "Datasets",
    description:
      "A dataset is the saved output of running a recipe, and it feeds dashboard widgets for live reporting. Re-running a recipe overwrites its dataset in place so bound widgets keep working.",
    category: "feature",
  },
  recipe_scheduling: {
    id: "recipe_scheduling",
    title: "Recipe Scheduling",
    description:
      "A scheduled recipe re-runs on a five-field cron expression evaluated in UTC, and its dataset updates in place. The wizard's Schedule step shows a plain-English description and the next run time before you save, and the server rejects an invalid cron expression.",
    category: "feature",
  },
  dataset_rerun: {
    id: "dataset_rerun",
    title: "Re-run Dataset",
    description:
      "Re-run executes the dataset's recipe now instead of waiting for its schedule, and overwrites the dataset in place. A recipe that is already running cannot be started again until the current run finishes.",
    category: "feature",
  },
  forecast_scenarios: {
    id: "forecast_scenarios",
    title: "Forecast Scenarios",
    description:
      "A forecast scenario captures a set of assumptions about pipeline, staffing, and quota so you can model and compare revenue outcomes. You need at least one scenario before the forecast pages can compute projections.",
    category: "feature",
  },
  quotas: {
    id: "quotas",
    title: "Quotas",
    description:
      "Quotas are the revenue targets you set per period for the team and for individual reps. Pipeline coverage, attainment, and quota-relative forecasts all stay blank until you configure at least one quota.",
    category: "concept",
  },

  // ─── Concepts ────────────────────────────────────────────────
  rev_rec: {
    id: "rev_rec",
    title: "Revenue Recognition",
    description: "The process of recognizing revenue over time based on contract terms, rather than when payment is received.",
    category: "concept",
  },
  nrr: {
    id: "nrr",
    title: "Net Revenue Retention",
    description: "Measures revenue retained from existing customers including expansion and contraction. >100% means net growth.",
    category: "concept",
  },
  arr: {
    id: "arr",
    title: "Annual Recurring Revenue",
    description: "The annualized value of recurring subscription revenue. Core SaaS metric for measuring growth.",
    category: "concept",
  },
};

export function getHelpEntry(id: string): HelpEntry | undefined {
  return HELP_ENTRIES[id];
}

export function getHelpByCategory(category: HelpEntry["category"]): HelpEntry[] {
  return Object.values(HELP_ENTRIES).filter((e) => e.category === category);
}
