/**
 * Section-library validation and serializers
 * for quoting_sections. Rule validation delegates to the rules engine's validate() so the
 * editor, the builder and export agree on what a well-formed rule is.
 */
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { quotingTemplateSections, quotingTemplates } from "@/lib/db/quoting-schema";
import { validate } from "./rules/evaluate";
import { validateBody } from "./rules/tokens";
import { sanitizeSectionHtml } from "./sanitize";
import { unpopulatedSourcesIn } from "./pricing";
import type { SectionRow } from "./content";

const SECTION_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export type FieldErrors = Record<string, string[]>;

export interface NormalizedSectionInput {
  name: string;
  body: string;
  ruleJson: unknown;
  sortOrder: number;
  defaultOn: boolean;
  active: boolean;
  notes: string | null;
}

function pushError(errors: FieldErrors, field: string, message: string) {
  (errors[field] ??= []).push(message);
}

export function validateSectionId(raw: unknown): { value?: string; errors: FieldErrors } {
  const errors: FieldErrors = {};
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) {
    pushError(errors, "sectionId", "Section id is required.");
    return { errors };
  }
  if (value.includes(",")) pushError(errors, "sectionId", "Section id cannot contain a comma.");
  if (!SECTION_ID_RE.test(value)) {
    pushError(
      errors,
      "sectionId",
      "Section id must be slug-like: lowercase letters, digits, and single hyphens (e.g. uk-standard-terms)."
    );
  }
  return Object.keys(errors).length ? { errors } : { value, errors };
}

/** Validates and sanitizes the editable body of a section (everything but the immutable key). */
export function validateSectionInput(body: unknown): { value?: NormalizedSectionInput; errors: FieldErrors } {
  const errors: FieldErrors = {};
  const input = (body ?? {}) as Record<string, unknown>;

  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name) pushError(errors, "name", "Name is required.");

  const raw = input.sortOrder;
  const sortOrder =
    typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
  if (!Number.isFinite(sortOrder) || !Number.isInteger(sortOrder)) {
    pushError(errors, "sortOrder", "Sort order must be a whole number.");
  }

  const defaultOn = Boolean(input.defaultOn);
  const active = input.active === undefined ? true : Boolean(input.active);
  const notes = typeof input.notes === "string" && input.notes.trim() !== "" ? input.notes : null;
  const bodyHtml = sanitizeSectionHtml(typeof input.body === "string" ? input.body : "");

  const bodyCheck = validateBody(bodyHtml);
  if (!bodyCheck.valid) for (const message of bodyCheck.errors) pushError(errors, "body", message);

  let ruleJson: unknown = null;
  const rawRule = input.ruleJson;
  const hasRule = rawRule !== null && rawRule !== undefined && !(typeof rawRule === "string" && rawRule.trim() === "");
  if (hasRule) {
    let parsed: unknown = rawRule;
    if (typeof rawRule === "string") {
      try {
        parsed = JSON.parse(rawRule);
      } catch (err) {
        pushError(errors, "rule", `Rule is not valid JSON: ${(err as Error).message}`);
      }
    }
    if (!errors.rule) {
      const result = validate(parsed);
      if (!result.valid) {
        for (const message of result.errors) pushError(errors, "rule", message);
      } else {
        const unpopulated = [...unpopulatedSourcesIn(parsed)].sort();
        if (unpopulated.length) {
          pushError(
            errors,
            "rule",
            `This rule reads ${unpopulated.map((s) => `"${s}"`).join(" and ")}, which Quoting does not load for a quote. The condition could never be true, and negating it would put this section on every quote. Use a deal, company or line-item condition instead.`
          );
        } else {
          ruleJson = parsed;
        }
      }
    }
  }

  if (Object.keys(errors).length) return { errors };
  return { value: { name, body: bodyHtml, ruleJson, sortOrder, defaultOn, active, notes }, errors };
}

/** Fields the update audit records as changed, never the body content itself. */
export function changedFields(existing: SectionRow, next: NormalizedSectionInput): string[] {
  const changed: string[] = [];
  if (existing.name !== next.name) changed.push("name");
  if (existing.body !== next.body) changed.push("body");
  if (JSON.stringify(existing.ruleJson ?? null) !== JSON.stringify(next.ruleJson ?? null)) changed.push("ruleJson");
  if (existing.sortOrder !== next.sortOrder) changed.push("sortOrder");
  if (existing.defaultOn !== next.defaultOn) changed.push("defaultOn");
  if (existing.active !== next.active) changed.push("active");
  if ((existing.notes ?? null) !== next.notes) changed.push("notes");
  return changed;
}

export function toSectionSummary(row: SectionRow) {
  return {
    id: row.id,
    sectionId: row.sectionKey,
    name: row.name,
    sortOrder: row.sortOrder,
    defaultOn: row.defaultOn,
    active: row.active,
    isBuiltin: row.isBuiltin,
    hasRule: row.ruleJson !== null && row.ruleJson !== undefined,
  };
}

export function toSectionDetail(row: SectionRow) {
  return {
    ...toSectionSummary(row),
    body: row.body,
    ruleJson: (row.ruleJson ?? null) as Record<string, unknown> | null,
    notes: row.notes,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * A section that an active template marks mandatory cannot be deactivated: every quote built from
 * that template would then fail the mandatory check with an error the rep cannot act on.
 */
export async function mandatoryBlockMessage(orgId: string, sectionKey: string): Promise<string | null> {
  const rows = await db
    .select({ name: quotingTemplates.name })
    .from(quotingTemplateSections)
    .innerJoin(quotingTemplates, eq(quotingTemplates.id, quotingTemplateSections.templateId))
    .where(
      and(
        eq(quotingTemplateSections.orgId, orgId),
        eq(quotingTemplateSections.sectionKey, sectionKey),
        eq(quotingTemplateSections.mandatory, true),
        eq(quotingTemplates.active, true)
      )
    );
  if (!rows.length) return null;
  const names = [...new Set(rows.map((r) => r.name))];
  const plural = names.length > 1;
  return `This section is mandatory in ${plural ? "templates" : "template"}: ${names.join(", ")}. Remove it from ${plural ? "those templates" : "that template"} before deactivating.`;
}
