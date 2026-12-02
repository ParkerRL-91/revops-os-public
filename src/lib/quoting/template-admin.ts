/**
 * Template admin helpers. content.ts bumps a template's version on every save; that
 * is only wanted when rendered content changed, because a bump makes every in-flight builder
 * answer "the template changed". Metadata-only edits go through here and leave the version alone.
 */
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { quotingTemplates } from "@/lib/db/quoting-schema";
import { listSections, type TemplateWithSections } from "./content";

export async function sectionSets(orgId: string) {
  const rows = await listSections(orgId);
  return {
    known: new Set(rows.map((r) => r.sectionKey)),
    active: new Set(rows.filter((r) => r.active).map((r) => r.sectionKey)),
    meta: new Map(rows.map((r) => [r.sectionKey, { name: r.name, active: r.active }])),
  };
}

export async function updateTemplateMetadata(
  orgId: string,
  id: string,
  patch: { name?: string; description?: string | null; active?: boolean; isDefault?: boolean }
): Promise<boolean> {
  const rows = await db
    .update(quotingTemplates)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(quotingTemplates.orgId, orgId), eq(quotingTemplates.id, id)))
    .returning({ id: quotingTemplates.id });
  return rows.length > 0;
}

export type TemplateDetailSource = TemplateWithSections;
