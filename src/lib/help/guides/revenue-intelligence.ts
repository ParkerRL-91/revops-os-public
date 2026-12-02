import type { Guide } from "../types";

export const revenueIntelligence: Guide = {
  slug: "revenue-intelligence",
  title: "Revenue Intelligence and account health",
  summary: "Read net and gross revenue retention, test what-if overrides, and triage accounts by ARR change.",
  keywords: ["nrr", "grr", "retention", "cohort", "account health", "churn", "expansion", "renewal", "what-if"],
  openLinks: [
    { label: "Open the Rev Intelligence page", href: "/revenue-intelligence" },
    { label: "Open the Accounts page", href: "/account-health" },
  ],
  pages: ["/revenue-intelligence", "/account-health"],
  related: ["billing-and-revenue", "analytics-and-funnel", "forecasting"],
  sections: [
    {
      id: "revenue-intelligence",
      heading: "What the Rev Intelligence page combines",
      blocks: [
        {
          type: "paragraph",
          text: "The [Rev Intelligence page](/revenue-intelligence) assembles a pipeline summary, a revenue recognition projection, a renewal projection and a cash projection into one view, together with net revenue retention (NRR), gross revenue retention (GRR) and cohort retention. It needs synced deals and says so instead of showing zeros when there are none.",
        },
        {
          type: "definitions",
          items: [
            { term: "Cohort window", text: "NRR and GRR are measured over a window of 3, 6 or 12 months, and the default is 12. The cohort is every account with ARR above zero at the start of the window." },
            { term: "Win rate override", text: "Replaces the overall win rate for open deals, from 0 to 100. Leave it unset to use actual results." },
            { term: "Per-stage win rate override", text: "Replaces the probability for one stage." },
            { term: "Velocity multiplier", text: "Speeds up or slows down deal progression and moves close dates. A value of 0.5 is half speed and 2 is double speed." },
          ],
        },
        {
          type: "note",
          text: "With no overrides and a velocity of 1, the page shows actuals. These overrides are separate from the scenarios in the Forecast console. See the [scenario planning guide](/help/scenario-planning) for those.",
        },
        {
          type: "paragraph",
          text: "When contracted revenue is projected forward, NRR compounds at each renewal cycle. A small error in the NRR assumption grows with every cycle, so treat long projections with caution.",
        },
      ],
    },
    {
      id: "accounts",
      heading: "Triaging accounts on the Accounts page",
      blocks: [
        {
          type: "steps",
          items: [
            "Open the [Accounts page](/account-health). It lists one row per account, sorted by health score from lowest to highest, so the accounts in most trouble come first.",
            "Select one of the five status cards above the table to filter the list to that status.",
            "Compare starting ARR, current ARR and the ARR change on a row, then open the account in HubSpot to act on it.",
          ],
        },
        {
          type: "definitions",
          items: [
            { term: "Expansion", text: "Current ARR is higher than starting ARR. The health score runs from 60 to 100, with full credit at twice the starting ARR." },
            { term: "Retained", text: "Current ARR equals starting ARR. The health score is 60." },
            { term: "Contraction", text: "Current ARR is above zero but below starting ARR. The health score runs from 10 to 60." },
            { term: "Pending renewal", text: "Current ARR is zero or less and an open deal exists. The health score is 50." },
            { term: "Churned", text: "Current ARR is zero or less and no open deal exists. The health score is 0." },
          ],
        },
        {
          type: "paragraph",
          text: "The health score is a sort key built on the same ARR classification that NRR uses. It is not an independent risk model. The page reads HubSpot's recurring billing start date, term, closed-won flag and company id directly, so there is no setup step. An empty list means missing data or no closed-won history.",
        },
      ],
    },
  ],
};
