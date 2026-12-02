import type { Guide } from "../types";

export const settings: Guide = {
  slug: "settings",
  title: "Settings: where each option lives",
  summary: "Find the right Settings tab for quotas, forecasting rules, data quality, notifications, modules and the rest.",
  keywords: ["settings", "quotas", "integrations", "general", "arr", "forecasting", "bookings", "metrics", "segments", "schedules", "role views", "feature flags", "modules", "configuration"],
  openLinks: [
    { label: "Open Settings", href: "/settings" },
    { label: "Add a quota in Settings", href: "/settings#quotas" },
    { label: "Open Integrations in Settings", href: "/settings#integrations" },
    { label: "Open Forecasting in Settings", href: "/settings#forecasting" },
    { label: "Open Modules in Settings", href: "/settings#modules" },
  ],
  pages: ["/settings"],
  related: ["admin-and-users", "getting-started", "team-and-goals", "quoting"],
  sections: [
    {
      id: "how-it-works",
      heading: "How Settings is organized",
      blocks: [
        {
          type: "paragraph",
          text: "The [Settings page](/settings) groups its tabs under four headings. Each tab has its own address ending in a hash, such as /settings#quotas, so you can link directly to one. Almost every calculation rule in RevOps OS can be overridden per organization here. An organization that has not changed a setting behaves exactly like the built-in default, and changing a setting changes numbers that people may already be reporting.",
        },
        {
          type: "note",
          text: "Every settings change is written to the [Audit Log](/audit) with the values before and after. Use the log when a number moved and you need to find out why.",
        },
      ],
    },
    {
      id: "tabs",
      heading: "What each tab controls",
      blocks: [
        {
          type: "definitions",
          items: [
            { term: "Organization: General", text: "[General](/settings#general) holds the organization settings, including the fiscal year start month and default currency, and the ARR calculation configuration." },
            { term: "Organization: Security", text: "[Security](/settings#security) holds team member roles and user types, field visibility rules and API keys. See the [admin and users guide](/help/admin-and-users)." },
            { term: "Organization: Notifications", text: "[Notifications](/settings#notifications) holds your event-by-channel preferences and quiet hours, and the organization Slack and email transport." },
            { term: "Organization: Feature Flags", text: "[Feature Flags](/settings#feature-flags) holds feature toggles." },
            { term: "Organization: Modules", text: "[Modules](/settings#modules) switches the RevOps, GTM and Quoting modules on or off for the organization, and holds the Quoting pricing options." },
            { term: "Data and Integrations: Integrations", text: "[Integrations](/settings#integrations) holds the HubSpot connection, the synced properties and Sync Status with Sync All Now." },
            { term: "Data and Integrations: Data Quality", text: "[Data Quality](/settings#data-quality) sets the enabled state, severity and weight for each check category." },
            { term: "Data and Integrations: Segmentation", text: "[Segmentation](/settings#segments) defines reusable segments." },
            { term: "Revenue Model: Forecasting", text: "[Forecasting](/settings#forecasting) selects which forecast methods are enabled, their weights and the confidence thresholds." },
            { term: "Revenue Model: Bookings", text: "[Bookings](/settings#bookings) holds the revenue category classification rules." },
            { term: "Revenue Model: Metrics", text: "[Metrics](/settings#metrics) holds the metric registry and custom metric definitions." },
            { term: "Revenue Model: Quota Management", text: "[Quota Management](/settings#quotas) holds team and per-rep quotas and ramp schedules." },
            { term: "Reporting and Views: Scheduled Reports", text: "[Scheduled Reports](/settings#schedules) schedules the email delivery of reports and dashboards." },
            { term: "Reporting and Views: Role Views", text: "[Role Views](/settings#role-views) chooses which pages each role can see." },
          ],
        },
        {
          type: "paragraph",
          text: "When the Quoting module is on, an extra Quoting group appears in the settings menu. The [quoting guide](/help/quoting) lists those pages.",
        },
      ],
    },
    {
      id: "quota-task",
      heading: "Adding a quota",
      blocks: [
        {
          type: "steps",
          items: [
            "Open [Quota Management](/settings#quotas). If HubSpot is not connected yet, the tab links you to [Integrations](/settings#integrations).",
            "Select Yearly, Quarterly or Monthly as the cadence.",
            "Enter the team quota and each rep's quota for each period, then save.",
            "Open the [Pipeline page](/pipeline) to confirm that pipeline coverage now shows a ratio.",
          ],
        },
      ],
    },
  ],
};
