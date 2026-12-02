import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { computeRepAttainment } from "@/lib/team/attainment";
import { getOrgConfigSection } from "@/lib/config/registry";

/**
 * GET /api/team/attainment
 *
 * Returns per-rep attainment over the org's configured lookback window
 * (default 4 periods, quarterly cadence — see orgConfig.quotaConfig /
 * orgConfig.orgSettings), including ramp-adjusted
 * quotas, rolling average, and calibrated expected.
 */
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  try {
    const [orgSettings, quotaConfig] = await Promise.all([
      getOrgConfigSection(ctx.orgId, "orgSettings"),
      getOrgConfigSection(ctx.orgId, "quotaConfig"),
    ]);
    const result = await computeRepAttainment(ctx.orgId, orgSettings, quotaConfig);
    return NextResponse.json(result);
  } catch (e) {
    console.error("Failed to compute attainment:", e);
    // No decoy reps/periods payload on the error body — a 500 whose shape
    // matches a valid empty result lets clients render a failure as the
    // "no data yet" state (the error≠empty class).
    return NextResponse.json({ error: "Failed to compute attainment" }, { status: 500 });
  }
}
