import type { Guide } from "../types";

export const gettingStarted: Guide = {
  slug: "getting-started",
  title: "Getting started and HubSpot sync",
  summary: "Connect HubSpot, run the first sync, and confirm the settings that every other page depends on.",
  keywords: ["onboarding", "hubspot", "sync", "oauth", "first time", "setup", "fiscal year", "currency"],
  openLinks: [
    { label: "Open the onboarding wizard", href: "/onboarding" },
    { label: "Open Integrations in Settings", href: "/settings#integrations" },
    { label: "Open General in Settings", href: "/settings#general" },
  ],
  pages: ["/onboarding", "/setup", "/metric-setup"],
  related: ["settings", "forecasting", "data-and-datasets"],
  sections: [
    {
      id: "purpose",
      heading: "What this guide covers",
      blocks: [
        {
          type: "paragraph",
          text: "RevOps OS reads a local copy of your HubSpot records, so nothing in the app shows data until HubSpot is connected and a first sync has finished. This guide lists the setup steps in the order they should be done.",
        },
        {
          type: "note",
          text: "Every page reads from the local copy and never queries HubSpot live. A page is only as current as the last sync, and the sync freshness bar at the top of each page shows when that was.",
        },
      ],
    },
    {
      id: "first-time-setup",
      heading: "Completing the first-time setup",
      blocks: [
        {
          type: "steps",
          items: [
            "Open the [onboarding wizard](/onboarding). It has four steps: Welcome, Connect HubSpot, Configure Pipeline and Select Metrics. Each step in the progress bar can be reopened later.",
            "If the wizard asks for HubSpot app credentials, enter the Client ID and Client Secret of your HubSpot app on the [HubSpot app setup page](/setup), then connect. The first account to finish the HubSpot connection becomes the organization's admin.",
            "Open the Sync Status section in [Integrations](/settings#integrations) and choose Sync All Now. Wait until each object type shows a recent last-sync time before trusting any number.",
            "In [General](/settings#general), set the fiscal year start month and the default currency. Quarter boundaries on Forecast, Goals and Rev Rec use the fiscal year start month.",
            "Open [Field Mapping](/forecast/field-mapping) and confirm that Deal Amount, ARR, Close Date, Stage and Pipeline map to the HubSpot properties your portal actually uses. The defaults are the standard HubSpot property names.",
            "Add quotas in [Quota Management](/settings#quotas) so that pipeline coverage and attainment have a denominator.",
          ],
        },
      ],
    },
    {
      id: "sync",
      heading: "How the sync behaves",
      blocks: [
        {
          type: "list",
          items: [
            "Sync All Now pulls every enabled object type. Scheduled syncs run from the scheduler described in the [automation guide](/help/automation-and-alerts).",
            "If you change which properties are synced in Integrations, run a sync again before relying on any page that needs the new properties. Attribution and Rev Rec are the most common cases.",
            "An empty page usually means one of three things: no sync has run, a filter excludes everything, or a setup step is missing. The page says which one it is, and an error is never shown as an empty state.",
          ],
        },
      ],
    },
    {
      id: "retired-metric-setup",
      heading: "The retired Metric Setup wizard",
      blocks: [
        {
          type: "paragraph",
          text: "The [Metric Setup page](/metric-setup) no longer contains a wizard. Its field mappings were never read by any calculation, so the page now points to the two places that do control the HubSpot fields in use: Field Mapping under Forecast and the ARR configuration in General settings.",
        },
      ],
    },
    {
      id: "next",
      heading: "Where to go after the first sync",
      blocks: [
        {
          type: "list",
          items: [
            "Read the [pipeline guide](/help/pipeline) and open the [Pipeline page](/pipeline) to see the first metrics.",
            "Read the [settings guide](/help/settings) to review roles, notifications and the other organization-wide options.",
            "Read the [global date range guide](/help/date-context) before comparing numbers between pages.",
          ],
        },
      ],
    },
  ],
};
