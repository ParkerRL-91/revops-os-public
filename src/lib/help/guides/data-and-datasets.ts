import type { Guide } from "../types";

export const dataAndDatasets: Guide = {
  slug: "data-and-datasets",
  title: "Recipes, datasets and data quality",
  summary: "Build saved queries, understand the datasets they produce and keep CRM data clean enough to trust.",
  keywords: ["recipe", "dataset", "query", "schedule", "truncated", "raw sql", "data quality", "checks", "score", "remediation"],
  openLinks: [
    { label: "Open the Recipes page", href: "/recipes" },
    { label: "Open the Datasets page", href: "/datasets" },
    { label: "Open the Data Quality page", href: "/data-quality" },
    { label: "Open Data Quality settings", href: "/settings#data-quality" },
  ],
  pages: ["/recipes", "/datasets", "/data-quality"],
  related: ["dashboards-and-reports", "automation-and-alerts", "settings"],
  sections: [
    {
      id: "chain",
      heading: "How recipes, datasets, dashboards and reports connect",
      blocks: [
        {
          type: "paragraph",
          text: "A recipe is a saved query over your CRM data. Each run of a recipe stores its result as a dataset, and dashboard widgets and reports read from that dataset. Each recipe has one dataset with a stable identifier, so a widget stays bound to it across runs.",
        },
      ],
    },
    {
      id: "recipes",
      heading: "Building and scheduling a recipe",
      blocks: [
        {
          type: "steps",
          items: [
            "Open the [Recipes page](/recipes) and start the wizard.",
            "Choose Deals, Contacts or Companies as the base object, then add any joins, fields, filters, grouping and aggregations.",
            "Run it once and check the preview rows.",
            "Set a schedule in the wizard if it should run unattended. Without a schedule a recipe only runs when you choose Run.",
            "Open the [Datasets page](/datasets) to see the stored result, the widgets that use it and when it last ran.",
          ],
        },
        {
          type: "list",
          items: [
            "Raw SQL mode is for admins, can only read the CRM objects table and is rewritten to stay inside your organization's data.",
            "The default row limit is 10,000 and the maximum is 50,000. A run that hits the limit is marked truncated and consumers show a truncation badge.",
            "The statement timeout is 30 seconds, or 10 seconds for a dry run.",
            "Duplicating a recipe turns its schedule off on the copy, so duplication never doubles scheduled load. Turn the schedule back on if you want it.",
            "When a recipe aggregates across a join, a base record is counted once within each group. If you exported figures from an older join-based recipe they may be too high.",
          ],
        },
      ],
    },
    {
      id: "datasets",
      heading: "Reading the Datasets page",
      blocks: [
        {
          type: "paragraph",
          text: "The [Datasets page](/datasets) shows each dataset with its widgets, last run time and truncation status. You can export to CSV, jump to the source recipe and drill into chart segments. If a scheduled rerun fails, the dataset keeps showing the last good rows and labels them with the time they were produced. The page checks for staleness every 60 seconds while it is visible.",
        },
      ],
    },
    {
      id: "data-quality",
      heading: "Checking data quality",
      blocks: [
        {
          type: "steps",
          items: [
            "Open the [Data Quality page](/data-quality) and choose Run Checks.",
            "Filter the results by object (Deals, Contacts or Companies) or by severity.",
            "Open the sample records on a failing check. Each links to the record in HubSpot, where you fix it at the source.",
            "Run the checks again to confirm the score moved.",
            "Review categories, severities and weights in [Data Quality settings](/settings#data-quality).",
          ],
        },
        {
          type: "definitions",
          items: [
            { term: "Check score", text: "Each check produces a score from 0 to 100 and a severity." },
            { term: "Overall score", text: "A weighted average of the check scores. By default the weights are 3 for error, 2 for warning and 1 for info. When category settings exist, each category weight is used instead." },
            { term: "Category settings", text: "Enabled, severity and weight can be overridden per category. A disabled category is not run, scored or stored, on both manual and scheduled runs. The settings label the validity category as format." },
          ],
        },
        {
          type: "note",
          text: "The trend line always uses the fixed severity weights. With custom category weights, the current score and the latest trend point can differ slightly. This is known and expected.",
        },
        {
          type: "paragraph",
          text: "A failing check does not notify anyone until alerting is configured for it. Alert delivery is described in the [automation and alerts guide](/help/automation-and-alerts).",
        },
      ],
    },
  ],
};
