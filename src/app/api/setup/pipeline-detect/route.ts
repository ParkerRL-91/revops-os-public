import { NextRequest, NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { isClosedWonStage, isClosedLostStage } from "@/lib/forecast/types";
import type { SchemaSnapshot } from "@/types";
import { readJson } from "@/lib/api/read-json";
import { createStageLabelResolver } from "@/lib/pipeline/stage-labels";

/**
 * Suggest a won/lost/open outcome for a stage, for seeding
 * `orgConfig.stageClassification.overrides` in the settings UI.
 * Prefers the HubSpot pipeline stage's own `probability` metadata
 * from `schemaSnapshot` (1 = won, 0 = lost — HubSpot's own convention,
 * authoritative over any substring guess); falls back to the
 * CLOSED_WON_PATTERNS/CLOSED_LOST_PATTERNS substring check against the
 * stage id/label when schemaSnapshot has no matching stage (e.g. not yet
 * discovered, or a custom object). This is a suggestion for the admin to
 * accept/edit — it never writes stageClassification itself.
 */
function suggestStageOutcome(
  stageId: string,
  pipelineId: string,
  schemaSnapshot: SchemaSnapshot | null
): "won" | "lost" | "open" {
  const stage = schemaSnapshot?.pipelines
    ?.find((p) => p.id === pipelineId)
    ?.stages?.find((s) => s.id === stageId);

  if (stage) {
    if (stage.probability === 1) return "won";
    if (stage.probability === 0 && isClosedLostStage(stage.label)) return "lost";
  }

  if (isClosedWonStage(stageId)) return "won";
  if (isClosedLostStage(stageId)) return "lost";
  return "open";
}

/**
 * GET /api/setup/pipeline-detect — detect pipelines from synced deals
 * Returns unique pipeline IDs, stage counts, and deal counts.
 */
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  // Query distinct pipelines and stages from synced deals
  const rows = await client.unsafe(
    `SELECT
       properties->>'pipeline' AS pipeline_id,
       properties->>'dealstage' AS stage_id,
       COUNT(*)::int AS deal_count
     FROM crm_objects
     WHERE org_id = $1
       AND object_type = 'deals'
       AND properties->>'pipeline' IS NOT NULL
     GROUP BY properties->>'pipeline', properties->>'dealstage'
     ORDER BY deal_count DESC`,
    [ctx.orgId]
  );

  // Group by pipeline
  const pipelineMap = new Map<string, { dealCount: number; stages: Map<string, number> }>();
  for (const row of rows as unknown as Array<{ pipeline_id: string; stage_id: string; deal_count: number }>) {
    if (!pipelineMap.has(row.pipeline_id)) {
      pipelineMap.set(row.pipeline_id, { dealCount: 0, stages: new Map() });
    }
    const p = pipelineMap.get(row.pipeline_id)!;
    p.dealCount += row.deal_count;
    p.stages.set(row.stage_id, row.deal_count);
  }

  // Try to get stage labels from org's sync config or use IDs
  const orgRows = await client.unsafe(
    `SELECT org_config, schema_snapshot FROM organizations WHERE id = $1`,
    [ctx.orgId]
  );
  const orgConfig = (orgRows[0]?.org_config as Record<string, unknown>) || {};
  const schemaSnapshot = (orgRows[0]?.schema_snapshot as SchemaSnapshot | null) || null;
  const stageLabels = (orgConfig.stageLabels as Record<string, string>) || {};
  const pipelineLabels = (orgConfig.pipelineLabels as Record<string, string>) || {};

  // Deals carry raw ids only; HubSpot's stage and pipeline names come from the schema snapshot.
  const labels = createStageLabelResolver({ schemaSnapshot, stageLabels, pipelineLabels });

  const pipelines = Array.from(pipelineMap.entries()).map(([id, data]) => {
    // HubSpot's own stage order where the snapshot knows it, then deal count for unknown stages.
    const stageIds = Array.from(data.stages.keys()).map((stageId, i) => ({ stageId, i, order: labels.stageOrder(stageId, id) }));
    stageIds.sort((a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) || a.i - b.i);
    return {
      id,
      label: labels.pipelineLabel(id),
      dealCount: data.dealCount,
      stages: stageIds.map(({ stageId }, i) => ({
        id: stageId,
        label: labels.stageLabel(stageId, id),
        displayOrder: i,
        suggestedOutcome: suggestStageOutcome(stageId, id, schemaSnapshot),
      })),
    };
  });

  return NextResponse.json({ pipelines });
}

/**
 * POST /api/setup/pipeline-detect — save pipeline configuration
 */
export async function POST(request: NextRequest) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const { primaryPipeline, stageCategories } = body;

  // Save to org config
  const rows = await client.unsafe(
    `SELECT org_config FROM organizations WHERE id = $1`,
    [ctx.orgId]
  );
  const config = (rows[0]?.org_config as Record<string, unknown>) || {};
  const updatedConfig = {
    ...config,
    primaryPipeline,
    stageCategories,
  };

  await client.unsafe(
    `UPDATE organizations SET org_config = $1, updated_at = NOW() WHERE id = $2`,
    [JSON.stringify(updatedConfig), ctx.orgId]
  );

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.PIPELINE_CONFIG_UPDATE,
    entityType: "pipeline_config",
    entityId: ctx.orgId,
    changes: {
      primaryPipeline: { before: config.primaryPipeline, after: primaryPipeline },
      stageCategories: { before: config.stageCategories, after: stageCategories },
    },
    request,
  });

  return NextResponse.json({ ok: true });
}
