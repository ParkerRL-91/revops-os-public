import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq, desc } from "drizzle-orm";

// GET /api/forecast/snapshots?scenarioId=xxx — list snapshots for comparison
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { searchParams } = new URL(request.url);
  const scenarioId = searchParams.get("scenarioId");

  if (!scenarioId) {
    return NextResponse.json(
      { error: "scenarioId query parameter is required" },
      { status: 400 }
    );
  }

  // Verify the scenario belongs to this org
  const scenario = await db.query.forecastScenarios.findFirst({
    where: eq(schema.forecastScenarios.id, scenarioId),
  });

  if (!scenario || scenario.orgId !== ctx.orgId) {
    return NextResponse.json(
      { error: "Scenario not found" },
      { status: 404 }
    );
  }

  const snapshots = await db
    .select()
    .from(schema.forecastScenarioSnapshots)
    .where(eq(schema.forecastScenarioSnapshots.scenarioId, scenarioId))
    .orderBy(desc(schema.forecastScenarioSnapshots.createdAt));

  return NextResponse.json({ snapshots });
}
