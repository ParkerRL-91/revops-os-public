import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { computeCohortRetention } from "@/lib/rev-rec/cohort-retention";

/**
 * GET /api/revenue-intelligence/cohort
 *
 * Returns cohort retention data (revenue or logo).
 *
 * Query params:
 *   - type: "revenue" | "logo" (default "revenue")
 *   - pipeline: HubSpot pipeline ID — restricts to deals in this pipeline
 *   - owner: HubSpot owner ID — restricts to deals owned by this rep
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  try {
    const { searchParams } = new URL(request.url);
    const typeParam = searchParams.get("type");
    const type =
      typeParam === "logo" ? "logo" : "revenue";

    const pipeline = searchParams.get("pipeline");
    const owner = searchParams.get("owner");

    const result = await computeCohortRetention(ctx.orgId, type, { pipeline, owner });

    return NextResponse.json(result);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to compute cohort retention";
    console.error("[Cohort API]", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
