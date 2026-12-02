import { NextRequest, NextResponse } from "next/server";
import { env } from "@/lib/env";
import { recordCronHeartbeat } from "@/lib/cron/heartbeat";
import { purgeExpiredPeople } from "@/lib/gtm/people-purge";

/**
 * GET|POST /api/cron/people-purge
 *
 * Daily retention sweep for `gtm_people`: deletes expired and
 * never-storable people and gives an expiry to any row without one. Runs across every org.
 * Secured via CRON_SECRET bearer token; overlap is prevented by the purge's own cron lock.
 */
// audit-exempt: system retention sweep with no acting user; counts are returned to the scheduler
async function handle(request: NextRequest) {
  const cronSecret = env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json({ error: "CRON_SECRET not configured" }, { status: 500 });
  }

  const token = request.headers.get("authorization")?.replace("Bearer ", "");
  if (token !== cronSecret) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  await recordCronHeartbeat("/api/cron/people-purge").catch(() => {});

  const result = await purgeExpiredPeople();
  if (result.status === "locked") {
    return NextResponse.json({ skipped: true, reason: "another people-purge tick is in progress" });
  }
  return NextResponse.json(result);
}

export const GET = handle;
export const POST = handle;
