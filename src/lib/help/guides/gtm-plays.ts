import type { Guide } from "../types";

export const gtmPlays: Guide = {
  slug: "gtm-plays",
  title: "Go to market plays, lists and signals",
  summary: "Derive a profile from won deals, run a play to find new accounts, and monitor lists for buying signals within a credit budget.",
  keywords: ["gtm", "play", "run", "list", "signal", "monitor", "apollo", "credits", "suppression", "enrichment", "buyer moves"],
  openLinks: [
    { label: "Open Plays", href: "/gtm/plays" },
    { label: "Create a new play", href: "/gtm/plays/new" },
    { label: "Open Runs", href: "/gtm/runs" },
    { label: "Open Lists", href: "/gtm/lists" },
    { label: "Open Signals", href: "/gtm/signals" },
    { label: "Open the monitoring Reports", href: "/gtm/reports" },
    { label: "Open Sources and credits", href: "/gtm/sources" },
    { label: "Open Modules in Settings", href: "/settings#modules" },
  ],
  pages: ["/gtm"],
  related: ["automation-and-alerts", "settings", "pipeline"],
  sections: [
    {
      id: "purpose",
      heading: "What the go to market workspace is for",
      blocks: [
        {
          type: "paragraph",
          text: "The revenue pages describe the pipeline you already have. The go to market workspace helps you find accounts that should be in it. It has its own sidebar with six pages: Plays, Runs, Lists, Signals, Reports and Sources and credits. A link at the bottom of that sidebar returns you to the revenue workspace. The workspace only appears when the GTM module is switched on in [Modules settings](/settings#modules).",
        },
        {
          type: "note",
          text: "This workspace can spend Apollo credits. Each paid step shows its maximum cost and waits for your confirmation before anything is spent.",
        },
      ],
    },
    {
      id: "connect",
      heading: "Connecting a data source",
      blocks: [
        {
          type: "steps",
          items: [
            "Open [Sources and credits](/gtm/sources) and connect Apollo with your API key.",
            "Review the credit controls on the same page, including the monthly cap. Until a source is connected, plays can be written and saved, but no run can discover accounts.",
          ],
        },
      ],
    },
    {
      id: "plays",
      heading: "Creating and running a play",
      blocks: [
        {
          type: "steps",
          items: [
            "Open [Plays](/gtm/plays) and choose to create a play, or go directly to the [new play page](/gtm/plays/new).",
            "Pick the won deals to learn from, or paste their HubSpot deal IDs, and choose Derive the profile. This reads HubSpot only and uses no credits. Three or more deals give a profile worth trusting, and fewer deals still work with a warning.",
            "Set the suppression rules: existing customers, accounts with an open deal, anything already in HubSpot, accounts owned by another rep, and the wait in days after a loss or after an account was last surfaced.",
            "Set which job titles to target and how many people to find per account, and the most accounts per run. Give the play a name and a lawful basis note, then save it.",
            "Choose Run this play on the Plays page. The dialog shows the most the search can cost and the credits left this month. Confirm to start the run.",
            "Open the run from [Runs](/gtm/runs), review the accounts, and add the accepted accounts to a list. Enrichment is priced and confirmed separately, after you have seen the accounts.",
          ],
        },
        {
          type: "paragraph",
          text: "Company search costs one credit for each page of up to 100 results that returns at least one company, and a page with no results is not billed. Accounts that match your suppression rules are removed before anyone can pay to enrich them.",
        },
      ],
    },
    {
      id: "lists-signals",
      heading: "Using lists, monitors and signals",
      blocks: [
        {
          type: "list",
          items: [
            "[Lists](/gtm/lists) hold accounts or people. Add members from HubSpot filters, a CSV file, an accepted run or by hand. Adding members never spends credits, and people are stored only as references to HubSpot contacts.",
            "A monitor on an account list looks for new people with the titles you choose. A monitor on a people list looks for job changes. The first check records a baseline and raises no signals; later checks report only differences.",
            "The buyer monitor builds a people list from the contacts on your won deals so you can see when a past buyer changes employer.",
            "[Signals](/gtm/signals) is the inbox of what the monitors found. Filter by type, monitor, owner or status. Managers and admins can add a signal to a list, dismiss it with a reason, or reveal a work email after an explicit confirmation of the credit cost.",
            "The monitoring [Reports page](/gtm/reports) shows the last 12 weeks of monitoring activity and credit use.",
          ],
        },
        {
          type: "paragraph",
          text: "Signal alerts follow each person's preferences in [Notifications settings](/settings#notifications). See the [automation and alerts guide](/help/automation-and-alerts).",
        },
      ],
    },
  ],
};
