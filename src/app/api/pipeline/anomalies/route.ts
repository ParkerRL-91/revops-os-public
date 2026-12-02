import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { detectAnomalies } from "@/lib/ai/anomaly-detector";
import {
  getScopedFieldVisibility,
  hiddenFieldsForRole,
} from "@/lib/auth/apply-field-visibility";

/**
 * GET /api/pipeline/anomalies
 *
 * Returns current pipeline anomalies detected by comparing this week
 * to the trailing 4-week baseline.
 */
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  try {
    const result = await detectAnomalies(ctx.orgId);

    // Field-level RBAC: cluster anomalies list affected deal names verbatim,
    // so drop that list when deals.dealname is restricted for this role.
    const dealVisibility = await getScopedFieldVisibility(ctx.orgId, "deals");
    const hiddenFields = hiddenFieldsForRole(dealVisibility, ctx.role);
    if (hiddenFields.has("dealname")) {
      result.anomalies = result.anomalies.map(
        ({ affectedDeals: _affectedDeals, ...rest }) => rest
      );
    }

    return NextResponse.json(result);
  } catch (e) {
    console.error("Anomaly detection failed:", e);
    return NextResponse.json({ error: "Anomaly detection failed" }, { status: 500 });
  }
}
