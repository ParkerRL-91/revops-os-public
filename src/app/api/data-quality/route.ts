import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq, and } from "drizzle-orm";
import { getBuiltInCheckSeeds } from "@/lib/data-quality/engine";

/**
 * GET /api/data-quality
 *
 * Returns all checks for the org. Seeds built-in checks on first call.
 */
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  try {
    // Check if built-in checks exist; seed if not
    const existing = await db.query.dataQualityChecks.findFirst({
      where: and(
        eq(schema.dataQualityChecks.orgId, ctx.orgId),
        eq(schema.dataQualityChecks.builtIn, true)
      ),
    });

    if (!existing) {
      const seeds = getBuiltInCheckSeeds(ctx.orgId);
      if (seeds.length > 0) {
        await db.insert(schema.dataQualityChecks).values(seeds);
      }
    }

    // Fetch all checks
    const checks = await db.query.dataQualityChecks.findMany({
      where: eq(schema.dataQualityChecks.orgId, ctx.orgId),
      orderBy: (c, { asc }) => [asc(c.category), asc(c.name)],
    });

    // Fetch latest results
    const results = await db.query.dataQualityResults.findMany({
      where: eq(schema.dataQualityResults.orgId, ctx.orgId),
      orderBy: (r, { desc }) => [desc(r.runAt)],
    });

    // Map: latest result per check
    const latestByCheck = new Map<string, (typeof results)[0]>();
    for (const r of results) {
      if (!latestByCheck.has(r.checkId)) {
        latestByCheck.set(r.checkId, r);
      }
    }

    return NextResponse.json({
      checks: checks.map((c) => ({
        ...c,
        latestResult: latestByCheck.get(c.id) ?? null,
      })),
    });
  } catch (e) {
    console.error("Failed to fetch data quality checks:", e);
    return NextResponse.json({ error: "Failed to fetch checks" }, { status: 500 });
  }
}
