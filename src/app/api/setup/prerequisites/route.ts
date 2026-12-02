import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db } from "@/lib/db";
import {
  organizations,
  syncCursors,
  crmObjects,
  quotas,
  forecastScenarios,
} from "@/lib/db/schema";
import { eq, sql } from "drizzle-orm";
import { composePrerequisites } from "@/lib/onboarding/prerequisites";

// GET /api/setup/prerequisites — the setup-guidance state used by usePrerequisites().
// Reports connection/sync/object-count/quota/scenario state so pages can tell
// "not set up" from "genuinely empty" from "error". Org-scoped via withTenant.
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const [org, cursors, objectCountRows, quotaRows, scenarioRows] = await Promise.all([
    db
      .select({
        tokenExpiresAt: organizations.tokenExpiresAt,
        hasRefreshToken: sql<boolean>`${organizations.refreshTokenEncrypted} is not null`,
        hubId: organizations.hubId,
      })
      .from(organizations)
      .where(eq(organizations.id, ctx.orgId))
      .limit(1),
    db
      .select({ lastSyncCompleted: syncCursors.lastSyncCompleted })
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
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(quotas)
      .where(eq(quotas.orgId, ctx.orgId)),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(forecastScenarios)
      .where(eq(forecastScenarios.orgId, ctx.orgId)),
  ]);

  const state = composePrerequisites({
    tokenExpiresAt: org[0]?.tokenExpiresAt ?? null,
    hasRefreshToken: org[0]?.hasRefreshToken ?? false,
    hubId: org[0]?.hubId ?? null,
    syncCursors: cursors,
    objectCounts: objectCountRows,
    quotaCount: quotaRows[0]?.count ?? 0,
    scenarioCount: scenarioRows[0]?.count ?? 0,
  });

  return NextResponse.json(state);
}
