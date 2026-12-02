/**
 * Org-scoped CRUD for Quoting content: sections, templates (with their section lists),
 * admin variables and per-org settings — the DB halves of sections.ts, templates.ts,
 * variables.ts and settings.ts. Inputs arrive already normalized by the
 * validators; API routes own validation and error mapping.
 */
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  quotingSections,
  quotingSettings,
  quotingTemplateSections,
  quotingTemplates,
  quotingVariables,
} from "@/lib/db/quoting-schema";
import type { NormalizedTemplateInput, NormalizedTemplateSection } from "./templates";
import type { NormalizedVariableInput } from "./variables";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// ── Sections ────────────────────────────────────────────────────────────────

export type SectionRow = typeof quotingSections.$inferSelect;

export interface SectionInput {
  sectionKey: string;
  name: string;
  body: string;
  ruleJson: unknown;
  sortOrder: number;
  defaultOn: boolean;
  active: boolean;
  notes: string | null;
}

const sectionWhere = (orgId: string, id: string) => and(eq(quotingSections.orgId, orgId), eq(quotingSections.id, id));

export async function listSections(orgId: string, opts: { activeOnly?: boolean } = {}): Promise<SectionRow[]> {
  return db
    .select()
    .from(quotingSections)
    .where(and(eq(quotingSections.orgId, orgId), opts.activeOnly ? eq(quotingSections.active, true) : undefined))
    .orderBy(asc(quotingSections.sortOrder), asc(quotingSections.sectionKey));
}

export async function getSection(orgId: string, id: string): Promise<SectionRow | null> {
  const [row] = await db.select().from(quotingSections).where(sectionWhere(orgId, id));
  return row ?? null;
}

export async function createSection(orgId: string, input: SectionInput): Promise<SectionRow> {
  const [row] = await db.insert(quotingSections).values({ orgId, ...input }).returning();
  return row;
}

export async function updateSection(orgId: string, id: string, patch: Partial<SectionInput>): Promise<SectionRow | null> {
  const [row] = await db
    .update(quotingSections)
    .set({ ...patch, updatedAt: new Date() })
    .where(sectionWhere(orgId, id))
    .returning();
  return row ?? null;
}

export async function deleteSection(orgId: string, id: string): Promise<boolean> {
  return (await db.delete(quotingSections).where(sectionWhere(orgId, id)).returning({ id: quotingSections.id })).length > 0;
}

// ── Templates ───────────────────────────────────────────────────────────────

export type TemplateWithSections = typeof quotingTemplates.$inferSelect & { sections: NormalizedTemplateSection[] };

const templateWhere = (orgId: string, id: string) => and(eq(quotingTemplates.orgId, orgId), eq(quotingTemplates.id, id));

async function templateSections(executor: typeof db | Tx, orgId: string, templateId: string): Promise<NormalizedTemplateSection[]> {
  const rows = await executor
    .select()
    .from(quotingTemplateSections)
    .where(and(eq(quotingTemplateSections.orgId, orgId), eq(quotingTemplateSections.templateId, templateId)))
    .orderBy(asc(quotingTemplateSections.sortOrder));
  return rows.map((r) => ({ sectionId: r.sectionKey, sortOrder: r.sortOrder, mandatory: r.mandatory, defaultOn: r.defaultOn }));
}

async function writeTemplateSections(tx: Tx, orgId: string, templateId: string, sections: NormalizedTemplateSection[]) {
  await tx
    .delete(quotingTemplateSections)
    .where(and(eq(quotingTemplateSections.orgId, orgId), eq(quotingTemplateSections.templateId, templateId)));
  if (sections.length) {
    await tx.insert(quotingTemplateSections).values(
      sections.map((s) => ({ orgId, templateId, sectionKey: s.sectionId, sortOrder: s.sortOrder, mandatory: s.mandatory, defaultOn: s.defaultOn }))
    );
  }
}

export async function listTemplates(orgId: string, opts: { activeOnly?: boolean } = {}): Promise<TemplateWithSections[]> {
  const rows = await db
    .select()
    .from(quotingTemplates)
    .where(and(eq(quotingTemplates.orgId, orgId), opts.activeOnly ? eq(quotingTemplates.active, true) : undefined))
    .orderBy(asc(quotingTemplates.name));
  return Promise.all(rows.map(async (row) => ({ ...row, sections: await templateSections(db, orgId, row.id) })));
}

export async function getTemplate(orgId: string, id: string): Promise<TemplateWithSections | null> {
  const [row] = await db.select().from(quotingTemplates).where(templateWhere(orgId, id));
  return row ? { ...row, sections: await templateSections(db, orgId, id) } : null;
}

export async function getDefaultTemplate(orgId: string): Promise<TemplateWithSections | null> {
  const [row] = await db
    .select()
    .from(quotingTemplates)
    .where(and(eq(quotingTemplates.orgId, orgId), eq(quotingTemplates.isDefault, true), eq(quotingTemplates.active, true)));
  return row ? { ...row, sections: await templateSections(db, orgId, row.id) } : null;
}

export async function createTemplate(orgId: string, input: NormalizedTemplateInput): Promise<TemplateWithSections> {
  const { sections, ...fields } = input;
  const id = await db.transaction(async (tx) => {
    const [row] = await tx.insert(quotingTemplates).values({ orgId, ...fields }).returning({ id: quotingTemplates.id });
    await writeTemplateSections(tx, orgId, row.id, sections);
    return row.id;
  });
  return (await getTemplate(orgId, id))!;
}

/** Replaces the template's content and section list and bumps its version. */
export async function updateTemplate(orgId: string, id: string, input: NormalizedTemplateInput): Promise<TemplateWithSections | null> {
  const { sections, ...fields } = input;
  const ok = await db.transaction(async (tx) => {
    const [current] = await tx.select({ version: quotingTemplates.version }).from(quotingTemplates).where(templateWhere(orgId, id)).for("update");
    if (!current) return false;
    await tx.update(quotingTemplates).set({ ...fields, version: current.version + 1, updatedAt: new Date() }).where(templateWhere(orgId, id));
    await writeTemplateSections(tx, orgId, id, sections);
    return true;
  });
  return ok ? getTemplate(orgId, id) : null;
}

export async function setDefaultTemplate(orgId: string, id: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [target] = await tx.select({ id: quotingTemplates.id }).from(quotingTemplates).where(templateWhere(orgId, id));
    if (!target) return false;
    await tx.update(quotingTemplates).set({ isDefault: false }).where(and(eq(quotingTemplates.orgId, orgId), eq(quotingTemplates.isDefault, true)));
    await tx.update(quotingTemplates).set({ isDefault: true, updatedAt: new Date() }).where(templateWhere(orgId, id));
    return true;
  });
}

export async function deleteTemplate(orgId: string, id: string): Promise<boolean> {
  return (await db.delete(quotingTemplates).where(templateWhere(orgId, id)).returning({ id: quotingTemplates.id })).length > 0;
}

// ── Variables ───────────────────────────────────────────────────────────────

export type VariableRecord = typeof quotingVariables.$inferSelect;

const variableWhere = (orgId: string, id: string) => and(eq(quotingVariables.orgId, orgId), eq(quotingVariables.id, id));

export async function listVariables(orgId: string): Promise<VariableRecord[]> {
  return db.select().from(quotingVariables).where(eq(quotingVariables.orgId, orgId)).orderBy(asc(quotingVariables.name));
}

export async function createVariable(orgId: string, input: NormalizedVariableInput): Promise<VariableRecord> {
  const [row] = await db.insert(quotingVariables).values({ orgId, ...input }).returning();
  return row;
}

export async function updateVariable(orgId: string, id: string, patch: Partial<NormalizedVariableInput>): Promise<VariableRecord | null> {
  const [row] = await db
    .update(quotingVariables)
    .set({ ...patch, updatedAt: new Date() })
    .where(variableWhere(orgId, id))
    .returning();
  return row ?? null;
}

export async function deleteVariable(orgId: string, id: string): Promise<boolean> {
  return (await db.delete(quotingVariables).where(variableWhere(orgId, id)).returning({ id: quotingVariables.id })).length > 0;
}

/** Active admin variables as a name → value map, for token substitution. */
export async function loadAdminVariables(orgId: string): Promise<Record<string, string>> {
  const rows = await db
    .select({ name: quotingVariables.name, value: quotingVariables.value })
    .from(quotingVariables)
    .where(and(eq(quotingVariables.orgId, orgId), eq(quotingVariables.active, true)));
  return Object.fromEntries(rows.map((r) => [r.name, r.value]));
}

// ── Settings ────────────────────────────────────────────────────────────────

type SettingsRow = typeof quotingSettings.$inferSelect;
export type QuotingSettings = Omit<SettingsRow, "id" | "orgId" | "createdAt" | "updatedAt">;
export type SettingsPatch = Partial<QuotingSettings>;

export const DEFAULT_SETTINGS: QuotingSettings = {
  approvalThresholdAmount: null,
  requireApprovalOnOverride: true,
  requireApprovalAlways: false,
  styleLocked: false,
  approvalChain: [],
  staleApprovalHours: 48,
  autoRepriceEnabled: false,
  repriceWriteTarget: "deal",
  maxDiscountPercent: null,
  webhookSecretEncrypted: null,
  accessMode: "OPEN",
};

function pickSettings(row: SettingsRow): QuotingSettings {
  const out = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof QuotingSettings)[]) {
    (out as Record<string, unknown>)[key] = row[key];
  }
  return out;
}

/** The org's settings; the defaults when the org has no row yet. */
export async function getSettings(orgId: string): Promise<QuotingSettings> {
  const [row] = await db.select().from(quotingSettings).where(eq(quotingSettings.orgId, orgId));
  return row ? pickSettings(row) : { ...DEFAULT_SETTINGS };
}

export async function updateSettings(orgId: string, patch: SettingsPatch): Promise<QuotingSettings> {
  const [row] = await db
    .insert(quotingSettings)
    .values({ orgId, ...patch })
    .onConflictDoUpdate({ target: quotingSettings.orgId, set: { ...patch, updatedAt: new Date() } })
    .returning();
  return pickSettings(row);
}
