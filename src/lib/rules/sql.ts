/**
 * SQL compiler for the shared rules module.
 *
 * Lifted verbatim from src/lib/data-quality/engine.ts (`filterRuleToSql`,
 * `filtersToSql`, `sanitizeField`) — see rules.test.ts for the legacy-parity
 * snapshot proving the emitted SQL is unchanged. Every field name is
 * sanitized before interpolation into the `properties->>'...'` JSON path;
 * every value is bound as a parameterized placeholder, never interpolated.
 */

import type { FilterGroup, FilterRule, MatchMode } from "./index";

export interface SqlCompileResult {
  clause: string;
  params: unknown[];
  nextIdx: number;
}

/** Strips everything but `[a-zA-Z0-9_]` before a field name is interpolated into SQL. */
export function sanitizeField(field: string): string {
  return field.replace(/[^a-zA-Z0-9_]/g, "");
}

export const RULE_OPERATORS = ["eq", "neq", "gt", "gte", "lt", "lte", "contains", "is_empty", "is_not_empty"] as const;

export function filterRuleToSql(rule: FilterRule, paramIdx: number): SqlCompileResult {
  const safeField = sanitizeField(rule.field);
  const jsonPath = `properties->>'${safeField}'`;

  switch (rule.operator) {
    case "is_empty":
      return { clause: `(${jsonPath} IS NULL OR ${jsonPath} = '')`, params: [], nextIdx: paramIdx };
    case "is_not_empty":
      return { clause: `(${jsonPath} IS NOT NULL AND ${jsonPath} != '')`, params: [], nextIdx: paramIdx };
    case "eq":
      return { clause: `${jsonPath} = $${paramIdx}`, params: [String(rule.value ?? "")], nextIdx: paramIdx + 1 };
    case "neq":
      return { clause: `(${jsonPath} IS NULL OR ${jsonPath} != $${paramIdx})`, params: [String(rule.value ?? "")], nextIdx: paramIdx + 1 };
    case "gt":
      return { clause: `NULLIF(${jsonPath}, '')::numeric > $${paramIdx}::numeric`, params: [Number(rule.value ?? 0)], nextIdx: paramIdx + 1 };
    case "gte":
      return { clause: `NULLIF(${jsonPath}, '')::numeric >= $${paramIdx}::numeric`, params: [Number(rule.value ?? 0)], nextIdx: paramIdx + 1 };
    case "lt":
      return { clause: `NULLIF(${jsonPath}, '')::numeric < $${paramIdx}::numeric`, params: [Number(rule.value ?? 0)], nextIdx: paramIdx + 1 };
    case "lte":
      return { clause: `NULLIF(${jsonPath}, '')::numeric <= $${paramIdx}::numeric`, params: [Number(rule.value ?? 0)], nextIdx: paramIdx + 1 };
    case "contains":
      return { clause: `${jsonPath} ILIKE '%' || $${paramIdx} || '%'`, params: [String(rule.value ?? "")], nextIdx: paramIdx + 1 };
    default:
      // An unknown operator used to compile to TRUE, so a stored rule with a
      // typo matched every record.
      throw new Error(
        `Unsupported rule operator ${JSON.stringify(rule.operator)} on field ${JSON.stringify(rule.field)}. ` +
          `Supported operators: ${RULE_OPERATORS.join(", ")}`
      );
  }
}

export function filtersToSql(filters: FilterRule[], match: MatchMode, startIdx: number): SqlCompileResult {
  if (filters.length === 0) return { clause: "TRUE", params: [], nextIdx: startIdx };

  const clauses: string[] = [];
  const allParams: unknown[] = [];
  let idx = startIdx;

  for (const rule of filters) {
    const result = filterRuleToSql(rule, idx);
    clauses.push(result.clause);
    allParams.push(...result.params);
    idx = result.nextIdx;
  }

  const joiner = match === "any" ? " OR " : " AND ";
  return {
    clause: `(${clauses.join(joiner)})`,
    params: allParams,
    nextIdx: idx,
  };
}

/**
 * Compile a `FilterGroup` (one level of all/any nesting) to a parameterized
 * SQL clause. For a flat group (no nested structure), this is identical to
 * `filtersToSql(group.rules, group.match, startIdx)`.
 */
export function compileToSql(group: FilterGroup, startIdx: number): SqlCompileResult {
  return filtersToSql(group.rules, group.match, startIdx);
}
