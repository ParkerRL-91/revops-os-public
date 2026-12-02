import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq, and, desc } from "drizzle-orm";

// GET /api/reports/:id/snapshots — list past runs for a report (compact)
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { id } = await params;

  const [report] = await db
    .select({ id: schema.reports.id })
    .from(schema.reports)
    .where(and(eq(schema.reports.id, id), eq(schema.reports.orgId, ctx.orgId)))
    .limit(1);

  if (!report) {
    return NextResponse.json({ error: "Report not found" }, { status: 404 });
  }

  const snapshots = await db
    .select({
      id: schema.reportSnapshots.id,
      executedAt: schema.reportSnapshots.executedAt,
      rowCount: schema.reportSnapshots.rowCount,
      durationMs: schema.reportSnapshots.durationMs,
    })
    .from(schema.reportSnapshots)
    .where(
      and(
        eq(schema.reportSnapshots.reportId, id),
        eq(schema.reportSnapshots.orgId, ctx.orgId)
      )
    )
    .orderBy(desc(schema.reportSnapshots.executedAt))
    .limit(50);

  return NextResponse.json({ snapshots });
}
