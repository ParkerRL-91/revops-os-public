/**
 * Slack notification transport.
 * Posts formatted messages to a configured webhook URL.
 */

import type { NotificationPayload, TransportConfig, TransportResult } from "./types";
import { env } from "@/lib/env";

const SEVERITY_COLOR: Record<string, string> = {
  error: "#dc2626",
  warning: "#f59e0b",
  info: "#3b82f6",
};

const SEVERITY_EMOJI: Record<string, string> = {
  error: ":rotating_light:",
  warning: ":warning:",
  info: ":information_source:",
};

function buildSlackBlocks(payload: NotificationPayload) {
  return {
    blocks: [
      {
        type: "header",
        text: {
          type: "plain_text",
          text: `${SEVERITY_EMOJI[payload.severity] ?? ""} ${payload.title}`,
          emoji: true,
        },
      },
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: payload.message,
        },
      },
      {
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: `Source: *${payload.sourceType}*${payload.sourceId ? ` | ID: \`${payload.sourceId}\`` : ""}`,
          },
        ],
      },
    ],
    attachments: [
      {
        color: SEVERITY_COLOR[payload.severity] ?? SEVERITY_COLOR.info,
        blocks: [],
      },
    ],
  };
}

export async function sendSlack(
  payload: NotificationPayload,
  config: TransportConfig
): Promise<TransportResult> {
  const webhookUrl = config.slackWebhookUrl || env.SLACK_WEBHOOK_URL;
  if (!webhookUrl) {
    console.log(`[slack-transport] Would send to Slack: ${payload.title}`);
    return { success: false, status: "skipped", error: "Slack transport not configured (no webhook URL)" };
  }

  try {
    const res = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(buildSlackBlocks(payload)),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return { success: false, status: "failed", error: `Slack webhook error: ${res.status} ${text}` };
    }

    return { success: true, status: "sent" };
  } catch (e) {
    return { success: false, status: "failed", error: e instanceof Error ? e.message : "Slack send failed" };
  }
}
