import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import { computeBySegment, type SegmentDefinition } from "@/lib/analytics/segments";
import type { FilterGroup } from "@/lib/rules";

/**
 * GET /api/analytics/by-segment?type=segment&startDate=...&endDate=...&pipeline=...&owner=...
 *
 * Computes key metrics broken out by segment definitions.
 * Defaults to type=segment (ACV bands) — unchanged by 
 * Pass type=territory, or any org-defined dimension key, for that breakdown.
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { searchParams } = new URL(request.url);
  const segType = searchParams.get("type") ?? "segment";
  const startDate = searchParams.get("startDate") ?? undefined;
  const endDate = searchParams.get("endDate") ?? undefined;
  const pipeline = searchParams.get("pipeline") ?? undefined;
  const owner = searchParams.get("owner") ?? undefined;

  try {
    // Fetch segment definitions from DB
    const rows = await client.unsafe<
      Array<{
        id: string;
        name: string;
        type: string;
        field: string;
        operator: string;
        value: string;
        display_order: number;
        color: string;
        object_type: string | null;
        rules: FilterGroup | null;
      }>
    >(
      `SELECT id, name, type, field, operator, value, display_order, color, object_type, rules
       FROM segment_definitions
       WHERE org_id = $1 AND type = $2
       ORDER BY display_order ASC`,
      [ctx.orgId, segType]
    );

    const segmentDefs: SegmentDefinition[] = rows.map((r) => ({
      id: r.id,
      name: r.name,
      type: r.type as "segment" | "territory",
      field: r.field,
      operator: r.operator as "lt" | "gte" | "eq" | "between",
      value: r.value,
      displayOrder: r.display_order,
      color: r.color,
      objectType: r.object_type,
      rules: r.rules,
    }));

    if (segmentDefs.length === 0) {
      return NextResponse.json({ segments: [] });
    }

    const result = await computeBySegment({
      orgId: ctx.orgId,
      segmentDefs,
      startDate,
      endDate,
      pipeline,
      owner,
    });

    return NextResponse.json(result);
  } catch (e) {
    console.error("By-segment analytics error:", e);
    return NextResponse.json({ error: "Failed to compute segment analytics" }, { status: 500 });
  }
}
