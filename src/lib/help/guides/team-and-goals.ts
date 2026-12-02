import type { Guide } from "../types";

export const teamAndGoals: Guide = {
  slug: "team-and-goals",
  title: "Team performance, quotas and goals",
  summary: "Compare reps, read quota attainment, set goals and review activity.",
  keywords: ["team", "rep", "quota", "attainment", "ramp", "goals", "activity", "scorecard", "coverage"],
  openLinks: [
    { label: "Open the Team page", href: "/team" },
    { label: "Add a quota in Settings", href: "/settings#quotas" },
    { label: "Open the Goals page", href: "/goals" },
    { label: "Open the Activity page", href: "/activity" },
  ],
  pages: ["/team", "/goals", "/activity"],
  related: ["pipeline", "settings", "forecasting"],
  sections: [
    {
      id: "team",
      heading: "Comparing reps on the Team page",
      blocks: [
        {
          type: "paragraph",
          text: "The [Team page](/team) has two tabs. The Pipeline tab shows pipeline value by rep as a bar chart and a performance table with rank, pipeline value, deal count and average deal size. Rank is computed once from pipeline value in descending order, which is why the table has no sortable columns. The Attainment tab shows rolling four-quarter quota attainment per rep.",
        },
        {
          type: "steps",
          items: [
            "Open the [Team page](/team) and stay on the Pipeline tab for a first comparison.",
            "Select a rep in the chart or the table to open that rep's detail page with open deals, an activity summary, the most engaged deals and attainment history.",
            "Switch to the Attainment tab to see each rep against quota.",
          ],
        },
      ],
    },
    {
      id: "quotas",
      heading: "Adding quotas and ramp schedules",
      blocks: [
        {
          type: "steps",
          items: [
            "Open [Quota Management](/settings#quotas) in Settings.",
            "Choose a cadence of Yearly, Quarterly or Monthly.",
            "Enter the team quota and the quota for each rep for each period.",
            "For a new rep, enter a ramp: either the linear ramp months and current ramp month, or a step schedule together with the rep's start date.",
          ],
        },
        {
          type: "definitions",
          items: [
            { term: "Linear ramp", text: "Effective quota equals total quota times the current ramp month divided by the ramp months. The current ramp month is a counter that someone must advance." },
            { term: "Step schedule", text: "A list of month and percent-of-quota steps. The ramp month is derived from the rep's start date. It only applies when both the schedule and the start date are set; otherwise the linear ramp is used." },
            { term: "Attainment", text: "Actual results compared with quota over a rolling lookback window. Attainment is a performance measure and does not calculate commission or payouts." },
          ],
        },
        {
          type: "paragraph",
          text: "Quota data also feeds pipeline coverage on the [Pipeline page](/pipeline) and the remaining amount on the [Forecast page](/forecast).",
        },
      ],
    },
    {
      id: "goals",
      heading: "Creating goals",
      blocks: [
        {
          type: "paragraph",
          text: "On the [Goals page](/goals) you set a target for the team or for one owner over a monthly, quarterly or annual period and track live progress. Set the owner when you want to track one rep; a goal with no owner is team-wide.",
        },
        {
          type: "definitions",
          items: [
            { term: "Revenue", text: "Sum of the amount on deals closed-won in the period." },
            { term: "Pipeline", text: "Sum of the amount on open deals closing in the period." },
            { term: "New Deals Created", text: "Count of deals created in the period." },
            { term: "New Contacts Created", text: "Count of contacts created in the period. Calendar meetings are not tracked, so a goal cannot count meetings." },
          ],
        },
      ],
    },
    {
      id: "activity",
      heading: "Reviewing activity",
      blocks: [
        {
          type: "paragraph",
          text: "The [Activity page](/activity) shows the volume of calls, meetings and notes, the deals with the most engagement and the cold deals. The rep detail pages on the Team page use the same data, so the numbers match.",
        },
      ],
    },
  ],
};
