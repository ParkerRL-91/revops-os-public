import { NextRequest, NextResponse } from "next/server";
import { env } from "@/lib/env";
import { client } from "@/lib/db";
import { detectEvents } from "@/lib/notifications/event-detector";
import { dispatchNotificationEvents } from "@/lib/notifications/dispatcher";
import { dispatchRuleAlerts } from "@/lib/notifications/rule-dispatch";
import { withCronLock } from "@/lib/cron/lock";
import { recordCronHeartbeat } from "@/lib/cron/heartbeat";

/**
 * GET /api/notifications/detect
 *
 * Cron endpoint — runs event detection across all orgs, then dispatches
 * new events to notification channels based on user preferences.
 * Secured via CRON_SECRET bearer token.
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

  await recordCronHeartbeat("/api/notifications/detect").catch(() => {});

  try {
    const outcome = await withCronLock("notifications/detect", async () => {
      // Get all orgs
      const orgs = await client.unsafe(`SELECT id FROM organizations`);
      const results = [];

      for (const org of orgs) {
        const orgId = org.id as string;
        const detection = await detectEvents(orgId);

        // Dispatch new events to notification channels
        if (detection.eventsStored > 0) {
          await dispatchNotificationEvents(orgId);
          await dispatchRuleAlerts(orgId, detection.events);
        }

        results.push(detection);
      }

      return { success: true as const, orgsProcessed: orgs.length, results };
    });

    if ("skipped" in outcome) {
      return NextResponse.json({ skipped: true, reason: "another detect tick is in progress" });
    }
    return NextResponse.json(outcome);
  } catch (e) {
    console.error("Notification detect cron failed:", e);
    return NextResponse.json({ error: "Detection failed" }, { status: 500 });
  }
}
