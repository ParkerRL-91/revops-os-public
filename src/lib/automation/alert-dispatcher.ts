/**
 * Alert Dispatcher — routes notifications to configured channels.
 *
 * Handles:
 * - Severity filtering (only alert on failure, or warn+fail)
 * - Channel routing (email, Slack, in-app)
 * - Deduplication (cooldown period to avoid alert storms)
 * - Audit logging (records every alert in automation_alerts table)
 *
 * Generic — works for data quality, pipeline events, forecasts, etc.
 */

import { db, schema } from "@/lib/db";
import { eq, and, gte, isNull } from "drizzle-orm";
import { sendEmail } from "./transports/email";
import { sendSlack } from "./transports/slack";
import { sendInApp } from "./transports/in-app";
import type { NotificationPayload, TransportConfig, TransportResult } from "./transports/types";

// ─── Types ──────────────────────────────────────────────────────

export interface AlertConfig {
  channels: ("email" | "slack" | "in_app")[];
  severity: "fail" | "warn_and_fail" | "all"; // when to trigger
  recipients?: string[]; // email recipients
  cooldownMinutes?: number; // dedup window (default: 60)
}

export interface DispatchResult {
  dispatched: boolean;
  channels: { channel: string; success: boolean; status: "sent" | "skipped" | "failed"; error?: string }[];
  suppressed?: boolean;
  reason?: string;
}

// ─── Default cooldown ───────────────────────────────────────────

const DEFAULT_COOLDOWN_MINUTES = 60;

// ─── Dispatcher ─────────────────────────────────────────────────

/**
 * Dispatch an alert to configured channels.
 */
export async function dispatchAlert(
  payload: NotificationPayload,
  alertConfig: AlertConfig | null | undefined,
  transportConfig?: TransportConfig
): Promise<DispatchResult> {
  // No alert config = no alerting for this source
  if (!alertConfig || alertConfig.channels.length === 0) {
    return { dispatched: false, channels: [], reason: "No alert config" };
  }

  // Severity check
  const shouldAlert = shouldTrigger(payload.severity, alertConfig.severity);
  if (!shouldAlert) {
    return { dispatched: false, channels: [], reason: `Severity '${payload.severity}' below threshold '${alertConfig.severity}'` };
  }

  // Dedup: check if we already sent an alert for this source within cooldown
  const cooldownMinutes = alertConfig.cooldownMinutes ?? DEFAULT_COOLDOWN_MINUTES;
  const cooldownCutoff = new Date(Date.now() - cooldownMinutes * 60 * 1000);

  const recentAlert = await db.query.automationAlerts.findFirst({
    where: and(
      eq(schema.automationAlerts.orgId, payload.orgId),
      eq(schema.automationAlerts.sourceType, payload.sourceType),
      payload.sourceId
        ? eq(schema.automationAlerts.sourceId, payload.sourceId)
        : isNull(schema.automationAlerts.sourceId),
      gte(schema.automationAlerts.sentAt, cooldownCutoff),
      eq(schema.automationAlerts.status, "sent")
    ),
  });

  if (recentAlert) {
    return { dispatched: false, channels: [], suppressed: true, reason: `Alert suppressed (cooldown: ${cooldownMinutes}min)` };
  }

  // Dispatch to each channel
  const results: DispatchResult["channels"] = [];
  const config: TransportConfig = {
    ...transportConfig,
    emailRecipients: transportConfig?.emailRecipients ?? alertConfig.recipients,
  };

  for (const channel of alertConfig.channels) {
    let result: TransportResult;

    switch (channel) {
      case "email":
        result = await sendEmail(payload, config);
        break;
      case "slack":
        result = await sendSlack(payload, config);
        break;
      case "in_app":
        result = await sendInApp(payload, config);
        break;
      default:
        result = { success: false, status: "failed", error: `Unknown channel: ${channel}` };
    }

    results.push({ channel, success: result.success, status: result.status, error: result.error });

    // Record in audit log
    try {
      await db.insert(schema.automationAlerts).values({
        orgId: payload.orgId,
        sourceType: payload.sourceType,
        sourceId: payload.sourceId ?? null,
        severity: payload.severity,
        channel,
        title: payload.title,
        message: payload.message,
        metadata: payload.metadata ?? null,
        status: result.status,
      });
    } catch (e) {
      console.error(`Failed to record alert audit log:`, e);
    }
  }

  return {
    dispatched: true,
    channels: results,
  };
}

// ─── Helpers ────────────────────────────────────────────────────

function shouldTrigger(severity: string, threshold: AlertConfig["severity"]): boolean {
  if (threshold === "all") return true;
  if (threshold === "warn_and_fail") return severity === "warning" || severity === "error";
  if (threshold === "fail") return severity === "error";
  return false;
}

/**
 * Build an alert payload from a data quality check result.
 */
export function buildDataQualityAlertPayload(
  orgId: string,
  checkId: string,
  checkName: string,
  severity: string,
  score: number,
  failed: number,
  totalRecords: number
): NotificationPayload {
  return {
    orgId,
    title: `Data Quality: ${checkName} — ${score}% (${failed} failures)`,
    message: `Check "${checkName}" scored ${score}% with ${failed} of ${totalRecords} records failing.`,
    severity: severity === "error" ? "error" : severity === "warning" ? "warning" : "info",
    sourceType: "data_quality",
    sourceId: checkId,
    metadata: { score, failed, totalRecords },
  };
}
