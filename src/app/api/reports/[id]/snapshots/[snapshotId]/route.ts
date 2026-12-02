import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq, and } from "drizzle-orm";

// GET /api/reports/:id/snapshots/:snapshotId — fetch one past run's stored rows
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string; snapshotId: string }> }
) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { id, snapshotId } = await params;

  const [snapshot] = await db
    .select({
      id: schema.reportSnapshots.id,
      reportId: schema.reportSnapshots.reportId,
      executedAt: schema.reportSnapshots.executedAt,
      rowCount: schema.reportSnapshots.rowCount,
      durationMs: schema.reportSnapshots.durationMs,
      data: schema.reportSnapshots.data,
    })
    .from(schema.reportSnapshots)
    .where(
      and(
        eq(schema.reportSnapshots.id, snapshotId),
        eq(schema.reportSnapshots.reportId, id),
        eq(schema.reportSnapshots.orgId, ctx.orgId)
      )
    )
    .limit(1);

  if (!snapshot) {
    return NextResponse.json({ error: "Snapshot not found" }, { status: 404 });
  }

  return NextResponse.json({ snapshot });
}
