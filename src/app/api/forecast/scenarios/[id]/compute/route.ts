import { NextResponse, type NextRequest } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db } from "@/lib/db";
import { forecastScenarios } from "@/lib/db/forecast-schema";
import { eq, and } from "drizzle-orm";
import { computeForecast } from "@/lib/forecast/engines/orchestrator";

// POST /api/forecast/scenarios/:id/compute — trigger forecast computation
// audit-exempt: derived-data recompute (forecast outputs); scenario configuration changes are audited on their own routes
export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  // Compute writes to DB — require non-viewer role
  if (ctx.role === "viewer") {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  const { id } = await params;

  const [scenario] = await db
    .select()
    .from(forecastScenarios)
    .where(and(eq(forecastScenarios.id, id), eq(forecastScenarios.orgId, ctx.orgId)));

  if (!scenario) {
    return NextResponse.json({ error: "Scenario not found" }, { status: 404 });
  }

  try {
    const result = await computeForecast(ctx.orgId, id);
    return NextResponse.json(result);
  } catch (e) {
    console.error("Forecast computation failed:", e);
    return NextResponse.json(
      { error: "Forecast computation failed" },
      { status: 500 }
    );
  }
}
