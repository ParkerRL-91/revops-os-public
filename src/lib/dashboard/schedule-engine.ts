/**
 * Dashboard schedule engine.
 *
 * Handles computing next delivery times, formatting deliveries,
 * and dispatching to email/Slack channels.
 */

import { env } from "@/lib/env";

export interface ScheduleConfig {
  frequency: "daily" | "weekly" | "monthly";
  dayOfWeek?: number | null;  // 0-6 for weekly (0=Sunday)
  dayOfMonth?: number | null; // 1-31 for monthly
  deliveryHour: number;       // 0-23 UTC
}

export interface DeliveryResult {
  emailSent: boolean;
  slackSent: boolean;
  errors: string[];
}

/**
 * Compute the next delivery time after a given date for a schedule.
 */
export function computeNextDelivery(
  config: ScheduleConfig,
  after: Date,
): Date {
  const { frequency, deliveryHour } = config;

  if (frequency === "daily") {
    const next = new Date(after);
    next.setUTCHours(deliveryHour, 0, 0, 0);
    // If the delivery hour has already passed today, move to tomorrow
    if (next <= after) {
      next.setUTCDate(next.getUTCDate() + 1);
    }
    return next;
  }

  if (frequency === "weekly") {
    const dayOfWeek = config.dayOfWeek ?? 1; // Default Monday
    const next = new Date(after);
    next.setUTCHours(deliveryHour, 0, 0, 0);

    // Find the next occurrence of the target day
    const currentDay = next.getUTCDay();
    let daysUntil = dayOfWeek - currentDay;
    if (daysUntil < 0) daysUntil += 7;
    if (daysUntil === 0 && next <= after) daysUntil = 7;

    next.setUTCDate(next.getUTCDate() + daysUntil);
    return next;
  }

  if (frequency === "monthly") {
    const dayOfMonth = config.dayOfMonth ?? 1;
    const next = new Date(after);
    next.setUTCHours(deliveryHour, 0, 0, 0);

    // Try this month first
    const targetDay = clampDayOfMonth(next.getUTCFullYear(), next.getUTCMonth(), dayOfMonth);
    next.setUTCDate(targetDay);

    if (next <= after) {
      // Move to next month
      const nextMonth = next.getUTCMonth() + 1;
      const nextYear = nextMonth > 11 ? next.getUTCFullYear() + 1 : next.getUTCFullYear();
      const nextMonthClamped = nextMonth > 11 ? 0 : nextMonth;
      const clampedDay = clampDayOfMonth(nextYear, nextMonthClamped, dayOfMonth);
      next.setUTCFullYear(nextYear, nextMonthClamped, clampedDay);
    }

    return next;
  }

  // Fallback: tomorrow at the delivery hour
  const fallback = new Date(after);
  fallback.setUTCDate(fallback.getUTCDate() + 1);
  fallback.setUTCHours(deliveryHour, 0, 0, 0);
  return fallback;
}

/**
 * Clamp a day-of-month to the maximum for that month.
 * E.g., dayOfMonth=31 in February -> 28 (or 29 in leap year).
 */
function clampDayOfMonth(year: number, month: number, dayOfMonth: number): number {
  // Day 0 of the next month is the last day of this month
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return Math.min(dayOfMonth, lastDay);
}

/**
 * Check if a schedule is due for delivery.
 */
export function isScheduleDue(
  nextDeliveryAt: Date | null,
  now: Date,
): boolean {
  if (!nextDeliveryAt) return false;
  return nextDeliveryAt <= now;
}

/**
 * Send a Slack webhook message with dashboard info.
 */
export async function sendSlackWebhook(
  webhookUrl: string,
  dashboardName: string,
  dashboardUrl: string,
): Promise<boolean> {
  try {
    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: `Dashboard delivery: *${dashboardName}*`,
        blocks: [
          {
            type: "section",
            text: {
              type: "mrkdwn",
              text: `*Dashboard Delivery*\n:bar_chart: *${dashboardName}*\nDelivered at ${new Date().toUTCString()}`,
            },
          },
          {
            type: "actions",
            elements: [
              {
                type: "button",
                text: { type: "plain_text", text: "View Dashboard" },
                url: dashboardUrl,
              },
            ],
          },
        ],
      }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Validate schedule configuration.
 */
export function validateSchedule(config: {
  name?: string;
  frequency?: string;
  dayOfWeek?: number | null;
  dayOfMonth?: number | null;
  deliveryHour?: number;
  recipients?: string[];
  slackWebhookUrl?: string;
}): { valid: boolean; error?: string } {
  if (!config.name?.trim()) return { valid: false, error: "Name is required" };
  if (!["daily", "weekly", "monthly"].includes(config.frequency ?? "")) {
    return { valid: false, error: "Frequency must be daily, weekly, or monthly" };
  }
  if (config.frequency === "weekly" && (config.dayOfWeek == null || config.dayOfWeek < 0 || config.dayOfWeek > 6)) {
    return { valid: false, error: "Day of week must be 0-6 for weekly schedules" };
  }
  if (config.frequency === "monthly" && (config.dayOfMonth == null || config.dayOfMonth < 1 || config.dayOfMonth > 31)) {
    return { valid: false, error: "Day of month must be 1-31 for monthly schedules" };
  }
  if (config.deliveryHour == null || config.deliveryHour < 0 || config.deliveryHour > 23) {
    return { valid: false, error: "Delivery hour must be 0-23" };
  }
  if ((!config.recipients || config.recipients.length === 0) && !config.slackWebhookUrl) {
    return { valid: false, error: "At least one email recipient or Slack webhook is required" };
  }
  return { valid: true };
}

// ─── Delivery Formatting ─────────────────────────────────────────

function formatDate(date: Date): string {
  return date.toLocaleDateString("en-US", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

function frequencyLabel(frequency: string, dayOfWeek?: number | null, dayOfMonth?: number | null): string {
  const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  if (frequency === "daily") return "Daily";
  if (frequency === "weekly") return `Weekly on ${days[dayOfWeek ?? 1]}`;
  if (frequency === "monthly") return `Monthly on the ${dayOfMonth ?? 1}${ordinalSuffix(dayOfMonth ?? 1)}`;
  return frequency;
}

function ordinalSuffix(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return s[(v - 20) % 10] || s[v] || s[0];
}

/**
 * Build HTML email for a scheduled dashboard delivery.
 */
export function buildDeliveryEmail(opts: {
  scheduleName: string;
  dashboardName: string;
  dashboardUrl: string;
  frequency: string;
  dayOfWeek?: number | null;
  dayOfMonth?: number | null;
  deliveredAt: Date;
}): { subject: string; html: string } {
  const dateStr = formatDate(opts.deliveredAt);
  const freq = frequencyLabel(opts.frequency, opts.dayOfWeek, opts.dayOfMonth);

  const subject = `${opts.scheduleName} -- ${dateStr}`;

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff;">
      <div style="background: #1e293b; color: white; padding: 16px 24px; border-radius: 8px 8px 0 0;">
        <h1 style="margin: 0; font-size: 18px; font-weight: 600;">${opts.scheduleName}</h1>
        <p style="margin: 4px 0 0; font-size: 13px; opacity: 0.8;">${dateStr}</p>
      </div>
      <div style="border: 1px solid #e2e8f0; border-top: none; padding: 24px; border-radius: 0 0 8px 8px;">
        <p style="margin: 0 0 16px; color: #475569; font-size: 14px;">
          Your scheduled report <strong>${opts.dashboardName}</strong> is ready.
        </p>
        <p style="margin: 0 0 16px; color: #64748b; font-size: 13px;">
          Schedule: ${freq}
        </p>
        <a href="${opts.dashboardUrl}" style="display: inline-block; background: #3b82f6; color: white; padding: 10px 20px; border-radius: 6px; text-decoration: none; font-size: 14px; font-weight: 500;">
          View Dashboard
        </a>
        <p style="margin: 24px 0 0; color: #94a3b8; font-size: 11px;">
          Sent by RevOps OS &middot; <a href="${opts.dashboardUrl}" style="color: #94a3b8;">Manage schedules</a>
        </p>
      </div>
    </div>
  `;

  return { subject, html };
}

/**
 * Build Slack Block Kit message for a scheduled delivery.
 */
export function buildDeliverySlackBlocks(opts: {
  scheduleName: string;
  dashboardName: string;
  dashboardUrl: string;
  frequency: string;
  dayOfWeek?: number | null;
  dayOfMonth?: number | null;
  deliveredAt: Date;
}) {
  const freq = frequencyLabel(opts.frequency, opts.dayOfWeek, opts.dayOfMonth);
  return {
    text: `${opts.scheduleName}: ${opts.dashboardName}`,
    blocks: [
      {
        type: "header",
        text: {
          type: "plain_text",
          text: opts.scheduleName,
          emoji: true,
        },
      },
      {
        type: "section",
        fields: [
          { type: "mrkdwn", text: `*Dashboard:*\n${opts.dashboardName}` },
          { type: "mrkdwn", text: `*Schedule:*\n${freq}` },
        ],
      },
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `:clock3: Delivered ${formatDate(opts.deliveredAt)}`,
        },
      },
      {
        type: "actions",
        elements: [
          {
            type: "button",
            text: { type: "plain_text", text: "View Dashboard", emoji: true },
            url: opts.dashboardUrl,
            style: "primary",
          },
        ],
      },
    ],
  };
}

/**
 * Send a delivery email via Resend (or log if no API key).
 */
export async function sendDeliveryEmail(opts: {
  recipients: string[];
  subject: string;
  html: string;
}): Promise<{ success: boolean; error?: string }> {
  if (!opts.recipients.length) {
    return { success: true }; // Nothing to send
  }

  const apiKey = env.RESEND_API_KEY;
  if (!apiKey) {
    console.log(`[schedule-delivery] Would email to ${opts.recipients.join(", ")}: ${opts.subject}`);
    return { success: true };
  }

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        from: env.EMAIL_FROM,
        to: opts.recipients,
        subject: opts.subject,
        html: opts.html,
      }),
    });

    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      return { success: false, error: `Resend error ${res.status}: ${JSON.stringify(data)}` };
    }
    return { success: true };
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : "Email send failed" };
  }
}

/**
 * Send a delivery Slack message via webhook.
 */
export async function sendDeliverySlack(opts: {
  webhookUrl: string;
  payload: ReturnType<typeof buildDeliverySlackBlocks>;
}): Promise<{ success: boolean; error?: string }> {
  try {
    const res = await fetch(opts.webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(opts.payload),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return { success: false, error: `Slack webhook error ${res.status}: ${text}` };
    }
    return { success: true };
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : "Slack send failed" };
  }
}

/**
 * Execute a full delivery for a schedule — email + Slack.
 */
export async function executeDelivery(schedule: {
  name: string;
  dashboard_name: string;
  dashboard_id: string;
  frequency: string;
  day_of_week?: number | null;
  day_of_month?: number | null;
  recipients: string[] | string;
  slack_webhook_url?: string | null;
}): Promise<DeliveryResult> {
  const baseUrl = env.NEXTAUTH_URL || "http://localhost:3000";
  const dashboardUrl = `${baseUrl}/dashboards?dashboardId=${schedule.dashboard_id}`;
  const now = new Date();

  const recipients = Array.isArray(schedule.recipients)
    ? schedule.recipients
    : (typeof schedule.recipients === "string" ? JSON.parse(schedule.recipients) : []);

  const deliveryOpts = {
    scheduleName: schedule.name,
    dashboardName: schedule.dashboard_name,
    dashboardUrl: dashboardUrl,
    frequency: schedule.frequency,
    dayOfWeek: schedule.day_of_week,
    dayOfMonth: schedule.day_of_month,
    deliveredAt: now,
  };

  const errors: string[] = [];
  let emailSent = false;
  let slackSent = false;

  // Email delivery
  if (recipients.length > 0) {
    const { subject, html } = buildDeliveryEmail(deliveryOpts);
    const result = await sendDeliveryEmail({ recipients, subject, html });
    emailSent = result.success;
    if (!result.success && result.error) errors.push(`Email: ${result.error}`);
  }

  // Slack delivery
  if (schedule.slack_webhook_url) {
    const slackPayload = buildDeliverySlackBlocks(deliveryOpts);
    const result = await sendDeliverySlack({
      webhookUrl: schedule.slack_webhook_url,
      payload: slackPayload,
    });
    slackSent = result.success;
    if (!result.success && result.error) errors.push(`Slack: ${result.error}`);
  }

  return { emailSent, slackSent, errors };
}
