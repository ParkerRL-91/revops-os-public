import { NextRequest, NextResponse } from "next/server";
import { env } from "@/lib/env";
import { client } from "@/lib/db";
import { buildDigestEmailHtml, buildDigestEmailSubject } from "@/lib/notifications/email-templates";
import { sendEmail } from "@/lib/automation/transports/email";
import { loadOrgTransportConfig } from "@/lib/automation/org-transport-config";
import type { NotificationPayload } from "@/lib/automation/transports/types";
import { withCronLock } from "@/lib/cron/lock";
import { recordCronHeartbeat } from "@/lib/cron/heartbeat";

/**
 * GET /api/notifications/digest
 *
 * Cron endpoint — sends daily email digest to users who have email digest enabled.
 * Collects all notification events from the last 24 hours and sends a summary.
 */
export async function GET(request: NextRequest) {
  const cronSecret = env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json({ error: "CRON_SECRET not configured" }, { status: 500 });
  }

  const authHeader = request.headers.get("authorization");
  const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;
  if (token !== cronSecret) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  await recordCronHeartbeat("/api/notifications/digest").catch(() => {});

  try {
    const outcome = await withCronLock("notifications/digest", async () => {
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);

    // Get all orgs with recent events
    const orgs = await client.unsafe(`
      SELECT DISTINCT ne.org_id AS "orgId", o.name AS "orgName"
      FROM notification_events ne
      JOIN organizations o ON o.id = ne.org_id
      WHERE ne.created_at >= $1
    `, [cutoff.toISOString()]);

    let digestsSent = 0;

    for (const org of orgs) {
      const orgId = org.orgId as string;

      // Get events for the last 24h
      const events = await client.unsafe(`
        SELECT title, event_type AS "eventType", severity,
               entity_type AS "entityType", entity_id AS "entityId",
               details, created_at AS "createdAt"
        FROM notification_events
        WHERE org_id = $1 AND created_at >= $2
        ORDER BY severity DESC, created_at DESC
      `, [orgId, cutoff.toISOString()]);

      if (events.length === 0) continue;

      const transportConfig = await loadOrgTransportConfig(orgId);

      // Get users who have email digest enabled (or default — all users)
      const users = await client.unsafe(`
        SELECT u.id, u.email
        FROM users u
        WHERE u.org_id = $1
          AND NOT EXISTS (
            SELECT 1 FROM notification_preferences np
            WHERE np.org_id = $1 AND np.user_id = u.id AND np.event_type = '*'
              AND (np.channels->>'email')::boolean = false
          )
      `, [orgId]);

      const eventSummaries = toEventSummaries(events as Record<string, unknown>[]);

      const html = buildDigestEmailHtml(eventSummaries, org.orgName as string);
      const subject = buildDigestEmailSubject(events.length);

      for (const user of users) {
        const payload: NotificationPayload = {
          orgId,
          title: subject,
          message: `Daily digest: ${events.length} events`,
          severity: "info",
          sourceType: "digest",
        };

        await sendEmail(payload, {
          ...transportConfig,
          emailRecipients: [user.email as string],
        });
        digestsSent++;
      }
    }

    return { success: true as const, digestsSent };
    });

    if ("skipped" in outcome) {
      return NextResponse.json({ skipped: true, reason: "another digest tick is in progress" });
    }
    return NextResponse.json(outcome);
  } catch (e) {
    console.error("Digest cron failed:", e);
    return NextResponse.json({ error: "Digest failed" }, { status: 500 });
  }
}

/**
 * Map raw notification_events rows to digest email summaries. Exported for
 * unit tests: client.unsafe() returns created_at as a string or a
 * Date depending on postgres.js type parsing, and calling .toISOString()
 * directly on the raw value throws when it's a string — normalize through
 * new Date() like automation/status/route.ts does.
 */
export function toEventSummaries(events: Record<string, unknown>[]) {
  return events.map((e) => ({
    title: e.title as string,
    message: formatMessage(e),
    severity: e.severity as string,
    eventType: e.eventType as string,
    entityType: e.entityType as string,
    createdAt: new Date(e.createdAt as string | Date).toISOString(),
  }));
}

function formatMessage(event: Record<string, unknown>): string {
  const d = (event.details || {}) as Record<string, unknown>;
  const title = event.title as string;
  switch (event.eventType) {
    case "deal_lost":
      return `${d.dealName} was lost${d.amount ? ` ($${Number(d.amount).toLocaleString()})` : ""}`;
    case "deal_stage_change":
      return `${d.dealName} moved from ${d.fromStage} to ${d.toStage}`;
    case "goal_target_miss":
      return `${d.goalName}: ${d.missPercent}% below target`;
    default:
      return title;
  }
}
