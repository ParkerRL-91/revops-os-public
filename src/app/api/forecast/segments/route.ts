import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db } from "@/lib/db";
import { forecastSegments } from "@/lib/db/forecast-schema";
import { eq } from "drizzle-orm";
import { getErrorMessage } from "@/lib/utils";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { readJson } from "@/lib/api/read-json";

// GET /api/forecast/segments
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const segments = await db
    .select()
    .from(forecastSegments)
    .where(eq(forecastSegments.orgId, ctx.orgId))
    .orderBy(forecastSegments.sortOrder);

  return NextResponse.json({ segments });
}

// POST /api/forecast/segments — create segment
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  if (ctx.role === "viewer") {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const { key, displayName, color, sortOrder } = body;

  if (!key || !displayName) {
    return NextResponse.json({ error: "key and displayName required" }, { status: 400 });
  }

  // A new market sorts after the existing ones.
  const existing = await db
    .select({ id: forecastSegments.id })
    .from(forecastSegments)
    .where(eq(forecastSegments.orgId, ctx.orgId));

  try {
    const [segment] = await db
      .insert(forecastSegments)
      .values({
        orgId: ctx.orgId,
        key: key.toLowerCase().replace(/\s+/g, "_"),
        displayName,
        color: color || "#6366f1",
        sortOrder: sortOrder ?? existing.length,
      })
      .returning();

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.FORECAST_SEGMENT_CREATE,
      entityType: "forecast_segment",
      entityId: segment.id,
      changes: { segment: { before: null, after: { key: segment.key, displayName: segment.displayName } } },
      request,
    });

    return NextResponse.json({ segment, created: true });
  } catch (e: unknown) {
    if ((e as { code?: string })?.code === "23505") {
      return NextResponse.json({ error: "Segment key already exists" }, { status: 409 });
    }
    console.error("Failed to create segment:", getErrorMessage(e));
    return NextResponse.json({ error: "Failed to create segment" }, { status: 500 });
  }
}

// PUT /api/forecast/segments — bulk upsert segments
export async function PUT(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  if (ctx.role === "viewer") {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const { segments } = body as {
    segments: Array<{ key: string; displayName: string; color?: string; sortOrder?: number }>;
  };

  if (!Array.isArray(segments)) {
    return NextResponse.json({ error: "segments must be an array" }, { status: 400 });
  }

  try {
    await db.transaction(async (tx) => {
      const stored = await tx.select().from(forecastSegments).where(eq(forecastSegments.orgId, ctx.orgId));
      const storedByKey = new Map(stored.map((row) => [row.key, row]));

      await tx.delete(forecastSegments).where(eq(forecastSegments.orgId, ctx.orgId));

      if (segments.length > 0) {
        await tx.insert(forecastSegments).values(
          segments.map((s, i) => {
            const key = s.key.toLowerCase().replace(/[^a-z0-9_]/g, "");
            const existing = storedByKey.get(key);
            return {
              orgId: ctx.orgId,
              key,
              displayName: s.displayName,
              color: (s.color === undefined ? existing?.color : s.color) || "#6366f1",
              sortOrder: s.sortOrder ?? existing?.sortOrder ?? i,
            };
          })
        );
      }
    });

    const updated = await db
      .select()
      .from(forecastSegments)
      .where(eq(forecastSegments.orgId, ctx.orgId))
      .orderBy(forecastSegments.sortOrder);

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.FORECAST_SEGMENT_UPDATE,
      entityType: "forecast_segment",
      changes: { segments: { before: undefined, after: updated } },
      request,
    });

    return NextResponse.json({ segments: updated });
  } catch (e) {
    console.error("Failed to save segments:", e);
    return NextResponse.json({ error: "Failed to save segments" }, { status: 500 });
  }
}
