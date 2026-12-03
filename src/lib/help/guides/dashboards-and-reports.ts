import type { Guide } from "../types";

export const dashboardsAndReports: Guide = {
  slug: "dashboards-and-reports",
  title: "Dashboards and reports",
  summary: "Open premade dashboards, build your own from datasets, use meeting presets and run saved reports.",
  keywords: ["dashboard", "widget", "preset", "1:1 prep", "forecast call", "board pack", "report", "pivot", "csv", "schedule", "guided metrics", "metric"],
  openLinks: [
    { label: "Open All dashboards", href: "/dashboards" },
    { label: "Open the Reports page", href: "/reports" },
    { label: "Open Scheduled Reports in Settings", href: "/settings#schedules" },
  ],
  pages: ["/dashboards", "/reports"],
  related: ["data-and-datasets", "pipeline", "settings"],
  sections: [
    {
      id: "dashboards",
      heading: "Working with dashboards",
      blocks: [
        {
          type: "paragraph",
          text: "The [All dashboards page](/dashboards) lists the premade dashboards, the ones you created and the custom ones created by other people. The same groups appear in the Dashboards flyout of the left menu. A dashboard is a grid of widgets, and each widget reads from a dataset that a recipe produces.",
        },
        {
          type: "steps",
          items: [
            "Open [All dashboards](/dashboards) and select a dashboard to view it.",
            "To start from a meeting layout, choose a preset: 1:1 Prep (pipeline summary, at-risk deals and recent changes), Forecast Call (forecast methods, quarter progression and pipeline movement) or Board Pack (revenue summary, quarter progression and ARR movement).",
            "To build your own, create a dashboard, add widgets and bind each widget to a dataset. Create the dataset first in [Recipes](/recipes) if it does not exist yet.",
            "Use the CSV download on a widget to export the rows behind it.",
          ],
        },
        {
          type: "list",
          items: [
            "The widget preview uses the same aggregation as the rendered widget, so the preview matches what you save.",
            "A Pivot Table widget is a quick way to slice data once, without saving a recipe for a single question.",
            "A widget bound to a deleted dataset shows a message that the dataset was deleted, not an empty chart. A truncated dataset shows a truncation badge.",
          ],
        },
        {
          type: "paragraph",
          text: "When the Quoting module is on and you have access, the top of the dashboards list also shows a quote widget. See the [quoting guide](/help/quoting).",
        },
      ],
    },
    {
      id: "guided-metrics",
      heading: "Setting up a report with Guided metrics",
      blocks: [
        {
          type: "paragraph",
          text: "[Guided metrics](/reports/guided) is the plain-English way to build a report. It starts from what you want to understand, asks two or three short questions, and suggests metrics your data can answer. It covers about 200 report types across pipeline, revenue and retention, marketing and activity, and forecast and data quality.",
        },
        {
          type: "steps",
          items: [
            "Open [Reports](/reports) and choose Guided metrics, or search for a metric by name (for example win rate by rep).",
            "Pick a goal such as Are we going to hit our number?, then answer the questions about focus, how to see it and the period.",
            "Each suggestion is Ready, Needs a quick answer, or Unavailable. Unavailable says what to connect or sync. A quick answer (which pipeline, who owns deals, which deal types are renewals) is saved to your settings so other reports reuse it.",
            "Adjust the breakdown, time window and definitions while the preview runs on your real data, then save it as a report, add it to a dashboard, or both.",
            "To change a saved guided report later, open it in Reports and choose Edit answers.",
          ],
        },
        {
          type: "list",
          items: [
            "Each metric shows how it is counted under the preview and on the saved report.",
            "Quarters and years follow your fiscal year from Settings.",
            "Viewers can preview metrics; managers and admins can save them.",
            "From a dashboard in edit mode, Add a guided metric opens the guide and puts the result on that dashboard.",
          ],
        },
      ],
    },
    {
      id: "reports",
      heading: "Running and scheduling reports",
      blocks: [
        {
          type: "steps",
          items: [
            "Open the [Reports page](/reports).",
            "Create a report from a recipe or from a pre-built analytics configuration, and choose whether it renders as a table, a chart or both.",
            "Choose Save and Run Now, or open a saved report and choose Run. The run history for the report is listed on its page.",
            "To email a report or dashboard on a schedule, add it in [Scheduled Reports](/settings#schedules).",
          ],
        },
        {
          type: "paragraph",
          text: "Reports are stored in the database and run real queries. An empty report means the query returned no rows, so check the filters and the last sync rather than the report itself.",
        },
      ],
    },
  ],
};
