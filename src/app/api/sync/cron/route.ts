import { NextResponse } from "next/server";
import { db, schema } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { syncAll } from "@/lib/sync/engine";
import { isNotNull } from "drizzle-orm";
import { env } from "@/lib/env";
import { withCronLock } from "@/lib/cron/lock";
import { recordCronHeartbeat } from "@/lib/cron/heartbeat";

// GET /api/sync/cron — cron endpoint for scheduled sync.
// Auth uses Authorization: Bearer <CRON_SECRET>, matching every other cron
// endpoint (it previously used a separate X-Cron-Key header).
export async function GET(request: Request) {
  // Verify cron secret
  const authHeader = request.headers.get("authorization");
  const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;
  if (!env.CRON_SECRET || token !== env.CRON_SECRET) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  await recordCronHeartbeat("/api/sync/cron").catch(() => {});

  const locked = await withCronLock("sync/cron", () => executeSyncCron());
  if ("skipped" in locked) {
    return NextResponse.json({ skipped: true, reason: "another sync tick is in progress" });
  }
  return locked;
}

async function executeSyncCron(): Promise<NextResponse> {
  // Get all orgs that have tokens
  const orgs = await db
    .select({
      id: schema.organizations.id,
      accessTokenEncrypted: schema.organizations.accessTokenEncrypted,
      refreshTokenEncrypted: schema.organizations.refreshTokenEncrypted,
      tokenExpiresAt: schema.organizations.tokenExpiresAt,
    })
    .from(schema.organizations)
    .where(isNotNull(schema.organizations.accessTokenEncrypted));

  const results: Record<string, { recordCount: number; error?: string }> = {};
  let orgCount = 0;

  for (const org of orgs) {
    try {
      let accessToken: string;
      try {
        accessToken = decrypt(org.accessTokenEncrypted);
      } catch {
        results[org.id] = { recordCount: 0, error: "Failed to decrypt token" };
        continue;
      }

      // Check if token is expired — skip if we can't refresh
      if (org.tokenExpiresAt && new Date(org.tokenExpiresAt) <= new Date()) {
        if (!org.refreshTokenEncrypted) {
          results[org.id] = { recordCount: 0, error: "Token expired, no refresh token" };
          continue;
        }
        try {
          const { HubSpotClient } = await import("@/lib/hubspot/client");
          const refreshToken = decrypt(org.refreshTokenEncrypted);
          const newTokens = await HubSpotClient.refreshToken(refreshToken);
          accessToken = newTokens.access_token;

          const { encrypt } = await import("@/lib/crypto");
          const { eq } = await import("drizzle-orm");
          await db
            .update(schema.organizations)
            .set({
              accessTokenEncrypted: encrypt(newTokens.access_token),
              refreshTokenEncrypted: encrypt(newTokens.refresh_token),
              tokenExpiresAt: new Date(Date.now() + newTokens.expires_in * 1000),
              updatedAt: new Date(),
            })
            .where(eq(schema.organizations.id, org.id));
        } catch {
          results[org.id] = { recordCount: 0, error: "Token refresh failed" };
          continue;
        }
      }

      const syncResults = await syncAll(org.id, accessToken);
      if (syncResults.skipped) {
        console.warn(
          `[sync-cron] Skipped org ${org.id}: ${syncResults.skipped.error}`,
        );
        results[org.id] = { recordCount: 0, error: syncResults.skipped.error };
        continue;
      }
      const totalRecords = Object.values(syncResults).reduce(
        (sum, r) => sum + r.recordCount,
        0
      );
      results[org.id] = { recordCount: totalRecords };
      orgCount++;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error";
      results[org.id] = { recordCount: 0, error: message };
    }
  }

  return NextResponse.json({ synced: orgCount, results });
}
