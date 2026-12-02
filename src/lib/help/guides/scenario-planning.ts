import type { Guide } from "../types";

export const scenarioPlanning: Guide = {
  slug: "scenario-planning",
  title: "Forecasting scenarios and what-if planning",
  summary: "Model revenue, ARR, bookings and cash under different assumptions and hiring plans, and lock a plan snapshot.",
  keywords: ["scenario", "assumptions", "staffing", "cash", "compare", "snapshot", "plan", "headcount", "win rate", "baseline"],
  openLinks: [
    { label: "Open the Assumptions tab", href: "/forecast/assumptions" },
    { label: "Open the Staffing tab", href: "/forecast/staffing" },
    { label: "Open the Cash tab", href: "/forecast/cash" },
    { label: "Open the Compare tab", href: "/forecast/compare" },
    { label: "Open Field Mapping", href: "/forecast/field-mapping" },
  ],
  pages: ["/forecast/assumptions", "/forecast/staffing", "/forecast/cash", "/forecast/compare"],
  related: ["forecasting", "revenue-intelligence", "settings"],
  sections: [
    {
      id: "layers",
      heading: "The four layers behind every scenario number",
      blocks: [
        {
          type: "paragraph",
          text: "Switch the Forecast console to Scenarios mode to model hypotheticals. The tabs are Summary, Assumptions, Staffing, Cash, Compare and Field Mapping. Every number is the sum of up to four layers, and the Summary chart shows each one.",
        },
        {
          type: "definitions",
          items: [
            { term: "Contracted", text: "Revenue from deals already closed-won. It contains no modeling assumptions: ARR divided by 12 across the contract's active months." },
            { term: "Pipeline", text: "Revenue from open deals, weighted by the deal's own stage probability, or by the segment win rate when the deal has none. The two are never multiplied together." },
            { term: "Forecasted", text: "A hypothetical projection from the staffing plan and performance assumptions, independent of any real deal." },
            { term: "Cash", text: "When money arrives, based on billing terms and payment schedules, as opposed to when it is booked or recognized." },
          ],
        },
      ],
    },
    {
      id: "setup",
      heading: "Setting up a scenario",
      blocks: [
        {
          type: "steps",
          items: [
            "Confirm [Field Mapping](/forecast/field-mapping). Every unmapped field resolves to zero or blank for every deal, so this comes first.",
            "Create a scenario from the scenario menu. It is seeded with default assumptions for every market segment, and the first scenario becomes the baseline.",
            "On [Assumptions](/forecast/assumptions), enter for each segment the win rate, average deal size, average ARR, time to close and net revenue retention, plus the deals per month for each role.",
            "On [Staffing](/forecast/staffing), enter net hires or terminations for each role, market and month. Enter +2 for two hires in that month, not a running total. A hire is 0 percent productive in the month of hire, 50 percent in the next month and 100 percent after that.",
            "Open [Cash](/forecast/cash) to see when money lands, split into contracted, pipeline renewal and pipeline new business.",
          ],
        },
        {
          type: "note",
          text: "The Forecasted layer is headcount times deals per month, so a scenario with no staffing plan forecasts nothing. New deal cohorts are only generated inside the 24-month staffing window.",
        },
      ],
    },
    {
      id: "compare",
      heading: "Comparing scenarios and locking a plan",
      blocks: [
        {
          type: "list",
          items: [
            "[Compare](/forecast/compare) has two modes. Scenario against scenario shows 2 or 3 scenarios side by side with a difference and an assumptions table, and a bridge that attributes the gap to win rate, average ARR, average service revenue, time to close and net revenue retention in that fixed order. Live against snapshot compares a scenario with its own locked snapshot.",
            "Because the bridge swaps assumptions in a fixed order, treat it as directionally right when several assumptions interact.",
            "Lock as Plan Snapshot in the scenario menu freezes the assumptions, staffing, targets and computed output into a labeled record that cannot be edited. Nothing locks a plan automatically.",
            "Cloning copies assumptions, staffing and targets into a new scenario. Archiving removes a scenario from active use and keeps its history.",
          ],
        },
        {
          type: "paragraph",
          text: "The summary chart on the [Forecast page](/forecast) can be clicked on the Contracted and Pipeline layers to see the deals behind a month. The Forecasted layer has no deals behind it, so it has no drill-down.",
        },
      ],
    },
  ],
};
