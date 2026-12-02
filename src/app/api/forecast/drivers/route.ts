import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db } from "@/lib/db";
import { forecastDriverDefinitions } from "@/lib/db/forecast-schema";
import { eq } from "drizzle-orm";
import { getErrorMessage } from "@/lib/utils";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";

// GET /api/forecast/drivers — list org-defined custom assumption drivers
// (the 7 system drivers are not rows here — they stay on
// forecast_assumptions, see src/lib/forecast/drivers.ts)
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const drivers = await db
    .select()
    .from(forecastDriverDefinitions)
    .where(eq(forecastDriverDefinitions.orgId, ctx.orgId));

  return NextResponse.json({ drivers });
}

// POST /api/forecast/drivers — create a custom driver definition
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  if (ctx.role === "viewer") {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  let body: { key?: string; label?: string; defaultValue?: number };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { key, label } = body;
  const defaultValue = body.defaultValue ?? 0;

  if (!key || typeof key !== "string" || !/^[a-z0-9_]+$/.test(key)) {
    return NextResponse.json({ error: "key is required and must match [a-z0-9_]+" }, { status: 400 });
  }
  if (!label || typeof label !== "string") {
    return NextResponse.json({ error: "label is required" }, { status: 400 });
  }
  if (typeof defaultValue !== "number" || !Number.isFinite(defaultValue)) {
    return NextResponse.json({ error: "defaultValue must be a finite number" }, { status: 400 });
  }

  try {
    const [driver] = await db
      .insert(forecastDriverDefinitions)
      .values({ orgId: ctx.orgId, key, label, defaultValue })
      .returning();

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.FORECAST_DRIVER_DEFINITION_UPDATE,
      entityType: "forecast_driver_definition",
      entityId: driver.id,
      changes: { driver: { before: null, after: { key: driver.key, label: driver.label, defaultValue: driver.defaultValue } } },
      request,
    });

    return NextResponse.json({ driver, created: true });
  } catch (e: unknown) {
    if ((e as { code?: string })?.code === "23505") {
      return NextResponse.json({ error: "Driver key already exists" }, { status: 409 });
    }
    console.error("Failed to create driver:", getErrorMessage(e));
    return NextResponse.json({ error: "Failed to create driver" }, { status: 500 });
  }
}

// PUT /api/forecast/drivers — update an existing driver (label, defaultValue, archived)
export async function PUT(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  if (ctx.role === "viewer") {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  let body: { id?: string; label?: string; defaultValue?: number; archived?: boolean };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { id } = body;
  if (!id) {
    return NextResponse.json({ error: "id is required" }, { status: 400 });
  }

  const [existing] = await db
    .select()
    .from(forecastDriverDefinitions)
    .where(eq(forecastDriverDefinitions.id, id));

  if (!existing || existing.orgId !== ctx.orgId) {
    return NextResponse.json({ error: "Driver not found" }, { status: 404 });
  }

  if (body.defaultValue !== undefined && (typeof body.defaultValue !== "number" || !Number.isFinite(body.defaultValue))) {
    return NextResponse.json({ error: "defaultValue must be a finite number" }, { status: 400 });
  }

  const updates: Record<string, unknown> = { updatedAt: new Date() };
  if (body.label !== undefined) updates.label = body.label;
  if (body.defaultValue !== undefined) updates.defaultValue = body.defaultValue;
  if (body.archived !== undefined) updates.archived = body.archived;

  const [updated] = await db
    .update(forecastDriverDefinitions)
    .set(updates)
    .where(eq(forecastDriverDefinitions.id, id))
    .returning();

  const changes: Record<string, { before: unknown; after: unknown }> = {};
  if (body.label !== undefined) changes.label = { before: existing.label, after: updated.label };
  if (body.defaultValue !== undefined) changes.defaultValue = { before: existing.defaultValue, after: updated.defaultValue };
  if (body.archived !== undefined) changes.archived = { before: existing.archived, after: updated.archived };

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.FORECAST_DRIVER_DEFINITION_UPDATE,
    entityType: "forecast_driver_definition",
    entityId: id,
    changes,
    request,
  });

  return NextResponse.json({ driver: updated });
}
