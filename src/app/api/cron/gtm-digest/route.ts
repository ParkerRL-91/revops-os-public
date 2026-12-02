import { NextRequest, NextResponse } from "next/server";
import { env } from "@/lib/env";
import { recordCronHeartbeat } from "@/lib/cron/heartbeat";
import { withCronLock } from "@/lib/cron/lock";
import { sendWeeklyDigests } from "@/lib/gtm/reports/service";

/**
 * GET|POST /api/cron/gtm-digest — Mondays. Sends last week's GTM monitoring
 * digest to every org with an alert rule for GTM signals, through that rule's channels. Each org
 * is claimed once per week, so a retried tick never sends twice.
 */
// audit-exempt: system schedule with no acting user; sends a summary and changes no data
async function handle(request: NextRequest) {
  const cronSecret = env.CRON_SECRET;
  if (!cronSecret) return NextResponse.json({ error: "CRON_SECRET not configured" }, { status: 500 });
  if (request.headers.get("authorization")?.replace("Bearer ", "") !== cronSecret) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  await recordCronHeartbeat("/api/cron/gtm-digest").catch(() => {});
  const result = await withCronLock("gtm/digest", () => sendWeeklyDigests());
  if ("skipped" in result) return NextResponse.json({ skipped: true, reason: "another digest tick is in progress" });
  return NextResponse.json({ orgs: result });
}

export const GET = handle;
export const POST = handle;
