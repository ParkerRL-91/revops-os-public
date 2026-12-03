/**
 * Small builders the catalog templates share. Open, won and lost
 * always come from HubSpot's `hs_is_closed` / `hs_is_closed_won` flags, never
 * from stage ids: custom pipelines use numeric stage ids.
 */
import type { FilterGroup, FilterRule, RecipeAggregation, RecipeRatio } from "@/types";
import type { ColumnDef, ColumnFormat, ObjectType } from "../types";

export const OPEN: FilterRule = { field: "deals.hs_is_closed", op: "eq", value: "false" };
export const CLOSED: FilterRule = { field: "deals.hs_is_closed", op: "eq", value: "true" };
export const WON: FilterRule = { field: "deals.hs_is_closed_won", op: "eq", value: "true" };
export const NOT_WON: FilterRule = { field: "deals.hs_is_closed_won", op: "eq", value: "false" };

export const all = (...rules: FilterRule[]): FilterGroup => ({ operator: "AND", rules });

export const rule = (object: ObjectType, property: string, op: string, value: string | number = ""): FilterRule => ({
  field: `${object}.${property}`,
  op,
  value,
});

/** A list answer as an `in` rule, or null when the list is empty. */
export function inValues(object: ObjectType, property: string, values: string[]): FilterRule | null {
  const clean = values.map((v) => v.trim()).filter(Boolean);
  if (!property || clean.length === 0) return null;
  return { field: `${object}.${property}`, op: "in", value: clean.join(",") };
}

export const count = (object: ObjectType, alias: string, filter?: FilterGroup): RecipeAggregation => ({
  function: "COUNT",
  field: `${object}.hs_object_id`,
  alias,
  ...(filter && filter.rules.length > 0 ? { filter } : {}),
});

export const agg = (
  fn: RecipeAggregation["function"],
  object: ObjectType,
  property: string,
  alias: string,
  filter?: FilterGroup
): RecipeAggregation => ({
  function: fn,
  field: `${object}.${property}`,
  alias,
  ...(filter && filter.rules.length > 0 ? { filter } : {}),
});

export const percent = (alias: string, numerator: string, denominator: string): RecipeRatio => ({
  alias,
  numerator,
  denominator,
  multiplier: 100,
  decimals: 1,
});

export const col = (key: string, label: string, format: ColumnFormat): ColumnDef => ({ key, label, format });

export const compact = <T>(items: (T | null | undefined | false)[]): T[] => items.filter(Boolean) as T[];
