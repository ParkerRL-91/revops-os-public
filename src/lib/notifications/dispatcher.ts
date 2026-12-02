/**
 * Notification Dispatcher —/179/180/181/182
 *
 * Bridges notification_events → notifications table + external channels.
 * Reads user preferences to determine which channels receive each event.
 * Reuses existing alert-dispatcher transports (email, Slack, in-app).
 */

import { client } from "@/lib/db";
import { dispatchAlert, type AlertConfig } from "@/lib/automation/alert-dispatcher";
import type { NotificationPayload, TransportConfig } from "@/lib/automation/transports/types";
import { loadOrgTransportConfig } from "@/lib/automation/org-transport-config";
import { quotingNotificationHref } from "@/lib/quoting/notification-links";

// ─── Types ──────────────────────────────────────────────────────

interface UnprocessedEvent {
  id: string;
  orgId: string;
  eventType: string;
  severity: string;
  entityType: string;
  entityId: string;
  title: string;
  details: Record<string, unknown> | null;
}

interface UserPreference {
  userId: string;
  eventType: string;
  channels: { in_app?: boolean; email?: boolean; slack?: boolean };
  emailDigest: boolean;
  quietHoursStart: number | null;
  quietHoursEnd: number | null;
}

// ─── Entity URL Mapping ─────────────────────────────────────────

export function entityUrl(entityType: string, entityId: string, eventType?: string): string {
  switch (entityType) {
    case "quotes": return (eventType && quotingNotificationHref(eventType, entityId)) || "/quoting";
    case "deals": return "/pipeline";
    case "goals": return "/goals";
    case "forecasts": return "/forecast";
    default: return "/";
  }
}

// ─── Quiet Hours Check ──────────────────────────────────────────

export function isInQuietHours(start: number | null, end: number | null, nowHourUtc?: number): boolean {
  if (start === null || end === null) return false;
  const hour = nowHourUtc ?? new Date().getUTCHours();
  if (start <= end) {
    return hour >= start && hour < end;
  }
  // Wraps midnight (e.g., 22-6)
  return hour >= start || hour < end;
}

// ─── Main Dispatcher ────────────────────────────────────────────

/**
 * Process unprocessed notification_events for an org:
 * 1. Load events where processedAt IS NULL
 * 2. For each event, check user preferences
 * 3. Create in-app notifications
 * 4. Queue email/Slack via existing transports
 * 5. Mark events as processed
 */
export async function dispatchNotificationEvents(orgId: string): Promise<{ dispatched: number; skipped: number }> {
  // 1. Load unprocessed events
  const events = await client.unsafe(`
    SELECT id, org_id AS "orgId", event_type AS "eventType", severity, entity_type AS "entityType",
           entity_id AS "entityId", title, details
    FROM notification_events
    WHERE org_id = $1 AND processed_at IS NULL
    ORDER BY created_at ASC
    LIMIT 100
  `, [orgId]) as unknown as UnprocessedEvent[];

  if (events.length === 0) return { dispatched: 0, skipped: 0 };

  // 2. Load the org's configured Slack/email transport settings
  const transportConfig: TransportConfig = await loadOrgTransportConfig(orgId);

  // 3. Load preferences for all users in the org
  const userPrefs = await loadUserPreferences(orgId);

  // 3. Load org users (for in-app notifications)
  const orgUsers = await client.unsafe(
    `SELECT id, email FROM users WHERE org_id = $1`, [orgId]
  ) as unknown as Array<{ id: string; email: string }>;

  let dispatched = 0;
  let skipped = 0;

  for (const event of events) {
    // Claim the event inside a transaction: a concurrent dispatch skips the locked row, and a
    // failure rolls back so the event stays unprocessed for the next dispatch to retry.
    const claimed = await client.begin(async (tx) => {
      const locked = await tx.unsafe(
        `SELECT id FROM notification_events WHERE id = $1 AND processed_at IS NULL FOR UPDATE SKIP LOCKED`,
        [event.id]
      );
      if (locked.length === 0) return false;

      // For each recipient, check preferences and dispatch
      for (const user of eventRecipients(event, orgUsers)) {
        const prefs = getEffectivePreferences(userPrefs, user.id, event.eventType);

        // Quiet hours check
        if (isInQuietHours(prefs.quietHoursStart, prefs.quietHoursEnd)) {
          // Still create in-app notification (they'll see it later), skip external
          if (prefs.channels.in_app !== false) {
            await createInAppNotification(tx, orgId, user.id, event);
          }
          continue;
        }

        // In-app notification (default on)
        if (prefs.channels.in_app !== false) {
          await createInAppNotification(tx, orgId, user.id, event);
        }

        // Email — only immediate for P0 (error) events when not in digest mode
        if (prefs.channels.email && !prefs.emailDigest && event.severity === "error") {
          const payload = buildPayload(event);
          await dispatchAlert(payload, {
            channels: ["email"],
            severity: "all",
            recipients: [user.email],
            cooldownMinutes: 60,
          }, transportConfig);
        }

        // Slack — dispatch if enabled
        if (prefs.channels.slack) {
          const payload = buildPayload(event);
          await dispatchAlert(payload, {
            channels: ["slack"],
            severity: "all",
            cooldownMinutes: 30,
          }, transportConfig);
        }
      }

      // Mark event as processed
      await tx.unsafe(
        `UPDATE notification_events SET processed_at = NOW() WHERE id = $1`,
        [event.id]
      );
      return true;
    });

    if (claimed) dispatched++;
    else skipped++;
  }

  return { dispatched, skipped };
}

// ─── Helpers ────────────────────────────────────────────────────

/**
 * An event addressed to specific users (details.recipientUserIds, e.g. a quote
 * approval request) reaches only those org users; any other event reaches all.
 */
export function eventRecipients<U extends { id: string }>(
  event: { details: Record<string, unknown> | null },
  orgUsers: U[]
): U[] {
  const ids = event.details?.recipientUserIds;
  if (!Array.isArray(ids)) return orgUsers;
  return orgUsers.filter((u) => ids.includes(u.id));
}

async function createInAppNotification(tx: Pick<typeof client, "unsafe">, orgId: string, userId: string, event: UnprocessedEvent): Promise<void> {
  await tx.unsafe(
    `INSERT INTO notifications (org_id, user_id, title, message, type, source_type, severity, entity_type, entity_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      orgId,
      userId,
      event.title,
      formatEventMessage(event),
      event.severity === "error" ? "error" : event.severity === "warning" ? "warning" : "info",
      event.eventType,
      event.severity,
      event.entityType,
      event.entityId,
    ]
  );
}

function formatEventMessage(event: UnprocessedEvent): string {
  const d = event.details || {};
  switch (event.eventType) {
    case "deal_stage_change":
      return `${d.dealName} moved from ${d.fromStage} to ${d.toStage}`;
    case "deal_lost":
      return `${d.dealName} was lost${d.amount ? ` ($${Number(d.amount).toLocaleString()})` : ""}`;
    case "deal_stale":
      return `${d.dealName} has had no activity for ${d.daysSinceUpdate} days`;
    case "deal_close_date_slip":
      return `${d.dealName} close date moved from ${d.oldCloseDate} to ${d.newCloseDate}`;
    case "deal_amount_change":
      return `${d.dealName} amount ${d.direction} from $${Number(d.oldAmount || 0).toLocaleString()} to $${Number(d.newAmount || 0).toLocaleString()}`;
    case "deal_new":
      return `${d.dealName} entered the pipeline${d.amount ? ` ($${Number(d.amount).toLocaleString()})` : ""}`;
    case "goal_target_miss":
      return `${d.goalName}: actual $${Number(d.actualValue || 0).toLocaleString()} vs target $${Number(d.targetValue || 0).toLocaleString()} (${d.missPercent}% below)`;
    case "forecast_deviation":
      return `${d.method} forecast ${d.direction} ${d.deviationPercent}%: $${Number(d.previousValue || 0).toLocaleString()} → $${Number(d.currentValue || 0).toLocaleString()}`;
    case "gtm_new_prospect":
    case "gtm_buyer_moved":
    case "gtm_new_target_person":
      return d.why ? `${event.title}. ${d.why}` : event.title;
    case "quote_submitted":
    case "quote_approved":
    case "quote_rejected":
    case "quote_stale_approval":
    case "quote_expired":
      return typeof d.message === "string" ? d.message : event.title;
    default:
      return event.title;
  }
}

function buildPayload(event: UnprocessedEvent): NotificationPayload {
  return {
    orgId: event.orgId,
    title: event.title,
    message: formatEventMessage(event),
    severity: event.severity as "info" | "warning" | "error",
    sourceType: event.eventType,
    sourceId: event.id,
    metadata: event.details || undefined,
  };
}

// ─── Preference Loading ─────────────────────────────────────────

const DEFAULT_CHANNELS = { in_app: true, email: false, slack: false };

async function loadUserPreferences(orgId: string): Promise<Map<string, UserPreference[]>> {
  const rows = await client.unsafe(`
    SELECT user_id AS "userId", event_type AS "eventType",
           channels, email_digest AS "emailDigest",
           quiet_hours_start AS "quietHoursStart", quiet_hours_end AS "quietHoursEnd"
    FROM notification_preferences
    WHERE org_id = $1
  `, [orgId]);

  const map = new Map<string, UserPreference[]>();
  for (const row of rows) {
    const userId = row.userId as string;
    if (!map.has(userId)) map.set(userId, []);
    map.get(userId)!.push({
      userId,
      eventType: row.eventType as string,
      channels: (row.channels as UserPreference["channels"]) || DEFAULT_CHANNELS,
      emailDigest: row.emailDigest as boolean,
      quietHoursStart: row.quietHoursStart as number | null,
      quietHoursEnd: row.quietHoursEnd as number | null,
    });
  }
  return map;
}

function getEffectivePreferences(
  allPrefs: Map<string, UserPreference[]>,
  userId: string,
  eventType: string
): UserPreference {
  const userPrefs = allPrefs.get(userId) || [];

  // The row for this event type, then the user's '*' default row, then the built-in defaults.
  const specific = userPrefs.find((p) => p.eventType === eventType) ?? userPrefs.find((p) => p.eventType === "*");
  if (specific) return specific;

  // Fall back to defaults
  return {
    userId,
    eventType,
    channels: DEFAULT_CHANNELS,
    emailDigest: true,
    quietHoursStart: null,
    quietHoursEnd: null,
  };
}
