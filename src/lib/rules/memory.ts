/**
 * In-memory evaluator for the shared rules module.
 *
 * Evaluates a `FilterGroup` against a single record's properties without a
 * DB round-trip (e.g. deal classification, alert conditions on a just-synced
 * record). Operator semantics mirror `sql.ts` exactly — see rules.test.ts for
 * the parity matrix. Field names are read directly off `properties` (no SQL
 * injection surface exists here since nothing is interpolated), but sanitized
 * with the same `sanitizeField` for consistency with the SQL path.
 */

import type { FilterGroup, FilterRule } from "./index";
import { sanitizeField } from "./sql";

function isEmptyValue(v: unknown): boolean {
  return v === null || v === undefined || v === "";
}

function toNumericOrNull(v: unknown): number | null {
  if (isEmptyValue(v)) return null;
  const n = Number(v);
  return Number.isNaN(n) ? null : n;
}

export function evaluateRule(properties: Record<string, unknown>, rule: FilterRule): boolean {
  const field = sanitizeField(rule.field);
  const raw = properties[field];

  switch (rule.operator) {
    case "is_empty":
      return isEmptyValue(raw);
    case "is_not_empty":
      return !isEmptyValue(raw);
    case "eq":
      return String(raw ?? "") === String(rule.value ?? "");
    case "neq":
      return isEmptyValue(raw) || String(raw) !== String(rule.value ?? "");
    case "gt": {
      const n = toNumericOrNull(raw);
      return n !== null && n > Number(rule.value ?? 0);
    }
    case "gte": {
      const n = toNumericOrNull(raw);
      return n !== null && n >= Number(rule.value ?? 0);
    }
    case "lt": {
      const n = toNumericOrNull(raw);
      return n !== null && n < Number(rule.value ?? 0);
    }
    case "lte": {
      const n = toNumericOrNull(raw);
      return n !== null && n <= Number(rule.value ?? 0);
    }
    case "contains":
      return String(raw ?? "").toLowerCase().includes(String(rule.value ?? "").toLowerCase());
    default:
      return true;
  }
}

/**
 * Evaluate a `FilterGroup` against a record's properties. An empty rule list
 * matches everything (`TRUE`), mirroring `filtersToSql`'s empty-filter case.
 */
export function evaluateInMemory(properties: Record<string, unknown>, group: FilterGroup): boolean {
  if (group.rules.length === 0) return true;

  if (group.match === "any") {
    return group.rules.some((rule) => evaluateRule(properties, rule));
  }
  return group.rules.every((rule) => evaluateRule(properties, rule));
}
