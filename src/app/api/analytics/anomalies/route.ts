import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { detectAnomalies } from "@/lib/analytics/anomaly-alerts";

/**
 * GET /api/analytics/anomalies
 *
 * Returns detected anomalies in pipeline data.
 */
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  try {
    const result = await detectAnomalies(ctx.orgId);
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to detect anomalies" },
      { status: 500 }
    );
  }
}
