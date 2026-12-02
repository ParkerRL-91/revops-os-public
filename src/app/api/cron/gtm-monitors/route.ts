import { NextRequest, NextResponse } from "next/server";
import { env } from "@/lib/env";
import { recordCronHeartbeat } from "@/lib/cron/heartbeat";
import { withCronLock } from "@/lib/cron/lock";
import { runDueMonitors } from "@/lib/gtm/monitors/engine";
import { sweepSignalDeadlines } from "@/lib/gtm/signals/assign";

/**
 * GET|POST /api/cron/gtm-monitors — hourly. Runs one bounded step of every
 * due GTM monitor; long lists resume on the next tick. Paid steps reserve credits first, so a
 * cap or budget stops them before Apollo is called.
 */
// audit-exempt: system schedule with no acting user; every credit spent is in the credit ledger
async function handle(request: NextRequest) {
  const cronSecret = env.CRON_SECRET;
  if (!cronSecret) return NextResponse.json({ error: "CRON_SECRET not configured" }, { status: 500 });
  if (request.headers.get("authorization")?.replace("Bearer ", "") !== cronSecret) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  await recordCronHeartbeat("/api/cron/gtm-monitors").catch(() => {});
  const result = await withCronLock("gtm/monitors", () => runDueMonitors());
  // route, retry assignment emails, and send each overdue reminder once.
  const deadlines = await withCronLock("gtm/signal-deadlines", () => sweepSignalDeadlines());
  return NextResponse.json({
    steps: "skipped" in result ? { skipped: true, reason: "another monitor tick is in progress" } : result,
    deadlines: "skipped" in deadlines ? { skipped: true, reason: "another deadline sweep is in progress" } : deadlines,
  });
}

export const GET = handle;
export const POST = handle;
