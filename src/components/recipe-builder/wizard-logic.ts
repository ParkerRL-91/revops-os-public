import type { AggFunction, RecipeAggregation, RecipeConfig, RecipeField } from "@/types";

export type PropertyType = "string" | "number" | "date" | "enumeration" | "boolean";

export const OPERATORS_BY_TYPE: Record<string, { value: string; label: string }[]> = {
  string: [
    { value: "eq", label: "equals" },
    { value: "neq", label: "not equals" },
    { value: "contains", label: "contains" },
    { value: "not_contains", label: "not contains" },
    { value: "starts_with", label: "starts with" },
    { value: "is_null", label: "is empty" },
    { value: "is_not_null", label: "is not empty" },
    { value: "in", label: "in list" },
  ],
  number: [
    { value: "eq", label: "equals" },
    { value: "neq", label: "not equals" },
    { value: "gt", label: "greater than" },
    { value: "gte", label: "greater or equal" },
    { value: "lt", label: "less than" },
    { value: "lte", label: "less or equal" },
    { value: "between", label: "between" },
    { value: "is_null", label: "is empty" },
    { value: "is_not_null", label: "is not empty" },
  ],
  date: [
    { value: "eq", label: "equals" },
    { value: "gt", label: "after" },
    { value: "lt", label: "before" },
    { value: "between", label: "between" },
    { value: "in_last_days", label: "in last N days" },
    { value: "this_quarter", label: "this quarter" },
    { value: "this_year", label: "this year" },
    { value: "is_null", label: "is empty" },
    { value: "is_not_null", label: "is not empty" },
  ],
  enumeration: [
    { value: "eq", label: "equals" },
    { value: "neq", label: "not equals" },
    { value: "in", label: "in list" },
    { value: "not_in", label: "not in list" },
    { value: "is_null", label: "is empty" },
    { value: "is_not_null", label: "is not empty" },
  ],
  boolean: [
    { value: "eq", label: "equals" },
    { value: "is_null", label: "is empty" },
    { value: "is_not_null", label: "is not empty" },
  ],
};

export function operatorsForType(type: string | undefined) {
  return OPERATORS_BY_TYPE[type ?? "string"] ?? OPERATORS_BY_TYPE.string;
}

export const NO_VALUE_OPS = new Set(["is_null", "is_not_null", "this_quarter", "this_year"]);

export type ValueControl =
  | "none"
  | "text"
  | "list-text"
  | "number"
  | "number-range"
  | "date"
  | "date-range"
  | "days"
  | "enum"
  | "enum-multi"
  | "boolean";

/** Which input the filter value gets for a property type and operator. */
export function valueControlFor(type: string | undefined, op: string): ValueControl {
  if (NO_VALUE_OPS.has(op)) return "none";
  if (op === "in_last_days") return "days";
  if (op === "between") return type === "date" ? "date-range" : "number-range";
  switch (type) {
    case "date":
      return "date";
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    case "enumeration":
      return op === "in" || op === "not_in" ? "enum-multi" : "enum";
    default:
      return op === "in" ? "list-text" : "text";
  }
}

const NUMBER_RE = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isIsoDate(v: string): boolean {
  if (!DATE_RE.test(v)) return false;
  const [y, m, d] = v.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** A message when the value cannot work with the control, or null when it is fine. */
export function validateFilterValue(control: ValueControl, value: unknown): string | null {
  const v = String(value ?? "").trim();
  switch (control) {
    case "none":
      return null;
    case "number":
      return NUMBER_RE.test(v) ? null : "Enter a number.";
    case "number-range": {
      const parts = v.split(",").map((p) => p.trim());
      return parts.length === 2 && parts.every((p) => NUMBER_RE.test(p))
        ? null
        : "Enter two numbers.";
    }
    case "date":
      return isIsoDate(v) ? null : "Pick a date.";
    case "date-range": {
      const parts = v.split(",").map((p) => p.trim());
      return parts.length === 2 && parts.every(isIsoDate) ? null : "Pick a start and an end date.";
    }
    case "days":
      return /^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 36500
        ? null
        : "Enter a whole number of days from 1 to 36500.";
    case "enum":
    case "boolean":
      return v === "" ? "Choose a value." : null;
    case "enum-multi":
    case "list-text":
      if (Array.isArray(value)) return value.some((p) => String(p).trim() !== "") ? null : "Enter at least one value.";
      return v.split(",").some((p) => p.trim() !== "") ? null : "Enter at least one value.";
    default:
      return null;
  }
}

/** A value that stays valid when the user changes field or operator, or "" when it does not. */
export function resetValueForControl(
  control: ValueControl,
  value: unknown
): string | string[] {
  if (Array.isArray(value) && (control === "enum-multi" || control === "list-text")) {
    return validateFilterValue(control, value) === null ? value.map(String) : "";
  }
  return validateFilterValue(control, value) === null && control !== "none" ? String(value ?? "") : "";
}

// ─── Aliases ─────────────────────────────────────────────────────

/** Labels may hold characters the engine's alias rule rejects (quotes, colons, ampersands); drop them. */
function cleanAliasText(text: string | null | undefined): string {
  return (text ?? "")
    .replace(/&/g, " and ")
    .replace(/[^\w\s\-.()%$#/]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The label-based alias for a newly selected property, unique among the aliases already in use. */
export function defaultFieldAlias(args: {
  object: string;
  property: string;
  label?: string | null;
  baseObject: string;
  taken: string[];
}): string {
  const label = cleanAliasText(args.label) || args.property;
  const preferred = args.object === args.baseObject ? label : `${args.object} ${label}`;
  const used = new Set(args.taken.map((a) => a.trim().toLowerCase()));
  if (!used.has(preferred.toLowerCase())) return preferred;
  for (let n = 2; ; n++) {
    const candidate = `${preferred} ${n}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}

// ─── Aggregation mode ────────────────────────────────────────────

/** Selected columns that disappear from the output once the recipe aggregates. */
export function columnsDroppedByAggregation(
  fields: RecipeField[],
  groupBy: string[]
): RecipeField[] {
  const grouped = new Set(groupBy);
  return fields.filter((f) => !grouped.has(`${f.object}.${f.property}`));
}

// ─── Config load/save mapping ────────────────────────────────────

export interface WizardState {
  baseObject: string;
  joins: RecipeConfig["joins"];
  fields: RecipeField[];
  filters: RecipeConfig["filters"];
  groupBy: string[];
  aggregations: RecipeAggregation[];
  schedule: RecipeConfig["schedule"];
  sqlMode: boolean;
  rawSql: string;
}

export function aggregationsFromConfig(config: RecipeConfig | null | undefined): RecipeAggregation[] {
  return (config?.aggregations ?? []).map((a) => ({ ...a, function: a.function as AggFunction }));
}

/** Wizard state back to a RecipeConfig, carrying through what the wizard has no UI for. */
export function buildWizardConfig(
  initial: RecipeConfig | null | undefined,
  state: WizardState
): RecipeConfig {
  const config: RecipeConfig = {
    baseObject: state.baseObject,
    joins: state.joins,
    fields: state.fields,
    computedFields: initial?.computedFields ?? [],
    filters: state.filters,
    groupBy: state.groupBy,
    orderBy: initial?.orderBy ?? [],
    aggregations: state.aggregations,
    having: initial?.having ?? null,
    limit: initial?.limit ?? null,
    schedule: state.schedule,
    changeAlertThreshold: initial?.changeAlertThreshold ?? null,
    sqlMode: state.sqlMode,
    rawSql: state.sqlMode ? state.rawSql : undefined,
  };
  if (initial?.segmentBy) config.segmentBy = initial.segmentBy;
  // Ratio columns (guided metrics) have no wizard control; keep them so an edit never silently drops them.
  if (initial?.ratios && initial.ratios.length > 0) config.ratios = initial.ratios;
  return config;
}

// ─── API errors ──────────────────────────────────────────────────

/** Every message an API error body carries: the headline plus the full errors list. */
export function apiErrorMessages(body: unknown, fallback: string): string[] {
  const b = (body ?? {}) as { error?: unknown; errors?: unknown };
  const out: string[] = [];
  if (typeof b.error === "string" && b.error.trim()) out.push(b.error.trim());
  if (Array.isArray(b.errors)) {
    for (const e of b.errors) {
      const text = typeof e === "string" ? e : (e as { message?: unknown } | null)?.message;
      if (typeof text === "string" && text.trim()) out.push(text.trim());
    }
  }
  return out.length > 0 ? out : [fallback];
}
