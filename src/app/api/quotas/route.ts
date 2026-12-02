import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq, and, isNull } from "drizzle-orm";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { resolveQuotaDimensions } from "@/lib/team/quota-resolver";
import { getOrgConfigSection } from "@/lib/config/registry";
import { readJson } from "@/lib/api/read-json";

/**
 * GET /api/quotas?period=Q2-2026&planId=<uuid>
 *
 * Returns team quota and all per-rep quotas for the given period. If period
 * is omitted, returns all periods for the org (for historical view).
 *
 * `planId` is optional. Omitted (the legacy default)
 * returns only `plan_id IS NULL` rows exactly as before this change — the
 * response shape gains a `dimensions` field per row (resolved via
 * resolveQuotaDimensions) but every pre-existing field is unchanged.
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { searchParams } = new URL(request.url);
  const period = searchParams.get("period");
  const planId = searchParams.get("planId");

  try {
    const conditions = [eq(schema.quotas.orgId, ctx.orgId)];
    if (period) conditions.push(eq(schema.quotas.period, period));
    conditions.push(planId ? eq(schema.quotas.planId, planId) : isNull(schema.quotas.planId));

    const rows = await db.query.quotas.findMany({
      where: and(...conditions),
      orderBy: (q, { asc }) => [asc(q.period), asc(q.ownerId)],
    });

    const orgSettings = await getOrgConfigSection(ctx.orgId, "orgSettings");
    const withDimensions = rows.map((row) => ({
      ...row,
      dimensions: resolveQuotaDimensions(row, row.ownerId, orgSettings),
    }));

    const teamRow = withDimensions.find((r) => r.ownerId === "team") ?? null;
    const repRows = withDimensions.filter((r) => r.ownerId !== "team");

    return NextResponse.json({ team: teamRow, reps: repRows });
  } catch {
    return NextResponse.json({ team: null, reps: [] });
  }
}

/**
 * PUT /api/quotas
 *
 * Upserts quotas for a period. Body shape:
 * {
 *   period: "Q2-2026",
 *   teamQuota: 2400000,
 *   adjustmentReason?: string,
 *   planId?: "<uuid>",
 *   reps: [
 *     { ownerId: "12345", quota: 350000, rampMonths?: 6, rampCurrentMonth?: 3 },
 *     ...
 *   ]
 * }
 *
 * Team quota is a single row with ownerId='team'.
 * Each rep row is upserted individually.
 * Version is incremented on each update.
 *
 * `planId` is optional. Omitted (the legacy default)
 * writes `plan_id = NULL` exactly as before this change, hitting the legacy
 * partial unique index `idx_quotas_org_period_owner ... WHERE plan_id IS
 * NULL`. A caller that passes `planId` upserts against the plan-scoped
 * unique index instead, so a second concurrent plan's quotas can never
 * collide with (or overwrite) the legacy row for the same period/owner.
 */
export async function PUT(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role === "viewer") {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const { period, teamQuota, adjustmentReason, reps = [], planId = null } = body;

  if (!period || typeof teamQuota !== "number") {
    return NextResponse.json(
      { error: "period and teamQuota are required" },
      { status: 400 }
    );
  }
  if (planId !== null && typeof planId !== "string") {
    return NextResponse.json({ error: "planId must be a string or omitted" }, { status: 400 });
  }

  const planCondition = planId ? eq(schema.quotas.planId, planId) : isNull(schema.quotas.planId);

  try {
    // Capture before-state for the audit trail
    const beforeRows = await db.query.quotas.findMany({
      where: and(
        eq(schema.quotas.orgId, ctx.orgId),
        eq(schema.quotas.period, period),
        planCondition
      ),
    });
    const before = {
      team: beforeRows.find((r) => r.ownerId === "team")?.totalQuota ?? null,
      reps: beforeRows
        .filter((r) => r.ownerId !== "team")
        .map((r) => ({ ownerId: r.ownerId, quota: r.totalQuota })),
    };

    // Upsert team quota row
    const existingTeam = await db.query.quotas.findFirst({
      where: and(
        eq(schema.quotas.orgId, ctx.orgId),
        eq(schema.quotas.period, period),
        eq(schema.quotas.ownerId, "team"),
        planCondition
      ),
    });

    if (existingTeam) {
      await db
        .update(schema.quotas)
        .set({
          totalQuota: teamQuota,
          version: existingTeam.version + 1,
          adjustedAt: new Date(),
          adjustmentReason: adjustmentReason ?? null,
          updatedAt: new Date(),
        })
        .where(eq(schema.quotas.id, existingTeam.id));
    } else {
      await db.insert(schema.quotas).values({
        orgId: ctx.orgId,
        period,
        totalQuota: teamQuota,
        ownerId: "team",
        adjustmentReason: adjustmentReason ?? null,
        planId,
      });
    }

    // ISO-date validation — a malformed repStartDate is
    // rejected before it ever reaches a row rather than silently stored and
    // later failing to parse in the attainment engine.
    const isoDatePattern = /^\d{4}-\d{2}-\d{2}$/;

    // Upsert per-rep quotas
    for (const rep of reps as Array<{
      ownerId: string;
      quota: number;
      rampMonths?: number;
      rampCurrentMonth?: number;
      repStartDate?: string;
    }>) {
      if (!rep.ownerId || typeof rep.quota !== "number") continue;
      if (rep.repStartDate !== undefined && !isoDatePattern.test(rep.repStartDate)) {
        return NextResponse.json(
          { error: `repStartDate for ${rep.ownerId} must be an ISO date (YYYY-MM-DD)` },
          { status: 400 }
        );
      }

      const existingRep = await db.query.quotas.findFirst({
        where: and(
          eq(schema.quotas.orgId, ctx.orgId),
          eq(schema.quotas.period, period),
          eq(schema.quotas.ownerId, rep.ownerId),
          planCondition
        ),
      });

      if (existingRep) {
        await db
          .update(schema.quotas)
          .set({
            totalQuota: rep.quota,
            rampMonths: rep.rampMonths ?? null,
            rampCurrentMonth: rep.rampCurrentMonth ?? null,
            repStartDate: rep.repStartDate ?? null,
            version: existingRep.version + 1,
            adjustedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(schema.quotas.id, existingRep.id));
      } else {
        await db.insert(schema.quotas).values({
          orgId: ctx.orgId,
          period,
          totalQuota: rep.quota,
          ownerId: rep.ownerId,
          rampMonths: rep.rampMonths ?? null,
          rampCurrentMonth: rep.rampCurrentMonth ?? null,
          repStartDate: rep.repStartDate ?? null,
          planId,
        });
      }
    }

    // Return updated state
    const updated = await db.query.quotas.findMany({
      where: and(
        eq(schema.quotas.orgId, ctx.orgId),
        eq(schema.quotas.period, period),
        planCondition
      ),
      orderBy: (q, { asc }) => [asc(q.ownerId)],
    });

    const team = updated.find((r) => r.ownerId === "team") ?? null;
    const savedReps = updated.filter((r) => r.ownerId !== "team");

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.SETTINGS_UPDATE,
      entityType: "quota",
      entityId: period,
      changes: {
        quotas: {
          before,
          after: {
            team: team?.totalQuota ?? null,
            reps: savedReps.map((r) => ({ ownerId: r.ownerId, quota: r.totalQuota })),
          },
        },
      },
      request,
    });

    return NextResponse.json({ team, reps: savedReps, saved: true });
  } catch (e) {
    console.error("Failed to save quotas:", e);
    return NextResponse.json({ error: "Failed to save quotas" }, { status: 500 });
  }
}
