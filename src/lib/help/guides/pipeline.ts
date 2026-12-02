import type { Guide } from "../types";

export const pipeline: Guide = {
  slug: "pipeline",
  title: "The Pipeline page and its tabs",
  summary: "Read pipeline health, find at-risk deals, and understand what each of the nine tabs measures.",
  keywords: ["waterfall", "funnel", "risks", "movement", "stage velocity", "slipping", "deal health", "prioritization", "weighted pipeline", "coverage", "stale"],
  openLinks: [
    { label: "Open the Pipeline page", href: "/pipeline" },
    { label: "Add a quota in Settings", href: "/settings#quotas" },
    { label: "Open the Funnel page", href: "/funnel" },
  ],
  pages: ["/pipeline"],
  related: ["analytics-and-funnel", "forecasting", "date-context", "settings"],
  sections: [
    {
      id: "purpose",
      heading: "What the Pipeline page answers",
      blocks: [
        {
          type: "paragraph",
          text: "The [Pipeline page](/pipeline) shows whether the pipeline is healthy and which deals need attention. It opens on a row of metric cards above nine tabs, and a single filter bar drives all of them, so a filtered view is consistent across every chart and table.",
        },
        {
          type: "paragraph",
          text: "The filter bar holds a deal status selector (Open Deals, Closed Deals or All Deals), a close date range, a create date range, a pipeline selector and an owner selector. The page has its own date pickers; the [global date range](/help/date-context) does not change these filters.",
        },
      ],
    },
    {
      id: "tasks",
      heading: "Finding the deals that need attention",
      blocks: [
        {
          type: "steps",
          items: [
            "Open the [Pipeline page](/pipeline) and leave the status on Open Deals.",
            "Pick a pipeline and an owner in the filter bar if you only manage one team.",
            "Open the Risks tab for named problems (stale, slipped, missing close date), then open Deal Health to rank every open deal by a composite score.",
            "Use the HubSpot icon on a row to open the deal in HubSpot. A deal flagged on more than one tab shows a cross-reference note.",
          ],
        },
      ],
    },
    {
      id: "tabs",
      heading: "What each tab shows",
      blocks: [
        {
          type: "definitions",
          items: [
            { term: "Waterfall", text: "Compares the pipeline at the start and end of a date range and splits the change into seven movements: Created, Pulled In, Value Increased, Pushed Out, Value Decreased, Won and Lost. The starting value plus the increases minus the decreases equals the ending value. A weighted toggle multiplies each deal by its probability, and a switch changes the view between value and deal count." },
            { term: "Funnel", text: "Shows stage-to-stage conversion for the filtered deals." },
            { term: "Summary Table", text: "Shows stage-level totals in a grid." },
            { term: "Risks", text: "Lists open deals with a risk flag and totals the stale deals, the deals with a slipped close date and the value at risk. A deal with no stage history is shown with a note and is not counted as stale, because its stage age is unknown." },
            { term: "Movement", text: "Shows one row per week with deals added, won, lost and moved between stages, plus the net value change." },
            { term: "Stage Velocity", text: "Compares the average days deals spend in each stage with a benchmark, and lists stuck deals." },
            { term: "Slipping", text: "Lists deals whose close date was pushed to a later date, with the push history for each deal. Filters set the minimum number of pushes (1, 2, 3 or 5) and how recent the last push was (7, 30 or 90 days, or all)." },
            { term: "Deal Health", text: "Gives each open deal a score from 0 to 100 built from five weighted factors." },
            { term: "Prioritization", text: "Plots open deals as bubbles with days in stage on the horizontal axis and amount on the vertical axis. Bubble size is the weighted amount (amount times probability). Deals with no stage history cannot be placed and are left out." },
          ],
        },
      ],
    },
    {
      id: "metrics",
      heading: "How the key measures are defined",
      blocks: [
        {
          type: "definitions",
          items: [
            { term: "Weighted pipeline", text: "Amount multiplied by probability. Probability comes from the HubSpot deal stage probability and falls back to the forecast probability when the stage probability is missing. Both are stored on a 0 to 100 scale." },
            { term: "Pipeline coverage", text: "Weighted pipeline divided by quota. It needs quotas, which you add in [Quota Management](/settings#quotas). With no quota there is no denominator and no ratio." },
            { term: "Stage benchmark", text: "The 12-month rolling average days in each stage for your organization." },
            { term: "Slow and Stuck", text: "A stage is Slow when its average is more than 1.2 times the benchmark and Stuck when it is more than 1.5 times the benchmark. A deal is listed as stuck when its days in the current stage exceed 1.5 times the stage average." },
            { term: "Stale (Risks tab)", text: "A deal is stale when its days in stage exceed 1.5 times the stage benchmark. When a stage has no benchmark yet the threshold is 14 days." },
            { term: "Slipped close date", text: "A push is a close date changed to a later date. Several changes on the same calendar day count as one push. Moving a close date earlier is a pull-in and is not a slip." },
          ],
        },
      ],
    },
    {
      id: "deal-health",
      heading: "How the Deal Health score is built",
      blocks: [
        {
          type: "paragraph",
          text: "The score is the sum of five weighted factors. A score of 70 or more is green, 40 to 69 is amber and below 40 is red. Use it to rank attention rather than as a win probability.",
        },
        {
          type: "definitions",
          items: [
            { term: "Stage Age (25 percent)", text: "Scores 100 when days in stage are at or below the benchmark and falls in a straight line to 0 at three times the benchmark. A deal with no stage history scores a neutral 50." },
            { term: "Activity Recency (25 percent)", text: "Scores 100 for activity within 7 days, 75 within 14, 50 within 21, 25 within 30, and falls to 0 at 45 days." },
            { term: "Close Date Stability (20 percent)", text: "Scores 100 with no pushes, 75 with one, 50 with two, 25 with three and 0 with four or more." },
            { term: "Contact Engagement (20 percent)", text: "Scores 100 with three or more associated contacts, 75 with two, 50 with one and 25 with none." },
            { term: "Stage Momentum (10 percent)", text: "Scores 100 for forward movement, 50 for no movement and 0 for backward movement." },
          ],
        },
        {
          type: "paragraph",
          text: "Separately, a shared at-risk verdict marks a deal as at risk when any of these apply: it is stale, its close date has passed, it has no close date, its close date was pushed three or more times, or its health score is below 40. Each tab keeps its own lens, and this verdict is the common headline.",
        },
      ],
    },
    {
      id: "troubleshooting",
      heading: "When a number looks wrong",
      blocks: [
        {
          type: "list",
          items: [
            "If weighted pipeline is off by a factor of one hundred, check that deal stage probabilities are stored on a 0 to 100 scale in the sync.",
            "Totals use each deal's exchange rate. If totals look low on a multi-currency portal, confirm that the sync includes the home-currency amount and the exchange rate.",
            "Stage Velocity, Prioritization and Stage Age need stage history. They stay empty until deals have moved through at least one stage after the first sync.",
          ],
        },
        {
          type: "paragraph",
          text: "For revenue movement over time, continue with the [analytics and funnel guide](/help/analytics-and-funnel).",
        },
      ],
    },
  ],
};
