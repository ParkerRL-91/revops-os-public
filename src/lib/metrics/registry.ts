/**
 * Metric Registry
 *
 * Org-level KPI registry. `BUILTIN_METRICS` ships the metrics every org
 * already computes today (revenue, win rate, weighted pipeline) so a
 * zero-row org (no `metric_definitions` rows) resolves to exactly these
 * three, matching today's built-in pipeline cards
 * (src/hooks/use-pipeline-metrics.ts DEFAULT_CARDS) and dashboard widget
 * defaults (src/lib/dashboard/templates.ts) bit-for-bit in field/aggregation
 * semantics. `getEffectiveMetrics` merges org-defined `metric_definitions`
 * rows UNDER the built-ins (an org row sharing a built-in's key overrides
 * it; any other key is additive) — the same defaults-merge shape as
 * `getOrgConfigSection` and `getEffectiveFieldMappings`, just
 * against a table instead of `orgConfig` JSONB.
 *
 * Execution reuses the existing recipe engine (`buildRecipeQuery` /
 * `RecipeConfig`) rather than a hand-rolled aggregator: a metric's
 * `definition` is a minimal `RecipeConfig` slice (objectType, aggregation,
 * filters) wrapped into a full `RecipeConfig` by `buildMetricRecipeConfig`
 * and executed through the same parameterized-SQL path every recipe run
 * already uses.
 */

import { client, db, schema } from "@/lib/db";
import { eq, and } from "drizzle-orm";
import { buildRecipeQuery } from "@/lib/recipes/engine";
import { executeRecipeQuery } from "@/lib/recipes/execute";
import { parseRecipeConfig } from "@/lib/recipes/config-schema";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";
import type { RecipeConfig, AggFunction, FilterGroup as RecipeFilterGroup } from "@/types";

// ─── Types ──────────────────────────────────────────────────────

export type MetricFormat = "number" | "currency" | "percent";

export interface MetricAggregation {
  /** Bare property name on the metric's objectType (e.g. "amount"), or "*" for COUNT. */
  field: string;
  function: AggFunction;
}

/**
 * A metric's computation: an aggregation over `objectType`, optionally
 * scoped by a recipe-shaped filter group (see src/types RecipeConfig's
 * `FilterGroup`/`FilterRule` — distinct from src/lib/rules's FilterGroup,
 * chosen because this definition is executed directly through
 * `buildRecipeQuery`, which only understands the recipe shape).
 * `ratioOf`/`ratioOverField` support a ratio metric (e.g. win rate =
 * won count / closed count) computed as two aggregations divided.
 */
export interface MetricDefinitionBody {
  objectType: string;
  aggregation: MetricAggregation;
  filters?: RecipeFilterGroup;
  /** Ratio metrics (e.g. win rate) divide `aggregation` by this second aggregation+filter. */
  ratioOf?: {
    aggregation: MetricAggregation;
    filters?: RecipeFilterGroup;
  };
}

export interface MetricDefinition {
  key: string;
  name: string;
  description: string;
  format: MetricFormat;
  objectType: string;
  definition: MetricDefinitionBody;
  status: "active" | "archived";
  /** true for the three shipped built-ins; false for an org-defined metric. */
  builtin: boolean;
}

const EMPTY_FILTERS: RecipeFilterGroup = { operator: "AND", rules: [] };

// ─── Built-in metrics ─────────────────────────────────────────────
// Mirrors DEFAULT_CARDS ("Total Pipeline" = sum:amount, open deals only via
// the card's own filters) and the segment engine's win-rate computation
// (won / (won + lost) among deals closed in range) — see
// src/lib/analytics/segments.ts computeBySegment. "weighted_pipeline" is a
// dedicated aggregation function already supported end-to-end by
// /api/crm/query and use-pipeline-metrics.ts; the metric definition marks it
// with a sentinel aggregation the executor recognizes (see resolveScalar).

export const BUILTIN_METRICS: Record<string, MetricDefinition> = {
  revenue: {
    key: "revenue",
    name: "Revenue",
    description: "Sum of closed-won deal amounts.",
    format: "currency",
    objectType: "deals",
    definition: {
      objectType: "deals",
      aggregation: { field: "amount", function: "SUM" },
      filters: {
        operator: "AND",
        rules: [{ field: "deals.hs_is_closed_won", op: "eq", value: "true" }],
      },
    },
    status: "active",
    builtin: true,
  },
  win_rate: {
    key: "win_rate",
    name: "Win Rate",
    description: "Closed-won deals divided by all closed deals.",
    format: "percent",
    objectType: "deals",
    definition: {
      objectType: "deals",
      aggregation: {
        field: "amount",
        function: "COUNT",
      },
      filters: {
        operator: "AND",
        rules: [{ field: "deals.hs_is_closed_won", op: "eq", value: "true" }],
      },
      ratioOf: {
        aggregation: { field: "amount", function: "COUNT" },
        filters: {
          operator: "AND",
          rules: [{ field: "deals.hs_is_closed", op: "eq", value: "true" }],
        },
      },
    },
    status: "active",
    builtin: true,
  },
  weighted_pipeline: {
    key: "weighted_pipeline",
    name: "Weighted Pipeline",
    description: "Sum of open deal amounts multiplied by probability.",
    format: "currency",
    objectType: "deals",
    definition: {
      objectType: "deals",
      // "weighted_pipeline" is not a plain SUM/COUNT/AVG — it is executed
      // via the same dedicated SQL as /api/crm/query's
      // aggregation=weighted_pipeline (see resolveScalar's special case).
      aggregation: { field: "amount", function: "SUM" as AggFunction },
      filters: {
        operator: "AND",
        rules: [{ field: "deals.hs_is_closed", op: "eq", value: "false" }],
      },
    },
    status: "active",
    builtin: true,
  },
};

// ─── Defaults-merge accessor ────────────────────────────────────

function rowToMetricDefinition(row: {
  key: string;
  name: string;
  description: string | null;
  format: string;
  objectType: string;
  definition: unknown;
  status: string;
}): MetricDefinition {
  return {
    key: row.key,
    name: row.name,
    description: row.description ?? "",
    format: (row.format as MetricFormat) ?? "number",
    objectType: row.objectType,
    definition: row.definition as MetricDefinitionBody,
    status: row.status === "archived" ? "archived" : "active",
    builtin: false,
  };
}

/**
 * Org-defined `metric_definitions` rows merged UNDER `BUILTIN_METRICS`: an
 * org row whose `key` matches a built-in overrides it; any other key is
 * additive. A zero-row org (the default) resolves to exactly
 * `BUILTIN_METRICS`, unchanged — the backward-compatibility guarantee for this
 * accessor, mirrored in registry.test.ts.
 */
export async function getEffectiveMetrics(orgId: string): Promise<Record<string, MetricDefinition>> {
  const rows = await db.query.metricDefinitions.findMany({
    where: eq(schema.metricDefinitions.orgId, orgId),
  });

  const merged: Record<string, MetricDefinition> = { ...BUILTIN_METRICS };
  for (const row of rows) {
    merged[row.key] = rowToMetricDefinition(row);
  }
  return merged;
}

/** Resolve a single metric by key, or null if it doesn't exist for this org. */
export async function getEffectiveMetric(orgId: string, key: string): Promise<MetricDefinition | null> {
  const builtin = BUILTIN_METRICS[key];
  const row = await db.query.metricDefinitions.findFirst({
    where: and(eq(schema.metricDefinitions.orgId, orgId), eq(schema.metricDefinitions.key, key)),
  });
  if (row) return rowToMetricDefinition(row);
  return builtin ?? null;
}

// ─── Execution (via the recipe engine's buildRecipeQuery) ────────

/** Wraps a metric's aggregation+filters into a minimal, valid RecipeConfig for buildRecipeQuery. */
function buildMetricRecipeConfig(objectType: string, agg: MetricAggregation, filters?: RecipeFilterGroup): RecipeConfig {
  return {
    baseObject: objectType,
    joins: [],
    fields: [],
    computedFields: [],
    filters: filters ?? EMPTY_FILTERS,
    groupBy: [],
    orderBy: [],
    aggregations: [{ field: `${objectType}.${agg.field}`, function: agg.function, alias: "value" }],
    having: null,
    limit: null,
    schedule: null,
    changeAlertThreshold: null,
  };
}

/**
 * A metric definition is only ever executed as the recipe config it builds, so
 * it is validated by parsing that config. Before this, definitions
 * were stored and executed unvalidated, and a filter group operator such as
 * `AND false OR (SELECT ...) OR` ran arbitrary SQL as the app role.
 */
function parsedMetricRecipeConfig(objectType: string, agg: MetricAggregation, filters?: RecipeFilterGroup): RecipeConfig {
  const parsed = parseRecipeConfig(buildMetricRecipeConfig(objectType, agg, filters));
  if (!parsed.ok) {
    throw new Error(`Invalid metric definition: ${parsed.errors.join("; ")}`);
  }
  return parsed.config;
}

/** Validation errors for a metric definition body from a request, or [] when it is valid. */
export function metricDefinitionErrors(definition: unknown): string[] {
  const def = definition as Partial<MetricDefinitionBody> | null | undefined;
  if (!def || typeof def !== "object") return ["definition is required"];
  if (typeof def.objectType !== "string" || !def.objectType) return ["definition.objectType is required"];
  const parts: [MetricAggregation | undefined, RecipeFilterGroup | undefined][] = [[def.aggregation, def.filters]];
  if (def.ratioOf) parts.push([def.ratioOf.aggregation, def.ratioOf.filters]);
  const errors: string[] = [];
  for (const [agg, filters] of parts) {
    if (!agg || typeof agg !== "object" || typeof agg.field !== "string" || typeof agg.function !== "string") {
      errors.push("definition aggregation must have a field and a function");
      continue;
    }
    const parsed = parseRecipeConfig(buildMetricRecipeConfig(def.objectType, agg, filters));
    if (!parsed.ok) errors.push(...parsed.errors);
  }
  return errors;
}

// Mirrors /api/crm/query's WEIGHTED_PIPELINE_SQL exactly, including home-currency
// conversion for `amount` (src/lib/metrics/home-currency.ts
// dealAmountHomeCurrencySql, which numericFieldExpr("amount") also uses) — see
// the fx-conversion guard test.
const WEIGHTED_PIPELINE_SQL = `COALESCE(SUM(
  (${dealAmountHomeCurrencySql("base")}) *
  (CASE
    WHEN COALESCE(NULLIF(base.properties->>'hs_deal_stage_probability', '')::numeric, NULLIF(base.properties->>'hs_forecast_probability', '')::numeric, 0) > 1
    THEN COALESCE(NULLIF(base.properties->>'hs_deal_stage_probability', '')::numeric, NULLIF(base.properties->>'hs_forecast_probability', '')::numeric, 0) / 100
    ELSE COALESCE(NULLIF(base.properties->>'hs_deal_stage_probability', '')::numeric, NULLIF(base.properties->>'hs_forecast_probability', '')::numeric, 0)
  END)
), 0)`;

const FROM_MARKER = "FROM crm_objects AS base";

async function resolveScalarAggregation(
  orgId: string,
  objectType: string,
  agg: MetricAggregation,
  filters: RecipeFilterGroup | undefined
): Promise<number> {
  // "weighted_pipeline" is the one built-in whose semantics (amount x
  // probability) cannot be expressed as a single RecipeAggregation
  // function. Build a normal SUM(amount) config to get buildRecipeQuery's
  // FROM/JOIN/WHERE for this objectType+filters, then reuse everything at
  // and after the stable `FROM crm_objects AS base` marker with the
  // dedicated weighted-pipeline SELECT spliced in — matches
  // /api/crm/query's aggregation=weighted_pipeline path exactly, including
  // the >1 => /100 probability-scale tolerance.
  const config = parsedMetricRecipeConfig(objectType, agg.field === "__weighted_pipeline__" ? { field: "amount", function: "SUM" } : agg, filters);
  const { sql: baseSql, params } = buildRecipeQuery(config, orgId);

  const sql =
    agg.field === "__weighted_pipeline__"
      ? `SELECT ${WEIGHTED_PIPELINE_SQL} AS "value" ${baseSql.slice(baseSql.indexOf(FROM_MARKER))}`
      : baseSql;

  // Shared executor: the 30s statement timeout every recipe query gets.
  const rows = await executeRecipeQuery(client, { sql, params }, orgId);
  return Number(rows[0]?.value ?? 0) || 0;
}

/**
 * Execute a metric definition against live `crm_objects` data, returning a
 * single scalar value. Ratio metrics (win_rate) divide the primary
 * aggregation by `ratioOf`'s aggregation; a zero denominator resolves to 0
 * rather than throwing/NaN, matching computeBySegment's `winRate` fallback.
 */
export async function computeMetric(orgId: string, metric: MetricDefinition): Promise<number> {
  const { objectType, aggregation, filters, ratioOf } = metric.definition;

  // weighted_pipeline built-in: routed through the dedicated SQL above via
  // its sentinel aggregation field, set only on that one built-in.
  const isWeightedPipeline = metric.builtin && metric.key === "weighted_pipeline";
  const numerator = await resolveScalarAggregation(
    orgId,
    objectType,
    isWeightedPipeline ? { field: "__weighted_pipeline__", function: aggregation.function } : aggregation,
    filters
  );

  if (!ratioOf) return numerator;

  const denominator = await resolveScalarAggregation(orgId, objectType, ratioOf.aggregation, ratioOf.filters);
  return denominator > 0 ? numerator / denominator : 0;
}
