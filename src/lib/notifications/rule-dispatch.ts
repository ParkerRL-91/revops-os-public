/**
 * Alert Rule Dispatch
 *
 * Bridges detected events (event-detector.ts) to user-created alert rules
 * (the `alerts` table, managed from the Alerts page) by matching each
 * detected event against enabled rules and dispatching via the existing
 * generic alert-dispatcher (severity gate, cooldown/dedup, multi-channel).
 */

import { db, schema } from "@/lib/db";
import { eq, and } from "drizzle-orm";
import { dispatchAlert, type AlertConfig } from "@/lib/automation/alert-dispatcher";
import { loadOrgTransportConfig } from "@/lib/automation/org-transport-config";
import type { NotificationPayload } from "@/lib/automation/transports/types";
import type { DetectedEvent, EventType } from "./event-detector";

// ─── Types ──────────────────────────────────────────────────────

export interface AlertRuleConfig {
  eventTypes: EventType[];
  severity: AlertConfig["severity"];
  cooldownMinutes?: number;
}

export interface AlertRule {
  id: string;
  enabled: boolean;
  channels: AlertConfig["channels"];
  recipients?: string[];
  config: AlertRuleConfig;
}

// ─── Matching (pure) ────────────────────────────────────────────

function shouldTrigger(severity: DetectedEvent["severity"], threshold: AlertConfig["severity"]): boolean {
  if (threshold === "all") return true;
  if (threshold === "warn_and_fail") return severity === "warning" || severity === "error";
  if (threshold === "fail") return severity === "error";
  return false;
}

/**
 * Return the subset of rules that should fire for a given detected event.
 */
export function matchingRules(rules: AlertRule[], event: DetectedEvent): AlertRule[] {
  return rules.filter((rule) => {
    if (!rule.enabled) return false;
    if (!rule.config.eventTypes.includes(event.eventType)) return false;
    return shouldTrigger(event.severity, rule.config.severity);
  });
}

// ─── Payload building ───────────────────────────────────────────

function buildPayload(orgId: string, event: DetectedEvent): NotificationPayload {
  return {
    orgId,
    title: event.title,
    message: typeof event.details?.why === "string" ? `${event.title}. ${event.details.why}` : event.title,
    severity: event.severity,
    sourceType: event.eventType,
    sourceId: event.entityId,
    metadata: event.details,
  };
}

// ─── Loading rules ──────────────────────────────────────────────

async function loadEnabledRules(orgId: string): Promise<AlertRule[]> {
  const rows = await db.query.alerts.findMany({
    where: and(eq(schema.alerts.orgId, orgId), eq(schema.alerts.enabled, true), eq(schema.alerts.type, "event_rule")),
  });

  return rows.map((row) => {
    const config = row.config as AlertRuleConfig & { recipients?: string[] };
    return {
      id: row.id,
      enabled: row.enabled,
      channels: (row.channels as AlertConfig["channels"]) ?? [],
      recipients: config.recipients,
      config,
    };
  });
}

// ─── Orchestrator ───────────────────────────────────────────────

export interface RuleDispatchResult {
  eventsMatched: number;
  dispatched: number;
}

/**
 * For every detected event, find matching enabled alert rules and dispatch
 * through the real alert-dispatcher (severity gate, cooldown/dedup, channels).
 */
export async function dispatchRuleAlerts(orgId: string, events: DetectedEvent[]): Promise<RuleDispatchResult> {
  if (events.length === 0) return { eventsMatched: 0, dispatched: 0 };

  const rules = await loadEnabledRules(orgId);
  if (rules.length === 0) return { eventsMatched: 0, dispatched: 0 };

  const transportConfig = await loadOrgTransportConfig(orgId);

  let eventsMatched = 0;
  let dispatched = 0;

  for (const event of events) {
    const matched = matchingRules(rules, event);
    if (matched.length === 0) continue;
    eventsMatched++;

    for (const rule of matched) {
      const alertConfig: AlertConfig = {
        channels: rule.channels,
        severity: rule.config.severity,
        recipients: rule.recipients,
        cooldownMinutes: rule.config.cooldownMinutes,
      };
      const payload = buildPayload(orgId, event);
      const result = await dispatchAlert(payload, alertConfig, transportConfig);
      if (result.dispatched) dispatched++;
    }
  }

  return { eventsMatched, dispatched };
}
