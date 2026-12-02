import { NextRequest, NextResponse } from "next/server";
import { executeScheduledChecks } from "@/lib/data-quality/engine";
import { withCronLock } from "@/lib/cron/lock";
import { recordCronHeartbeat } from "@/lib/cron/heartbeat";
import { env } from "@/lib/env";

/**
 * GET /api/data-quality/cron
 *
 * Executes all due scheduled data quality checks.
 * Secured via CRON_SECRET bearer token — called by external scheduler
 * (Vercel cron, Railway cron, system crontab).
 *
 * Idempotent: safe to call multiple times within the same minute.
 * Only checks where nextRunAt <= now and scheduleEnabled = true will execute.
 */
export async function GET(request: NextRequest) {
  // Validate CRON_SECRET
  const cronSecret = env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json(
      { error: "CRON_SECRET not configured" },
      { status: 500 }
    );
  }

  const authHeader = request.headers.get("authorization");
  const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;

  if (token !== cronSecret) {
    return NextResponse.json(
      { error: "Unauthorized" },
      { status: 401 }
    );
  }

  await recordCronHeartbeat("/api/data-quality/cron").catch(() => {});

  try {
    const outcome = await withCronLock("data-quality/cron", () => executeScheduledChecks());
    if ("skipped" in outcome) {
      return NextResponse.json({ skipped: true, reason: "another data-quality cron tick is in progress" });
    }
    return NextResponse.json(outcome);
  } catch (e) {
    console.error("Cron: scheduled check execution failed:", e);
    return NextResponse.json(
      { error: "Scheduled check execution failed" },
      { status: 500 }
    );
  }
}
