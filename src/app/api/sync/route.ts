import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { decrypt, encrypt } from "@/lib/crypto";
import { HubSpotClient } from "@/lib/hubspot/client";
import { env } from "@/lib/env";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import {
  syncObjectType,
  syncCampaigns,
  syncAssociations,
  syncAll,
  syncPipelineMetadata,
  SYNC_OBJECT_TYPES,
  type SyncObjectType,
} from "@/lib/sync/engine";

// ---------------------------------------------------------------------------
// GET /api/sync  --  return sync status for all object types
// ---------------------------------------------------------------------------

export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const cursors = await db
    .select()
    .from(schema.syncCursors)
    .where(eq(schema.syncCursors.orgId, ctx.orgId));

  // Find the most recent completed sync across all object types
  const lastSyncCompleted = cursors.reduce<Date | null>((latest, c) => {
    if (!c.lastSyncCompleted) return latest;
    if (!latest || c.lastSyncCompleted > latest) return c.lastSyncCompleted;
    return latest;
  }, null);

  // Stale = no sync ever, or most recent sync was > 2 hours ago
  const STALE_THRESHOLD_MS = 2 * 60 * 60 * 1000;
  const isStale =
    !lastSyncCompleted ||
    Date.now() - lastSyncCompleted.getTime() > STALE_THRESHOLD_MS;

  return NextResponse.json({
    syncStatus: cursors,
    orgId: ctx.orgId,
    lastSyncCompleted: lastSyncCompleted?.toISOString() ?? null,
    isStale,
  });
}

// ---------------------------------------------------------------------------
// POST /api/sync  --  trigger a sync (inline, no queue)
// ---------------------------------------------------------------------------

export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  // Role check: only admins can trigger syncs
  if (ctx.role !== "admin") {
    return NextResponse.json(
      { error: "Only admins can trigger syncs" },
      { status: 403 },
    );
  }

  // Parse body
  let body: { objectType?: string; async?: boolean };
  try {
    body = await request.json();
  } catch {
    body = {};
  }

  const { objectType } = body;
  const useAsync = body.async === true && !!env.REDIS_URL;

  // Validate objectType if provided
  const VALID_OBJECT_TYPES = [...SYNC_OBJECT_TYPES, "campaigns", "associations"] as string[];
  if (objectType && !VALID_OBJECT_TYPES.includes(objectType)) {
    return NextResponse.json(
      {
        error: `Invalid objectType "${objectType}". Must be one of: ${VALID_OBJECT_TYPES.join(", ")}`,
      },
      { status: 400 },
    );
  }

  // Get the org's encrypted access token
  const org = await db.query.organizations.findFirst({
    where: eq(schema.organizations.id, ctx.orgId),
  });

  if (!org?.accessTokenEncrypted) {
    return NextResponse.json(
      { error: "No HubSpot access token found for this organization" },
      { status: 400 },
    );
  }

  let accessToken: string;
  try {
    accessToken = decrypt(org.accessTokenEncrypted);
  } catch {
    return NextResponse.json(
      { error: "Failed to decrypt access token. Please re-authenticate with HubSpot." },
      { status: 500 },
    );
  }

  // Check if the token is expired and refresh if possible
  if (org.tokenExpiresAt && new Date(org.tokenExpiresAt) <= new Date()) {
    if (!org.refreshTokenEncrypted) {
      return NextResponse.json(
        { error: "Access token expired and no refresh token available. Please re-authenticate." },
        { status: 401 },
      );
    }
    try {
      const refreshToken = decrypt(org.refreshTokenEncrypted);
      const newTokens = await HubSpotClient.refreshToken(refreshToken);
      accessToken = newTokens.access_token;

      // Persist the new tokens
      await db
        .update(schema.organizations)
        .set({
          accessTokenEncrypted: encrypt(newTokens.access_token),
          refreshTokenEncrypted: encrypt(newTokens.refresh_token),
          tokenExpiresAt: new Date(Date.now() + newTokens.expires_in * 1000),
          updatedAt: new Date(),
        })
        .where(eq(schema.organizations.id, ctx.orgId));
    } catch (refreshErr) {
      const msg = refreshErr instanceof Error ? refreshErr.message : "Token refresh failed";
      return NextResponse.json(
        { error: `Token refresh failed: ${msg}. Please re-authenticate with HubSpot.` },
        { status: 401 },
      );
    }
  }

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.SYNC_TRIGGER,
    entityType: "sync",
    changes: { sync: { before: null, after: { objectType: objectType ?? "all", async: useAsync } } },
    request,
  });

  // ── Async mode: enqueue via BullMQ when REDIS_URL is available ──
  if (useAsync) {
    try {
      const { enqueueSyncJob } = await import("@/lib/sync/worker");
      const jobId = await enqueueSyncJob(
        ctx.orgId,
        accessToken,
        objectType as SyncObjectType | undefined,
      );
      return NextResponse.json({
        message: "Sync job enqueued",
        jobId,
        objectType: objectType ?? "all",
        async: true,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to enqueue sync job";
      console.error("[sync-api] BullMQ enqueue failed, falling back to inline:", msg);
      // Fall through to inline sync below
    }
  }

  // Always sync pipeline metadata (fast, 1-2 API calls)
  try {
    await syncPipelineMetadata(accessToken, ctx.orgId);
  } catch {
    // Non-fatal — continue with object sync
  }

  // ── Inline sync (default, or fallback when BullMQ is unavailable) ──
  if (objectType) {
    // Associations use a dedicated sync function (covers all 4 pairs)
    if (objectType === "associations") {
      const result = await syncAssociations(ctx.orgId, accessToken);
      if (result.error) {
        return NextResponse.json(
          { error: result.error, objectType, recordCount: result.synced },
          { status: 500 },
        );
      }
      return NextResponse.json({
        message: `Sync completed for associations`,
        objectType,
        recordCount: result.synced,
      });
    }

    // Campaigns use a separate sync function (Marketing Hub Pro+ scope)
    if (objectType === "campaigns") {
      const result = await syncCampaigns(ctx.orgId, accessToken);
      if (result.error) {
        return NextResponse.json(
          { error: result.error, objectType, recordCount: result.synced },
          { status: 500 },
        );
      }
      if (result.reason === "insufficient_scope") {
        return NextResponse.json(
          {
            error:
              "Campaign sync requires Marketing Hub Professional or Enterprise. " +
              "Your HubSpot account does not have the marketing.campaigns.read scope.",
            objectType,
            recordCount: 0,
            reason: "insufficient_scope",
          },
          { status: 403 },
        );
      }
      return NextResponse.json({
        message: `Sync completed for campaigns`,
        objectType,
        recordCount: result.synced,
      });
    }

    const result = await syncObjectType(
      ctx.orgId,
      objectType as SyncObjectType,
      accessToken,
    );

    if (result.error) {
      return NextResponse.json(
        {
          error: result.error,
          objectType,
          recordCount: result.recordCount,
        },
        { status: 500 },
      );
    }

    if (result.reason === "insufficient_scope") {
      return NextResponse.json(
        {
          error: `Skipped — your HubSpot app is missing the required scope for ${objectType}.`,
          objectType,
          recordCount: 0,
          reason: "insufficient_scope",
        },
        { status: 403 },
      );
    }

    return NextResponse.json({
      message: `Sync completed for ${objectType}`,
      objectType,
      recordCount: result.recordCount,
    });
  }

  // No objectType specified -- sync all
  const results = await syncAll(ctx.orgId, accessToken);

  // Check if any type had an error
  const errors = Object.entries(results)
    .filter(([, r]) => r.error)
    .map(([type, r]) => ({ type, error: r.error }));

  const totalRecords = Object.values(results).reduce(
    (sum, r) => sum + r.recordCount,
    0,
  );

  if (errors.length > 0) {
    return NextResponse.json(
      {
        message: `Sync completed with ${errors.length} error(s)`,
        results,
        totalRecords,
        errors,
      },
      { status: 207 },
    );
  }

  return NextResponse.json({
    message: "Sync completed for all object types",
    results,
    totalRecords,
  });
}
