import type {
  RecipeConfig,
  FilterGroup,
  FilterRule,
  RecipeField,
  RecipeJoin,
  ComputedField,
  SqlFunction,
  RecipeAggregation,
  RecipeSegmentBy,
  RecipeRatio,
  SchemaSnapshot,
} from "@/types";
import { compileToSql, RULE_OPERATORS } from "@/lib/rules";
import { executeRecipeQuery, RAW_SQL_DISABLED_MESSAGE } from "./execute";
import { detectSchemaDrift } from "./schema-drift";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";

/**
 * Recipe Execution Engine
 *
 * Translates a RecipeConfig into a SQL query against crm_objects.
 * Supports LEFT/RIGHT/INNER/FULL joins, SQL functions, computed fields,
 * GROUP BY with HAVING, ORDER BY, and raw SQL mode.
 */

export interface BuildResult {
  sql: string;
  params: unknown[];
  explain?: string;
  /** Raw SQL: must run through executeRecipeQuery's restricted role. */
  restricted?: boolean;
}

// ─── Main Query Builder ──────────────────────────────────────────

export function buildRecipeQuery(
  config: RecipeConfig,
  orgId: string
): BuildResult {
  // Raw SQL mode: validate and return directly (admin only)
  if (config.sqlMode && config.rawSql) {
    return buildRawSqlQuery(config.rawSql);
  }

  const params: unknown[] = [orgId, config.baseObject];
  let paramIdx = 3;

  // Group by a named dimension, computed once up front
  // so the identical CASE expression (and its param indices) can be reused
  // verbatim in both SELECT and GROUP BY. Absent/undefined (every
  // pre-existing RecipeConfig's implicit state), `segmentByCase` stays null
  // and every branch below is skipped, so SQL is byte-identical to before
  // this field existed.
  let segmentByCase: string | null = null;
  if (config.segmentBy) {
    const result = buildSegmentByCase(config.segmentBy, paramIdx, params);
    segmentByCase = result.caseExpr;
    paramIdx = result.nextIdx;
  }

  // SELECT clause
  const selectParts: string[] = [];

  // Regular fields with optional SQL functions
  for (const field of config.fields) {
    selectParts.push(buildFieldExpression(field, config.baseObject));
  }

  // Without aggregations the segment is a per-row label column. Before
  // its CASE parameters were bound but never referenced, which
  // Postgres rejects ("could not determine data type of parameter").
  if (segmentByCase && config.segmentBy && config.aggregations.length === 0) {
    selectParts.push(`${segmentByCase} AS ${sqlIdent(config.segmentBy.alias)}`);
  }

  // Computed fields (SQL function expressions)
  for (const computed of config.computedFields ?? []) {
    selectParts.push(buildComputedFieldExpression(computed, config.baseObject));
  }

  // In aggregation mode with joins, a 1:N association join fans one record
  // into N rows and inflates SUM/AVG/COUNT. Every aggregation is then computed
  // over the distinct records of the object it reads.
  if (config.aggregations.length > 0 && config.joins.length > 0) {
    return buildJoinedAggregationQuery(config, orgId);
  }

  // Aggregation fields (replace select if grouping)
  if (config.aggregations.length > 0) {
    const aggSelect: string[] = [];

    // Group by fields first
    for (const groupField of config.groupBy) {
      const [obj, prop] = groupField.split(".");
      aggSelect.push(`${propRef(obj, prop, config.baseObject)} AS ${sqlIdent(prop)}`);
    }

    if (segmentByCase && config.segmentBy) {
      aggSelect.push(`${segmentByCase} AS ${sqlIdent(config.segmentBy.alias)}`);
    }

    // Then aggregation expressions. A conditional aggregation
    // aggregates only the rows its filter matches: AGG(...) FILTER (WHERE ...).
    for (const agg of config.aggregations) {
      if (agg.filter && agg.filter.rules.length > 0) {
        const { clause, nextIdx } = buildFilterClause(agg.filter, config.baseObject, paramIdx, params);
        paramIdx = nextIdx;
        aggSelect.push(
          `${buildAggregateValueExpression(agg, config.baseObject)} FILTER (WHERE ${clause}) AS ${sqlIdent(agg.alias)}`
        );
      } else {
        aggSelect.push(buildAggregationExpression(agg, config.baseObject));
      }
    }

    // Computed fields still available in aggregation mode
    for (const computed of config.computedFields ?? []) {
      aggSelect.push(
        buildComputedFieldExpression(computed, config.baseObject)
      );
    }

    selectParts.length = 0;
    selectParts.push(...aggSelect);
  }

  // FROM clause
  const fromClause = `crm_objects AS base`;

  // JOIN clauses with configurable join types
  const joinClauses: string[] = [];
  for (const join of config.joins) {
    joinClauses.push(buildJoinClause(join));
  }

  // WHERE clause. The filter clause is parenthesized so a top-level OR can
  // never escape the org and object-type scope.
  const whereParts: string[] = [`base.org_id = $1`, `base.object_type = $2`];
  if (config.filters.rules.length > 0) {
    const { clause, nextIdx } = buildFilterClause(
      config.filters,
      config.baseObject,
      paramIdx,
      params
    );
    whereParts.push(`(${clause})`);
    paramIdx = nextIdx;
  }

  // GROUP BY
  const groupByParts: string[] = [];
  if (config.groupBy.length > 0) {
    for (const groupField of config.groupBy) {
      const [obj, prop] = groupField.split(".");
      groupByParts.push(propRef(obj, prop, config.baseObject));
    }
  }

  // PostgreSQL requires every non-aggregated SELECT expression to be in GROUP
  // BY, so the segment CASE and computed fields join it whenever a GROUP BY is
  // emitted, with or without aggregations.
  const emitsGroupBy = config.aggregations.length > 0 || groupByParts.length > 0;
  if (segmentByCase && emitsGroupBy) {
    groupByParts.push(segmentByCase);
  }

  if (emitsGroupBy && (config.computedFields ?? []).length > 0) {
    for (const computed of config.computedFields ?? []) {
      groupByParts.push(buildComputedRawExpression(computed, config.baseObject));
    }
  }

  // HAVING
  let havingClause = "";
  if (config.having && config.having.rules.length > 0) {
    const { clause, nextIdx } = buildFilterClause(
      config.having,
      config.baseObject,
      paramIdx,
      params,
      { aggregations: config.aggregations }
    );
    havingClause = clause;
    paramIdx = nextIdx;
  }

  // ORDER BY
  const orderByParts: string[] = [];
  for (const ob of config.orderBy ?? []) {
    orderByParts.push(`${sqlIdent(ob.field)} ${ob.direction === "DESC" ? "DESC" : "ASC"}`);
  }

  const limitClause = buildLimit(config.limit);

  const coreParts = [
    `SELECT ${selectParts.join(",\n       ")}`,
    `FROM ${fromClause}`,
    ...joinClauses,
    `WHERE ${whereParts.join("\n  AND ")}`,
    groupByParts.length > 0
      ? `GROUP BY ${groupByParts.join(", ")}`
      : "",
    havingClause ? `HAVING ${havingClause}` : "",
  ].filter(Boolean);

  // Ratio columns divide one aggregation output by another
  // (or by a constant), so they are computed over the aggregated rows: the
  // query becomes a subquery and ORDER BY / LIMIT move outside it, where they
  // can also name a ratio. Without ratios the SQL is byte-identical to before.
  if (config.ratios && config.ratios.length > 0) {
    const ratioSelect: string[] = [];
    for (const ratio of config.ratios) {
      const { expr, nextIdx } = buildRatioExpression(ratio, paramIdx, params);
      paramIdx = nextIdx;
      ratioSelect.push(`${expr} AS ${sqlIdent(ratio.alias)}`);
    }
    const wrapped = [
      `SELECT q.*, ${ratioSelect.join(",\n       ")}`,
      `FROM (\n${coreParts.join("\n")}\n) AS q`,
      orderByParts.length > 0 ? `ORDER BY ${orderByParts.join(", ")}` : "",
      `LIMIT ${limitClause}`,
    ]
      .filter(Boolean)
      .join("\n");
    return { sql: wrapped, params };
  }

  // Assemble
  const sql = [
    ...coreParts,
    orderByParts.length > 0
      ? `ORDER BY ${orderByParts.join(", ")}`
      : "",
    `LIMIT ${limitClause}`,
  ]
    .filter(Boolean)
    .join("\n");

  return { sql, params };
}

/** A ratio side as a list of aggregation aliases (one alias, or several multiplied together). */
function ratioAliases(side: unknown): string[] {
  return Array.isArray(side) ? side.map(String) : [String(side)];
}

/**
 * One ratio column over the aggregated subquery `q`: numerator / denominator x
 * multiplier, rounded. Every number is bound as a parameter; the aliases are
 * quoted identifiers that validateRecipeConfig has matched to aggregation
 * outputs. A zero or NULL denominator yields NULL, never a division error.
 */
function buildRatioExpression(
  ratio: RecipeRatio,
  startIdx: number,
  params: unknown[]
): { expr: string; nextIdx: number } {
  let idx = startIdx;
  const product = (aliases: string | string[]) =>
    // "+ 0.0" makes a COUNT (bigint) numeric so the division is not integer division.
    ratioAliases(aliases).map((a) => `(q.${sqlIdent(a)} + 0.0)`).join(" * ");
  const numerator = `(${product(ratio.numerator)})`;
  let denominator: string;
  if (ratio.denominator !== undefined && ratio.denominator !== null) {
    denominator = `(${product(ratio.denominator)})`;
  } else {
    params.push(Number(ratio.denominatorValue));
    denominator = `$${idx}::numeric`;
    idx++;
  }
  params.push(ratio.multiplier ?? 1);
  const multiplierIdx = idx++;
  params.push(ratio.decimals ?? 4);
  const decimalsIdx = idx++;
  return {
    expr: `ROUND(${numerator} / NULLIF(${denominator}, 0) * $${multiplierIdx}::numeric, $${decimalsIdx}::int)`,
    nextIdx: idx,
  };
}

/**
 * The LIMIT value: 10000 when unset, capped at 50000. A value that is not a
 * whole number is refused here as well as in validateRecipeConfig, so a config
 * that skipped validation can never emit `LIMIT NaN`.
 */
function buildLimit(limit: unknown): number {
  if (limit === null || limit === undefined) return 10000;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1) {
    throw new Error(`Limit must be a whole number between 1 and ${MAX_LIMIT} (got ${JSON.stringify(limit)})`);
  }
  return Math.min(limit, MAX_LIMIT);
}

// ─── Joined Aggregation Builder (join fan-out, →) ──

/** The raw expression a computed field evaluates to (without `AS alias`). */
function buildComputedRawExpression(
  computed: ComputedField,
  baseObject: string
): string {
  const args = computed.args.map((arg) => computedArg(arg, baseObject));
  return wrapWithSqlFunction(args[0]?.sql ?? "NULL", computed.sqlFunction, args.slice(1));
}

/** The object an aggregation reads (COUNT may omit its field: then the base object). */
function aggObject(agg: RecipeAggregation, baseObject: string): string {
  return agg.field ? agg.field.split(".")[0] : baseObject;
}

/**
 * Aggregation over joins. An association join fans one record into one row
 * per associated record, so any aggregate computed over the joined rows counts
 * records more than once. Every aggregation is therefore computed over the
 * DISTINCT records of the object it reads:
 *
 *   fan        the joined rows, carrying the group keys, each object's
 *              hubspot_id (`__id_<object>`) and each aggregation's raw value
 *   agg_<obj>  per aggregated object: SELECT DISTINCT (group keys, that
 *              object's id, its values) FROM fan, then aggregate per group
 *   groups     every group key combination that appears in fan
 *
 * and the result joins `groups` to each `agg_<obj>` on the group keys (null-
 * safe). A record still counts in every group it belongs to; it never counts
 * twice inside one group. Before only base-object aggregations were
 * deduplicated, and a mixed query keyed them on (base, joined) pairs, so
 * SUM(deals.amount) was multiplied by the number of joined contacts and a
 * joined-only SUM counted a deal once per contact in the group.
 *
 * HAVING and ORDER BY apply to the joined result by output column name, so a
 * HAVING rule on a group-by field and segmentBy both work here too.
 */
function buildJoinedAggregationQuery(
  config: RecipeConfig,
  orgId: string
): BuildResult {
  const params: unknown[] = [orgId, config.baseObject];
  let paramIdx = 3;
  const base = config.baseObject;
  const computed = config.computedFields ?? [];

  // Group columns carried through every stage, with their output names.
  const groupCols: { col: string; expr: string; out: string }[] = [];
  config.groupBy.forEach((groupField, i) => {
    const [obj, prop] = groupField.split(".");
    groupCols.push({ col: `gk_${i}`, expr: propRef(obj, prop, base), out: prop });
  });
  if (config.segmentBy) {
    const seg = buildSegmentByCase(config.segmentBy, paramIdx, params);
    paramIdx = seg.nextIdx;
    groupCols.push({ col: "gk_segment", expr: seg.caseExpr, out: config.segmentBy.alias });
  }
  computed.forEach((c, i) => {
    groupCols.push({ col: `cf_${i}`, expr: buildComputedRawExpression(c, base), out: c.alias });
  });

  // One identity column per object: the base and each join.
  const idCol = (obj: string) => bareIdent(`__id_${obj}`);
  const fanSelect = [
    ...groupCols.map((g) => `${g.expr} AS ${g.col}`),
    `base.hubspot_id AS ${idCol(base)}`,
    ...config.joins.map((j) => `${joinAliasOf(j)}.hubspot_id AS ${idCol(j.object)}`),
  ];
  config.aggregations.forEach((agg, k) => {
    if (agg.field) fanSelect.push(`${aggFieldExpr(agg, base)} AS av_${k}`);
  });

  const whereParts = [`base.org_id = $1`, `base.object_type = $2`];
  if (config.filters.rules.length > 0) {
    const { clause, nextIdx } = buildFilterClause(config.filters, base, paramIdx, params);
    whereParts.push(`(${clause})`); // keep a top-level OR inside the org scope
    paramIdx = nextIdx;
  }

  const fan = [
    `SELECT ${fanSelect.join(",\n         ")}`,
    `  FROM crm_objects AS base`,
    ...config.joins.map((j) => `  ${buildJoinClause(j)}`),
    `  WHERE ${whereParts.join("\n    AND ")}`,
  ].join("\n");

  // Aggregations grouped by the object they read, in config order.
  const byObject = new Map<string, number[]>();
  config.aggregations.forEach((agg, k) => {
    const obj = aggObject(agg, base);
    byObject.set(obj, [...(byObject.get(obj) ?? []), k]);
  });

  const groupList = groupCols.map((g) => g.col).join(", ");
  const ctes: string[] = [`fan AS (\n${fan}\n)`];
  const aggCte = new Map<string, string>();
  [...byObject.entries()].forEach(([obj, ks], n) => {
    const name = `agg_${n}`;
    aggCte.set(obj, name);
    const distinctCols = [...groupCols.map((g) => g.col), idCol(obj), ...ks.filter((k) => config.aggregations[k].field).map((k) => `av_${k}`)];
    const aggExprs = ks.map((k) => {
      const agg = config.aggregations[k];
      const out = sqlIdent(agg.alias);
      if (agg.function === "COUNT" && !agg.distinct) return `COUNT(*) AS ${out}`;
      return AGGREGATION_BUILDERS[agg.function](`d.av_${k}`, out, agg.distinct ? "DISTINCT " : "");
    });
    ctes.push(
      [
        `${name} AS (`,
        `  SELECT ${[...groupCols.map((g) => `d.${g.col}`), ...aggExprs].join(", ")}`,
        `  FROM (SELECT DISTINCT ${distinctCols.join(", ")} FROM fan WHERE ${idCol(obj)} IS NOT NULL) AS d`,
        groupCols.length > 0 ? `  GROUP BY ${groupCols.map((g) => `d.${g.col}`).join(", ")}` : "",
        `)`,
      ]
        .filter(Boolean)
        .join("\n")
    );
  });

  // Output columns: group keys and segment, aggregations, computed fields (the
  // flat path's order).
  const outCol = (g: { col: string; out: string }) => `g.${g.col} AS ${sqlIdent(g.out)}`;
  const aggOut = config.aggregations.map((agg) => {
    const ref = `${aggCte.get(aggObject(agg, base))}.${sqlIdent(agg.alias)}`;
    // A group with no records of this object counts zero, not NULL.
    const value = agg.function === "COUNT" || agg.function === "COUNT_DISTINCT" ? `COALESCE(${ref}, 0)` : ref;
    return `${value} AS ${sqlIdent(agg.alias)}`;
  });
  const selectList = [
    ...groupCols.filter((g) => g.col.startsWith("gk_")).map(outCol),
    ...aggOut,
    ...groupCols.filter((g) => g.col.startsWith("cf_")).map(outCol),
  ];

  let from: string;
  if (groupCols.length > 0) {
    ctes.push(`groups AS (SELECT DISTINCT ${groupList} FROM fan)`);
    const joinsOnGroups = [...aggCte.values()].map(
      (name) => `LEFT JOIN ${name} ON ${groupCols.map((g) => `${name}.${g.col} IS NOT DISTINCT FROM g.${g.col}`).join(" AND ")}`
    );
    from = [`FROM groups AS g`, ...joinsOnGroups].join("\n");
  } else {
    from = `FROM ${[...aggCte.values()].join(" CROSS JOIN ")}`;
  }

  let sql = [`WITH ${ctes.join(",\n")}`, `SELECT ${selectList.join(",\n       ")}`, from].join("\n");

  // HAVING filters the joined result by output column name.
  if (config.having && config.having.rules.length > 0) {
    const { clause, nextIdx } = buildResultHavingClause(config.having, config, paramIdx, params);
    paramIdx = nextIdx;
    sql = `SELECT * FROM (\n${sql}\n) AS result\nWHERE ${clause}`;
  }

  const orderByParts = (config.orderBy ?? []).map(
    (ob) => `${sqlIdent(ob.field)} ${ob.direction === "DESC" ? "DESC" : "ASC"}`
  );
  const limitClause = buildLimit(config.limit);
  sql = [sql, orderByParts.length > 0 ? `ORDER BY ${orderByParts.join(", ")}` : "", `LIMIT ${limitClause}`]
    .filter(Boolean)
    .join("\n");

  return { sql, params };
}

/**
 * HAVING over the joined result: an aggregation alias compares the
 * numeric result column; a group-by field (`obj.prop`) compares the exposed
 * text column `prop`. Before the dedup path emitted `base.*` here,
 * which did not exist in its outer query.
 */
function buildResultHavingClause(
  group: FilterGroup,
  config: RecipeConfig,
  startIdx: number,
  params: unknown[]
): { clause: string; nextIdx: number } {
  const clauses: string[] = [];
  let idx = startIdx;
  for (const rule of group.rules) {
    if (isFilterGroup(rule)) {
      const nested = buildResultHavingClause(rule, config, idx, params);
      clauses.push(`(${nested.clause})`);
      idx = nested.nextIdx;
      continue;
    }
    const fr = rule as FilterRule;
    const isAggregate = config.aggregations.some((a) => a.alias === fr.field);
    const column = isAggregate ? fr.field : fr.field.split(".")[1];
    const { sql, newIdx } = buildOperator(`result.${sqlIdent(column)}`, fr.op, fr.value, idx, params, {
      preCast: isAggregate,
    });
    clauses.push(sql);
    idx = newIdx;
  }
  return { clause: clauses.join(groupJoiner(group.operator)), nextIdx: idx };
}

// ─── Segment-By Builder ──────────────────────

/**
 * Compiles `config.segmentBy` into a SQL `CASE WHEN ... END` expression
 * grouping rows into named buckets: each bucket's `scope` (a shared
 * rules-module `FilterGroup`, see src/lib/rules) is evaluated in order via
 * `compileToSql` — first match wins, exactly like bookings/revenue-category
 * classification. Rows matching no bucket fall into `fallbackLabel`.
 *
 * `compileToSql` emits bare `properties->>'field'` (single-table, no alias
 * the shape every existing caller of the shared rules SQL compiler uses
 * against an unaliased `crm_objects`). `buildRecipeQuery`'s base table is
 * always aliased `base`, so every occurrence of that exact, literal
 * substring is rewritten to `base.properties->>'field'` — safe because the
 * compiler only ever emits that one substring for field access (see
 * src/lib/rules/sql.ts, every operator branch built from the same
 * `jsonPath` local).
 */
function buildSegmentByCase(
  segmentBy: RecipeSegmentBy,
  startIdx: number,
  params: unknown[]
): { caseExpr: string; nextIdx: number } {
  let idx = startIdx;
  const whenClauses: string[] = [];

  for (const bucket of segmentBy.buckets) {
    if (bucket.scope.rules.length === 0) continue;
    const { clause, params: bucketParams, nextIdx } = compileToSql(bucket.scope, idx);
    const aliasedClause = clause.replace(/properties->>'/g, "base.properties->>'");
    params.push(...bucketParams);
    idx = nextIdx;
    whenClauses.push(`WHEN ${aliasedClause} THEN ${sqlLiteral(bucket.label)}`);
  }

  // Every bucket skipped (empty scopes): CASE needs at least one WHEN.
  if (whenClauses.length === 0) whenClauses.push("WHEN FALSE THEN NULL");
  const caseExpr = `(CASE ${whenClauses.join(" ")} ELSE ${sqlLiteral(segmentBy.fallbackLabel)} END)`;
  return { caseExpr, nextIdx: idx };
}

// ─── Join Builder ────────────────────────────────────────────────

/**
 * Build a JOIN clause for a recipe join.
 *
 * Two modes, controlled by join.via:
 *
 * 1. "associations" (default) — joins via crm_objects.associations JSONB,
 *    which is populated by syncAssociations() from the crm_associations table.
 *    Works for all four standard HubSpot pairs:
 *      deals ↔ contacts, deals ↔ companies, deals ↔ line_items,
 *      companies ↔ contacts
 *
 * 2. "field:propertyName" — joins via a direct property comparison.
 *    Use when a property on the base object holds the related record's HubSpot ID.
 *    E.g. via="field:associated_company_id" produces:
 *      ON j_companies.hubspot_id = base.properties->>'associated_company_id'
 *    Works for any custom 1:1 ID field; does not require the associations sync.
 */
function buildJoinClause(join: RecipeJoin): string {
  const joinAlias = joinAliasOf(join);
  const joinTypeMap: Record<string, string> = {
    LEFT: "LEFT JOIN",
    RIGHT: "RIGHT JOIN",
    INNER: "INNER JOIN",
    FULL: "FULL OUTER JOIN",
  };
  const joinKeyword = joinTypeMap[join.joinType] ?? "LEFT JOIN";

  // Field-mapping join: join.via = "field:propertyName"
  if (join.via?.startsWith("field:")) {
    const propName = join.via.slice("field:".length);
    return `${joinKeyword} crm_objects AS ${joinAlias}
    ON ${joinAlias}.org_id = base.org_id
    AND ${joinAlias}.object_type = ${sqlLiteral(join.object)}
    AND ${joinAlias}.hubspot_id = base.properties->>${sqlLiteral(propName)}`;
  }

  // Default: association-based join via crm_objects.associations JSONB
  // associations JSONB shape: {"contacts": ["id1","id2"], "companies": ["id3"]}
  return `${joinKeyword} crm_objects AS ${joinAlias}
    ON ${joinAlias}.org_id = base.org_id
    AND ${joinAlias}.object_type = ${sqlLiteral(join.object)}
    AND base.associations->${sqlLiteral(join.object)} ? ${joinAlias}.hubspot_id::text`;
}

// ─── Field Expression Builder ────────────────────────────────────

function buildFieldExpression(field: RecipeField, baseObject: string): string {
  const rawExpr = propRef(field.object, field.property, baseObject);

  if (field.sqlFunction) {
    const wrapped = wrapWithSqlFunction(
      rawExpr,
      field.sqlFunction,
      (field.sqlFunctionArgs ?? []).map(functionArg)
    );
    return `${wrapped} AS ${sqlIdent(field.alias)}`;
  }

  return `${rawExpr} AS ${sqlIdent(field.alias)}`;
}

// ─── Computed Field Builder ──────────────────────────────────────

function buildComputedFieldExpression(
  computed: ComputedField,
  baseObject: string
): string {
  return `${buildComputedRawExpression(computed, baseObject)} AS ${sqlIdent(computed.alias)}`;
}

// ─── SQL Function Argument Whitelists ────────────────────────────

const VALID_DATE_PARTS = ["year", "quarter", "month", "week", "day", "hour", "minute", "second"];
const VALID_CAST_TYPES = ["text", "numeric", "integer", "bigint", "boolean", "date", "timestamp"];
const VALID_CASE_WHEN_OPS = ["IS NOT NULL", "IS NULL", "> 0", "< 0", "= 0", ">= 0", "<= 0"];

function validateDatePart(val: string | undefined): string {
  const normalized = (val ?? "month").toLowerCase();
  return VALID_DATE_PARTS.includes(normalized) ? normalized : "month";
}

function validateCastType(val: string | undefined): string {
  const normalized = (val ?? "text").toLowerCase();
  return VALID_CAST_TYPES.includes(normalized) ? normalized : "text";
}

function validateToCharFormat(val: string | undefined): string {
  const fmt = val ?? "YYYY-MM-DD";
  // Only allow letters, spaces, dashes, colons, dots
  return /^[a-zA-Z \-:.]+$/.test(fmt) ? fmt : "YYYY-MM-DD";
}

function validateCaseWhenOp(val: string | undefined): string {
  const op = val ?? "IS NOT NULL";
  return VALID_CASE_WHEN_OPS.includes(op) ? op : "IS NOT NULL";
}

function validateNumericArg(val: string | undefined, fallback: string): string {
  const v = val ?? fallback;
  return /^\d+$/.test(v) ? v : fallback;
}

// ─── Cast Guards ─────────────────────────────────────────────────

/**
 * Guard a JSONB text extraction before casting to numeric/timestamp.
 *
 * A raw cast of `properties->>'x'` to numeric throws `invalid input syntax for
 * type numeric: ""` when the property is an empty string — the cast fails before
 * any surrounding COALESCE/comparison runs, 500ing the whole recipe run on
 * real data. `NULLIF(x, '')` turns the empty string into NULL, so the cast is
 * skipped and the row simply doesn't match the comparison — matching the
 * house pattern already used by AGGREGATION_BUILDERS. This is the
 * bug class; every executed cast in this engine must route through here.
 */
function numCast(expr: string): string {
  return sqlNumber(expr);
}

function tsCast(expr: string): string {
  return sqlUtcTimestamp(expr);
}

/** The current time as a UTC wall-clock timestamp, matching tsCast's output. */
const UTC_NOW = "(NOW() AT TIME ZONE 'UTC')";

/**
 * CAST(x AS type) for the allowlisted types, through the guarded readers so a
 * value that is not a number or a date becomes NULL instead of failing the
 * whole query.
 */
function castExpression(baseExpr: string, type: string): string {
  switch (type) {
    case "numeric":
      return numCast(baseExpr);
    case "integer":
    case "bigint":
      return `ROUND(${numCast(baseExpr)})::${type}`;
    case "timestamp":
      return tsCast(baseExpr);
    case "date":
      return `(${tsCast(baseExpr)})::date`;
    case "boolean":
      return sqlBoolean(baseExpr);
    default:
      return `CAST(${baseExpr} AS text)`;
  }
}

/** A timestamp argument (DATE_DIFF's "to" date): NOW()/CURRENT_* in UTC, otherwise read with tsCast. */
function timestampArg(arg: SqlArg | undefined): string {
  const expr = arg ? allowedExpression(arg.raw) : "NOW()";
  if (expr === "NOW()" || expr === "CURRENT_TIMESTAMP") return UTC_NOW;
  if (expr === "CURRENT_DATE") return "(CURRENT_DATE)::date::timestamp";
  return tsCast(arg!.sql);
}

// ─── SQL Function Wrapper ────────────────────────────────────────

/**
 * A SQL function argument in two forms. `raw` is the user's token and is only
 * ever read through an allowlist validator (date part, cast type, digit count,
 * CASE WHEN operator, TO_CHAR format). `sql` is a safe SQL expression: a
 * quoted literal, an allowlisted keyword expression, or a field reference.
 * Value positions read `sql` only, so no user text is ever emitted as code.
 */
interface SqlArg {
  raw: string;
  sql: string;
}

function wrapWithSqlFunction(
  baseExpr: string,
  fn: SqlFunction,
  args: SqlArg[]
): string {
  const raw = (i: number) => args[i]?.raw;
  const val = (i: number, fallback: string) => args[i]?.sql ?? fallback;
  switch (fn) {
    case "COALESCE":
      return `COALESCE(${baseExpr}, ${args.map((a) => a.sql).join(", ") || "NULL"})`;
    case "NULLIF":
      return `NULLIF(${baseExpr}, ${val(0, "''")})`;
    case "CAST":
      return castExpression(baseExpr, validateCastType(raw(0)));
    case "ROUND":
      return `ROUND(${numCast(baseExpr)}, ${validateNumericArg(raw(0), "2")})`;
    case "FLOOR":
      return `FLOOR(${numCast(baseExpr)})`;
    case "CEIL":
      return `CEIL(${numCast(baseExpr)})`;
    case "ABS":
      return `ABS(${numCast(baseExpr)})`;
    case "UPPER":
      return `UPPER(${baseExpr})`;
    case "LOWER":
      return `LOWER(${baseExpr})`;
    case "TRIM":
      return `TRIM(${baseExpr})`;
    case "LENGTH":
      return `LENGTH(${baseExpr})`;
    case "CONCAT":
      return `CONCAT(${[baseExpr, ...args.map((a) => a.sql)].join(", ")})`;
    case "SUBSTRING":
      return `SUBSTRING(${baseExpr} FROM ${validateNumericArg(raw(0), "1")} FOR ${validateNumericArg(raw(1), "100")})`;
    case "REPLACE":
      return `REPLACE(${baseExpr}, ${val(0, "''")}, ${val(1, "''")})`;
    case "LEFT_PAD":
      return `LPAD(${baseExpr}, ${validateNumericArg(raw(0), "10")}, ${val(1, "' '")})`;
    case "DATE_TRUNC":
      return `DATE_TRUNC(${sqlLiteral(validateDatePart(raw(0)))}, ${tsCast(baseExpr)})`;
    case "DATE_PART":
      return `DATE_PART(${sqlLiteral(validateDatePart(raw(0)))}, ${tsCast(baseExpr)})`;
    case "DATE_DIFF":
      return `EXTRACT(EPOCH FROM (${timestampArg(args[0])} - ${tsCast(baseExpr)})) / 86400`;
    case "NOW":
      return `NOW()`;
    case "AGE":
      return `AGE(${UTC_NOW}, ${tsCast(baseExpr)})`;
    case "EXTRACT":
      return `EXTRACT(${validateDatePart(raw(0))} FROM ${tsCast(baseExpr)})`;
    case "TO_CHAR":
      return `TO_CHAR(${tsCast(baseExpr)}, ${sqlLiteral(validateToCharFormat(raw(0)))})`;
    case "CASE_WHEN":
      // args: [condition operator, thenValue, elseValue]
      return `CASE WHEN ${baseExpr} ${validateCaseWhenOp(raw(0))} THEN ${val(1, baseExpr)} ELSE ${val(2, "NULL")} END`;
    case "IF_NULL":
      return `COALESCE(${baseExpr}, ${val(0, "NULL")})`;
    case "GREATEST":
      return `GREATEST(${[baseExpr, ...args.map((a) => a.sql)].join(", ")})`;
    case "LEAST":
      return `LEAST(${[baseExpr, ...args.map((a) => a.sql)].join(", ")})`;
    default:
      return baseExpr;
  }
}

// ─── Aggregation Expression Builder ──────────────────────────────

/**
 * Allowlist of aggregation functions → SQL builders. The function name from
 * client JSON is NEVER interpolated into SQL: it is only ever used as a lookup
 * key here. Anything not present is rejected by validateRecipeConfig, so
 * buildAggregationExpression can assume the key exists.
 */
const AGGREGATION_BUILDERS: Record<
  string,
  (fieldExpr: string, aliasSql: string, distinct: string) => string
> = {
  // COUNT + distinct:true counts distinct values of the chosen field
  // (COUNT(DISTINCT expr)); plain COUNT is a row count (COUNT).
  // COUNT(DISTINCT *) is invalid SQL and must
  // never be emitted.
  COUNT: (fieldExpr, aliasSql, distinct) =>
    distinct
      ? `COUNT(DISTINCT ${fieldExpr}) AS ${aliasSql}`
      : `COUNT(*) AS ${aliasSql}`,
  COUNT_DISTINCT: (fieldExpr, aliasSql) =>
    `COUNT(DISTINCT ${fieldExpr}) AS ${aliasSql}`,
  SUM: (fieldExpr, aliasSql, distinct) =>
    `SUM(${distinct}${sqlNumber(fieldExpr)}) AS ${aliasSql}`,
  AVG: (fieldExpr, aliasSql, distinct) =>
    `AVG(${distinct}${sqlNumber(fieldExpr)}) AS ${aliasSql}`,
  MIN: (fieldExpr, aliasSql) =>
    `MIN(${sqlNumber(fieldExpr)}) AS ${aliasSql}`,
  MAX: (fieldExpr, aliasSql) =>
    `MAX(${sqlNumber(fieldExpr)}) AS ${aliasSql}`,
  MEDIAN: (fieldExpr, aliasSql) =>
    `PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY ${sqlNumber(fieldExpr)}) AS ${aliasSql}`,
  STDDEV: (fieldExpr, aliasSql) =>
    `STDDEV(${sqlNumber(fieldExpr)}) AS ${aliasSql}`,
  PERCENTILE_90: (fieldExpr, aliasSql) =>
    `PERCENTILE_CONT(0.9) WITHIN GROUP (ORDER BY ${sqlNumber(fieldExpr)}) AS ${aliasSql}`,
};

const VALID_AGG_FUNCTIONS = Object.keys(AGGREGATION_BUILDERS);

/**
 * The raw JSONB text expression an aggregation reads, qualified by its object
 * alias (base or the join alias). COUNT ignores its field for row-counting but
 * still resolves it here so COUNT(DISTINCT ...) has an expression to distinct on.
 */
function aggFieldExpr(agg: RecipeAggregation, baseObject: string): string {
  // Plain COUNT may omit its field (it emits COUNT and never reads this).
  if (!agg.field) return "NULL";
  const [obj, prop] = agg.field.split(".");
  // Deal amounts are stored in each deal's own currency; a money aggregate over
  // them must be in the portal home currency. Cast back to text so
  // the aggregation builders' sqlNumber() guard applies unchanged.
  if (obj === "deals" && prop === "amount" && !agg.function.startsWith("COUNT")) {
    return `(${dealAmountHomeCurrencySql(objectAlias(obj, baseObject), sqlNumber)})::text`;
  }
  return propRef(obj, prop, baseObject);
}

function buildAggregationExpression(
  agg: RecipeAggregation,
  baseObject: string
): string {
  const aliasSql = sqlIdent(agg.alias);
  const distinct = agg.distinct ? "DISTINCT " : "";
  const builder = AGGREGATION_BUILDERS[agg.function];
  return builder(aggFieldExpr(agg, baseObject), aliasSql, distinct);
}

/**
 * The bare aggregate expression (no `AS alias`), reading the given field
 * expression. Used to rebuild an aggregate inside a HAVING clause where the
 * alias must not appear (Postgres does not allow HAVING to reference SELECT
 * aliases). `fieldExpr` lets the deduped path point aggregates at the
 * subquery's carried column instead of the raw JSONB read.
 */
function buildAggregateValueExpression(
  agg: RecipeAggregation,
  baseObject: string,
  fieldExpr: string = aggFieldExpr(agg, baseObject)
): string {
  const distinct = agg.distinct ? "DISTINCT " : "";
  const withAlias = AGGREGATION_BUILDERS[agg.function](
    fieldExpr,
    '"__x"',
    distinct
  );
  return withAlias.replace(/ AS "__x"$/, "");
}


// ─── Filter Builder ──────────────────────────────────────────────

/**
 * When `having` is supplied the clause is a HAVING clause: a rule's `field` may
 * be an aggregation alias, in which case it resolves to the rebuilt aggregate
 * expression (e.g. `total_amount` → `SUM(NULLIF(base...., '')::numeric)`) and
 * numeric comparisons run directly on the aggregate — no NULLIF wrapper, since
 * aggregates already return numeric. A HAVING rule on a groupBy field keeps the
 * ordinary NULLIF-guarded cast. Fields are validated in validateRecipeConfig.
 */
interface HavingContext {
  aggregations: RecipeAggregation[];
}

/**
 * A nested filter group, as opposed to a leaf rule: it has an operator and a
 * `rules` array. Checking Array.isArray (not just `"rules" in rule`) keeps a
 * leaf that happens to carry a non-array `rules` key from being iterated as a
 * group, which threw a TypeError from validation and the builders.
 */
function isFilterGroup(rule: unknown): rule is FilterGroup {
  return (
    typeof rule === "object" &&
    rule !== null &&
    "operator" in rule &&
    Array.isArray((rule as { rules?: unknown }).rules)
  );
}

/**
 * The SQL joiner for a filter group. Only AND and OR exist; anything else is
 * refused here, at build time, so a config that skipped validation (a stored
 * metric definition did) can never interpolate its operator.
 */
function groupJoiner(operator: unknown): string {
  if (operator === "AND") return " AND ";
  if (operator === "OR") return " OR ";
  throw new Error(`Filter group operator must be AND or OR (got ${JSON.stringify(operator)})`);
}

function buildFilterClause(
  group: FilterGroup,
  baseObject: string,
  startIdx: number,
  params: unknown[],
  having?: HavingContext
): { clause: string; nextIdx: number } {
  const clauses: string[] = [];
  let idx = startIdx;

  for (const rule of group.rules) {
    if (isFilterGroup(rule)) {
      // Nested filter group
      const nested = buildFilterClause(
        rule as FilterGroup,
        baseObject,
        idx,
        params,
        having
      );
      clauses.push(`(${nested.clause})`);
      idx = nested.nextIdx;
    } else {
      const fr = rule as FilterRule;

      // HAVING rule referencing an aggregation alias → rebuild the aggregate
      // expression and compare on it directly (no NULLIF; aggregates are numeric).
      const aggMatch = having?.aggregations.find((a) => a.alias === fr.field);
      if (aggMatch) {
        const aggExpr = buildAggregateValueExpression(aggMatch, baseObject);
        const { sql: opSql, newIdx } = buildOperator(
          aggExpr,
          fr.op,
          fr.value,
          idx,
          params,
          { preCast: true }
        );
        clauses.push(opSql);
        idx = newIdx;
        continue;
      }

      const [obj, prop] = fr.field.split(".");
      const fieldExpr = propRef(obj, prop, baseObject);

      const { sql: opSql, newIdx } = buildOperator(
        fieldExpr,
        fr.op,
        fr.value,
        idx,
        params
      );
      clauses.push(opSql);
      idx = newIdx;
    }
  }

  return {
    clause: clauses.join(groupJoiner(group.operator)),
    nextIdx: idx,
  };
}

// Every operator buildOperator's switch recognizes. Validation rejects any
// leaf rule whose `op` is not in this set — an unrecognized (or missing) op
// would otherwise be dropped at build time, silently running the recipe
// unfiltered.
export const VALID_FILTER_OPERATORS = [
  "eq", "neq", "gt", "gte", "lt", "lte",
  "contains", "not_contains", "starts_with", "ends_with",
  "is_null", "is_not_null", "in", "not_in", "between",
  "in_last_days", "this_quarter", "this_year",
  // Relative periods for guided metrics
  "this_month", "last_month", "last_quarter", "last_year",
  "in_next_days", "older_than_days", "before_today",
] as const;

/** The fiscal year's first month (2-12) carried as a period filter's value, or null for calendar periods. */
function fiscalStartMonth(value: unknown): number | null {
  const v = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "";
  return /^(1[0-2]|[2-9])$/.test(v) ? Number(v) : null;
}

// ─── Comparison values ────────────────────────────────
//
// The engine has no property types, so a comparison takes its kind from the
// filter value: a number compares numerically, a date (YYYY-MM-DD) compares
// by whole UTC days, and an ISO datetime compares exactly. Before
// every gt/lt/between cast the property to numeric, so filtering an ISO
// closedate failed the whole run.

type ComparisonKind = "number" | "date" | "datetime";

const NUMBER_VALUE_RE = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d{1,3})?$/;
const DATE_VALUE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME_VALUE_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}(:?\d{2})?)?$/;

function isCalendarDate(ymd: string): boolean {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function comparisonKind(value: unknown): ComparisonKind | null {
  if (typeof value === "number") return Number.isFinite(value) ? "number" : null;
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (NUMBER_VALUE_RE.test(v)) return "number";
  if (DATE_VALUE_RE.test(v)) return isCalendarDate(v) ? "date" : null;
  if (DATETIME_VALUE_RE.test(v)) {
    return isCalendarDate(v.slice(0, 10)) && !Number.isNaN(Date.parse(v)) ? "datetime" : null;
  }
  return null;
}

const COMPARISON_OPS = new Set(["gt", "gte", "lt", "lte"]);

/** A validation message for a rule whose value cannot be compared, or null. */
function comparisonValueError(op: string, value: unknown, numberOnly: boolean): string | null {
  const wanted = numberOnly ? "a number" : "a number or a date (YYYY-MM-DD)";
  const shown = JSON.stringify(value ?? "");
  if (COMPARISON_OPS.has(op)) {
    const kind = comparisonKind(value);
    if (!kind || (numberOnly && kind !== "number")) {
      return `needs ${wanted} to compare with "${op}", got ${shown}`;
    }
  }
  if (op === "between") {
    const kinds = String(value ?? "").split(",").map((p) => comparisonKind(p.trim()));
    const bothNumbers = kinds.length === 2 && kinds.every((k) => k === "number");
    const bothDates = kinds.length === 2 && kinds.every((k) => k === "date" || k === "datetime");
    if (!(bothNumbers || (!numberOnly && bothDates))) {
      return `needs two values of the same kind (${wanted} each) separated by a comma for "between", got ${shown}`;
    }
  }
  if (op === "in_last_days" || op === "in_next_days" || op === "older_than_days") {
    const v = typeof value === "number" ? String(value) : String(value ?? "").trim();
    if (!/^\d+$/.test(v) || Number(v) < 1 || Number(v) > 36500) {
      return `needs a whole number of days from 1 to 36500 for "${op}", got ${shown}`;
    }
  }
  return null;
}

function buildOperator(
  fieldExpr: string,
  op: string,
  value: string | number | boolean,
  paramIdx: number,
  params: unknown[],
  opts: { preCast?: boolean } = {}
): { sql: string; newIdx: number } {
  // When the expression already yields numeric (a rebuilt aggregate in HAVING),
  // numeric comparisons must not re-read it as text.
  const numExpr = opts.preCast ? fieldExpr : numCast(fieldExpr);
  const ts = () => tsCast(fieldExpr);

  // One comparison against bound parameter $idx. A date bound is adjusted so
  // the comparison covers whole days.
  const compare = (sqlOp: "gt" | "gte" | "lt" | "lte", raw: unknown, idx: number): string => {
    const kind = opts.preCast ? "number" : comparisonKind(raw) ?? "number";
    const sym = { gt: ">", gte: ">=", lt: "<", lte: "<=" }[sqlOp];
    if (kind === "number") return `${numExpr} ${sym} $${idx}::numeric`;
    if (kind === "datetime") return `${ts()} ${sym} ($${idx}::timestamptz AT TIME ZONE 'UTC')`;
    // date: gt = after the day, gte = from the day, lt = before the day, lte = through the day
    if (sqlOp === "gt") return `${ts()} >= ($${idx}::date + 1)`;
    if (sqlOp === "lte") return `${ts()} < ($${idx}::date + 1)`;
    return `${ts()} ${sqlOp === "gte" ? ">=" : "<"} $${idx}::date`;
  };
  const trimmed = (v: unknown) => (typeof v === "string" ? v.trim() : v);

  switch (op) {
    case "eq": {
      if (!opts.preCast && comparisonKind(value) === "date") {
        // A date matches the stored text exactly, or any time on that UTC day.
        params.push(String(value).trim(), String(value).trim());
        return {
          sql: `(${fieldExpr} = $${paramIdx} OR (${ts()})::date = $${paramIdx + 1}::date)`,
          newIdx: paramIdx + 2,
        };
      }
      params.push(value);
      return { sql: `${fieldExpr} = $${paramIdx}`, newIdx: paramIdx + 1 };
    }
    case "neq":
      params.push(value);
      return { sql: `${fieldExpr} != $${paramIdx}`, newIdx: paramIdx + 1 };
    case "gt":
    case "gte":
    case "lt":
    case "lte":
      params.push(trimmed(value));
      return { sql: compare(op, value, paramIdx), newIdx: paramIdx + 1 };
    case "contains":
      params.push(`%${value}%`);
      return {
        sql: `${fieldExpr} ILIKE $${paramIdx}`,
        newIdx: paramIdx + 1,
      };
    case "not_contains":
      params.push(`%${value}%`);
      return {
        sql: `${fieldExpr} NOT ILIKE $${paramIdx}`,
        newIdx: paramIdx + 1,
      };
    case "starts_with":
      params.push(`${value}%`);
      return {
        sql: `${fieldExpr} ILIKE $${paramIdx}`,
        newIdx: paramIdx + 1,
      };
    case "ends_with":
      params.push(`%${value}`);
      return {
        sql: `${fieldExpr} ILIKE $${paramIdx}`,
        newIdx: paramIdx + 1,
      };
    case "is_null":
      return { sql: `${fieldExpr} IS NULL`, newIdx: paramIdx };
    case "is_not_null":
      return { sql: `${fieldExpr} IS NOT NULL`, newIdx: paramIdx };
    case "in":
      params.push(
        Array.isArray(value) ? value : String(value).split(",").map((s) => s.trim())
      );
      return {
        sql: `${fieldExpr} = ANY($${paramIdx})`,
        newIdx: paramIdx + 1,
      };
    case "not_in":
      params.push(
        Array.isArray(value) ? value : String(value).split(",").map((s) => s.trim())
      );
      return {
        sql: `NOT (${fieldExpr} = ANY($${paramIdx}))`,
        newIdx: paramIdx + 1,
      };
    case "between": {
      const [low, high] = String(value).split(",").map((s) => s.trim());
      params.push(low, high);
      return {
        sql: `(${compare("gte", low, paramIdx)} AND ${compare("lte", high, paramIdx + 1)})`,
        newIdx: paramIdx + 2,
      };
    }
    // Date-relative filters, in UTC like tsCast
    case "in_last_days":
      params.push(Number(String(value).trim()));
      return {
        sql: `${ts()} >= ${UTC_NOW} - make_interval(days => $${paramIdx}::int)`,
        newIdx: paramIdx + 1,
      };
    case "this_quarter":
    case "this_year":
    case "last_quarter":
    case "last_year": {
      // A value of 2-12 is the fiscal year's first month: periods
      // start that many months after the calendar ones. Anything else is the
      // calendar period, so existing this_quarter/this_year SQL is unchanged.
      const unit = op.endsWith("quarter") ? "quarter" : "year";
      const length = unit === "quarter" ? "3 months" : "1 year";
      const fiscal = fiscalStartMonth(value);
      let start: string;
      let next = paramIdx;
      if (fiscal) {
        params.push(fiscal - 1);
        start = `(DATE_TRUNC(${sqlLiteral(unit)}, ${UTC_NOW} - make_interval(months => $${paramIdx}::int)) + make_interval(months => $${paramIdx}::int))`;
        next = paramIdx + 1;
      } else {
        start = `DATE_TRUNC(${sqlLiteral(unit)}, ${UTC_NOW})`;
      }
      if (op.startsWith("last")) start = `(${start} - INTERVAL ${sqlLiteral(length)})`;
      return {
        sql: `${ts()} >= ${start} AND ${ts()} < ${start} + INTERVAL ${sqlLiteral(length)}`,
        newIdx: next,
      };
    }
    case "this_month":
    case "last_month": {
      const start = op === "this_month"
        ? `DATE_TRUNC('month', ${UTC_NOW})`
        : `(DATE_TRUNC('month', ${UTC_NOW}) - INTERVAL '1 month')`;
      return {
        sql: `${ts()} >= ${start} AND ${ts()} < ${start} + INTERVAL '1 month'`,
        newIdx: paramIdx,
      };
    }
    // From the start of today (UTC) through the next N days.
    case "in_next_days":
      params.push(Number(String(value).trim()));
      return {
        sql: `${ts()} >= DATE_TRUNC('day', ${UTC_NOW}) AND ${ts()} < DATE_TRUNC('day', ${UTC_NOW}) + make_interval(days => $${paramIdx}::int + 1)`,
        newIdx: paramIdx + 1,
      };
    // More than N days ago (e.g. a deal last touched over 30 days ago).
    case "older_than_days":
      params.push(Number(String(value).trim()));
      return {
        sql: `${ts()} < ${UTC_NOW} - make_interval(days => $${paramIdx}::int)`,
        newIdx: paramIdx + 1,
      };
    // Before the start of today (UTC), e.g. a close date already passed.
    case "before_today":
      return {
        sql: `${ts()} < DATE_TRUNC('day', ${UTC_NOW})`,
        newIdx: paramIdx,
      };
    default:
      params.push(value);
      return { sql: `${fieldExpr} = $${paramIdx}`, newIdx: paramIdx + 1 };
  }
}

// ─── Raw SQL Mode (admin only) ───────────────────────────────────
//
// The security boundary is the database, not this file: raw SQL runs read-only
// as recipe_sql_reader, which can SELECT only the org-scoped view
// recipe_scoped_objects (migration 0017,, executeRecipeQuery). The
// checks here only give the author a fast, readable error for obvious mistakes.

const RAW_SQL_VIEW = "recipe_scoped_objects";
const RAW_SQL_ALLOWED_TABLES = new Set(["crm_objects", "scoped_objects", RAW_SQL_VIEW]);
// Functions whose argument syntax uses FROM without naming a table.
const FROM_SYNTAX_FUNCTIONS = new Set(["extract", "substring", "trim", "overlay"]);
const RAW_SQL_TOKEN_RE = /"((?:[^"]|"")*)"|([A-Za-z_][A-Za-z0-9_$]*)|(\()|(\))|('')/g;

/**
 * Identifiers that follow FROM or JOIN as table references, ignoring FROM
 * inside EXTRACT/SUBSTRING/TRIM/OVERLAY, the FROM of IS [NOT] DISTINCT FROM,
 * and names the statement defines with WITH name AS (...).
 */
function rawSqlTableReferences(rawSql: string): string[] {
  // String literals collapse to a placeholder token, so the word after them is
  // never mistaken for what FROM refers to (`IS DISTINCT FROM 'true' AND ...`).
  const code = rawSql
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ");
  const tokens: { kind: "ident" | "open" | "close" | "literal"; text: string }[] = [];
  for (const m of code.matchAll(RAW_SQL_TOKEN_RE)) {
    if (m[3]) tokens.push({ kind: "open", text: "(" });
    else if (m[4]) tokens.push({ kind: "close", text: ")" });
    else if (m[5]) tokens.push({ kind: "literal", text: "''" });
    else tokens.push({ kind: "ident", text: m[1] !== undefined ? m[1].replace(/""/g, '"') : m[2] });
  }

  // Names the statement defines itself (WITH name AS (...)) are not tables.
  const cteNames = new Set<string>();
  for (let i = 0; i + 2 < tokens.length; i++) {
    if (tokens[i].kind === "ident" && tokens[i + 1].kind === "ident" && tokens[i + 1].text.toUpperCase() === "AS" && tokens[i + 2].kind === "open") {
      cteNames.add(tokens[i].text.toLowerCase());
    }
  }

  const refs: string[] = [];
  const openers: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.kind === "open") {
      const prev = tokens[i - 1];
      openers.push(prev?.kind === "ident" ? prev.text.toLowerCase() : "");
      continue;
    }
    if (tok.kind === "close") {
      openers.pop();
      continue;
    }
    const word = tok.text.toUpperCase();
    if (word !== "FROM" && word !== "JOIN") continue;
    if (word === "FROM" && FROM_SYNTAX_FUNCTIONS.has(openers[openers.length - 1] ?? "")) continue;
    // `a IS [NOT] DISTINCT FROM b` compares values; b is not a table.
    if (word === "FROM" && tokens[i - 1]?.kind === "ident" && tokens[i - 1].text.toUpperCase() === "DISTINCT") continue;
    let j = i + 1;
    while (tokens[j]?.kind === "ident" && ["LATERAL", "ONLY"].includes(tokens[j].text.toUpperCase())) j++;
    if (tokens[j]?.kind === "ident" && !cteNames.has(tokens[j].text.toLowerCase())) refs.push(tokens[j].text.toLowerCase());
  }
  return refs;
}

/**
 * Fast first check for a raw SQL statement. Returns an error string, or null.
 *  - No `;` (one statement only).
 *  - Every identifier directly after FROM/JOIN is crm_objects (or the view).
 * Anything that slips past (comma joins, dynamic SQL) is stopped by the role.
 */
function validateRawSql(rawSql: string): string | null {
  if (rawSql.includes(";")) {
    return "Raw SQL must not contain a semicolon.";
  }
  for (const ident of rawSqlTableReferences(rawSql)) {
    if (!RAW_SQL_ALLOWED_TABLES.has(ident)) {
      return `Raw SQL may only read from crm_objects (found table "${ident}").`;
    }
  }
  return null;
}

function buildRawSqlQuery(rawSql: string): BuildResult {
  const err = validateRawSql(rawSql);
  if (err) {
    throw new Error(err);
  }

  // crm_objects (and the legacy CTE name scoped_objects) read the org-scoped
  // view. Wrapping the statement as a subquery lets it keep its own LIMIT and
  // WITH clause, and keeps a data-modifying WITH from being top-level.
  const scoped = rawSql.trim().replace(/"?\b(?:crm_objects|scoped_objects)\b"?/gi, RAW_SQL_VIEW);
  return {
    sql: `SELECT * FROM (\n${scoped}\n) AS raw_query\nLIMIT 10000`,
    params: [],
    restricted: true,
  };
}

// ─── SQL Quoting Helpers ─────────────────────────────────────────
//
// Every piece of recipe config that reaches SQL goes through exactly one of
// these. They are safe by construction, so the builder stays safe even when a
// caller skips validateRecipeConfig. (reduced the old esc()
// to doubling `"`, but esc() was still used inside single-quoted literals,
// which let `'` break out of the literal.)

const NUL_RE = /\u0000/g;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const SAFE_IDENTIFIER_RE = /^[a-z_][a-z0-9_]*$/i;

/**
 * A single-quoted SQL string literal, with the same escaping rules as
 * Postgres's quote_literal(): `'` is doubled, and if the value contains a
 * backslash it is doubled too and the literal is written E'...'. The result is
 * one literal token whatever the value and whatever standard_conforming_strings
 * is set to.
 */
export function sqlLiteral(value: string): string {
  const text = String(value).replace(NUL_RE, "");
  const quoted = text.replace(/'/g, "''");
  if (!text.includes("\\")) return "'" + quoted + "'";
  return "E'" + quoted.replace(/\\/g, "\\\\") + "'";
}

/** A double-quoted SQL identifier (output aliases). Control characters are dropped. */
function sqlIdent(name: string): string {
  return `"${String(name).replace(/[\u0000-\u001f\u007f]/g, "").replace(/"/g, '""')}"`;
}

/** An unquoted identifier (table aliases such as j_contacts). Throws on anything else. */
function bareIdent(name: string): string {
  if (!SAFE_IDENTIFIER_RE.test(name)) {
    throw new Error(`Unsafe SQL identifier "${name}" in recipe config`);
  }
  return name;
}

function objectAlias(object: string, baseObject: string): string {
  return object === baseObject ? "base" : bareIdent(`j_${object}`);
}

function joinAliasOf(join: RecipeJoin): string {
  return bareIdent(join.alias ?? `j_${join.object}`);
}

/** `<alias>.properties->>'<property>'` for an object.property reference. */
function propRef(object: string, property: string, baseObject: string): string {
  return `${objectAlias(object, baseObject)}.properties->>${sqlLiteral(property)}`;
}

// Keyword expressions emitted as SQL code when they appear as a function or
// computed-field argument. Any other argument value is emitted as a quoted
// literal, or read through an allowlist validator in keyword positions (date
// part, cast type), so it can never become code. The previous keyword-stripping
// sanitizer let calls such as pg_sleep(29) and pg_terminate_backend(n) through.
const ALLOWED_EXPRESSIONS: Record<string, string> = {
  "NOW()": "NOW()",
  CURRENT_DATE: "CURRENT_DATE",
  CURRENT_TIMESTAMP: "CURRENT_TIMESTAMP",
};

function allowedExpression(raw: string): string | null {
  return ALLOWED_EXPRESSIONS[String(raw).trim().toUpperCase()] ?? null;
}

// An expression argument is either an allowlisted expression or a keyword
// token such as "month", "numeric" or "IS NOT NULL" read by a keyword-position
// validator. Function calls and operators are rejected at validation.
const KEYWORD_TOKEN_RE = /^[A-Za-z_][A-Za-z0-9_ ]*$/;

function isAllowedExpressionArg(raw: string): boolean {
  return allowedExpression(raw) !== null || KEYWORD_TOKEN_RE.test(String(raw).trim());
}

/** A function argument: an allowlisted keyword expression, otherwise a string literal. */
function functionArg(raw: string): SqlArg {
  return { raw, sql: allowedExpression(raw) ?? sqlLiteral(raw) };
}

function computedArg(arg: ComputedField["args"][number], baseObject: string): SqlArg {
  if (arg.type === "field") {
    return { raw: arg.value, sql: propRef(arg.object ?? baseObject, arg.value, baseObject) };
  }
  return functionArg(arg.value);
}

// ─── Recipe Config Validator ─────────────────────────────────────

// A qualified field reference: object segment + property segment, each a
// bare SQL identifier. Both segments reach SQL interpolation (alias + JSONB
// key), so they must be strictly allowlisted, never raw.
const QUALIFIED_FIELD_RE = /^[a-z0-9_]+\.[a-z0-9_]+$/i;
const BARE_IDENTIFIER_RE = /^[a-z0-9_]+$/i;

// Output aliases are emitted as quoted identifiers (`AS "..."`), so multi-word
// aliases with spaces are legal. This conservative charset allows the
// punctuation real column names use — spaces, dashes, dots, parens, %, $, #, /
// — while excluding the double-quote and control chars that could break out of
// the quoted identifier. sqlIdent() still doubles any stray quote as defense in depth.
const ALIAS_RE = /^[\w\s\-.()%$#/]+$/;

const VALID_SQL_FUNCTIONS = new Set<string>([
  "COALESCE", "NULLIF", "CAST", "ROUND", "FLOOR", "CEIL", "ABS", "UPPER", "LOWER",
  "TRIM", "LENGTH", "CONCAT", "SUBSTRING", "REPLACE", "LEFT_PAD", "DATE_TRUNC",
  "DATE_PART", "DATE_DIFF", "NOW", "AGE", "EXTRACT", "TO_CHAR", "CASE_WHEN",
  "IF_NULL", "GREATEST", "LEAST",
]);
const MAX_LITERAL_LENGTH = 500;
const MAX_LIMIT = 50000;
const JOIN_VIA_FIELD_RE = /^field:[a-z0-9_]+$/i;

export function validateRecipeConfig(config: RecipeConfig): string[] {
  const errors: string[] = [];

  // Raw SQL mode: distinct validation path (org-scoped, single-table).
  if (config.sqlMode) {
    if (!config.rawSql) {
      errors.push("Raw SQL mode requires a SQL query");
    } else {
      const rawErr = validateRawSql(config.rawSql);
      if (rawErr) errors.push(rawErr);
    }
    return errors;
  }

  if (!config.baseObject) {
    errors.push("Base object is required");
  } else if (!/^[a-z_]+$/.test(config.baseObject)) {
    errors.push("Base object contains invalid characters (only lowercase letters and underscores allowed)");
  }

  if (config.fields.length === 0 && config.aggregations.length === 0) {
    errors.push("At least one field or aggregation is required");
  }

  // The set of object segments a field may legally reference: the base object
  // plus every declared join object (or its explicit alias-object).
  const allowedObjects = new Set<string>();
  if (config.baseObject) allowedObjects.add(config.baseObject);

  for (const join of config.joins) {
    if (!join.object) {
      errors.push("Join object is required");
    } else if (!/^[a-z_]+$/.test(join.object)) {
      errors.push(`Join object "${join.object}" contains invalid characters (only lowercase letters and underscores allowed)`);
    } else {
      allowedObjects.add(join.object);
    }
    if (!join.joinType) errors.push("Join type is required");
    // Only the field:<property> form puts part of `via` into SQL; any other
    // value is an association join.
    if (typeof join.via === "string" && join.via.startsWith("field:") && !JOIN_VIA_FIELD_RE.test(join.via)) {
      errors.push(`Join via "${join.via}" must be "field:" followed by a property name (letters, digits, underscores)`);
    }
    if (join.alias !== undefined && !SAFE_IDENTIFIER_RE.test(join.alias)) {
      errors.push(`Join alias "${join.alias}" must be a plain identifier (letters, digits, underscores)`);
    }
  }

  if (config.limit !== null && config.limit !== undefined) {
    if (typeof config.limit !== "number" || !Number.isInteger(config.limit) || config.limit < 1 || config.limit > MAX_LIMIT) {
      errors.push(`Limit must be a whole number between 1 and ${MAX_LIMIT}`);
    }
  }

  // A value that will be emitted as a SQL string literal: bounded and free of
  // control characters (NUL is not valid in Postgres text at all).
  const checkLiteral = (value: unknown, ctx: string) => {
    if (typeof value !== "string") {
      errors.push(`${ctx} must be text`);
    } else if (CONTROL_CHAR_RE.test(value)) {
      errors.push(`${ctx} contains control characters`);
    } else if (value.length > MAX_LITERAL_LENGTH) {
      errors.push(`${ctx} is longer than ${MAX_LITERAL_LENGTH} characters`);
    }
  };

  // Validate an "object.property" reference used in filters/groupBy/aggregations.
  const checkQualifiedField = (field: string, ctx: string) => {
    if (typeof field !== "string" || !QUALIFIED_FIELD_RE.test(field)) {
      errors.push(`${ctx} field "${field}" is not a valid "object.property" reference`);
      return;
    }
    const obj = field.split(".")[0];
    if (!allowedObjects.has(obj)) {
      errors.push(`${ctx} field "${field}" references object "${obj}" which is not the base object or a declared join`);
    }
  };

  // A non-empty string check for a required identifier-ish config value. Undefined
  // and empty-string are the shapes that reach the SQL quoting helpers and 500 the run.
  const isNonEmptyString = (v: unknown): v is string =>
    typeof v === "string" && v.trim().length > 0;

  // fields[] carry object + property as separate segments plus an output alias.
  // Every segment reaches SQL: object → alias, property → JSONB key, alias →
  // quoted identifier. A missing/empty value crashes buildFieldExpression at
  // a missing segment (the live-evidence 500), so all three are required here.
  for (const field of config.fields) {
    if (!isNonEmptyString(field.property)) {
      errors.push(`Field is missing its property`);
    } else if (!BARE_IDENTIFIER_RE.test(field.property)) {
      errors.push(`Field property "${field.property}" contains invalid characters`);
    }
    if (!isNonEmptyString(field.object)) {
      errors.push(`Field is missing its object`);
    } else if (!BARE_IDENTIFIER_RE.test(field.object) || !allowedObjects.has(field.object)) {
      errors.push(`Field references object "${field.object}" which is not the base object or a declared join`);
    }
    if (!isNonEmptyString(field.alias)) {
      errors.push(`Field "${field.object ?? "?"}.${field.property ?? "?"}" is missing its alias`);
    } else if (!ALIAS_RE.test(field.alias)) {
      errors.push(`Field alias "${field.alias}" contains invalid characters`);
    }
    if (field.sqlFunction && !VALID_SQL_FUNCTIONS.has(field.sqlFunction)) {
      errors.push(`SQL function "${field.sqlFunction}" is not allowed`);
    }
    for (const arg of field.sqlFunctionArgs ?? []) {
      checkLiteral(arg, `SQL function argument on field "${field.alias}"`);
    }
  }

  for (const computed of config.computedFields ?? []) {
    const name = isNonEmptyString(computed.alias) ? computed.alias : "?";
    if (!isNonEmptyString(computed.alias)) {
      errors.push("Computed field is missing its alias");
    } else if (!ALIAS_RE.test(computed.alias)) {
      errors.push(`Computed field alias "${computed.alias}" contains invalid characters`);
    }
    if (!VALID_SQL_FUNCTIONS.has(computed.sqlFunction)) {
      errors.push(`SQL function "${computed.sqlFunction}" on computed field "${name}" is not allowed`);
    }
    for (const arg of computed.args ?? []) {
      if (arg.type === "literal") {
        checkLiteral(arg.value, `Computed field "${name}" literal argument`);
      } else if (arg.type === "expression") {
        if (typeof arg.value !== "string" || !isAllowedExpressionArg(arg.value)) {
          errors.push(
            `Computed field "${name}" expression "${arg.value}" is not allowed (use NOW(), CURRENT_DATE, CURRENT_TIMESTAMP, or a keyword such as month or numeric)`
          );
        }
      } else if (arg.type === "field") {
        if (!isNonEmptyString(arg.value) || !BARE_IDENTIFIER_RE.test(arg.value)) {
          errors.push(`Computed field "${name}" references property "${arg.value}", which contains invalid characters`);
        }
        const obj = arg.object ?? config.baseObject;
        if (!isNonEmptyString(obj) || !BARE_IDENTIFIER_RE.test(obj) || !allowedObjects.has(obj)) {
          errors.push(`Computed field "${name}" references object "${obj}" which is not the base object or a declared join`);
        }
      } else {
        errors.push(`Computed field "${name}" has an argument of unknown type "${(arg as { type?: unknown }).type}"`);
      }
    }
  }

  // Recursively validate a filter group: each group operator must be AND/OR,
  // each leaf rule field must be an allowlisted qualified reference.
  const checkFilterGroup = (group: FilterGroup, ctx: string) => {
    if (group.operator !== "AND" && group.operator !== "OR") {
      errors.push(`${ctx} group operator must be "AND" or "OR"`);
    }
    for (const rule of group.rules) {
      if (isFilterGroup(rule)) {
        checkFilterGroup(rule as FilterGroup, ctx);
      } else {
        const leaf = rule as FilterRule;
        checkQualifiedField(leaf.field, ctx);
        // A missing op (e.g. the rule used `operator:` instead of `op:`) or an
        // unrecognized one would be silently dropped at build time, running
        // the recipe unfiltered — reject it here instead.
        if (!(VALID_FILTER_OPERATORS as readonly string[]).includes(leaf.op)) {
          errors.push(
            `${ctx} rule on "${leaf.field}" is missing a recognized operator (op)` +
              (leaf.op ? ` — got "${leaf.op}"` : "")
          );
        }
        const valueError = comparisonValueError(leaf.op, leaf.value, false);
        if (valueError) errors.push(`${ctx} rule on "${leaf.field}" ${valueError}`);
      }
    }
  };

  if (config.filters) checkFilterGroup(config.filters, "Filter");

  for (const gb of config.groupBy) {
    checkQualifiedField(gb, "Group-by");
  }

  for (const agg of config.aggregations) {
    if (!VALID_AGG_FUNCTIONS.includes(agg.function)) {
      errors.push(`Aggregation function "${agg.function}" is not allowed`);
    }
    // COUNT ignores its field for the row count, but every aggregation emits
    // `AS "<alias>"`, so an empty/missing alias produces `AS ""` — rejected.
    if (!isNonEmptyString(agg.alias)) {
      errors.push(`Aggregation (${agg.function ?? "?"}) is missing its output name (alias)`);
    } else if (!ALIAS_RE.test(agg.alias)) {
      errors.push(`Aggregation alias "${agg.alias}" contains invalid characters`);
    }
    // Plain COUNT ignores its field; every other aggregation, and a distinct
    // COUNT, reads it.
    if (agg.function !== "COUNT" || agg.distinct) {
      if (!isNonEmptyString(agg.field)) {
        errors.push(`Aggregation (${agg.function ?? "?"}) is missing its field`);
      } else {
        checkQualifiedField(agg.field, "Aggregation");
      }
    }
    // Conditional aggregation: base-object filters only, no joins.
    if (agg.filter !== undefined && agg.filter !== null) {
      if (!isFilterGroup(agg.filter)) {
        errors.push(`Aggregation "${agg.alias}" filter must be a filter group`);
      } else {
        if (config.joins.length > 0) {
          errors.push(`Aggregation "${agg.alias}" has a filter, which is not supported in a recipe with joins`);
        }
        checkFilterGroup(agg.filter, `Aggregation "${agg.alias}" filter`);
      }
    }
  }

  // Ratio columns: each divides one aggregation output by another or by a constant.
  if (config.ratios !== undefined && config.ratios !== null) {
    if (!Array.isArray(config.ratios)) {
      errors.push("Ratios must be a list");
    } else if (config.ratios.length > 0) {
      const aggAliasSet = new Set(config.aggregations.map((a) => a.alias));
      if (config.aggregations.length === 0) errors.push("Ratios require at least one aggregation");
      if (config.joins.length > 0) errors.push("Ratios are not supported in a recipe with joins");
      for (const ratio of config.ratios) {
        const name = isNonEmptyString(ratio?.alias) ? ratio.alias : "?";
        if (!isNonEmptyString(ratio?.alias)) {
          errors.push("Ratio is missing its alias");
        } else if (!ALIAS_RE.test(ratio.alias)) {
          errors.push(`Ratio alias "${ratio.alias}" contains invalid characters`);
        }
        // A side is one aggregation alias or a non-empty list of them (multiplied).
        const validSide = (side: unknown) => {
          const list = Array.isArray(side) ? side : [side];
          return list.length > 0 && list.length <= 4 && list.every((a) => isNonEmptyString(a) && aggAliasSet.has(a));
        };
        if (!validSide(ratio?.numerator)) {
          errors.push(`Ratio "${name}" numerator must name an aggregation alias`);
        }
        const hasDenominatorAlias = ratio?.denominator !== undefined && ratio?.denominator !== null;
        const hasDenominatorValue = ratio?.denominatorValue !== undefined && ratio?.denominatorValue !== null;
        if (hasDenominatorAlias === hasDenominatorValue) {
          errors.push(`Ratio "${name}" needs exactly one of denominator (an aggregation alias) or denominatorValue (a number)`);
        } else if (hasDenominatorAlias && !validSide(ratio.denominator)) {
          errors.push(`Ratio "${name}" denominator must name an aggregation alias`);
        } else if (hasDenominatorValue && (typeof ratio.denominatorValue !== "number" || !Number.isFinite(ratio.denominatorValue))) {
          errors.push(`Ratio "${name}" denominatorValue must be a finite number`);
        }
        if (ratio?.multiplier !== undefined && (typeof ratio.multiplier !== "number" || !Number.isFinite(ratio.multiplier))) {
          errors.push(`Ratio "${name}" multiplier must be a finite number`);
        }
        if (
          ratio?.decimals !== undefined &&
          (typeof ratio.decimals !== "number" || !Number.isInteger(ratio.decimals) || ratio.decimals < 0 || ratio.decimals > 8)
        ) {
          errors.push(`Ratio "${name}" decimals must be a whole number from 0 to 8`);
        }
      }
    }
  }

  if (config.having) {
    if (config.aggregations.length === 0) {
      errors.push("HAVING requires at least one aggregation");
    }
    // A HAVING rule's field is either an aggregation alias (resolved to the
    // rebuilt aggregate expression at build time) or a groupBy field. Anything
    // else — a bare field, a non-grouped column — is rejected here so the engine
    // never emits a HAVING referencing something that isn't a valid aggregate
    // context.
    const aggAliases = new Set(config.aggregations.map((a) => a.alias));
    const groupByFields = new Set(config.groupBy);
    const checkHavingGroup = (group: FilterGroup) => {
      if (group.operator !== "AND" && group.operator !== "OR") {
        errors.push(`HAVING group operator must be "AND" or "OR"`);
      }
      for (const rule of group.rules) {
        if (isFilterGroup(rule)) {
          checkHavingGroup(rule as FilterGroup);
        } else {
          const leaf = rule as FilterRule;
          if (!(VALID_FILTER_OPERATORS as readonly string[]).includes(leaf.op)) {
            errors.push(
              `HAVING rule on "${leaf.field}" is missing a recognized operator (op)` +
                (leaf.op ? ` — got "${leaf.op}"` : "")
            );
          }
          const field = leaf.field;
          if (config.aggregations.some((a) => a.alias === field && a.filter && a.filter.rules?.length > 0)) {
            errors.push(`HAVING cannot use the filtered aggregation "${field}"`);
            continue;
          }
          // A rebuilt aggregate is numeric, so it compares with numbers only.
          const valueError = comparisonValueError(leaf.op, leaf.value, aggAliases.has(field));
          if (valueError) errors.push(`HAVING rule on "${field}" ${valueError}`);
          if (aggAliases.has(field)) continue;
          if (groupByFields.has(field)) {
            checkQualifiedField(field, "HAVING");
            continue;
          }
          errors.push(
            `HAVING field "${field}" must be an aggregation alias or a group-by field`
          );
        }
      }
    };
    checkHavingGroup(config.having);
  }

  // The columns the query actually returns. Aggregation mode (flat and joined)
  // returns group-by keys (named after the property), the segment, the
  // aggregations and the computed fields, and drops `fields`. Otherwise it
  // returns the fields, the segment and the computed fields.
  const aggregating = config.aggregations.length > 0;
  const outputNames: string[] = [];
  const pushName = (name: unknown) => {
    if (isNonEmptyString(name)) outputNames.push(name);
  };
  if (aggregating) {
    for (const gb of config.groupBy) {
      if (typeof gb === "string" && gb.includes(".")) pushName(gb.split(".")[1]);
    }
  } else {
    for (const field of config.fields) pushName(field.alias);
  }
  pushName(config.segmentBy?.alias);
  if (aggregating) for (const agg of config.aggregations) pushName(agg.alias);
  for (const computed of config.computedFields ?? []) pushName(computed.alias);
  if (aggregating && Array.isArray(config.ratios)) for (const ratio of config.ratios) pushName(ratio?.alias);

  // Two outputs with one name collapse into one key in every result row.
  const duplicateNames = [...new Set(outputNames.filter((n, i) => outputNames.indexOf(n) !== i))];
  if (duplicateNames.length > 0) {
    errors.push(
      `Duplicate output column names: ${duplicateNames.map((n) => `"${n}"`).join(", ")}. ` +
        `Each field, group-by, segment, aggregation and computed field must produce a distinct column name ` +
        `(a group-by on object.property is named after the property).`
    );
  }

  // A group-by without aggregations returns one row per group, so every
  // selected field must be a group-by key or Postgres rejects the query.
  const groupByKeys = new Set(config.groupBy.filter((gb) => typeof gb === "string"));
  if (!aggregating && groupByKeys.size > 0) {
    for (const field of config.fields) {
      if (!groupByKeys.has(`${field.object}.${field.property}`)) {
        errors.push(
          `Selected field "${field.alias}" is not a group-by key; a recipe with group-by and no aggregations ` +
            `returns one row per group, so add ${field.object}.${field.property} to the group-by or remove the field`
        );
      }
    }
  }

  // orderBy.field is emitted as a quoted output identifier (`ORDER BY "<field>"`),
  // so it must name a column the query returns.
  const orderable = new Set(outputNames);
  const groupByNames = new Set([...groupByKeys].filter((gb) => gb.includes(".")).map((gb) => gb.split(".")[1]));
  const fieldAliases = new Set(config.fields.map((f) => f.alias));
  for (const ob of config.orderBy ?? []) {
    if (!isNonEmptyString(ob.field)) {
      errors.push(`Order-by is missing its field`);
    } else if (orderable.has(ob.field)) {
      continue;
    } else if (!aggregating && groupByNames.has(ob.field)) {
      errors.push(
        `Order-by field "${ob.field}" is a group-by key but is not a selected field; add it to the selected fields to order by it`
      );
    } else if (aggregating && fieldAliases.has(ob.field)) {
      errors.push(
        `Order-by field "${ob.field}" is a selected field, but a recipe with aggregations returns only its ` +
          `group-by fields, segment, aggregations and computed fields; order by one of those instead`
      );
    } else {
      errors.push(
        `Order-by field "${ob.field}" does not match any selected field, aggregation, or group-by output`
      );
    }
  }

  // A bucket rule compiles through the shared rules module (filterRuleToSql),
  // which binds Number(value) for numeric operators and throws on an unknown
  // operator: both are reported here first.
  const checkSegmentRule = (rule: unknown, label: string) => {
    const r = (rule ?? {}) as { field?: unknown; operator?: unknown; value?: unknown };
    const ctx = `segmentBy bucket "${label}" rule`;
    if (!isNonEmptyString(r.field) || !BARE_IDENTIFIER_RE.test(r.field)) {
      errors.push(`${ctx} needs a field (a property name of letters, digits and underscores), got ${JSON.stringify(r.field ?? "")}`);
      return;
    }
    if (!(RULE_OPERATORS as readonly unknown[]).includes(r.operator)) {
      errors.push(
        `${ctx} on "${r.field}" uses unsupported operator ${JSON.stringify(r.operator ?? "")}. ` +
          `Supported operators: ${RULE_OPERATORS.join(", ")}`
      );
      return;
    }
    if (COMPARISON_OPS.has(r.operator as string) && comparisonKind(r.value) !== "number") {
      errors.push(`${ctx} on "${r.field}" needs a number to compare with "${r.operator}", got ${JSON.stringify(r.value ?? "")}`);
    }
  };

  if (config.segmentBy) {
    if (!config.segmentBy.alias || !/^[a-zA-Z0-9_]+$/.test(config.segmentBy.alias)) {
      errors.push("segmentBy.alias is required and must be alphanumeric/underscore");
    }
    if (!Array.isArray(config.segmentBy.buckets) || config.segmentBy.buckets.length === 0) {
      errors.push("segmentBy.buckets must be a non-empty array");
    } else {
      for (const bucket of config.segmentBy.buckets) {
        if (!bucket.label) errors.push("segmentBy bucket label is required");
        else checkLiteral(bucket.label, `segmentBy bucket label "${bucket.label}"`);
        if (!bucket.scope || !Array.isArray(bucket.scope.rules)) {
          errors.push(`segmentBy bucket "${bucket.label}" scope must be a FilterGroup`);
          continue;
        }
        for (const rule of bucket.scope.rules) {
          checkSegmentRule(rule, String(bucket.label));
        }
      }
    }
    if (typeof config.segmentBy.fallbackLabel !== "string") {
      errors.push("segmentBy.fallbackLabel is required");
    } else {
      checkLiteral(config.segmentBy.fallbackLabel, "segmentBy.fallbackLabel");
    }
  }

  return errors;
}

// ─── Dry-Run Validator ──────────────────────────────────────────

export interface DryRunResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  rowPreview: number;
  sqlPreview?: string;
  sampleRows?: Record<string, unknown>[];
  sampleTruncated?: boolean;
}

export const DRY_RUN_SAMPLE_ROWS = 10;

/**
 * Dry-run a recipe config to validate it will actually execute.
 *
 * 1. Validates config structure
 * 2. Checks for data prerequisites (object counts, association existence)
 * 3. Attempts to execute a LIMIT 1 query to catch SQL errors
 * 4. Returns actionable guidance if anything is wrong
 *
 * Properties missing from `opts.schemaSnapshot` (the org's current HubSpot
 * schema) are reported as warnings: they still run, as empty columns.
 */
// Shorter bound than a full run: dryRun gates the wizard save flow, so a
// runaway probe must fail fast rather than hold the request open for 30s.
const DRY_RUN_TIMEOUT_MS = 10000;

export async function dryRunRecipe(
  config: RecipeConfig,
  orgId: string,
  dbClient: {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    unsafe: (...args: any[]) => Promise<any[]>;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    begin: <T>(cb: (tx: { unsafe: (...args: any[]) => Promise<any[]> }) => Promise<T>) => Promise<T>;
  },
  opts: { schemaSnapshot?: SchemaSnapshot | null } = {}
): Promise<DryRunResult> {
  const errors: string[] = [];
  const warnings: string[] = [];

  // 1. Structural validation
  const structErrors = validateRecipeConfig(config);
  if (structErrors.length > 0) {
    return { valid: false, errors: structErrors, warnings: [], rowPreview: 0 };
  }

  warnings.push(...detectSchemaDrift(config, opts.schemaSnapshot).map((w) => w.message));

  // Steps 2–3 probe baseObject counts and join associations — visual-builder
  // concepts that raw SQL configs don't have (sqlMode needs only name +
  // rawSql; validateRecipeConfig already skipped baseObject/fields for it).
  // sqlMode goes straight to step 4, which executes the org-scoped query.
  if (!config.sqlMode) {
  // 2. Check base object has records
  const baseCountResult = await dbClient.unsafe(
    `SELECT COUNT(*) AS cnt FROM crm_objects WHERE org_id = $1 AND object_type = $2`,
    [orgId, config.baseObject]
  );
  const baseCount = Number(baseCountResult[0]?.cnt) || 0;
  if (baseCount === 0) {
    errors.push(
      `No ${config.baseObject} found in your CRM data. Run a sync first to import ${config.baseObject} from HubSpot.`
    );
    return { valid: false, errors, warnings, rowPreview: 0 };
  }

  // 3. Check each join has data and associations
  for (const join of config.joins) {
    // Check joined object type exists
    const joinCountResult = await dbClient.unsafe(
      `SELECT COUNT(*) AS cnt FROM crm_objects WHERE org_id = $1 AND object_type = $2`,
      [orgId, join.object]
    );
    const joinCount = Number(joinCountResult[0]?.cnt) || 0;

    if (joinCount === 0) {
      errors.push(
        `No ${join.object} found in your CRM data. Sync ${join.object} from HubSpot before using them in a join.`
      );
      continue;
    }

    // Check associations exist between base and joined object. Bounded by a
    // transactional statement timeout — this JSONB probe scans every base row.
    const assocCountResult = await dbClient.begin(async (tx) => {
      await tx.unsafe(`SET LOCAL statement_timeout = '${DRY_RUN_TIMEOUT_MS}'`);
      return tx.unsafe(
        `SELECT COUNT(*) AS cnt FROM crm_objects
         WHERE org_id = $1 AND object_type = $2
           AND associations->${sqlLiteral(join.object)} IS NOT NULL
           AND jsonb_array_length(COALESCE(associations->${sqlLiteral(join.object)}, '[]'::jsonb)) > 0`,
        [orgId, config.baseObject]
      );
    });
    const assocCount = Number(assocCountResult[0]?.cnt) || 0;

    if (assocCount === 0) {
      if (join.joinType === "INNER") {
        errors.push(
          `No ${config.baseObject} have associations to ${join.object}. An INNER JOIN will return 0 rows. ` +
          `Either switch to a LEFT JOIN, or check that HubSpot associations between ${config.baseObject} and ${join.object} exist and have been synced.`
        );
      } else {
        warnings.push(
          `No ${config.baseObject} have associations to ${join.object}. ` +
          `The LEFT JOIN will still return ${config.baseObject} rows, but all ${join.object} fields will be empty. ` +
          `Check that associations between ${config.baseObject} and ${join.object} exist in HubSpot and have been synced.`
        );
      }
    }
  }

  // If we already have fatal errors, return early
  if (errors.length > 0) {
    return { valid: false, errors, warnings, rowPreview: 0 };
  }
  }

  // 4. Try executing a LIMIT 1 query to catch SQL errors
  let rowPreview = 0;
  let sqlPreview: string | undefined;
  let sampleRows: Record<string, unknown>[] = [];
  let sampleTruncated = false;
  try {
    const built = buildRecipeQuery(config, orgId);
    const { sql } = built;
    sqlPreview = sql;

    // Wrap in a count query — strip the trailing LIMIT from the inner query
    // since PostgreSQL doesn't allow LIMIT in a subquery wrapped by another SELECT
    const sqlNoLimit = sql.replace(/\nLIMIT \d+$/i, "");
    // Bounded: this COUNT runs the full recipe query (all joins, no LIMIT) and
    // is the single most expensive probe in the dry-run — the O(n·m) JSONB
    // association join. Without a timeout it can hold the wizard save open
    // indefinitely on a large org. Raw SQL runs in the restricted role here
    // too, through the shared executor.
    const previewResult = await executeRecipeQuery(
      dbClient,
      { ...built, sql: `SELECT COUNT(*) AS cnt FROM (${sqlNoLimit}) AS preview` },
      orgId,
      { timeoutMs: DRY_RUN_TIMEOUT_MS }
    );
    rowPreview = Number(previewResult[0]?.cnt) || 0;

    // The same org-scoped executor as the count; one extra row tells us
    // whether the recipe returns more than the sample shows.
    const fetched = await executeRecipeQuery(
      dbClient,
      { ...built, sql: `SELECT * FROM (${sqlNoLimit}) AS sample LIMIT ${DRY_RUN_SAMPLE_ROWS + 1}` },
      orgId,
      { timeoutMs: DRY_RUN_TIMEOUT_MS }
    );
    sampleRows = fetched.slice(0, DRY_RUN_SAMPLE_ROWS);
    sampleTruncated = fetched.length > DRY_RUN_SAMPLE_ROWS;

    if (rowPreview === 0) {
      warnings.push(
        `This recipe returned 0 rows. The query is valid but no data matches your filters and joins. ` +
        `Check your filter conditions and ensure associations exist between joined objects.`
      );
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown SQL error";
    const guidance = describeRecipeSqlError(message, {
      sqlMode: config.sqlMode === true,
      baseObject: config.baseObject,
      timeoutMs: DRY_RUN_TIMEOUT_MS,
    });
    errors.push(guidance);
    return { valid: false, errors, warnings, rowPreview: 0, sqlPreview };
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    rowPreview,
    sqlPreview,
    sampleRows,
    sampleTruncated,
  };
}

/**
 * Turns a Postgres error from a recipe run, cron run or dry-run into guidance
 * for the user. Builder recipes never get the raw Postgres text, because it can
 * quote a stored value (for example a failed cast echoes the value). SQL-mode
 * recipes, which only admins can save or run, keep the Postgres text for
 * unrecognised errors so the author can fix their query.
 */
export function describeRecipeSqlError(
  message: string,
  ctx: { sqlMode?: boolean; baseObject?: string; timeoutMs?: number } = {}
): string {
  const seconds = Math.round((ctx.timeoutMs ?? 30000) / 1000);
  if (
    message.includes("statement timeout") ||
    message.includes("canceling statement due to statement timeout") ||
    message.includes("57014")
  ) {
    return (
      `This recipe took too long to run (over ${seconds}s). ` +
      `Association joins across large objects are expensive — add filters to reduce the data scope, ` +
      `or remove a join.`
    );
  }
  if (message === RAW_SQL_DISABLED_MESSAGE) {
    return message;
  }
  const deniedRelation = message.match(/permission denied for (?:table|view|relation|sequence|schema) ([\w."]+)/i);
  if (deniedRelation) {
    return `Raw SQL can only read your CRM data (crm_objects). The query tried to read "${deniedRelation[1]}".`;
  }
  const deniedFunction = message.match(/permission denied for function ([\w."]+)/i);
  if (deniedFunction) {
    return `The function ${deniedFunction[1]}() is not allowed in raw SQL recipes.`;
  }
  if (message.includes("read-only transaction")) {
    return `Raw SQL recipes are read-only: the query tried to change data.`;
  }
  if (message.includes("invalid input syntax for type numeric")) {
    return (
      `A field used in a numeric operation (SUM, AVG, comparison) contains non-numeric values. ` +
      `Check that amount, probability, or other numeric fields don't have text values in your CRM data.`
    );
  }
  if (message.includes("invalid input syntax for type timestamp")) {
    return (
      `A date field contains invalid date values. Check that closedate, createdate, or other date fields ` +
      `have valid date formats in your CRM data.`
    );
  }
  if (!ctx.sqlMode && message.includes("column") && message.includes("does not exist")) {
    return (
      `The query references a column that doesn't exist. This usually means a field property name is ` +
      `misspelled or doesn't exist on the ${ctx.baseObject || "base"} object.`
    );
  }
  if (message.includes("division by zero")) {
    return `A computed field is dividing by zero. Add a NULLIF or CASE WHEN to handle zero values.`;
  }
  if (ctx.sqlMode) {
    return `SQL error: ${message}`;
  }
  return `The recipe query failed to run. Check that its fields, filters and joins match your CRM data.`;
}

// ─── Schedule Helpers ────────────────────────────────────────────

export const SCHEDULE_PRESETS = [
  { label: "Every hour", cron: "0 * * * *" },
  { label: "Every 6 hours", cron: "0 */6 * * *" },
  { label: "Daily at 8am (UTC)", cron: "0 8 * * *" },
  { label: "Daily at midnight (UTC)", cron: "0 0 * * *" },
  { label: "Weekdays at 8am (UTC)", cron: "0 8 * * 1-5" },
  { label: "Weekly (Monday 8am UTC)", cron: "0 8 * * 1" },
  { label: "Monthly (1st at 8am UTC)", cron: "0 8 1 * *" },
  { label: "Custom", cron: "" },
];

// ─── Text-to-type SQL casts (shared with the GTM hub) ───
// HubSpot properties arrive as jsonb text. These wrap a text expression so blank or
// malformed values become NULL instead of raising a cast error mid-query.

const NUMERIC_PATTERN = "^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)([eE][+-]?[0-9]{1,3})?$";
const ISO_PATTERN =
  "^[1-9][0-9]{3}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])" +
  "([T ]([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9]([.][0-9]{1,9})?)?)?" +
  "(Z|[+-]([01][0-9]|2[0-3])(:?[0-5][0-9])?)?$";
const EPOCH_MS_PATTERN = "^[0-9]{12,13}$";

/** Raw jsonb text -> trimmed text, "" -> NULL. */
export function sqlText(rawText: string): string {
  return `NULLIF(btrim(${rawText}), '')`;
}

/** Text -> numeric, or NULL when blank / not a number. Never raises. */
export function sqlNumber(textExpr: string): string {
  const t = `btrim(${textExpr})`;
  return `(CASE WHEN ${t} ~ '${NUMERIC_PATTERN}' THEN ${t}::numeric END)`;
}

/**
 * Text -> timestamptz, or NULL. Accepts YYYY-MM-DD (midnight in session TimeZone),
 * ISO-8601 datetimes and 12-13 digit epoch milliseconds. The nested CASE guarantees
 * impossible calendar days (2026-02-30) are rejected before the cast is evaluated.
 */
export function sqlTimestamp(textExpr: string): string {
  const t = `btrim(${textExpr})`;
  return (
    `(CASE WHEN ${t} ~ '${ISO_PATTERN}' THEN ` +
    `CASE WHEN substr(${t}, 9, 2)::int <= date_part('day', make_date(substr(${t}, 1, 4)::int, substr(${t}, 6, 2)::int, 1) + interval '1 month -1 day') ` +
    `THEN ${t}::timestamptz END ` +
    `WHEN ${t} ~ '${EPOCH_MS_PATTERN}' THEN to_timestamp(${t}::bigint / 1000.0) END)`
  );
}

const TZ_SUFFIX_PATTERN = "(Z|[+-]([01][0-9]|2[0-3])(:?[0-5][0-9])?)$";

/**
 * Text -> timestamp as UTC wall-clock time, or NULL. The recipe engine's
 * timestamp reader: ISO datetimes with an offset are converted to
 * UTC, ISO values without one are taken as written, date-only values are
 * midnight, and 12-13 digit epoch milliseconds are UTC. Unlike sqlTimestamp,
 * the result never depends on the session TimeZone, which keeps month
 * grouping identical to the earlier `::timestamp` cast on HubSpot's `...Z`
 * values. Impossible calendar days are NULL, never an error.
 */
export function sqlUtcTimestamp(textExpr: string): string {
  const t = `btrim(${textExpr})`;
  return (
    `(CASE WHEN ${t} ~ '${ISO_PATTERN}' THEN ` +
    `CASE WHEN substr(${t}, 9, 2)::int <= date_part('day', make_date(substr(${t}, 1, 4)::int, substr(${t}, 6, 2)::int, 1) + interval '1 month -1 day') ` +
    `THEN CASE WHEN ${t} ~ '${TZ_SUFFIX_PATTERN}' THEN ${t}::timestamptz AT TIME ZONE 'UTC' ELSE ${t}::timestamp END END ` +
    `WHEN ${t} ~ '${EPOCH_MS_PATTERN}' THEN to_timestamp(${t}::bigint / 1000.0) AT TIME ZONE 'UTC' END)`
  );
}

/** HubSpot "true"/"false" (also yes/no/1/0) -> boolean, else NULL. */
export function sqlBoolean(textExpr: string): string {
  return `(CASE lower(btrim(${textExpr})) WHEN 'true' THEN true WHEN 'yes' THEN true WHEN '1' THEN true WHEN 'false' THEN false WHEN 'no' THEN false WHEN '0' THEN false END)`;
}
