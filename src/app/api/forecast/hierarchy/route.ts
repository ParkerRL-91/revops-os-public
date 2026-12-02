import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import { getSubmissionsByPeriod } from "@/lib/forecast/submissions";
import { buildTeamHierarchy } from "@/lib/forecast/hierarchy";
import { rollupHierarchy } from "@/lib/forecast/hierarchy-rollup";

/**
 * GET /api/forecast/hierarchy
 * Query params: scenarioId (required), period (required)
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const url = new URL(request.url);
  const scenarioId = url.searchParams.get("scenarioId");
  const period = url.searchParams.get("period");

  if (!scenarioId || !period) {
    return NextResponse.json({ error: "scenarioId and period are required" }, { status: 400 });
  }

  // Fetch owners from crm_objects
  const ownerRows = await client.unsafe(
    `SELECT hubspot_id, properties FROM crm_objects WHERE org_id = $1 AND object_type = 'owners'`,
    [ctx.orgId]
  );
  const owners = ownerRows.map((r: Record<string, unknown>) => ({
    hubspotId: String(r.hubspot_id),
    properties: (r.properties ?? {}) as Record<string, unknown>,
  }));

  const hierarchy = buildTeamHierarchy(owners);

  // Fetch submissions
  const submissions = await getSubmissionsByPeriod(scenarioId, period);

  // For now, weighted pipeline and targets are empty maps
  // TODO: integrate with weighted pipeline engine and goals
  const weightedPipelineByUser = new Map<string, number>();
  const targetByUser = new Map<string, number>();

  const rollup = rollupHierarchy(hierarchy, submissions, weightedPipelineByUser, targetByUser);

  return NextResponse.json(rollup);
}
