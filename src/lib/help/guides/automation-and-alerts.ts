import type { Guide } from "../types";

export const automationAndAlerts: Guide = {
  slug: "automation-and-alerts",
  title: "Automation, alerts and notifications",
  summary: "Tell apart the two alerting systems, set up delivery and confirm that scheduled jobs are running.",
  keywords: ["alert", "rule", "notification", "slack", "email", "cooldown", "cron", "scheduler", "digest", "heartbeat"],
  openLinks: [
    { label: "Open the Alerts page", href: "/alerts" },
    { label: "Open the Automation page", href: "/automation" },
    { label: "Open the Notifications page", href: "/notifications" },
    { label: "Open Notifications in Settings", href: "/settings#notifications" },
  ],
  pages: ["/automation", "/alerts", "/notifications"],
  related: ["data-and-datasets", "settings", "gtm-plays"],
  sections: [
    {
      id: "two-systems",
      heading: "The two alerting systems",
      blocks: [
        {
          type: "paragraph",
          text: "RevOps OS has two separate alerting mechanisms, and most missing alerts come from mixing them up.",
        },
        {
          type: "definitions",
          items: [
            { term: "Event detection", text: "A scheduled scan runs for every organization and detects eight event types: new deal, stage change, amount change, close date slip, stale deal, lost deal, forecast deviation and goal target miss. Detection cannot be switched off and its thresholds are built in. What you control is what you personally receive, and through which channel, in [Notifications settings](/settings#notifications) with an event-by-channel matrix and quiet hours. In-app notifications are on by default." },
            { term: "Alert rules", text: "Rules that you write on the [Alerts page](/alerts), with your own conditions and recipients. They are opt-in and none exist by default. A rule that uses the Email channel must list recipients, and both the form and the API refuse to save one without them." },
          ],
        },
      ],
    },
    {
      id: "delivery",
      heading: "Making sure alerts are delivered",
      blocks: [
        {
          type: "steps",
          items: [
            "Open [Notifications settings](/settings#notifications) and enter the organization Slack webhook, the sender address and the recipient list.",
            "Create a rule on the [Alerts page](/alerts) with a condition, a channel and, for email, the recipients.",
            "Check the delivery status of a dispatch: sent means delivered, skipped means the channel is not configured, and failed means delivery was attempted and did not succeed.",
          ],
        },
        {
          type: "paragraph",
          text: "Without the organization transport settings, delivery falls back to server environment variables, which are usually not set, and the alert goes nowhere. Cooldown windows stop one condition from flooding a channel. Per-check and organization-level cooldowns are independent of each other.",
        },
      ],
    },
    {
      id: "automation",
      heading: "Checking that scheduled jobs run",
      blocks: [
        {
          type: "paragraph",
          text: "The [Automation page](/automation) shows whether scheduled work is running. It displays the scheduler heartbeat and a stale banner when the heartbeat is old. If data looks frozen across the product, start here.",
        },
        {
          type: "list",
          items: [
            "The scheduled jobs are the CRM sync, recipe runs, data quality checks, the forecast snapshot, dashboard delivery, report delivery, notification detection, the daily digest and the Slack digest.",
            "Each job takes an advisory lock, so two overlapping runs cannot both execute the same job.",
            "On a self-hosted deployment, confirm that all of these jobs are present in your cron configuration. Without a scheduler, scheduled work only happens when it is triggered by hand.",
          ],
        },
        {
          type: "paragraph",
          text: "The [Notifications page](/notifications) is the in-app inbox, filterable by Critical, Warning and Info. An empty inbox usually means no events were detected, not that nothing is configured.",
        },
      ],
    },
  ],
};
