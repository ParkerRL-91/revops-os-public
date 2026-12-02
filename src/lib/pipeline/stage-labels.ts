import type { SchemaSnapshot } from "@/types";

/**
 * Display-name resolution for HubSpot pipelines and deal stages.
 *
 * Synced deals only carry raw ids (`pipeline`, `dealstage`), and portals with custom pipelines use
 * numeric ids such as "1000001". The human names live in the org's schema snapshot, which schema
 * discovery fills from HubSpot's pipelines API. Resolution order:
 *   1. the schema snapshot (HubSpot's own label),
 *   2. an explicit org-config label map (legacy `stageLabels` / `pipelineLabels`),
 *   3. a humanized id, so default ids like "closedwon" still read as "Closedwon" rather than blank.
 */

export interface LabelSources {
  schemaSnapshot: Pick<SchemaSnapshot, "pipelines"> | null | undefined;
  pipelineLabels?: Record<string, string> | null;
  stageLabels?: Record<string, string> | null;
}

export interface StageLabelResolver {
  pipelineLabel(pipelineId: string): string;
  stageLabel(stageId: string, pipelineId?: string): string;
  /** HubSpot's display order for the stage within its pipeline, or null when the snapshot lacks it. */
  stageOrder(stageId: string, pipelineId?: string): number | null;
}

export function humanizeId(id: string): string {
  return id.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function createStageLabelResolver(sources: LabelSources): StageLabelResolver {
  const pipelineNames = new Map<string, string>();
  // Stage ids are unique per portal in HubSpot, but default ids ("appointmentscheduled") repeat
  // across pipelines, so prefer the pipeline-scoped entry and keep a portal-wide fallback.
  const scopedStages = new Map<string, { label: string; order: number | null }>();
  const anyStage = new Map<string, { label: string; order: number | null }>();

  for (const p of sources.schemaSnapshot?.pipelines ?? []) {
    if (!p?.id) continue;
    if (p.label) pipelineNames.set(p.id, p.label);
    for (const s of p.stages ?? []) {
      if (!s?.id || !s.label) continue;
      const entry = { label: s.label, order: typeof s.displayOrder === "number" ? s.displayOrder : null };
      scopedStages.set(`${p.id}\u0000${s.id}`, entry);
      if (!anyStage.has(s.id)) anyStage.set(s.id, entry);
    }
  }

  const stageEntry = (stageId: string, pipelineId?: string) =>
    (pipelineId !== undefined ? scopedStages.get(`${pipelineId}\u0000${stageId}`) : undefined) ?? anyStage.get(stageId);

  return {
    pipelineLabel(pipelineId) {
      return pipelineNames.get(pipelineId) || sources.pipelineLabels?.[pipelineId] || humanizeId(pipelineId);
    },
    stageLabel(stageId, pipelineId) {
      return stageEntry(stageId, pipelineId)?.label || sources.stageLabels?.[stageId] || humanizeId(stageId);
    },
    stageOrder(stageId, pipelineId) {
      return stageEntry(stageId, pipelineId)?.order ?? null;
    },
  };
}
