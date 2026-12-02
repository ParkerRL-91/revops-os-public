import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { readJson } from "@/lib/api/read-json";

// GET /api/goals — list all goals for the org
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  try {
    const rows = await db.query.goals.findMany({
      where: eq(schema.goals.orgId, ctx.orgId),
      orderBy: (g, { desc }) => [desc(g.createdAt)],
    });
    return NextResponse.json({ goals: rows });
  } catch {
    return NextResponse.json({ goals: [] });
  }
}

// POST /api/goals — create a new goal
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const { name, type, targetValue, periodType, periodStart, periodEnd, ownerId, pipelineId } = body;

  if (!name || !type || !targetValue) {
    return NextResponse.json(
      { error: "Name, type, and targetValue are required" },
      { status: 400 }
    );
  }

  if (ctx.role === "viewer") {
    return NextResponse.json(
      { error: "Insufficient permissions" },
      { status: 403 }
    );
  }

  try {
    const [goal] = await db
      .insert(schema.goals)
      .values({
        orgId: ctx.orgId,
        name,
        type: type || "revenue",
        targetValue: Number(targetValue),
        periodType: periodType || "quarterly",
        periodStart: periodStart ? new Date(periodStart) : new Date(),
        periodEnd: periodEnd
          ? new Date(periodEnd)
          : new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
        ownerId: ownerId || null,
        pipelineId: pipelineId || null,
        createdBy: ctx.userId,
      })
      .returning();

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.GOAL_CREATE,
      entityType: "goal",
      entityId: goal.id,
      changes: { goal: { before: null, after: { name: goal.name, type: goal.type, targetValue: goal.targetValue } } },
      request,
    });

    return NextResponse.json({ goal, created: true });
  } catch (e) {
    console.error("Failed to create goal:", e);
    return NextResponse.json(
      { error: "Failed to create goal" },
      { status: 500 }
    );
  }
}
