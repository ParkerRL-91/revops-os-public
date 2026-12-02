import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { runDataQualityChecks, dispatchAlertsForResults, loadDataQualitySettings, type CheckConfig } from "@/lib/data-quality/engine";

/**
 * POST /api/data-quality/run
 *
 * Triggers a data quality scan for the org and stores results.
 *
 * Body (optional): `{ checkId }` runs only that one check — the automation
 * page's per-job "Retry Now" uses this so retrying a single failed check
 * doesn't re-run the whole suite. With no body, runs all enabled checks.
 */
// audit-exempt: derived-data recompute (check results); check configuration changes are audited via checks/[id] and settings routes
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role === "viewer") {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  let checkId: string | undefined;
  try {
    const body = await request.json();
    if (body && typeof body === "object" && typeof body.checkId === "string") {
      checkId = body.checkId;
    }
  } catch {
    // No/invalid body — run the full suite.
  }

  try {
    // Load all enabled checks
    const checks = await db.query.dataQualityChecks.findMany({
      where: eq(schema.dataQualityChecks.orgId, ctx.orgId),
    });

    if (checkId && !checks.some((c) => c.id === checkId)) {
      return NextResponse.json({ error: "Check not found" }, { status: 404 });
    }

    const enabledChecks = checks
      .filter((c) => c.enabled)
      .filter((c) => !checkId || c.id === checkId)
      .map((c) => ({
        id: c.id,
        name: c.name,
        description: c.description,
        category: c.category,
        objectType: c.objectType,
        severity: c.severity,
        checkConfig: c.checkConfig as CheckConfig,
        builtIn: c.builtIn,
      }));

    // Run all checks, applying org-configured category weights/severity/enabled
    const settings = await loadDataQualitySettings(ctx.orgId);
    const runResult = await runDataQualityChecks(ctx.orgId, enabledChecks, settings);

    // Store results
    if (runResult.results.length > 0) {
      await db.insert(schema.dataQualityResults).values(
        runResult.results.map((r) => ({
          orgId: ctx.orgId,
          checkId: r.checkId,
          totalRecords: r.totalRecords,
          passed: r.passed,
          failed: r.failed,
          score: r.score,
          sampleRecords: r.sampleRecords,
        }))
      );
    }

    // Dispatch alerts for failing checks with alertConfig set — the manual
    // run path previously never did this, so alerting only worked if a
    // check also happened to have a schedule configured.
    await dispatchAlertsForResults(ctx.orgId, runResult.results, checks, settings, runResult.overallScore);

    return NextResponse.json(runResult);
  } catch (e) {
    console.error("Failed to run data quality checks:", e);
    return NextResponse.json({ error: "Failed to run checks" }, { status: 500 });
  }
}
