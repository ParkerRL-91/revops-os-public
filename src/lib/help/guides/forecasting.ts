import type { Guide } from "../types";

export const forecasting: Guide = {
  slug: "forecasting",
  title: "Forecast console: forecast mode",
  summary: "Read the blended forecast, collect rep submissions, roll them up by team and check forecast accuracy.",
  keywords: ["forecast", "submissions", "commit", "best case", "team view", "trending", "accuracy", "confidence", "field mapping", "weighted pipeline", "coverage"],
  openLinks: [
    { label: "Open the Forecast summary", href: "/forecast" },
    { label: "Open Submissions", href: "/forecast/submissions" },
    { label: "Open Team View", href: "/forecast/hierarchy" },
    { label: "Open Trending", href: "/forecast/trending" },
    { label: "Open Accuracy", href: "/forecast/accuracy" },
    { label: "Open Field Mapping", href: "/forecast/field-mapping" },
    { label: "Open Forecasting settings", href: "/settings#forecasting" },
  ],
  pages: ["/forecast"],
  related: ["scenario-planning", "team-and-goals", "pipeline", "settings"],
  sections: [
    {
      id: "purpose",
      heading: "What forecast mode answers",
      blocks: [
        {
          type: "paragraph",
          text: "The Forecast console has two modes that share one set of pages. Forecast mode answers what the team will actually close, using the live CRM data. Scenarios mode answers what would happen if assumptions changed, and the [scenario planning guide](/help/scenario-planning) covers it. The tabs in forecast mode are Summary, Submissions, Team View, Trending, Accuracy and Field Mapping.",
        },
      ],
    },
    {
      id: "field-mapping",
      heading: "Confirming Field Mapping first",
      blocks: [
        {
          type: "paragraph",
          text: "[Field Mapping](/forecast/field-mapping) maps five required fields to your HubSpot properties: Deal Amount, ARR, Close Date, Stage and Pipeline. They default to standard HubSpot property names. A portal that uses custom properties must map them here, or the forecast reads zero. If the Summary says there is no forecast data, the usual causes are no sync yet, a mapping that points at a property that does not exist, or a period with no deals.",
        },
      ],
    },
    {
      id: "methods",
      heading: "How the blended forecast and confidence work",
      blocks: [
        {
          type: "definitions",
          items: [
            { term: "Weighted pipeline", text: "Open deals multiplied by their probability." },
            { term: "Scenario model", text: "The modeled output of the active scenario." },
            { term: "Submissions roll-up", text: "What reps actually committed." },
            { term: "Trend projection", text: "The historical trend projected forward." },
            { term: "Blended value", text: "Each enabled method's value, weighted by its configured weight. By default weighted pipeline and the scenario model are enabled. Enable the others and set weights in [Forecasting settings](/settings#forecasting)." },
            { term: "Confidence", text: "High when every pairwise difference between methods is below the high threshold, Medium when below the low threshold, and Low otherwise. It measures how closely the methods agree, not how likely you are to hit the number." },
          ],
        },
      ],
    },
    {
      id: "tasks",
      heading: "Collecting and rolling up submissions",
      blocks: [
        {
          type: "steps",
          items: [
            "Each rep opens [Submissions](/forecast/submissions) and enters a number with a category: Commit for deals that will close, Best Case for deals that could close, and Pipeline for the rest.",
            "A manager can override a rep's submission. The override becomes the effective amount, and the rep's own number is kept so both can be compared.",
            "Open [Team View](/forecast/hierarchy) to see submissions rolled up from rep to team to organization. A rep with no manager assigned does not appear under a team, so check the hierarchy before doubting the totals.",
          ],
        },
      ],
    },
    {
      id: "trending-accuracy",
      heading: "Reading Trending and Accuracy",
      blocks: [
        {
          type: "definitions",
          items: [
            { term: "Direction", text: "Up, down or flat, judged on the last three data points. It reports up or down only when the movement is consistent across them." },
            { term: "Stability", text: "The standard deviation of week-to-week changes as a percentage of the latest value. A lower figure means a steadier forecast." },
            { term: "Percent error", text: "The absolute difference between forecast and actual, divided by the actual, as a percentage." },
            { term: "Accuracy percent", text: "100 minus the percent error, limited to a range of 0 to 100. The direction is reported as over, under or exact." },
            { term: "Coverage health", text: "Red below 2 times coverage, yellow from 2 up to 3 times, and green at 3 times or more." },
          ],
        },
        {
          type: "paragraph",
          text: "[Trending](/forecast/trending) and [Accuracy](/forecast/accuracy) need history. Accuracy compares against recorded forecast snapshots, so a new installation has nothing to measure until the scheduled forecast snapshot job has run for a while.",
        },
      ],
    },
  ],
};
