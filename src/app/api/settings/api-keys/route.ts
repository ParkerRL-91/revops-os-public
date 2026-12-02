import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { createApiKey, revokeApiKey, listApiKeys } from "@/lib/auth/api-key";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { readJson } from "@/lib/api/read-json";

/**
 * GET /api/settings/api-keys — List all API keys for the org
 */
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Admin access required" }, { status: 403 });
  }

  const keys = await listApiKeys(ctx.orgId);
  return NextResponse.json({ keys });
}

/**
 * POST /api/settings/api-keys — Create a new API key
 * Body: { name: string }
 */
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Admin access required" }, { status: 403 });
  }

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  if (!body.name?.trim()) {
    return NextResponse.json({ error: "name is required" }, { status: 400 });
  }

  const { key, id } = await createApiKey(ctx.orgId, body.name, ctx.userId);

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.API_KEY_CREATE,
    entityType: "api_key",
    entityId: id,
    request,
  });

  // Return the full key — this is the ONLY time it's visible
  return NextResponse.json({ key, id }, { status: 201 });
}

/**
 * DELETE /api/settings/api-keys — Revoke an API key
 * Body: { keyId: string }
 */
export async function DELETE(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Admin access required" }, { status: 403 });
  }

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  if (!body.keyId) {
    return NextResponse.json({ error: "keyId is required" }, { status: 400 });
  }

  await revokeApiKey(body.keyId, ctx.orgId);

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.API_KEY_REVOKE,
    entityType: "api_key",
    entityId: body.keyId,
    request,
  });

  return NextResponse.json({ success: true });
}
