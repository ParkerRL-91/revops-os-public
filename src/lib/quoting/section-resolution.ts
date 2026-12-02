/**
 * Which sections a saved quote payload stands for, decided exactly as the builder decides them.
 * The builder saves `order` (the template order plus anything the rep added), toggles
 * in `overrides`, library edits in `edits` and one-off sections in `customSections`; a library
 * section in the order is on when it is mandatory, else `overrides[id] ?? sectionBaseSelected(..)`.
 * An empty order (a quote created through the API) stands for the template order.
 *
 * The override record compares inclusion to the same baseline, so an untouched quote is never
 * reported as edited. Rule-matched sections the template leaves out are offered to the rep, not
 * auto-added, so they are not overrides either.
 */
import { sectionBaseSelected } from "./approval-shared";
import type { DraftPayload } from "./draft-payload";
import { sanitizeSectionHtml } from "./sanitize";

export interface ResolvableSection {
  sectionId: string;
  name: string;
  html: string;
  matched: boolean;
  hasRule: boolean;
  sortOrder: number;
}

export interface ResolvableTemplateSection {
  sectionId: string;
  sortOrder: number;
  mandatory: boolean;
  defaultOn: boolean | null;
}

export interface ResolvableTemplate {
  name: string;
  sections: ResolvableTemplateSection[];
}

export interface ResolvedSection {
  sectionId: string | null;
  name: string;
  html: string;
  edited: boolean;
  custom: boolean;
}

export interface OverrideRecord {
  toggles: Record<string, boolean>;
  edited: string[];
  custom: Array<{ name: string }>;
}

export type SectionPayload = Pick<DraftPayload, "order" | "overrides" | "edits" | "customSections">;

/** The template's section order, or the whole library by sort order when there is no template. */
export function templateOrder(template: ResolvableTemplate | null, sections: ResolvableSection[]): string[] {
  if (template) return [...template.sections].sort((a, b) => a.sortOrder - b.sortOrder).map((s) => s.sectionId);
  return [...sections].sort((a, b) => a.sortOrder - b.sortOrder).map((s) => s.sectionId);
}

/**
 * The section order a saved quote stands for. An empty order (a quote created or saved through the
 * API without one) is the template order, in the builder and on the server alike.
 */
export function resumedOrder(savedOrder: readonly string[] | null | undefined, fallback: string[]): string[] {
  return savedOrder && savedOrder.length > 0 ? [...savedOrder] : fallback;
}

/** Template sections marked mandatory that are not among `presentIds`. */
export function missingMandatorySections(template: ResolvableTemplate | null, presentIds: Iterable<string>): string[] {
  if (!template) return [];
  const present = new Set(presentIds);
  return template.sections.filter((s) => s.mandatory && !present.has(s.sectionId)).map((s) => s.sectionId);
}

export function resolvePayloadSections(
  payload: SectionPayload,
  sections: ResolvableSection[],
  template: ResolvableTemplate | null
): { ok: true; resolved: ResolvedSection[]; overrides: OverrideRecord } | { ok: false; error: string } {
  const byId = new Map(sections.map((s) => [s.sectionId, s]));
  const templateById = new Map((template?.sections ?? []).map((s) => [s.sectionId, s]));
  const order = resumedOrder(payload.order, templateOrder(template, sections));
  const isSelected = (id: string) => {
    const templateSection = templateById.get(id);
    if (templateSection?.mandatory) return true;
    return payload.overrides[id] ?? sectionBaseSelected(byId.get(id), templateSection);
  };

  const resolved: ResolvedSection[] = [];
  const seen = new Set<string>();
  for (const key of order) {
    if (seen.has(key)) continue;
    seen.add(key);
    const custom = payload.customSections[key];
    if (custom) {
      const name = custom.name.trim();
      const html = sanitizeSectionHtml(custom.html);
      if (!name && !html) continue;
      resolved.push({ sectionId: null, name: name || "Custom section", html, edited: true, custom: true });
      continue;
    }
    const server = byId.get(key);
    if (!server) {
      // The builder skips a section that left the library. Only an edit would be lost silently.
      if (key in payload.edits) {
        return { ok: false, error: `Section "${key}" is not in the section library. It may have been removed. Refresh the builder and try again.` };
      }
      continue;
    }
    if (!isSelected(key)) continue;
    const edited = key in payload.edits;
    resolved.push({
      sectionId: key,
      name: server.name,
      html: edited ? sanitizeSectionHtml(payload.edits[key]) : server.html,
      edited,
      custom: false,
    });
  }

  const included = new Set(resolved.filter((s) => !s.custom).map((s) => s.sectionId!));
  const toggles: Record<string, boolean> = {};
  for (const id of new Set([...order, ...templateById.keys()])) {
    const section = byId.get(id);
    if (!section) continue;
    const isIncluded = included.has(id);
    if (isIncluded !== sectionBaseSelected(section, templateById.get(id))) toggles[id] = isIncluded;
  }
  return {
    ok: true,
    resolved,
    overrides: {
      toggles,
      edited: resolved.filter((s) => !s.custom && s.edited).map((s) => s.sectionId!),
      custom: resolved.filter((s) => s.custom).map((s) => ({ name: s.name })),
    },
  };
}

export interface ToggledSection {
  sectionId: string;
  name: string;
  included: boolean;
}

/** The override record's toggles with section names, for the approver. */
export function toggledSections(toggles: Record<string, boolean>, sections: Array<{ sectionId: string; name: string }>): ToggledSection[] {
  const names = new Map(sections.map((s) => [s.sectionId, s.name]));
  return Object.entries(toggles).map(([sectionId, included]) => ({ sectionId, name: names.get(sectionId) ?? sectionId, included }));
}

