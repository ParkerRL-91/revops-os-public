/**
 * Quote template model + admin editor.
 *
 * A template fixes which library sections a quote is built from, in what order,
 * and how the products table and header render. This module owns the JSON config
 * shapes (columnConfig / headerConfig / styleConfig), their server-side
 * validation and normalization, and the serializers the API returns. DB access
 * stays in the route handlers, mirroring lib/quoting/sections.ts.
 *
 * This module is the data model and admin editor; the rep builder consumes it.
 */

export interface TemplateSectionRow {
  sectionId: string;
  sortOrder: number;
  mandatory: boolean;
  defaultOn: boolean | null;
}

export interface TemplateRow {
  id: string;
  name: string;
  description: string | null;
  active: boolean;
  isDefault: boolean;
  isBuiltin: boolean;
  version: number;
  columnConfig: unknown;
  headerConfig: unknown;
  styleConfig: unknown;
  updatedAt: Date;
}

// ── Column config ────────────────────────────────────────────────────────────
// The products table on a quote. `columns` is ordered; the frozen quote renders
// enabled columns left-to-right in this order. Keys map to QuotingLineItem fields
// (lib/quoting/types.ts). `annualPrice` and `lineTotal` are derived at render time
// in the builder — they are valid columns, not stored line-item fields.

export const COLUMN_KEYS = [
  "name",
  "sku",
  "quantity",
  "term",
  "unitPrice",
  "recurringBillingPeriod",
  "annualPrice",
  "lineTotal",
  "termTotal",
] as const;
export type ColumnKey = (typeof COLUMN_KEYS)[number];

export const COLUMN_DEFAULT_LABELS: Record<ColumnKey, string> = {
  name: "Product",
  sku: "SKU",
  quantity: "Quantity",
  unitPrice: "Unit price",
  term: "Term",
  // The key predates contract terms: it holds the billing FREQUENCY (annually, monthly, ...).
  recurringBillingPeriod: "Billing frequency",
  // The per-period amount; the renderer labels it "Price per year" / "Price per month" when every
  // recurring line shares one frequency. It was mislabeled "Annual price" before.
  annualPrice: "Price per period",
  lineTotal: "Line total",
  termTotal: "Term total",
};

/** How the quote states its totals: contract totals (ACV, TCV, one-time) or one row per contract year. */
export const TOTALS_DISPLAYS = ["contract", "yearly"] as const;
export type TotalsDisplay = (typeof TOTALS_DISPLAYS)[number];
export const TOTALS_DISPLAY_LABELS: Record<TotalsDisplay, string> = {
  contract: "Contract totals",
  yearly: "Year-by-year schedule",
};

// ── Custom pricing columns ─────────────────────────────────────────
// Beyond the 7 built-ins, a column may pull a raw line-item property, keyed
// `prop:<line_item_property_name>`. The property name charset matches HubSpot's
// (^[a-z0-9_]+$). `propType` is captured at pick time from the HubSpot property
// so the renderer can format the value without a second metadata read.

export type PropColumnType = "string" | "number" | "currency" | "date";
export const PROP_COLUMN_TYPES: readonly PropColumnType[] = ["string", "number", "currency", "date"];

/** A custom column key: `prop:` prefix + a HubSpot property name (^[a-z0-9_]+$). */
export const PROP_COLUMN_RE = /^prop:([a-z0-9_]+)$/;

/** The line-item property name behind a `prop:` column key, or null for a built-in. */
export function propColumnName(key: string): string | null {
  const match = PROP_COLUMN_RE.exec(key);
  return match ? match[1] : null;
}

/** Maps a HubSpot property `type` to how a custom column formats its value. */
export function hubspotTypeToPropColumnType(type?: string): PropColumnType {
  if (type === "date" || type === "datetime") return "date";
  if (type === "number") return "number";
  return "string";
}

export interface ColumnField {
  /** A built-in ColumnKey, or a custom `prop:<line_item_property_name>` key. */
  key: string;
  label?: string;
  enabled: boolean;
  /** Formatting hint for `prop:` columns, captured from the HubSpot property. */
  propType?: PropColumnType;
}

export interface ColumnConfig {
  columns: ColumnField[];
  showTotalRow: boolean;
  totalLabel?: string;
  /** Absent on templates saved before contract terms: contract totals. */
  totalsDisplay?: TotalsDisplay;
}

// ── Header config ────────────────────────────────────────────────────────────
// Ordered list of header fields shown above the products table. A key is either
// one of the built-in fields below or a CRM property path (deal./company./
// contact.) that the builder resolves from the deal context.

export const HEADER_KEYS = [
  "validUntil",
  "quoteDate",
  "contractTerm",
  "currency",
  "preparedFor",
  "repName",
] as const;
export type HeaderKey = (typeof HEADER_KEYS)[number];

export const HEADER_DEFAULT_LABELS: Record<HeaderKey, string> = {
  validUntil: "Valid until",
  quoteDate: "Quote date",
  contractTerm: "Contract term",
  currency: "Currency",
  preparedFor: "Prepared for",
  repName: "Prepared by",
};

/** CRM property path accepted as a header key, e.g. deal.po_number. */
export const CRM_PATH_RE = /^(deal|company|contact)\.[a-z0-9_]+$/;

export interface HeaderField {
  key: string;
  label?: string;
  enabled: boolean;
}

export type HeaderConfig = HeaderField[];

export type StyleConfig = Record<string, unknown> | null;

export const LABEL_MAX = 60;

// ── Defaults ─────────────────────────────────────────────────────────────────
// The default column/header config matches what the builder preview shows today
// (name, sku, quantity, annualPrice + total row; header quoteDate, validUntil,
// currency, preparedFor). Used by the seed and as the starting point for a new
// template in the editor.

export function defaultColumnConfig(): ColumnConfig {
  const enabled = new Set<ColumnKey>(["name", "sku", "quantity", "term", "annualPrice", "termTotal"]);
  return {
    columns: COLUMN_KEYS.map((key) => ({ key, enabled: enabled.has(key) })),
    showTotalRow: true,
    totalLabel: "Total",
    totalsDisplay: "contract",
  };
}

export function defaultHeaderConfig(): HeaderConfig {
  const enabled = new Set(["quoteDate", "contractTerm", "validUntil", "currency", "preparedFor"]);
  return HEADER_KEYS.map((key) => ({ key, enabled: enabled.has(key) }));
}

/**
 * Read-time defaults for configs saved before contract terms (additive, pure, idempotent, never
 * drops a key). A stored column list without `term` gets it enabled right after Quantity (the owner
 * wants the term shown by default, and no admin ever chose to hide a column that did not exist);
 * without `termTotal` gets it appended disabled, so the saved layout keeps its money columns; a
 * missing `totalsDisplay` means contract totals. Stored keys, order, labels and flags are kept.
 */
export function normalizeColumnConfig(config: ColumnConfig): ColumnConfig {
  const columns = [...(config.columns ?? [])];
  if (!columns.some((c) => c.key === "term")) {
    const after = columns.findIndex((c) => c.key === "quantity");
    columns.splice(after === -1 ? Math.min(1, columns.length) : after + 1, 0, { key: "term", enabled: true });
  }
  if (!columns.some((c) => c.key === "termTotal")) columns.push({ key: "termTotal", enabled: false });
  const totalsDisplay: TotalsDisplay = config.totalsDisplay === "yearly" ? "yearly" : "contract";
  return { ...config, columns, totalsDisplay };
}

/** Read-time default for headers saved before contract terms: Contract term, enabled, after Quote date. */
export function normalizeHeaderConfig(config: HeaderConfig): HeaderConfig {
  if (!Array.isArray(config) || config.some((f) => f.key === "contractTerm")) return config;
  const fields = [...config];
  const after = fields.findIndex((f) => f.key === "quoteDate");
  fields.splice(after === -1 ? fields.length : after + 1, 0, { key: "contractTerm", enabled: true });
  return fields;
}

// ── Validation ───────────────────────────────────────────────────────────────

export type FieldErrors = Record<string, string[]>;

function pushError(errors: FieldErrors, field: string, message: string) {
  (errors[field] ??= []).push(message);
}

function normalizeLabel(raw: unknown, errors: FieldErrors, field: string): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") {
    pushError(errors, field, "Label must be text.");
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;
  if (trimmed.length > LABEL_MAX) {
    pushError(errors, field, `Label must be ${LABEL_MAX} characters or fewer.`);
  }
  return trimmed;
}

export interface NormalizedTemplateSection {
  sectionId: string;
  sortOrder: number;
  mandatory: boolean;
  defaultOn: boolean | null;
}

export interface NormalizedTemplateInput {
  name: string;
  description: string | null;
  active: boolean;
  columnConfig: ColumnConfig;
  headerConfig: HeaderConfig;
  styleConfig: StyleConfig;
  sections: NormalizedTemplateSection[];
}

export function validateColumnConfig(raw: unknown): {
  value?: ColumnConfig;
  errors: FieldErrors;
} {
  const errors: FieldErrors = {};
  const input = (raw ?? {}) as Record<string, unknown>;
  const rawColumns = Array.isArray(input.columns) ? input.columns : null;
  if (!rawColumns) {
    pushError(errors, "columnConfig", "Column config must include a columns array.");
    return { errors };
  }

  const seen = new Set<string>();
  const columns: ColumnField[] = [];
  for (const [i, rawCol] of rawColumns.entries()) {
    const col = (rawCol ?? {}) as Record<string, unknown>;
    const key = col.key;
    if (typeof key !== "string") {
      pushError(errors, "columnConfig", `Unknown column key: ${JSON.stringify(key)}.`);
      continue;
    }
    const isBuiltIn = (COLUMN_KEYS as readonly string[]).includes(key);
    const isPropPrefixed = key.startsWith("prop:");
    if (!isBuiltIn && !isPropPrefixed) {
      pushError(errors, "columnConfig", `Unknown column key: ${JSON.stringify(key)}.`);
      continue;
    }
    if (isPropPrefixed && !PROP_COLUMN_RE.test(key)) {
      pushError(
        errors,
        "columnConfig",
        `Invalid custom column key: ${JSON.stringify(key)}. Use prop:<lowercase_property_name> (letters, digits, underscores).`,
      );
      continue;
    }
    if (seen.has(key)) {
      pushError(errors, "columnConfig", `Duplicate column key: ${key}.`);
      continue;
    }
    seen.add(key);
    const label = normalizeLabel(col.label, errors, `columnConfig.${i}.label`);
    if (isPropPrefixed) {
      const rawType = col.propType;
      const propType =
        typeof rawType === "string" && (PROP_COLUMN_TYPES as readonly string[]).includes(rawType)
          ? (rawType as PropColumnType)
          : "string";
      columns.push({ key, label, enabled: Boolean(col.enabled), propType });
    } else {
      columns.push({ key, label, enabled: Boolean(col.enabled) });
    }
  }

  if (!columns.some((c) => c.enabled)) {
    pushError(errors, "columnConfig", "At least one column must be enabled.");
  }

  const showTotalRow = Boolean(input.showTotalRow);
  const totalLabel = normalizeLabel(input.totalLabel, errors, "columnConfig.totalLabel");
  let totalsDisplay: TotalsDisplay | undefined;
  if (input.totalsDisplay !== undefined && input.totalsDisplay !== null) {
    if (typeof input.totalsDisplay === "string" && (TOTALS_DISPLAYS as readonly string[]).includes(input.totalsDisplay)) {
      totalsDisplay = input.totalsDisplay as TotalsDisplay;
    } else {
      pushError(errors, "columnConfig.totalsDisplay", `Totals display must be one of: ${TOTALS_DISPLAYS.join(", ")}.`);
    }
  }

  if (Object.keys(errors).length) return { errors };
  return { value: { columns, showTotalRow, totalLabel, ...(totalsDisplay ? { totalsDisplay } : {}) }, errors };
}

export function validateHeaderConfig(raw: unknown): {
  value?: HeaderConfig;
  errors: FieldErrors;
} {
  const errors: FieldErrors = {};
  if (!Array.isArray(raw)) {
    pushError(errors, "headerConfig", "Header config must be an array of fields.");
    return { errors };
  }

  const seen = new Set<string>();
  const fields: HeaderField[] = [];
  for (const [i, rawField] of raw.entries()) {
    const field = (rawField ?? {}) as Record<string, unknown>;
    const key = field.key;
    const known = typeof key === "string" && (HEADER_KEYS as readonly string[]).includes(key);
    const isCrmPath = typeof key === "string" && CRM_PATH_RE.test(key);
    if (!known && !isCrmPath) {
      pushError(
        errors,
        "headerConfig",
        `Unknown header key: ${JSON.stringify(key)}. Use a built-in field or a CRM path like deal.po_number.`,
      );
      continue;
    }
    if (seen.has(key as string)) {
      pushError(errors, "headerConfig", `Duplicate header key: ${key}.`);
      continue;
    }
    seen.add(key as string);
    const label = normalizeLabel(field.label, errors, `headerConfig.${i}.label`);
    fields.push({ key: key as string, label, enabled: Boolean(field.enabled) });
  }

  if (Object.keys(errors).length) return { errors };
  return { value: fields, errors };
}

function validateStyleConfig(raw: unknown): { value?: StyleConfig; errors: FieldErrors } {
  const errors: FieldErrors = {};
  if (raw === undefined || raw === null) return { value: null, errors };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    pushError(errors, "styleConfig", "Style config must be an object or null.");
    return { errors };
  }
  return { value: raw as StyleConfig, errors };
}

/**
 * Validates the section composition. `activeSectionIds` is the set of currently
 * active library section ids — a mandatory entry MUST reference one, and every
 * entry must reference a known library section.
 */
export function validateTemplateSections(
  raw: unknown,
  knownSectionIds: Set<string>,
  activeSectionIds: Set<string>,
): { value?: NormalizedTemplateSection[]; errors: FieldErrors } {
  const errors: FieldErrors = {};
  const list = Array.isArray(raw) ? raw : [];
  if (list.length === 0) {
    pushError(errors, "sections", "A template must include at least one section.");
    return { errors };
  }

  const seen = new Set<string>();
  const sections: NormalizedTemplateSection[] = [];
  list.forEach((rawSection, i) => {
    const s = (rawSection ?? {}) as Record<string, unknown>;
    const sectionId = typeof s.sectionId === "string" ? s.sectionId.trim() : "";
    if (!sectionId) {
      pushError(errors, "sections", `Section at position ${i + 1} is missing a sectionId.`);
      return;
    }
    if (!knownSectionIds.has(sectionId)) {
      pushError(errors, "sections", `Unknown library section: ${sectionId}.`);
      return;
    }
    if (seen.has(sectionId)) {
      pushError(errors, "sections", `Section ${sectionId} is listed more than once.`);
      return;
    }
    seen.add(sectionId);

    const mandatory = Boolean(s.mandatory);
    if (mandatory && !activeSectionIds.has(sectionId)) {
      pushError(
        errors,
        "sections",
        `Mandatory section ${sectionId} must reference an active library section.`,
      );
    }

    const defaultOn =
      s.defaultOn === null || s.defaultOn === undefined ? null : Boolean(s.defaultOn);

    sections.push({ sectionId, sortOrder: i, mandatory, defaultOn });
  });

  if (Object.keys(errors).length) return { errors };
  return { value: sections, errors };
}

/**
 * Full template input validation. `knownSectionIds` / `activeSectionIds` come
 * from the section library and let this reject unknown or inactive references.
 */
export function validateTemplateInput(
  body: unknown,
  knownSectionIds: Set<string>,
  activeSectionIds: Set<string>,
): { value?: NormalizedTemplateInput; errors: FieldErrors } {
  const errors: FieldErrors = {};
  const input = (body ?? {}) as Record<string, unknown>;

  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name) pushError(errors, "name", "Name is required.");
  if (name.length > 120) pushError(errors, "name", "Name must be 120 characters or fewer.");

  const description =
    typeof input.description === "string" && input.description.trim() !== ""
      ? input.description.trim()
      : null;
  const active = input.active === undefined ? true : Boolean(input.active);

  const columns = validateColumnConfig(input.columnConfig);
  Object.assign(errors, mergeErrors(errors, columns.errors));
  const header = validateHeaderConfig(input.headerConfig);
  Object.assign(errors, mergeErrors(errors, header.errors));
  const style = validateStyleConfig(input.styleConfig);
  Object.assign(errors, mergeErrors(errors, style.errors));
  const sections = validateTemplateSections(input.sections, knownSectionIds, activeSectionIds);
  Object.assign(errors, mergeErrors(errors, sections.errors));

  if (Object.keys(errors).length) return { errors };
  return {
    value: {
      name,
      description,
      active,
      columnConfig: columns.value!,
      headerConfig: header.value!,
      styleConfig: style.value ?? null,
      sections: sections.value!,
    },
    errors,
  };
}

function mergeErrors(into: FieldErrors, from: FieldErrors): FieldErrors {
  for (const [field, messages] of Object.entries(from)) {
    (into[field] ??= []).push(...messages);
  }
  return into;
}

// ── Content-change detection (version bump) ──────────────────────────────────
// Version bumps whenever the template's rendered content changes: its sections,
// column config, header config, or style config. Name/description are metadata
// and do not bump the version.

export type TemplateWithSections = TemplateRow & { sections: TemplateSectionRow[] };

/**
 * JSON with object keys sorted, recursively.
 *
 * The stored configs come back from a Postgres `jsonb` column, which does NOT
 * preserve key order — it sorts keys by length then bytewise. Comparing
 * JSON.stringify of that against JSON.stringify of a freshly built object
 * therefore reported a difference whenever the two orders disagreed, so saving
 * a template with no edits bumped its version, and a version bump 409s every
 * builder that is mid-quote on it.
 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`);
  return `{${entries.join(",")}}`;
}

export function templateContentChanged(
  existing: TemplateWithSections,
  next: NormalizedTemplateInput,
): boolean {
  if (stableStringify(existing.columnConfig) !== stableStringify(next.columnConfig)) return true;
  if (stableStringify(existing.headerConfig) !== stableStringify(next.headerConfig)) return true;
  if (stableStringify(existing.styleConfig ?? null) !== stableStringify(next.styleConfig ?? null)) {
    return true;
  }
  const existingSections = [...existing.sections]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((s) => ({
      sectionId: s.sectionId,
      mandatory: s.mandatory,
      defaultOn: s.defaultOn ?? null,
    }));
  const nextSections = next.sections.map((s) => ({
    sectionId: s.sectionId,
    mandatory: s.mandatory,
    defaultOn: s.defaultOn ?? null,
  }));
  return stableStringify(existingSections) !== stableStringify(nextSections);
}

/** The field names an update audit records as changed — never config content. */
export function changedTemplateFields(
  existing: TemplateWithSections,
  next: NormalizedTemplateInput,
): string[] {
  const changed: string[] = [];
  if (existing.name !== next.name) changed.push("name");
  if ((existing.description ?? null) !== next.description) changed.push("description");
  if (existing.active !== next.active) changed.push("active");
  if (stableStringify(existing.columnConfig) !== stableStringify(next.columnConfig)) {
    changed.push("columnConfig");
  }
  if (stableStringify(existing.headerConfig) !== stableStringify(next.headerConfig)) {
    changed.push("headerConfig");
  }
  if (stableStringify(existing.styleConfig ?? null) !== stableStringify(next.styleConfig ?? null)) {
    changed.push("styleConfig");
  }
  if (templateSectionsChanged(existing, next)) changed.push("sections");
  return changed;
}

function templateSectionsChanged(
  existing: TemplateWithSections,
  next: NormalizedTemplateInput,
): boolean {
  const existingSections = [...existing.sections]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((s) => ({ sectionId: s.sectionId, mandatory: s.mandatory, defaultOn: s.defaultOn ?? null }));
  const nextSections = next.sections.map((s) => ({
    sectionId: s.sectionId,
    mandatory: s.mandatory,
    defaultOn: s.defaultOn ?? null,
  }));
  return stableStringify(existingSections) !== stableStringify(nextSections);
}

// ── Serializers ──────────────────────────────────────────────────────────────

export function toTemplateSummary(row: TemplateWithSections) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    active: row.active,
    isDefault: row.isDefault,
    isBuiltin: row.isBuiltin,
    version: row.version,
    sectionCount: row.sections.length,
    mandatoryCount: row.sections.filter((s) => s.mandatory).length,
  };
}

/**
 * Serializes a template for the rep builder: section composition in
 * template order plus the config the shared renderer consumes. Unlike
 * toTemplateDetail this carries no library-section metadata and no audit
 * fields — only what the builder needs to compose and render.
 */
export function toBuilderTemplate(row: TemplateWithSections) {
  const sections = [...row.sections]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((s) => ({
      sectionId: s.sectionId,
      sortOrder: s.sortOrder,
      mandatory: s.mandatory,
      defaultOn: s.defaultOn ?? null,
    }));
  return {
    id: row.id,
    name: row.name,
    version: row.version,
    columnConfig: row.columnConfig as unknown as ColumnConfig,
    headerConfig: row.headerConfig as unknown as HeaderConfig,
    styleConfig: (row.styleConfig ?? null) as StyleConfig,
    sections,
    mandatoryIds: sections.filter((s) => s.mandatory).map((s) => s.sectionId),
  };
}

export function toTemplateDetail(
  row: TemplateWithSections,
  sectionMeta: Map<string, { name: string; active: boolean }>,
) {
  const sections = [...row.sections]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((s) => ({
      sectionId: s.sectionId,
      name: sectionMeta.get(s.sectionId)?.name ?? s.sectionId,
      sectionActive: sectionMeta.get(s.sectionId)?.active ?? false,
      sortOrder: s.sortOrder,
      mandatory: s.mandatory,
      defaultOn: s.defaultOn,
    }));
  return {
    ...toTemplateSummary(row),
    columnConfig: row.columnConfig as unknown as ColumnConfig,
    headerConfig: row.headerConfig as unknown as HeaderConfig,
    styleConfig: (row.styleConfig ?? null) as StyleConfig,
    sections,
    updatedAt: row.updatedAt.toISOString(),
  };
}
