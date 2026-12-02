import { NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { groupDashboards } from "@/lib/navigation/menu";

// GET /api/dashboards/menu — dashboard names for the left menu, split into premade, yours and shared (every role).
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  try {
    const rows = await db
      .select({ id: schema.dashboards.id, name: schema.dashboards.name, isDefault: schema.dashboards.isDefault, createdBy: schema.dashboards.createdBy })
      .from(schema.dashboards)
      .where(eq(schema.dashboards.orgId, ctx.orgId))
      .orderBy(desc(schema.dashboards.createdAt));
    return NextResponse.json(groupDashboards(rows, ctx.userId ?? null));
  } catch (e) {
    console.error(`[dashboards] menu list failed for org=${ctx.orgId}:`, e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Failed to load dashboards" }, { status: 500 });
  }
}
