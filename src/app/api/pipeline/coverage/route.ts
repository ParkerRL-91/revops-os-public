import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq, and } from "drizzle-orm";
import { computeCoverage, currentQuarter } from "@/lib/pipeline/coverage";
import { getOrgConfigSection } from "@/lib/config/registry";
import {
  DEAL_FIELD_ALIASES,
  getScopedFieldVisibility,
  hiddenFieldsForRole,
  redactRecords,
} from "@/lib/auth/apply-field-visibility";

/**
 * GET /api/pipeline/coverage?period=Q2-2026
 *
 * Returns pipeline coverage ratio for the specified period.
 * Requires quota to be set in settings — returns quota: 0 with coverageRatio: 0
 * if no quota is found (frontend shows "Set quota in Settings").
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { searchParams } = new URL(request.url);
  const period = searchParams.get("period") ?? currentQuarter();

  try {
    // Load team + per-rep quotas from DB
    const quotaRows = await db.query.quotas.findMany({
      where: and(
        eq(schema.quotas.orgId, ctx.orgId),
        eq(schema.quotas.period, period)
      ),
    });

    const teamRow = quotaRows.find((r) => r.ownerId === "team");
    const repRows = quotaRows.filter((r) => r.ownerId !== "team");

    const teamQuota = teamRow?.totalQuota ?? 0;
    const repQuotas: Record<string, number> = {};
    for (const r of repRows) {
      repQuotas[r.ownerId] = r.totalQuota;
    }

    const [orgSettings, quotaConfig] = await Promise.all([
      getOrgConfigSection(ctx.orgId, "orgSettings"),
      getOrgConfigSection(ctx.orgId, "quotaConfig"),
    ]);

    const result = await computeCoverage({
      orgId: ctx.orgId,
      period,
      teamQuota,
      repQuotas,
      orgSettings,
      quotaConfig,
    });

    // Field-level RBAC: `deals` is a per-record audit-trail array carrying
    // dealName/amount/weightedAmount verbatim — redact it like risks/route.ts.
    // byRep/coverageRatio/etc. are org- or rep-level aggregates with no
    // per-record fields and are left untouched.
    const dealVisibility = await getScopedFieldVisibility(ctx.orgId, "deals");
    const hiddenFields = hiddenFieldsForRole(dealVisibility, ctx.role);

    return NextResponse.json({
      ...result,
      deals: redactRecords(result.deals, hiddenFields, DEAL_FIELD_ALIASES),
    });
  } catch (e) {
    console.error("Pipeline coverage error:", e);
    return NextResponse.json({ error: "Failed to compute coverage" }, { status: 500 });
  }
}
