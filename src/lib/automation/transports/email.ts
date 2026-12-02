/**
 * Email notification transport.
 * Uses Resend API if RESEND_API_KEY is configured, otherwise logs.
 */

import type { NotificationPayload, TransportConfig, TransportResult } from "./types";
import { env } from "@/lib/env";

const SEVERITY_EMOJI: Record<string, string> = {
  error: "[CRITICAL]",
  warning: "[WARNING]",
  info: "[INFO]",
};

function buildEmailHtml(payload: NotificationPayload): string {
  const severityColor = payload.severity === "error" ? "#dc2626" : payload.severity === "warning" ? "#f59e0b" : "#3b82f6";
  return `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto;">
      <div style="background: ${severityColor}; color: white; padding: 12px 20px; border-radius: 8px 8px 0 0;">
        <h2 style="margin: 0; font-size: 16px;">${SEVERITY_EMOJI[payload.severity] ?? ""} ${payload.title}</h2>
      </div>
      <div style="border: 1px solid #e5e7eb; border-top: none; padding: 20px; border-radius: 0 0 8px 8px;">
        <p style="margin: 0 0 12px; color: #374151; font-size: 14px;">${payload.message}</p>
        <p style="margin: 0; color: #9ca3af; font-size: 12px;">
          Source: ${payload.sourceType}${payload.sourceId ? ` (${payload.sourceId})` : ""}
        </p>
      </div>
    </div>
  `;
}

export async function sendEmail(
  payload: NotificationPayload,
  config: TransportConfig
): Promise<TransportResult> {
  const recipients = config.emailRecipients;
  if (!recipients || recipients.length === 0) {
    return { success: false, status: "skipped", error: "No email recipients configured" };
  }

  const apiKey = config.resendApiKey || env.RESEND_API_KEY;
  if (!apiKey) {
    console.log(`[email-transport] Would send email to ${recipients.join(", ")}: ${payload.title}`);
    return { success: false, status: "skipped", error: "Email transport not configured (no Resend API key)" };
  }

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        from: config.emailFrom || env.EMAIL_FROM,
        to: recipients,
        subject: `${SEVERITY_EMOJI[payload.severity] ?? ""} ${payload.title}`,
        html: buildEmailHtml(payload),
      }),
    });

    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      return { success: false, status: "failed", error: `Resend API error: ${res.status} ${JSON.stringify(data)}` };
    }

    return { success: true, status: "sent" };
  } catch (e) {
    return { success: false, status: "failed", error: e instanceof Error ? e.message : "Email send failed" };
  }
}
