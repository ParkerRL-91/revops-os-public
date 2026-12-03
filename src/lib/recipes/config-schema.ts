import { z } from "zod";
import { validateRecipeConfig } from "./engine";
import type { RecipeConfig } from "@/types";

/**
 * The single entry point for recipe configs coming from a request body or a
 * database row. The zod schema checks shapes only: arrays are
 * arrays, objects are objects, text is text. Content rules (allowlists,
 * identifier charsets, literal bounds) stay in validateRecipeConfig so its
 * user-facing messages are unchanged. Omitted optional collections are filled
 * with their empty defaults, so a malformed config is reported as errors
 * instead of throwing a TypeError halfway through validation.
 */

const optionalText = z.string().optional();

const filterRuleSchema = z.looseObject({
  field: z.string(),
  op: optionalText,
  value: z.unknown().optional(),
});

type FilterGroupShape = { operator: string; rules: unknown[] };

const filterGroupSchema: z.ZodType<FilterGroupShape> = z.lazy(() =>
  z.looseObject({
    operator: z.string(),
    rules: z.array(z.union([filterGroupSchema, filterRuleSchema])),
  })
);

const rulesScopeSchema = z.looseObject({
  match: optionalText,
  rules: z.array(
    z.looseObject({ field: z.string(), operator: optionalText, value: z.unknown().optional() })
  ),
});

const recipeConfigSchema = z.looseObject({
  baseObject: optionalText,
  joins: z
    .array(
      z.looseObject({
        object: optionalText,
        via: optionalText,
        joinType: optionalText,
        alias: optionalText,
      })
    )
    .default([]),
  fields: z
    .array(
      z.looseObject({
        object: optionalText,
        property: optionalText,
        alias: optionalText,
        sqlFunction: z.string().nullable().optional(),
        sqlFunctionArgs: z.array(z.string()).optional(),
      })
    )
    .default([]),
  computedFields: z
    .array(
      z.looseObject({
        alias: optionalText,
        expression: optionalText,
        sqlFunction: optionalText,
        args: z
          .array(z.looseObject({ type: z.string(), value: z.string(), object: optionalText }))
          .default([]),
      })
    )
    .default([]),
  filters: filterGroupSchema.default({ operator: "AND", rules: [] }),
  groupBy: z.array(z.string()).default([]),
  orderBy: z.array(z.looseObject({ field: optionalText, direction: optionalText })).default([]),
  aggregations: z
    .array(
      z.looseObject({
        field: optionalText,
        function: optionalText,
        alias: optionalText,
        distinct: z.boolean().optional(),
        filter: filterGroupSchema.nullable().optional(),
      })
    )
    .default([]),
  having: filterGroupSchema.nullable().default(null),
  limit: z.unknown().optional(),
  schedule: z.unknown().optional(),
  changeAlertThreshold: z.unknown().optional(),
  sqlMode: z.boolean().optional(),
  rawSql: optionalText,
  ratios: z
    .array(
      z.looseObject({
        alias: optionalText,
        numerator: z.union([z.string(), z.array(z.string())]).optional(),
        denominator: z.union([z.string(), z.array(z.string())]).optional(),
        denominatorValue: z.number().optional(),
        multiplier: z.number().optional(),
        decimals: z.number().optional(),
      })
    )
    .optional(),
  segmentBy: z
    .looseObject({
      alias: optionalText,
      buckets: z.array(z.looseObject({ label: optionalText, scope: rulesScopeSchema })),
      fallbackLabel: optionalText,
    })
    .nullable()
    .optional(),
});

export type ParseRecipeConfigResult =
  | { ok: true; config: RecipeConfig }
  | { ok: false; errors: string[] };

export function parseRecipeConfig(input: unknown): ParseRecipeConfigResult {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, errors: ["Recipe config must be an object"] };
  }

  const parsed = recipeConfigSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((issue) => {
        const path = issue.path.join(".");
        return path ? `${path}: ${issue.message}` : issue.message;
      }),
    };
  }

  const config = parsed.data as unknown as RecipeConfig;
  const errors = validateRecipeConfig(config);
  return errors.length > 0 ? { ok: false, errors } : { ok: true, config };
}
