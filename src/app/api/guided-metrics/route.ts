import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { CATALOG_VERSION } from "@/lib/guided-metrics/catalog";
import { loadContextForRole } from "@/lib/guided-metrics/server";

/**
 * GET /api/guided-metrics
 *
 * The org's readiness context for guided metrics: synced object counts, how
 * many records fill each property, pipelines, explicit field mappings, org
 * settings, deal currencies, quota targets and value lists. Fields hidden from
 * the caller's role are removed. The guide computes readiness from this with
 * the same pure functions the preview and save routes use, so a metric's
 * status updates as soon as a question is answered.
 */
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  try {
    const context = await loadContextForRole(ctx.orgId, ctx.role);
    return NextResponse.json({ context, role: ctx.role, catalogVersion: CATALOG_VERSION });
  } catch (error) {
    console.error("guided-metrics context failed:", error);
    return NextResponse.json({ error: "Could not check your data for guided metrics. Try again." }, { status: 500 });
  }
}
