/**
 * Config export/import bundle format and pure helpers
 *
 * A bundle is a plain, versioned JSON snapshot of every non-secret
 * CONFIG_REGISTRY section's resolved (defaults-merged) value:
 *
 *   { formatVersion: 1, exportedAt: "...", sections: { arrConfig: {...}, ... } }
 *
 * `formatVersion` versions the BUNDLE SHAPE itself (this envelope), not the
 * per-org `orgConfig._meta.schemaVersion` (which versions the
 * stored shape of individual sections and is unrelated). Import refuses a
 * bundle whose `formatVersion` is newer than what this server understands;
 * an older or equal bundle is always safe to attempt because every field
 * still goes through the same per-section Zod validation as any other write.
 *
 * Import is diff-and-merge, never a wholesale replace: for each section in
 * the bundle, compute a dry-run diff against the section's CURRENT resolved
 * value, and (unless dryRun) apply through `writeValidatedConfigSection`
 * the same validated + audited + revisioned path a hand-typed settings save
 * uses. A section key the server doesn't recognize is skipped with a
 * warning, never a hard failure (the bundle may be newer than this server's
 * registry, or hand-edited).
 */

import {
  CONFIG_REGISTRY,
  isConfigSectionKey,
  type ConfigSectionKey,
} from "./registry";

export const CURRENT_EXPORT_FORMAT_VERSION = 1;

export interface ConfigExportBundle {
  formatVersion: number;
  exportedAt: string;
  sections: Record<string, unknown>;
}

export interface SectionDiffEntry {
  key: string;
  status: "unchanged" | "changed" | "new";
  before: unknown;
  after: unknown;
}

export interface ImportPlanWarning {
  key: string;
  message: string;
}

export interface ImportPlan {
  formatVersion: number;
  diffs: SectionDiffEntry[];
  warnings: ImportPlanWarning[];
  /** false when the bundle's formatVersion exceeds what this server supports. */
  applicable: boolean;
}

/**
 * Build the exportable section map: every registered section's resolved
 * value, EXCEPT any section flagged `containsSecrets`. Excluding a whole
 * section (never partially redacting fields within it) means a newly added
 * secret field can never leak silently — only a section explicitly marked
 * `containsSecrets: true` is ever withheld, and withholding is all-or-nothing.
 */
export function buildExportSections(
  resolvedSections: Partial<Record<ConfigSectionKey, unknown>>
): Record<string, unknown> {
  const sections: Record<string, unknown> = {};
  for (const key of Object.keys(CONFIG_REGISTRY) as ConfigSectionKey[]) {
    if (CONFIG_REGISTRY[key].containsSecrets) continue;
    if (key in resolvedSections) sections[key] = resolvedSections[key];
  }
  return sections;
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Compute a dry-run import plan: per bundle section, whether it's new,
 * changed, or unchanged relative to the org's CURRENT resolved value.
 * Unknown section keys produce a warning and are never included in `diffs`
 * (so applying the plan never touches them) — this is what makes import
 * tolerant of a bundle authored against a newer or different server.
 *
 * `applicable` is false when `bundle.formatVersion` is newer than
 * `CURRENT_EXPORT_FORMAT_VERSION` — the caller must refuse to apply in that
 * case (never lower formatVersion, never guess at an unknown envelope shape)
 * but MAY still show the diff for inspection purposes if it can be computed.
 */
export function planImport(
  bundle: ConfigExportBundle,
  currentResolvedSections: Partial<Record<ConfigSectionKey, unknown>>
): ImportPlan {
  const applicable = bundle.formatVersion <= CURRENT_EXPORT_FORMAT_VERSION;
  const diffs: SectionDiffEntry[] = [];
  const warnings: ImportPlanWarning[] = [];

  if (!bundle.sections || typeof bundle.sections !== "object") {
    return { formatVersion: bundle.formatVersion, diffs, warnings, applicable };
  }

  for (const key of Object.keys(bundle.sections)) {
    if (!isConfigSectionKey(key)) {
      warnings.push({ key, message: `Unknown section "${key}" — skipped.` });
      continue;
    }
    if (CONFIG_REGISTRY[key].containsSecrets) {
      warnings.push({ key, message: `Section "${key}" carries secrets and is never imported — skipped.` });
      continue;
    }

    const after = bundle.sections[key];
    const hasCurrent = key in currentResolvedSections;
    const before = currentResolvedSections[key as ConfigSectionKey];

    diffs.push({
      key,
      status: !hasCurrent ? "new" : deepEqual(before, after) ? "unchanged" : "changed",
      before: hasCurrent ? before : undefined,
      after,
    });
  }

  return { formatVersion: bundle.formatVersion, diffs, warnings, applicable };
}
