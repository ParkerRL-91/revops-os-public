import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client, db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { operatorToSql } from "@/lib/filters/operators";
import { CURRENCY_FIELDS, numericFieldExpr, buildFieldsSelectExprs } from "@/lib/filters/numeric-field-expr";
import { cache, cacheKey, TTL } from "@/lib/cache";
import {
  filterFieldsByRole,
  getRestrictedFields,
  scopeVisibilityConfig,
  type FieldVisibilityConfig,
} from "@/lib/auth/field-visibility";

/**
 * GET /api/crm/query — lightweight CRM object query for dashboard widgets.
 *
 * Query params:
 *   objectType      - required (deals, contacts, companies, tickets, line_items)
 *   groupBy         - optional property to GROUP BY
 *   aggregation     - optional: "count", "sum:field", "avg:field", "count_distinct:field",
 *                     "weighted_pipeline" (sum of amount x probability, see WEIGHTED_PIPELINE_SQL)
 *                     When provided WITHOUT groupBy, returns a single scalar row
 *                     (no GROUP BY on the aggregated field, so results never truncate at `limit`).
 *   dateGranularity - optional: "day"|"week"|"month"|"quarter"|"year"
 *                     When set, DATE_TRUNC is applied to the groupBy field (must be a date field).
 *                     Results are ordered chronologically ASC instead of by value DESC.
 *   fields          - optional comma-separated list of properties to extract from JSONB
 *                     e.g. fields=dealname,amount,dealstage,closedate
 *                     When provided without groupBy, returns individual records with
 *                     those fields extracted from the properties column.
 *   filter_*        - legacy simple equality filters: filter_dealstage=closedwon
 *   filters         - JSON array of { field, op, value } objects (new operator-aware format)
 *   limit           - optional max rows (default 1000)
 *
 * Currency conversion: SUM/AVG/MIN/MAX on amount/mrr/arr-shaped fields (see CURRENCY_FIELDS)
 * are multiplied by hs_exchange_rate to match the conversion applied everywhere else on
 * the Pipeline page (waterfall, movement, risks).
 */

/**
 * Weighted pipeline SQL — sum of amount x probability, matching the probability
 * sourcing priority in src/lib/pipeline/coverage.ts (hs_deal_stage_probability,
 * falling back to hs_forecast_probability). HubSpot stores these as 0-1
 * fractions; values > 1 are treated as a 0-100 scale — the same tolerance as
 * the multi-method and revenue-bridge routes, probabilityFraction()
 * (src/lib/pipeline/probability.ts), and resolver.ts's normalizeProbability.
 *
 */
const RAW_PROBABILITY_SQL = `COALESCE(
    NULLIF(properties->>'hs_deal_stage_probability', '')::numeric,
    NULLIF(properties->>'hs_forecast_probability', '')::numeric,
    0
  )`;
const WEIGHTED_PIPELINE_SQL = `COALESCE(SUM(
  ${numericFieldExpr("amount")} *
  (CASE
    WHEN ${RAW_PROBABILITY_SQL} > 1 THEN ${RAW_PROBABILITY_SQL} / 100
    ELSE ${RAW_PROBABILITY_SQL}
  END)
), 0)`;
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const url = new URL(request.url);
  const objectType = url.searchParams.get("objectType");

  if (!objectType) {
    return NextResponse.json(
      { error: "objectType is required" },
      { status: 400 }
    );
  }

  const groupBy = url.searchParams.get("groupBy");
  const aggregation = url.searchParams.get("aggregation");
  const dateGranularity = url.searchParams.get("dateGranularity"); // day|week|month|quarter|year
  const fields = url.searchParams.get("fields");
  const limit = Math.min(Number(url.searchParams.get("limit") || 1000), 5000);

  const validGranularities = ["day", "week", "month", "quarter", "year"];
  const safeDateGranularity =
    dateGranularity && validGranularities.includes(dateGranularity)
      ? dateGranularity
      : null;

  // Collect filters — supports both legacy (filter_field=value) and new (JSON filters param)
  const legacyFilters: { field: string; value: string }[] = [];
  for (const [key, value] of url.searchParams.entries()) {
    if (key.startsWith("filter_")) {
      legacyFilters.push({ field: key.replace("filter_", ""), value });
    }
  }

  // Parse new operator-aware filters: ?filters=[{"field":"dealstage","op":"in","value":["closedwon","contractsent"]}]
  let advancedFilters: { field: string; op: string; value: string | string[] }[] = [];
  const filtersParam = url.searchParams.get("filters");
  if (filtersParam) {
    try {
      advancedFilters = JSON.parse(filtersParam);
    } catch {
      // Invalid JSON — ignore
    }
  }

  try {
    const params: (string | number)[] = [ctx.orgId, objectType];
    let paramIdx = 3;

    // Build SELECT
    let selectClause: string;
    if (groupBy && aggregation) {
      const safeGroupBy = groupBy.replace(/[^a-zA-Z0-9_]/g, "");
      // If dateGranularity is requested, use DATE_TRUNC on the field, cast to date text
      const groupExpr = safeDateGranularity
        ? `DATE_TRUNC('${safeDateGranularity}', NULLIF(properties->>'${safeGroupBy}', '')::timestamptz)::date::text`
        : `properties->>'${safeGroupBy}'`;

      const aggParts = aggregation.split(":");
      const aggFn = aggParts[0].toUpperCase();
      const aggField = aggParts[1];

      if (aggFn === "COUNT") {
        selectClause = `${groupExpr} AS "group", COUNT(*) AS "value"`;
      } else if (aggFn === "COUNT_DISTINCT" && aggField) {
        const safeField = aggField.replace(/[^a-zA-Z0-9_]/g, "");
        selectClause = `${groupExpr} AS "group", COUNT(DISTINCT NULLIF(properties->>'${safeField}', '')) AS "value"`;
      } else if (aggFn === "SUM" && aggField) {
        const safeField = aggField.replace(/[^a-zA-Z0-9_]/g, "");
        selectClause = `${groupExpr} AS "group", COALESCE(SUM(${numericFieldExpr(safeField)}), 0) AS "value", COUNT(*) AS "count"`;
      } else if (aggFn === "AVG" && aggField) {
        const safeField = aggField.replace(/[^a-zA-Z0-9_]/g, "");
        selectClause = `${groupExpr} AS "group", COALESCE(AVG(${numericFieldExpr(safeField)}), 0) AS "value", COUNT(*) AS "count"`;
      } else if (aggFn === "MIN" && aggField) {
        const safeField = aggField.replace(/[^a-zA-Z0-9_]/g, "");
        selectClause = `${groupExpr} AS "group", MIN(${numericFieldExpr(safeField)}) AS "value", COUNT(*) AS "count"`;
      } else if (aggFn === "MAX" && aggField) {
        const safeField = aggField.replace(/[^a-zA-Z0-9_]/g, "");
        selectClause = `${groupExpr} AS "group", MAX(${numericFieldExpr(safeField)}) AS "value", COUNT(*) AS "count"`;
      } else if (aggFn === "WEIGHTED_PIPELINE") {
        selectClause = `${groupExpr} AS "group", ${WEIGHTED_PIPELINE_SQL} AS "value", COUNT(*) AS "count"`;
      } else {
        selectClause = `${groupExpr} AS "group", COUNT(*) AS "value"`;
      }
    } else if (aggregation) {
      // Scalar aggregation with no groupBy — a single row, true SUM/COUNT/AVG/MIN/MAX
      // over every matching record. Never truncates at `limit` since there's no
      // GROUP BY on the aggregated field to spread rows across.
      const aggParts = aggregation.split(":");
      const aggFn = aggParts[0].toUpperCase();
      const aggField = aggParts[1];

      if (aggFn === "COUNT") {
        selectClause = `COUNT(*) AS "value"`;
      } else if (aggFn === "COUNT_DISTINCT" && aggField) {
        const safeField = aggField.replace(/[^a-zA-Z0-9_]/g, "");
        selectClause = `COUNT(DISTINCT NULLIF(properties->>'${safeField}', '')) AS "value"`;
      } else if (aggFn === "SUM" && aggField) {
        const safeField = aggField.replace(/[^a-zA-Z0-9_]/g, "");
        selectClause = `COALESCE(SUM(${numericFieldExpr(safeField)}), 0) AS "value", COUNT(*) AS "count"`;
      } else if (aggFn === "AVG" && aggField) {
        const safeField = aggField.replace(/[^a-zA-Z0-9_]/g, "");
        selectClause = `COALESCE(AVG(${numericFieldExpr(safeField)}), 0) AS "value", COUNT(*) AS "count"`;
      } else if (aggFn === "MIN" && aggField) {
        const safeField = aggField.replace(/[^a-zA-Z0-9_]/g, "");
        selectClause = `MIN(${numericFieldExpr(safeField)}) AS "value", COUNT(*) AS "count"`;
      } else if (aggFn === "MAX" && aggField) {
        const safeField = aggField.replace(/[^a-zA-Z0-9_]/g, "");
        selectClause = `MAX(${numericFieldExpr(safeField)}) AS "value", COUNT(*) AS "count"`;
      } else if (aggFn === "WEIGHTED_PIPELINE") {
        selectClause = `${WEIGHTED_PIPELINE_SQL} AS "value", COUNT(*) AS "count"`;
      } else {
        selectClause = `COUNT(*) AS "value"`;
      }
    } else if (groupBy) {
      const safeGroupBy = groupBy.replace(/[^a-zA-Z0-9_]/g, "");
      const groupExpr = safeDateGranularity
        ? `DATE_TRUNC('${safeDateGranularity}', NULLIF(properties->>'${safeGroupBy}', '')::timestamptz)::date::text`
        : `properties->>'${safeGroupBy}'`;
      selectClause = `${groupExpr} AS "group", COUNT(*) AS "value"`;
    } else if (fields) {
      // Extract specific fields from the JSONB properties column. Currency
      // fields (amount, hs_mrr, hs_arr, hs_tcv, hs_acv) route through
      // numericFieldExpr so they carry the same hs_exchange_rate conversion
      // every aggregation branch above applies — otherwise multi-currency
      // orgs see raw, unconverted amounts in row-level views (e.g. the Rep
      // Detail "Open Deals" table).
      const fieldList = fields
        .split(",")
        .map((f) => f.trim())
        .filter(Boolean)
        .map((f) => f.replace(/[^a-zA-Z0-9_]/g, ""));
      const fieldExprs = buildFieldsSelectExprs(fieldList);
      selectClause = `id, hubspot_id, ${fieldExprs.join(", ")}, first_synced_at, last_modified_at`;
    } else {
      selectClause = `id, hubspot_id, properties, last_modified_at`;
    }

    // Build WHERE
    let whereClause = `org_id = $1 AND object_type = $2`;

    // Apply legacy equality filters (backwards compatible)
    for (const f of legacyFilters) {
      const safeField = f.field.replace(/[^a-zA-Z0-9_]/g, "");
      whereClause += ` AND properties->>'${safeField}' = $${paramIdx}`;
      params.push(f.value);
      paramIdx++;
    }

    // Apply advanced operator-aware filters
    for (const f of advancedFilters) {
      const result = operatorToSql(f.field, f.op, f.value, paramIdx);
      whereClause += ` AND ${result.clause}`;
      params.push(...(result.params as (string | number)[]));
      paramIdx = result.nextParamIndex;
    }

    // Build full query
    let sql = `SELECT ${selectClause} FROM crm_objects WHERE ${whereClause}`;
    if (groupBy) {
      const safeGroupBy = groupBy.replace(/[^a-zA-Z0-9_]/g, "");
      const groupExpr = safeDateGranularity
        ? `DATE_TRUNC('${safeDateGranularity}', NULLIF(properties->>'${safeGroupBy}', '')::timestamptz)::date::text`
        : `properties->>'${safeGroupBy}'`;
      sql += ` GROUP BY ${groupExpr}`;
      // Date-grouped results sort chronologically; value-grouped results sort by value desc
      sql += safeDateGranularity ? ` ORDER BY "group" ASC NULLS LAST` : ` ORDER BY "value" DESC`;
    } else if (!aggregation) {
      // Row-level queries (fields / raw properties) sort by recency. Scalar
      // aggregations (no groupBy) return a single aggregate row — ordering by
      // a non-aggregated column there is a Postgres error.
      sql += ` ORDER BY last_modified_at DESC`;
    }
    sql += ` LIMIT $${paramIdx}`;
    params.push(limit);

    // Check cache — cached payloads are always the unfiltered rows; field
    // visibility is applied per-request below so the same cache entry is
    // safe to reuse across roles.
    const noCache = request.headers.get("Cache-Control") === "no-cache";
    const allParams = Object.fromEntries(url.searchParams.entries());
    const key = cacheKey(ctx.orgId, "crm-query", allParams);

    let rows: Record<string, unknown>[];
    if (!noCache) {
      const cached = await cache.get<{ data: Record<string, unknown>[]; rowCount: number }>(key);
      rows = cached?.data ?? null!;
    } else {
      rows = null!;
    }

    if (!rows) {
      rows = (await client.unsafe(
        sql,
        params as (string | number | boolean | null)[]
      )) as Record<string, unknown>[];
      await cache.set(key, { data: rows, rowCount: rows.length }, TTL.QUERY);
    }

    // Field-level RBAC: only the raw-properties and extracted-fields
    // branches carry CRM properties to the client — grouped/aggregated
    // results have no per-field data to restrict.
    const visibilityConfig = await getScopedFieldVisibility(ctx.orgId, objectType);
    const filteredRows = filterRowsByVisibility(rows, visibilityConfig, ctx.role, fields);

    return NextResponse.json({ data: filteredRows, rowCount: filteredRows.length });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Query execution failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

/**
 * Load the org's field visibility config and scope it to one object type.
 * Returns an empty config (no restrictions) if nothing is configured.
 */
async function getScopedFieldVisibility(
  orgId: string,
  objectType: string
): Promise<FieldVisibilityConfig> {
  const org = await db.query.organizations.findFirst({
    where: eq(schema.organizations.id, orgId),
    columns: { orgConfig: true },
  });

  const globalConfig = (org?.orgConfig as Record<string, unknown> | null)
    ?.fieldVisibility as Record<string, "viewer" | "manager" | "admin"> | undefined;

  return scopeVisibilityConfig(globalConfig, objectType);
}

/**
 * Apply field-level RBAC to query result rows before they leave the server.
 *
 * - Raw-properties rows (default branch: `{ id, hubspot_id, properties, ... }`)
 *   have their nested `properties` object filtered via `filterFieldsByRole`.
 * - Extracted-fields rows (the `fields=` branch, where each field is its own
 *   top-level column) have restricted field keys deleted directly.
 * - Grouped/aggregated rows (`group`/`value`/`count` columns) carry no CRM
 *   field data and pass through unchanged.
 */
function filterRowsByVisibility(
  rows: Record<string, unknown>[],
  visibilityConfig: FieldVisibilityConfig,
  role: string,
  fieldsParam: string | null
): Record<string, unknown>[] {
  if (Object.keys(visibilityConfig).length === 0) return rows;

  if (rows.length > 0 && "properties" in rows[0]) {
    return rows.map((row) => ({
      ...row,
      properties: filterFieldsByRole(
        row.properties as Record<string, unknown>,
        visibilityConfig,
        role
      ),
    }));
  }

  if (fieldsParam) {
    const restricted = getRestrictedFields(visibilityConfig, role);
    if (restricted.length === 0) return rows;
    return rows.map((row) => {
      const filtered = { ...row };
      for (const field of restricted) delete filtered[field];
      return filtered;
    });
  }

  return rows;
}
