import type { FilterGroup, FilterRule, RecipeConfig, SchemaSnapshot } from "@/types";
import { parseRecipeConfig } from "./config-schema";

/**
 * Schema drift: a recipe that references a HubSpot property which
 * was deleted or renamed still compiles and runs, and reads the property as
 * NULL on every row. Drift is detected at read time against the org's current
 * schemaSnapshot, so a property deleted after the last run is still flagged.
 *
 * Unknown is not drift: a missing snapshot, an object type the snapshot has
 * no properties for (custom objects, objects not yet discovered) and raw SQL
 * recipes produce no warnings.
 */

export interface ReferencedProperty {
  object: string;
  property: string;
}

export interface SchemaDriftWarning extends ReferencedProperty {
  message: string;
}

function isFilterGroup(rule: unknown): rule is FilterGroup {
  return (
    typeof rule === "object" &&
    rule !== null &&
    "operator" in rule &&
    Array.isArray((rule as { rules?: unknown }).rules)
  );
}

export function collectReferencedProperties(config: RecipeConfig): ReferencedProperty[] {
  const refs: ReferencedProperty[] = [];
  const base = config.baseObject;
  const objectByAlias = new Map<string, string>();
  for (const join of config.joins ?? []) {
    if (join.alias && join.object) objectByAlias.set(join.alias, join.object);
  }
  const resolveObject = (object: string) => objectByAlias.get(object) ?? object;

  const add = (object: string | undefined, property: string | undefined) => {
    if (!object || !property) return;
    refs.push({ object: resolveObject(object), property });
  };
  const addQualified = (field: string | undefined) => {
    if (!field) return;
    const dot = field.indexOf(".");
    if (dot === -1) return;
    add(field.slice(0, dot), field.slice(dot + 1));
  };
  const aggregationAliases = new Set((config.aggregations ?? []).map((a) => a.alias));
  const walkFilters = (group: FilterGroup | null | undefined, having: boolean) => {
    for (const rule of group?.rules ?? []) {
      if (isFilterGroup(rule)) {
        walkFilters(rule, having);
        continue;
      }
      const field = (rule as FilterRule).field;
      if (having && aggregationAliases.has(field)) continue;
      addQualified(field);
    }
  };

  for (const join of config.joins ?? []) {
    if (join.via?.startsWith("field:")) add(base, join.via.slice("field:".length));
  }
  for (const field of config.fields ?? []) add(field.object, field.property);
  for (const computed of config.computedFields ?? []) {
    for (const arg of computed.args ?? []) {
      if (arg.type === "field") add(arg.object ?? base, arg.value);
    }
  }
  walkFilters(config.filters, false);
  for (const groupField of config.groupBy ?? []) addQualified(groupField);
  for (const agg of config.aggregations ?? []) addQualified(agg.field);
  walkFilters(config.having, true);
  for (const bucket of config.segmentBy?.buckets ?? []) {
    for (const rule of bucket.scope?.rules ?? []) {
      if (rule.field?.includes(".")) addQualified(rule.field);
      else add(base, rule.field);
    }
  }

  return refs;
}

export function detectSchemaDrift(
  config: RecipeConfig,
  snapshot: SchemaSnapshot | null | undefined
): SchemaDriftWarning[] {
  if (!snapshot?.properties || config.sqlMode) return [];

  const known = new Map<string, Set<string>>();
  for (const [object, definitions] of Object.entries(snapshot.properties)) {
    if (Array.isArray(definitions) && definitions.length > 0) {
      known.set(object, new Set(definitions.map((d) => d.name)));
    }
  }

  const seen = new Set<string>();
  const warnings: SchemaDriftWarning[] = [];
  for (const { object, property } of collectReferencedProperties(config)) {
    const names = known.get(object);
    if (!names || names.has(property)) continue;
    const key = `${object}.${property}`;
    if (seen.has(key)) continue;
    seen.add(key);
    warnings.push({
      object,
      property,
      message:
        `The ${object} property "${property}" is not in the org's HubSpot schema (it may have been ` +
        `deleted or renamed), so this recipe reads it as empty on every row. Update the recipe to use ` +
        `a current property.`,
    });
  }
  return warnings;
}

/**
 * The warnings a read route attaches to a stored recipe config. With no
 * snapshot there is nothing to check against, so there are no warnings. The
 * config is parsed first; one that does not parse yields a single warning,
 * never a throw.
 */
export function recipeSchemaWarnings(
  rawConfig: unknown,
  snapshot: SchemaSnapshot | null | undefined
): string[] {
  if (!snapshot?.properties) return [];
  const parsed = parseRecipeConfig(rawConfig);
  if (!parsed.ok) {
    return [
      `This recipe's configuration is invalid, so its HubSpot properties could not be checked: ${parsed.errors[0]}`,
    ];
  }
  return detectSchemaDrift(parsed.config, snapshot).map((w) => w.message);
}
