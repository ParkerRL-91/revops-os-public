import type { Guide } from "../types";

export const dashboardsAndReports: Guide = {
  slug: "dashboards-and-reports",
  title: "Dashboards and reports",
  summary: "Open premade dashboards, build your own from datasets, use meeting presets and run saved reports.",
  keywords: ["dashboard", "widget", "preset", "1:1 prep", "forecast call", "board pack", "report", "pivot", "csv", "schedule"],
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
