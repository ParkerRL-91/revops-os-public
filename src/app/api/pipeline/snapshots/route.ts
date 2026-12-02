import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import {
  DEAL_FIELD_ALIASES,
  getScopedFieldVisibility,
  hiddenFieldsForRole,
  redactRecords,
} from "@/lib/auth/apply-field-visibility";

/**
 * GET /api/pipeline/snapshots
 *
 * Returns deal snapshots for a given date.
 * Query params:
 *   - date (required): YYYY-MM-DD
 *   - pipeline (optional): filter by pipeline ID
 *   - owner (optional): filter by owner ID
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { searchParams } = new URL(request.url);
  const date = searchParams.get("date");

  if (!date) {
    return NextResponse.json(
      { error: "date parameter is required (YYYY-MM-DD)" },
      { status: 400 }
    );
  }

  // Validate date format
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return NextResponse.json(
      { error: "date must be in YYYY-MM-DD format" },
      { status: 400 }
    );
  }

  const params: (string | number | boolean | null)[] = [ctx.orgId, date];
  const extraWhere: string[] = [];
  let paramIdx = 3;

  const pipelineFilter = searchParams.get("pipeline");
  if (pipelineFilter) {
    extraWhere.push(`pipeline = $${paramIdx}`);
    params.push(pipelineFilter);
    paramIdx++;
  }

  const ownerFilter = searchParams.get("owner");
  if (ownerFilter) {
    extraWhere.push(`owner_id = $${paramIdx}`);
    params.push(ownerFilter);
    paramIdx++;
  }

  const extraClause =
    extraWhere.length > 0 ? " AND " + extraWhere.join(" AND ") : "";

  const rows = await client.unsafe(
    `SELECT
      deal_id,
      snapshot_date,
      amount,
      stage,
      probability,
      owner_id,
      close_date,
      pipeline,
      forecast_category,
      is_closed
    FROM pipeline_snapshots
    WHERE org_id = $1
      AND snapshot_date = $2
      ${extraClause}
    ORDER BY amount DESC NULLS LAST`,
    params
  );

  // Field-level RBAC: snapshot rows are per-deal copies of restricted CRM
  // properties (amount, stage, owner), so the same visibility rules apply.
  const dealVisibility = await getScopedFieldVisibility(ctx.orgId, "deals");
  const hiddenFields = hiddenFieldsForRole(dealVisibility, ctx.role);

  return NextResponse.json({
    date,
    count: rows.length,
    snapshots: redactRecords(Array.from(rows), hiddenFields, DEAL_FIELD_ALIASES),
  });
}
