import type { Guide } from "../types";

export const analyticsAndFunnel: Guide = {
  slug: "analytics-and-funnel",
  title: "Analytics, Funnel and Attribution",
  summary: "Read ARR movement, stage conversion and the marketing sources behind pipeline.",
  keywords: ["arr movement", "expansion", "contraction", "churn", "reactivation", "funnel", "conversion", "attribution", "first touch", "last touch", "linear", "time decay", "win rate"],
  openLinks: [
    { label: "Open the Analytics page", href: "/analytics" },
    { label: "Open the Funnel page", href: "/funnel" },
    { label: "Open the Attribution page", href: "/attribution" },
  ],
  pages: ["/analytics", "/funnel", "/attribution"],
  related: ["pipeline", "revenue-intelligence", "data-and-datasets"],
  sections: [
    {
      id: "analytics",
      heading: "Reading the Analytics page",
      blocks: [
        {
          type: "paragraph",
          text: "The [Analytics page](/analytics) covers revenue results rather than individual deals. It includes ARR movement, quarter progression, weekly pipeline movement, monthly ARR movement and a feed of recent changes. A filter bar sets the deal status (All Deals, Open Only or Closed Only), the close date range and other filters.",
        },
        {
          type: "steps",
          items: [
            "Open the [Analytics page](/analytics).",
            "Set the close date range in the filter bar. This page has its own date pickers and does not follow the global date range.",
            "Read the ARR Movement (Monthly) section to see how new, expanded, reactivated, contracted and churned ARR add up to the net change.",
            "Use the [Pipeline page](/pipeline) when you need the individual deals behind a number.",
          ],
        },
        {
          type: "definitions",
          items: [
            { term: "New", text: "A closed-won deal for a company that has no earlier closed deal." },
            { term: "Expansion", text: "A closed-won deal whose previous deal was also closed-won and whose ARR is higher. Only the increase is counted." },
            { term: "Contraction", text: "A closed-won deal whose previous deal was also closed-won and whose ARR is lower. Only the decrease is counted." },
            { term: "Reactivation", text: "A closed-won deal for a company whose most recent earlier deal was closed-lost." },
            { term: "Churn", text: "A closed-lost deal for a company that has an earlier closed-won deal. The amount is the ARR of the lost deal, not the ARR of the earlier won deal, so it will not match a finance-grade churn figure exactly." },
            { term: "Net change", text: "New plus expansion plus reactivation, minus contraction, minus churn." },
          ],
        },
      ],
    },
    {
      id: "funnel",
      heading: "Reading stage conversion on the Funnel page",
      blocks: [
        {
          type: "paragraph",
          text: "The [Funnel page](/funnel) shows conversion between the stages of one pipeline. It needs the sync to have detected your pipelines. If the pipeline selector is empty, run a sync from [Integrations](/settings#integrations) first. The Funnel tab on the [Pipeline page](/pipeline) shows the same idea for the deals currently filtered there.",
        },
      ],
    },
    {
      id: "attribution",
      heading: "Reading the Attribution page",
      blocks: [
        {
          type: "paragraph",
          text: "The [Attribution page](/attribution) reports which marketing sources and campaigns produced pipeline and revenue, using properties that are already in your sync. It needs the deal source, last source and campaign properties, and the contact campaign properties, to be included in the synced property set.",
        },
        {
          type: "definitions",
          items: [
            { term: "First touch", text: "Gives all credit to the first source that touched the deal." },
            { term: "Last touch", text: "Gives all credit to the most recent source before close." },
            { term: "Linear", text: "Splits credit evenly across all touches." },
            { term: "Time decay", text: "Weights credit toward touches closer to the close date." },
          ],
        },
        {
          type: "list",
          items: [
            "Choose one model and keep it for the whole reporting period. Switching models mid-quarter changes the numbers without any change in buyer behavior.",
            "A deal with no recorded source cannot be attributed and drops out of the model. Run the [Data Quality page](/data-quality) to find those deals.",
            "If the page is empty but you have deals, open [Integrations](/settings#integrations) and confirm that the source and campaign properties are in the synced set.",
          ],
        },
      ],
    },
  ],
};
