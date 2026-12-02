/**
 * Shared rules module.
 *
 * A single condition-tree type reused across data-quality checks, segments,
 * deal classification, and alert conditions, so a condition written in one
 * place behaves identically everywhere it's evaluated. Two evaluators share
 * this type:
 *  - `compileToSql` (sql.ts): set-based queries against `crm_objects.properties`.
 *  - `evaluateInMemory` (memory.ts): single-record decisions with no DB round-trip.
 *
 * This extracts (unchanged) `filterRuleToSql` / `filtersToSql` / `sanitizeField`
 * from src/lib/data-quality/engine.ts, which continues to call this module. A
 * `FilterGroup` adds one level of AND/OR nesting on top of the legacy flat
 * `FilterRule[]`; `legacyFiltersToGroup` adapts the flat shape verbatim so
 * existing stored checks (`CheckConfig {type:'filter', filters, match}`)
 * require no migration.
 *
 * `filterGroupSchema` is the one Zod validator for this shape,
 * used by any route that must validate an admin-supplied `FilterGroup`
 * before it reaches `evaluateInMemory`/`compileToSql` — e.g. the bookings
 * classification-preview endpoint validating a not-yet-saved candidate rule.
 * `src/lib/config/registry.ts` keeps its own internal copy (predates this
 * export) for its section schemas; the two are structurally identical.
 */

import { z } from "zod";
import { RULE_OPERATORS } from "./sql";

export type RuleOperator =
  | "eq"
  | "neq"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "contains"
  | "is_empty"
  | "is_not_empty";

export interface FilterRule {
  field: string;
  operator: RuleOperator;
  value?: string | number;
}

/** Legacy match keyword, reused as the group's boolean combinator. */
export type MatchMode = "all" | "any";

/**
 * A condition tree with exactly one nesting level: a group of leaf rules
 * combined with `all` (AND) or `any` (OR). Groups do not currently contain
 * nested groups.
 */
export interface FilterGroup {
  match: MatchMode;
  rules: FilterRule[];
}

/** Adapts the legacy flat `FilterRule[]` + `match` shape into a `FilterGroup`, verbatim. */
export function legacyFiltersToGroup(filters: FilterRule[], match: MatchMode): FilterGroup {
  return { match, rules: filters };
}

export const filterRuleSchema = z.object({
  field: z.string().min(1),
  operator: z.enum(RULE_OPERATORS),
  value: z.union([z.string(), z.number()]).optional(),
});

export const filterGroupSchema: z.ZodType<FilterGroup> = z.object({
  match: z.enum(["all", "any"]),
  rules: z.array(filterRuleSchema),
});

export { sanitizeField, filterRuleToSql, filtersToSql, compileToSql, RULE_OPERATORS } from "./sql";
export type { SqlCompileResult } from "./sql";
export { evaluateInMemory, evaluateRule } from "./memory";
