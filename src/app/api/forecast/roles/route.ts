import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db } from "@/lib/db";
import { forecastRoles } from "@/lib/db/forecast-schema";
import { eq } from "drizzle-orm";
import { getErrorMessage } from "@/lib/utils";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { readJson } from "@/lib/api/read-json";
import { validateRampSchedule, validateMonthlyCost } from "@/lib/forecast/role-overrides";

// GET /api/forecast/roles
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const roles = await db
    .select()
    .from(forecastRoles)
    .where(eq(forecastRoles.orgId, ctx.orgId))
    .orderBy(forecastRoles.sortOrder);

  return NextResponse.json({ roles });
}

// POST /api/forecast/roles — create role
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  if (ctx.role === "viewer") {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const { key, displayName, roleType, sortOrder, rampSchedule, monthlyCost } = body;

  if (!key || !displayName) {
    return NextResponse.json({ error: "key and displayName required" }, { status: 400 });
  }

  const rampResult = validateRampSchedule(rampSchedule);
  if (!rampResult.ok) {
    return NextResponse.json({ error: rampResult.error }, { status: 400 });
  }
  const costResult = validateMonthlyCost(monthlyCost);
  if (!costResult.ok) {
    return NextResponse.json({ error: costResult.error }, { status: 400 });
  }

  try {
    const [role] = await db
      .insert(forecastRoles)
      .values({
        orgId: ctx.orgId,
        key: key.toLowerCase().replace(/\s+/g, "_"),
        displayName,
        roleType: roleType || "seller",
        sortOrder: sortOrder ?? 0,
        rampSchedule: rampResult.value,
        monthlyCost: costResult.value,
      })
      .returning();

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.FORECAST_ROLE_CREATE,
      entityType: "forecast_role",
      entityId: role.id,
      changes: { role: { before: null, after: { key: role.key, displayName: role.displayName } } },
      request,
    });

    return NextResponse.json({ role, created: true });
  } catch (e: unknown) {
    if ((e as { code?: string })?.code === "23505") {
      return NextResponse.json({ error: "Role key already exists" }, { status: 409 });
    }
    console.error("Failed to create role:", getErrorMessage(e));
    return NextResponse.json({ error: "Failed to create role" }, { status: 500 });
  }
}

// PUT /api/forecast/roles — bulk upsert roles
export async function PUT(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  if (ctx.role === "viewer") {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const { roles } = body as {
    roles: Array<{
      key: string;
      displayName: string;
      roleType?: string;
      sortOrder?: number;
      rampSchedule?: number[] | null;
      monthlyCost?: number | null;
    }>;
  };

  if (!Array.isArray(roles)) {
    return NextResponse.json({ error: "roles must be an array" }, { status: 400 });
  }

  const validated: Array<{ key: string; displayName: string; roleType?: string; sortOrder?: number; rampSchedule: number[] | null | undefined; monthlyCost: number | null | undefined }> = [];
  for (const r of roles) {
    const rampResult = validateRampSchedule(r.rampSchedule);
    if (!rampResult.ok) {
      return NextResponse.json({ error: `${r.key}: ${rampResult.error}` }, { status: 400 });
    }
    const costResult = validateMonthlyCost(r.monthlyCost);
    if (!costResult.ok) {
      return NextResponse.json({ error: `${r.key}: ${costResult.error}` }, { status: 400 });
    }
    validated.push({
      ...r,
      rampSchedule: r.rampSchedule === undefined ? undefined : rampResult.value,
      monthlyCost: r.monthlyCost === undefined ? undefined : costResult.value,
    });
  }

  try {
    await db.transaction(async (tx) => {
      const stored = await tx.select().from(forecastRoles).where(eq(forecastRoles.orgId, ctx.orgId));
      const storedByKey = new Map(stored.map((row) => [row.key, row]));

      await tx.delete(forecastRoles).where(eq(forecastRoles.orgId, ctx.orgId));

      if (validated.length > 0) {
        await tx.insert(forecastRoles).values(
          validated.map((r, i) => {
            const key = r.key.toLowerCase().replace(/[^a-z0-9_]/g, "");
            const existing = storedByKey.get(key);
            return {
              orgId: ctx.orgId,
              key,
              displayName: r.displayName,
              roleType: r.roleType || existing?.roleType || "seller",
              sortOrder: r.sortOrder ?? existing?.sortOrder ?? i,
              rampSchedule: r.rampSchedule === undefined ? (existing?.rampSchedule ?? null) : r.rampSchedule,
              monthlyCost: r.monthlyCost === undefined ? (existing?.monthlyCost ?? null) : r.monthlyCost,
            };
          })
        );
      }
    });

    const updated = await db
      .select()
      .from(forecastRoles)
      .where(eq(forecastRoles.orgId, ctx.orgId))
      .orderBy(forecastRoles.sortOrder);

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.FORECAST_ROLE_UPDATE,
      entityType: "forecast_role",
      changes: { roles: { before: undefined, after: updated } },
      request,
    });

    return NextResponse.json({ roles: updated });
  } catch (e) {
    console.error("Failed to save roles:", e);
    return NextResponse.json({ error: "Failed to save roles" }, { status: 500 });
  }
}
