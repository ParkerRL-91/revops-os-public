import { NextRequest, NextResponse } from "next/server";
import { env } from "@/lib/env";
import { recordCronHeartbeat } from "@/lib/cron/heartbeat";
import { withCronLock } from "@/lib/cron/lock";
import { retentionSweep } from "@/lib/quoting/pdf/retention";

/**
 * GET|POST /api/cron/quoting-retention
 *
 * Daily sweep of stored quote PDFs past retain_until across every org (retention floor:
 * current and unattached-latest versions keep their bytes). Secured via CRON_SECRET bearer token.
 */
// audit-exempt: system retention sweep with no acting user; the purged count is returned to the scheduler
// module-exempt: cron endpoint without a tenant; the sweep only touches quoting rows
async function handle(request: NextRequest) {
  const cronSecret = env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json({ error: "CRON_SECRET not configured" }, { status: 500 });
  }

  const token = request.headers.get("authorization")?.replace("Bearer ", "");
  if (token !== cronSecret) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  await recordCronHeartbeat("/api/cron/quoting-retention").catch(() => {});

  try {
    const result = await withCronLock("quoting/retention", () => retentionSweep());
    if ("skipped" in result) {
      return NextResponse.json({ skipped: true, reason: "another quoting-retention tick is in progress" });
    }
    return NextResponse.json(result);
  } catch (err) {
    console.error("[cron/quoting-retention] sweep failed", err);
    return NextResponse.json({ error: "Quoting retention sweep failed" }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
