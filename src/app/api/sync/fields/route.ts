import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { decrypt, encrypt } from "@/lib/crypto";
import { HubSpotClient } from "@/lib/hubspot/client";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";

/**
 * GET /api/sync/fields?objectType=deals
 *
 * Returns all available HubSpot properties for the given object type,
 * along with which ones are currently selected for syncing.
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const url = new URL(request.url);
  const objectType = url.searchParams.get("objectType");

  if (!objectType) {
    return NextResponse.json(
      { error: "objectType is required" },
      { status: 400 }
    );
  }

  // Get access token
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
        { error: "Token expired. Please re-authenticate." },
        { status: 401 }
      );
    }
    try {
      const refreshToken = decrypt(org.refreshTokenEncrypted);
      const newTokens = await HubSpotClient.refreshToken(refreshToken);
      accessToken = newTokens.access_token;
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
        { error: "Token refresh failed" },
        { status: 401 }
      );
    }
  }

  try {
    const client = new HubSpotClient(accessToken);
    const propsResponse = await client.getProperties(objectType);

    const allProperties = propsResponse.results.map((p) => ({
      name: p.name,
      label: p.label,
      type: p.type,
      groupName: p.groupName,
    }));

    // Get currently selected fields from syncConfig
    const syncConfig = (org.syncConfig as Record<string, unknown>) ?? {};
    const overrides = (syncConfig.propertyOverrides ?? {}) as Record<
      string,
      string[]
    >;
    const selected = overrides[objectType] ?? null; // null means using defaults

    return NextResponse.json({
      objectType,
      properties: allProperties,
      selectedFields: selected,
      usingDefaults: selected === null,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to fetch properties";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

/**
 * PUT /api/sync/fields
 *
 * Save the selected fields for a given object type.
 * Body: { objectType: string, fields: string[] | null }
 * Pass null to reset to defaults.
 */
export async function PUT(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role !== "admin") {
    return NextResponse.json(
      { error: "Only admins can update sync fields" },
      { status: 403 }
    );
  }

  let body: { objectType: string; fields: string[] | null };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }

  if (!body.objectType) {
    return NextResponse.json(
      { error: "objectType is required" },
      { status: 400 }
    );
  }

  try {
    const org = await db.query.organizations.findFirst({
      where: eq(schema.organizations.id, ctx.orgId),
    });

    const syncConfig = ((org?.syncConfig as Record<string, unknown>) ?? {}) as Record<string, unknown>;
    const overrides = ((syncConfig.propertyOverrides ?? {}) as Record<
      string,
      string[] | null
    >);

    if (body.fields === null) {
      delete overrides[body.objectType];
    } else {
      overrides[body.objectType] = body.fields;
    }

    await db
      .update(schema.organizations)
      .set({
        syncConfig: { ...syncConfig, propertyOverrides: overrides },
        updatedAt: new Date(),
      })
      .where(eq(schema.organizations.id, ctx.orgId));

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.SYNC_FIELDS_UPDATE,
      entityType: "sync_fields",
      entityId: body.objectType,
      changes: { fields: { before: undefined, after: body.fields } },
      request,
    });

    return NextResponse.json({
      message: `Sync fields updated for ${body.objectType}`,
      objectType: body.objectType,
      fields: body.fields,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to save fields";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
