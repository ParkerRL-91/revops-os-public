import type { Guide } from "../types";

export const dateContext: Guide = {
  slug: "date-context",
  title: "The global date range and page filters",
  summary: "Understand what the date range selector in the top bar does and which pages use their own date filters.",
  keywords: ["date", "date range", "global date", "fiscal quarter", "current quarter", "year to date", "custom range", "filters"],
  openLinks: [
    { label: "Open the Pipeline page", href: "/pipeline" },
    { label: "Open the Analytics page", href: "/analytics" },
    { label: "Open General in Settings to set the fiscal year", href: "/settings#general" },
  ],
  pages: [],
  related: ["pipeline", "analytics-and-funnel", "getting-started"],
  sections: [
    {
      id: "bar",
      heading: "What the date range bar offers",
      blocks: [
        {
          type: "paragraph",
          text: "The bar under the sync freshness bar has a date range selector with five choices: Current Quarter, Last Quarter, Last 12 Months, Year to Date and Custom Range. Quarters follow the fiscal year start month set in [General settings](/settings#general), so a fiscal year that starts in February gives February to April as the first quarter. The choice is remembered in your browser between visits.",
        },
        {
          type: "steps",
          items: [
            "Open the date range selector in the bar at the top of any page.",
            "Choose a preset, or choose Custom Range, enter a start and end date and choose Apply. Apply is disabled when the start date is after the end date.",
            "Read the label next to the selector to confirm the exact dates that were resolved.",
          ],
        },
      ],
    },
    {
      id: "scope",
      heading: "What the date range changes today",
      blocks: [
        {
          type: "paragraph",
          text: "The bar describes itself as the default close date range for deal metrics, with page filters overriding it for that page. In the current version, the pages with date filters, including the [Pipeline page](/pipeline) and the [Analytics page](/analytics), hold their own close date and create date ranges, and they do not read the bar's value. Treat the bar as a shared reference for the period you are working in, and set the date range on each page that has its own picker.",
        },
        {
          type: "note",
          text: "If two pages show different totals, compare their own date filters first, then the deal status filter, and then the time of the last sync.",
        },
      ],
    },
  ],
};
