import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";

const PERIOD_REGEX = /^\d{4}-\d{2}$/;

/**
 * GET /api/rev-rec/periods — list closed periods for the org.
 *
 * An org with no closed periods (the default) returns
 * an empty list, and generate/route.ts's destructive regeneration is
 * unaffected by this table's mere existence.
 */
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const rows = await client.unsafe(
    `SELECT period, locked_by, locked_at FROM rev_rec_period_locks WHERE org_id = $1 ORDER BY period DESC`,
    [ctx.orgId]
  );

  return NextResponse.json({
    periods: rows.map((r) => ({
      period: String(r.period),
      lockedBy: r.locked_by ? String(r.locked_by) : null,
      lockedAt: r.locked_at,
    })),
  });
}

/**
 * POST /api/rev-rec/periods — close (lock) a period.
 * Body: { period: "YYYY-MM" }
 *
 * Closing is opt-in and admin-only: once closed, generate/route.ts refuses
 * to rewrite any schedule with an allocation in that month (see
 * scheduleBlockedByPeriodLock in generate/route.ts).
 */
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Admin access required" }, { status: 403 });
  }

  let body: { period?: string } = {};
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const period = body.period;
  if (!period || !PERIOD_REGEX.test(period)) {
    return NextResponse.json({ error: "period must be in YYYY-MM format" }, { status: 400 });
  }

  await client.unsafe(
    `INSERT INTO rev_rec_period_locks (id, org_id, period, locked_by, locked_at)
     VALUES (gen_random_uuid(), $1, $2, $3, NOW())
     ON CONFLICT (org_id, period) DO NOTHING`,
    [ctx.orgId, period, ctx.userId ?? null]
  );

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.REV_REC_PERIOD_CLOSE,
    entityType: "rev_rec_period_locks",
    entityId: period,
    changes: { period: { before: null, after: period } },
    request,
  });

  return NextResponse.json({ period, closed: true });
}

/**
 * DELETE /api/rev-rec/periods — reopen a period.
 * Body: { period: "YYYY-MM" }
 */
export async function DELETE(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Admin access required" }, { status: 403 });
  }

  let body: { period?: string } = {};
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const period = body.period;
  if (!period || !PERIOD_REGEX.test(period)) {
    return NextResponse.json({ error: "period must be in YYYY-MM format" }, { status: 400 });
  }

  await client.unsafe(`DELETE FROM rev_rec_period_locks WHERE org_id = $1 AND period = $2`, [
    ctx.orgId,
    period,
  ]);

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.REV_REC_PERIOD_REOPEN,
    entityType: "rev_rec_period_locks",
    entityId: period,
    changes: { period: { before: period, after: null } },
    request,
  });

  return NextResponse.json({ period, closed: false });
}
