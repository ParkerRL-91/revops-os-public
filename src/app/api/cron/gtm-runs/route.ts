import { NextRequest, NextResponse } from "next/server";
import { env } from "@/lib/env";
import { recordCronHeartbeat } from "@/lib/cron/heartbeat";
import { withCronLock } from "@/lib/cron/lock";
import { driveEnrichingRuns } from "@/lib/gtm/runs/driver";

/**
 * GET|POST /api/cron/gtm-runs — every 5 minutes. Enriches runs a person
 * confirmed. The lock is the guarantee that a run is never enriched (and billed) twice at once.
 */
// audit-exempt: system schedule; the spend was authorized and audited at confirm, and every credit is in the ledger
async function handle(request: NextRequest) {
  const cronSecret = env.CRON_SECRET;
  if (!cronSecret) return NextResponse.json({ error: "CRON_SECRET not configured" }, { status: 500 });
  if (request.headers.get("authorization")?.replace("Bearer ", "") !== cronSecret) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  await recordCronHeartbeat("/api/cron/gtm-runs").catch(() => {});
  const result = await withCronLock("gtm/runs", () => driveEnrichingRuns());
  if ("skipped" in result) return NextResponse.json({ skipped: true, reason: "another run tick is in progress" });
  return NextResponse.json({ runs: result });
}

export const GET = handle;
export const POST = handle;
