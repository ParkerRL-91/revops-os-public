import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { buildScoreTrend } from "@/lib/data-quality/trend";
import { loadDataQualitySettings } from "@/lib/data-quality/engine";

/**
 * GET /api/data-quality/history
 *
 * Returns the day-level score trend for the org, built from every
 * historical row in dataQualityResults (not just the latest run).
 *
 * Uses the org's configured category weights so the trend line
 * stays consistent with the headline score once an org customizes weights,
 * falling back to fixed severity weights when no settings exist.
 */
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  try {
    const [checks, results, settings] = await Promise.all([
      db.query.dataQualityChecks.findMany({
        where: eq(schema.dataQualityChecks.orgId, ctx.orgId),
      }),
      db.query.dataQualityResults.findMany({
        where: eq(schema.dataQualityResults.orgId, ctx.orgId),
      }),
      loadDataQualitySettings(ctx.orgId),
    ]);

    const checkById = new Map(checks.map((c) => [c.id, c]));

    const trend = buildScoreTrend(
      results.map((r) => ({
        runAt: r.runAt,
        score: r.score,
        severity: checkById.get(r.checkId)?.severity ?? "info",
        category: checkById.get(r.checkId)?.category ?? "",
      })),
      settings
    );

    return NextResponse.json({ trend });
  } catch (e) {
    console.error("Failed to fetch data quality history:", e);
    return NextResponse.json({ error: "Failed to fetch history" }, { status: 500 });
  }
}
