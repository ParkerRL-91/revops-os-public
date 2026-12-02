/**
 * Slack Block Kit Notification Formatter
 *
 * Generates rich Slack Block Kit payloads for different event types.
 * Used by the notification dispatcher when Slack channel is enabled.
 */

// ─── Types ──────────────────────────────────────────────────────

interface EventData {
  eventType: string;
  severity: string;
  title: string;
  message: string;
  entityType: string;
  entityId: string;
  details: Record<string, unknown>;
}

interface SlackBlock {
  type: string;
  text?: { type: string; text: string; emoji?: boolean };
  fields?: { type: string; text: string }[];
  elements?: { type: string; text: string }[];
}

interface SlackPayload {
  blocks: SlackBlock[];
  attachments?: { color: string; blocks: never[] }[];
}

// ─── Constants ──────────────────────────────────────────────────

const SEVERITY_EMOJI: Record<string, string> = {
  error: ":rotating_light:",
  warning: ":warning:",
  info: ":information_source:",
};

const SEVERITY_COLOR: Record<string, string> = {
  error: "#dc2626",
  warning: "#f59e0b",
  info: "#3b82f6",
};

const EVENT_EMOJI: Record<string, string> = {
  deal_stage_change: ":arrows_counterclockwise:",
  deal_stale: ":hourglass:",
  deal_close_date_slip: ":calendar:",
  deal_amount_change: ":moneybag:",
  deal_new: ":tada:",
  deal_lost: ":x:",
  goal_target_miss: ":dart:",
  forecast_deviation: ":chart_with_upwards_trend:",
  gtm_new_prospect: ":sparkles:",
  gtm_buyer_moved: ":walking:",
  gtm_new_target_person: ":bust_in_silhouette:",
};

// ─── Formatters ─────────────────────────────────────────────────

export function formatSlackBlocks(event: EventData): SlackPayload {
  const emoji = EVENT_EMOJI[event.eventType] || SEVERITY_EMOJI[event.severity] || ":bell:";
  const color = SEVERITY_COLOR[event.severity] || SEVERITY_COLOR.info;

  const blocks: SlackBlock[] = [
    {
      type: "header",
      text: {
        type: "plain_text",
        text: `${emoji} ${event.title}`,
        emoji: true,
      },
    },
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: event.message,
      },
    },
  ];

  // Add event-specific fields
  const fields = buildEventFields(event);
  if (fields.length > 0) {
    blocks.push({
      type: "section",
      fields: fields.map((f) => ({ type: "mrkdwn", text: f })),
    });
  }

  // Context footer
  blocks.push({
    type: "context",
    elements: [
      {
        type: "mrkdwn",
        text: `*Severity:* ${event.severity.toUpperCase()} | *Type:* ${formatEventType(event.eventType)} | *Entity:* ${event.entityType}`,
      },
    ],
  });

  return {
    blocks,
    attachments: [{ color, blocks: [] }],
  };
}

/**
 * Format a batch/digest of events into a single Slack message.
 */
export function formatSlackDigest(events: EventData[]): SlackPayload {
  const critical = events.filter((e) => e.severity === "error");
  const warnings = events.filter((e) => e.severity === "warning");
  const info = events.filter((e) => e.severity === "info");

  const blocks: SlackBlock[] = [
    {
      type: "header",
      text: {
        type: "plain_text",
        text: `:newspaper: RevOps Daily Digest — ${events.length} events`,
        emoji: true,
      },
    },
  ];

  if (critical.length > 0) {
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `:rotating_light: *Critical (${critical.length})*\n${critical.map((e) => `• ${e.title}`).join("\n")}`,
      },
    });
  }

  if (warnings.length > 0) {
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `:warning: *Warnings (${warnings.length})*\n${warnings.map((e) => `• ${e.title}`).join("\n")}`,
      },
    });
  }

  if (info.length > 0) {
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `:information_source: *Info (${info.length})*\n${info.slice(0, 10).map((e) => `• ${e.title}`).join("\n")}${info.length > 10 ? `\n_...and ${info.length - 10} more_` : ""}`,
      },
    });
  }

  blocks.push({
    type: "context",
    elements: [
      {
        type: "mrkdwn",
        text: `RevOps OS • ${new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}`,
      },
    ],
  });

  return { blocks };
}

// ─── Helpers ────────────────────────────────────────────────────

function buildEventFields(event: EventData): string[] {
  const d = event.details;
  switch (event.eventType) {
    case "deal_stage_change":
    case "deal_lost":
      return [
        `*From:* ${d.fromStage || "—"}`,
        `*To:* ${d.toStage || "—"}`,
        ...(d.amount ? [`*Amount:* $${Number(d.amount).toLocaleString()}`] : []),
      ];
    case "deal_stale":
      return [
        `*Days Inactive:* ${d.daysSinceUpdate}`,
        ...(d.amount ? [`*Amount:* $${Number(d.amount).toLocaleString()}`] : []),
        ...(d.stage ? [`*Stage:* ${d.stage}`] : []),
      ];
    case "deal_close_date_slip":
      return [
        `*Old Date:* ${formatDate(d.oldCloseDate as string)}`,
        `*New Date:* ${formatDate(d.newCloseDate as string)}`,
      ];
    case "deal_amount_change":
      return [
        `*Previous:* $${Number(d.oldAmount || 0).toLocaleString()}`,
        `*New:* $${Number(d.newAmount || 0).toLocaleString()}`,
        `*Change:* ${d.changePercent}%`,
      ];
    case "deal_new":
      return [
        ...(d.amount ? [`*Amount:* $${Number(d.amount).toLocaleString()}`] : []),
        ...(d.stage ? [`*Stage:* ${d.stage}`] : []),
      ];
    case "goal_target_miss":
      return [
        `*Target:* $${Number(d.targetValue || 0).toLocaleString()}`,
        `*Actual:* $${Number(d.actualValue || 0).toLocaleString()}`,
        `*Miss:* ${d.missPercent}%`,
      ];
    case "forecast_deviation":
      return [
        `*Previous:* $${Number(d.previousValue || 0).toLocaleString()}`,
        `*Current:* $${Number(d.currentValue || 0).toLocaleString()}`,
        `*Deviation:* ${d.deviationPercent}%`,
      ];
    default:
      return [];
  }
}

export function formatEventType(eventType: string): string {
  return eventType.split("_").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
}

function formatDate(dateStr: string | undefined): string {
  if (!dateStr) return "—";
  try {
    return new Date(dateStr).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  } catch {
    return dateStr;
  }
}
