import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db } from "@/lib/db";
import { syncCursors, crmObjects } from "@/lib/db/schema";
import { eq, sql } from "drizzle-orm";
import { composeSyncStatus } from "@/lib/sync/status";

// GET /api/sync/status — per-object-type sync status + real record counts.
// Org-scoped via withTenant. Composes sync_cursors (status/lastSyncCompleted/
// errorMessage) with live crm_objects COUNTs so callers (the onboarding connect
// step) can distinguish a genuinely completed sync from "0 records but done".
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const [cursorRows, countRows] = await Promise.all([
    db
      .select({
        objectType: syncCursors.objectType,
        status: syncCursors.status,
        lastSyncCompleted: syncCursors.lastSyncCompleted,
        errorMessage: syncCursors.errorMessage,
        recordCount: syncCursors.recordCount,
      })
      .from(syncCursors)
      .where(eq(syncCursors.orgId, ctx.orgId)),
    db
      .select({
        objectType: crmObjects.objectType,
        count: sql<number>`count(*)::int`,
      })
      .from(crmObjects)
      .where(eq(crmObjects.orgId, ctx.orgId))
      .groupBy(crmObjects.objectType),
  ]);

  return NextResponse.json(composeSyncStatus(cursorRows, countRows));
}
