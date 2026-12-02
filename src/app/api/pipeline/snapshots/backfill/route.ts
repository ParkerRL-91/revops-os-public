import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { decrypt } from "@/lib/crypto";
import { HubSpotClient } from "@/lib/hubspot/client";
import { backfillSnapshotsFromHistory } from "@/lib/sync/snapshot-backfill";

/**
 * POST /api/pipeline/snapshots/backfill
 *
 * Pulls property history from HubSpot for all deals and reconstructs
 * daily pipeline snapshots going back N days.
 *
 * Body (optional):
 *   { days: number } — how many days to backfill (default 90, max 365)
 */
// audit-exempt: derived-data backfill of historical snapshots, idempotent recompute
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  // Parse optional body
  let days = 90;
  try {
    const body = await request.json().catch(() => ({}));
    if (body.days && typeof body.days === "number") {
      days = Math.min(Math.max(body.days, 1), 365);
    }
  } catch {
    // Use default
  }

  // Get access token for this org
  const org = await db.query.organizations.findFirst({
    where: eq(schema.organizations.id, ctx.orgId),
  });

  if (!org?.accessTokenEncrypted) {
    return NextResponse.json(
      { error: "No HubSpot access token found" },
      { status: 400 }
    );
  }

  let accessToken: string;
  try {
    accessToken = decrypt(org.accessTokenEncrypted);
  } catch {
    return NextResponse.json(
      { error: "Failed to decrypt access token" },
      { status: 500 }
    );
  }

  // Refresh if expired
  if (org.tokenExpiresAt && new Date(org.tokenExpiresAt) <= new Date()) {
    if (!org.refreshTokenEncrypted) {
      return NextResponse.json(
        { error: "Token expired. Please re-authenticate with HubSpot." },
        { status: 401 }
      );
    }
    try {
      const refreshToken = decrypt(org.refreshTokenEncrypted);
      const newTokens = await HubSpotClient.refreshToken(refreshToken);
      accessToken = newTokens.access_token;

      const { encrypt } = await import("@/lib/crypto");
      await db
        .update(schema.organizations)
        .set({
          accessTokenEncrypted: encrypt(newTokens.access_token),
          refreshTokenEncrypted: encrypt(newTokens.refresh_token),
          tokenExpiresAt: new Date(Date.now() + newTokens.expires_in * 1000),
          updatedAt: new Date(),
        })
        .where(eq(schema.organizations.id, ctx.orgId));
    } catch {
      return NextResponse.json(
        { error: "Token refresh failed. Please re-authenticate." },
        { status: 401 }
      );
    }
  }

  try {
    const result = await backfillSnapshotsFromHistory(
      ctx.orgId,
      accessToken,
      days
    );
    return NextResponse.json(result);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Backfill failed";
    console.error("[snapshot-backfill] Error:", error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
