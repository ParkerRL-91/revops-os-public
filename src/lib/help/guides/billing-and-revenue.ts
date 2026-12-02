import type { Guide } from "../types";

export const billingAndRevenue: Guide = {
  slug: "billing-and-revenue",
  title: "Billing, revenue recognition and subscriptions",
  summary: "Understand how recognition schedules, ARR and subscriptions are derived from closed-won deals and line items.",
  keywords: ["rev rec", "revenue recognition", "arr", "mrr", "subscriptions", "products", "line items", "straight line", "proration", "renewal"],
  openLinks: [
    { label: "Open the Rev Rec page", href: "/rev-rec" },
    { label: "Open the Subscriptions page", href: "/subscriptions" },
    { label: "Open the Products page", href: "/products" },
    { label: "Open Bookings in Settings", href: "/settings#bookings" },
    { label: "Open General in Settings for the ARR configuration", href: "/settings#general" },
  ],
  pages: ["/rev-rec", "/subscriptions", "/products"],
  related: ["revenue-intelligence", "settings", "forecasting"],
  sections: [
    {
      id: "rev-rec",
      heading: "How revenue recognition schedules are built",
      blocks: [
        {
          type: "paragraph",
          text: "The [Rev Rec page](/rev-rec) builds one recognition schedule for each line item on a closed-won deal. A deal with no line items gets one schedule from the deal amount over one month. Deal and line item links come from the synced association table, so missing line items point to the sync.",
        },
        {
          type: "definitions",
          items: [
            { term: "Amount", text: "The line item amount." },
            { term: "Start date", text: "The recurring billing start date, then the first of the month after the deal close date, then the close date itself when the billing date cannot be read." },
            { term: "Duration", text: "The term in months, then the recurring billing period (for example P12M), then one month." },
            { term: "Method", text: "Straight line by default. Front loaded, back loaded and named custom curves are also available. A custom curve's length replaces the term, so a 24-weight curve produces 24 months." },
          ],
        },
        {
          type: "steps",
          items: [
            "Set the default method, policies, term rules, start basis, proration and rounding in the revenue recognition configuration (admin only).",
            "Regenerate the schedules on the [Rev Rec page](/rev-rec). A configuration change does not recompute existing schedules by itself.",
            "Check the ARR configuration in [General settings](/settings#general) before using the numbers in board reporting: it controls which pipelines and deal types count, the ARR method, term inference and when the active window starts.",
          ],
        },
        {
          type: "note",
          text: "Rev Rec does not inherit the ARR configuration's start basis. Changing the ARR settings never moves recognition numbers on its own.",
        },
      ],
    },
    {
      id: "arr",
      heading: "How ARR is calculated",
      blocks: [
        {
          type: "paragraph",
          text: "For each deal, ARR is the HubSpot ARR field multiplied by the exchange rate when that field is present. Otherwise it is the amount multiplied by the exchange rate, divided by the term in months (at least 1), and multiplied by 12. Starting ARR counts only the most recent closed-won deal for each company, so renewals are not counted twice. Revenue recognition and ARR answer different questions and do not have to tie.",
        },
        {
          type: "paragraph",
          text: "Closed-won bookings are classified by the rules in [Bookings settings](/settings#bookings), which decide how new, renewal and expansion revenue are labeled.",
        },
      ],
    },
    {
      id: "subscriptions",
      heading: "Using Subscriptions and Products",
      blocks: [
        {
          type: "list",
          items: [
            "The [Subscriptions page](/subscriptions) tracks recurring revenue by product with MRR from its own engine. Use it to see what is recurring, what is due for renewal and what is at risk. Subscriptions are derived from closed-won deals with recurring line items, so an empty page means no such deals exist yet.",
            "The [Products page](/products) is a read-only view of the products synced from HubSpot. If it is empty, products are not part of the sync. Pricing for quotes is managed separately; see the [quoting guide](/help/quoting).",
          ],
        },
      ],
    },
  ],
};
