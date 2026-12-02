/**
 * Shared filter operator definitions.
 *
 * Used by card settings, funnel filters, recipe builder, and any
 * other component that needs property-type-aware filtering.
 */

export { resolveFieldLabel } from "@/lib/field-labels";

export interface OperatorDef {
  value: string;
  label: string;
  /** Whether this operator requires a value input (is_null/is_not_null don't) */
  needsValue: boolean;
  /** Whether this operator accepts multiple values (in/not_in) */
  multiValue: boolean;
}

export const OPERATORS_BY_TYPE: Record<string, OperatorDef[]> = {
  string: [
    { value: "eq", label: "equals", needsValue: true, multiValue: false },
    { value: "neq", label: "not equals", needsValue: true, multiValue: false },
    { value: "contains", label: "contains", needsValue: true, multiValue: false },
    { value: "not_contains", label: "not contains", needsValue: true, multiValue: false },
    { value: "starts_with", label: "starts with", needsValue: true, multiValue: false },
    { value: "in", label: "is any of", needsValue: true, multiValue: true },
    { value: "not_in", label: "is none of", needsValue: true, multiValue: true },
    { value: "is_null", label: "is empty", needsValue: false, multiValue: false },
    { value: "is_not_null", label: "is not empty", needsValue: false, multiValue: false },
  ],
  number: [
    { value: "eq", label: "equals", needsValue: true, multiValue: false },
    { value: "neq", label: "not equals", needsValue: true, multiValue: false },
    { value: "gt", label: "greater than", needsValue: true, multiValue: false },
    { value: "gte", label: "greater or equal", needsValue: true, multiValue: false },
    { value: "lt", label: "less than", needsValue: true, multiValue: false },
    { value: "lte", label: "less or equal", needsValue: true, multiValue: false },
    { value: "is_null", label: "is empty", needsValue: false, multiValue: false },
    { value: "is_not_null", label: "is not empty", needsValue: false, multiValue: false },
  ],
  date: [
    { value: "eq", label: "equals", needsValue: true, multiValue: false },
    { value: "gt", label: "after", needsValue: true, multiValue: false },
    { value: "lt", label: "before", needsValue: true, multiValue: false },
    { value: "is_null", label: "is empty", needsValue: false, multiValue: false },
    { value: "is_not_null", label: "is not empty", needsValue: false, multiValue: false },
  ],
  enumeration: [
    { value: "eq", label: "is", needsValue: true, multiValue: false },
    { value: "neq", label: "is not", needsValue: true, multiValue: false },
    { value: "in", label: "is any of", needsValue: true, multiValue: true },
    { value: "not_in", label: "is none of", needsValue: true, multiValue: true },
    { value: "is_null", label: "is empty", needsValue: false, multiValue: false },
    { value: "is_not_null", label: "is not empty", needsValue: false, multiValue: false },
  ],
  boolean: [
    { value: "eq", label: "equals", needsValue: true, multiValue: false },
    { value: "is_null", label: "is empty", needsValue: false, multiValue: false },
    { value: "is_not_null", label: "is not empty", needsValue: false, multiValue: false },
  ],
};

/** Get operators for a field type, defaulting to string operators */
export function getOperatorsForType(fieldType: string): OperatorDef[] {
  return OPERATORS_BY_TYPE[fieldType] || OPERATORS_BY_TYPE.string;
}

/**
 * Known deal field types for the card settings filter.
 * Maps field name → { type, label, options? }
 */
export interface FieldDefinition {
  name: string;
  label: string;
  type: "string" | "number" | "date" | "enumeration" | "boolean";
  options?: { value: string; label: string }[];
}

export const DEAL_FIELD_DEFINITIONS: FieldDefinition[] = [
  { name: "dealname", label: "Deal Name", type: "string" },
  { name: "amount", label: "Amount", type: "number" },
  { name: "dealstage", label: "Deal Stage", type: "enumeration" },
  { name: "pipeline", label: "Pipeline", type: "enumeration" },
  { name: "closedate", label: "Close Date", type: "date" },
  { name: "createdate", label: "Create Date", type: "date" },
  { name: "hubspot_owner_id", label: "Owner", type: "enumeration" },
  { name: "hs_forecast_category", label: "Forecast Category", type: "enumeration" },
  { name: "hs_deal_stage_probability", label: "Probability", type: "number" },
  { name: "hs_arr", label: "ARR", type: "number" },
  { name: "hs_mrr", label: "MRR", type: "number" },
  { name: "hs_is_closed_won", label: "Is Closed Won", type: "boolean" },
  { name: "hs_is_closed", label: "Is Closed", type: "boolean" },
  { name: "hs_deal_type", label: "Deal Type", type: "enumeration" },
  { name: "deal_currency_code", label: "Currency", type: "enumeration" },
  { name: "days_to_close", label: "Days to Close", type: "number" },
];

/**
 * Convert a filter operator + value into a SQL WHERE clause fragment.
 *
 * Returns { clause: string, params: unknown[] } where clause uses $N placeholders
 * starting from the provided paramIndex.
 *
 * IMPORTANT: field name is NOT parameterized (it's a JSONB key path).
 * Only values are parameterized to prevent SQL injection.
 */
export function operatorToSql(
  field: string,
  op: string,
  value: string | string[],
  paramIndex: number,
): { clause: string; params: unknown[]; nextParamIndex: number } {
  // Sanitize field name (JSONB key — only alphanumeric + underscore)
  const safeField = field.replace(/[^a-zA-Z0-9_]/g, "");
  const jsonPath = `properties->>'${safeField}'`;

  switch (op) {
    case "eq":
      return {
        clause: `${jsonPath} = $${paramIndex}`,
        params: [String(value)],
        nextParamIndex: paramIndex + 1,
      };
    case "neq":
      return {
        clause: `(${jsonPath} != $${paramIndex} OR ${jsonPath} IS NULL)`,
        params: [String(value)],
        nextParamIndex: paramIndex + 1,
      };
    case "contains":
      return {
        clause: `${jsonPath} ILIKE $${paramIndex}`,
        params: [`%${String(value)}%`],
        nextParamIndex: paramIndex + 1,
      };
    case "not_contains":
      return {
        clause: `(${jsonPath} NOT ILIKE $${paramIndex} OR ${jsonPath} IS NULL)`,
        params: [`%${String(value)}%`],
        nextParamIndex: paramIndex + 1,
      };
    case "starts_with":
      return {
        clause: `${jsonPath} ILIKE $${paramIndex}`,
        params: [`${String(value)}%`],
        nextParamIndex: paramIndex + 1,
      };
    case "gt":
      return {
        clause: `NULLIF(${jsonPath}, '')::numeric > $${paramIndex}::numeric`,
        params: [String(value)],
        nextParamIndex: paramIndex + 1,
      };
    case "gte":
      return {
        clause: `NULLIF(${jsonPath}, '')::numeric >= $${paramIndex}::numeric`,
        params: [String(value)],
        nextParamIndex: paramIndex + 1,
      };
    case "lt":
      return {
        clause: `NULLIF(${jsonPath}, '')::numeric < $${paramIndex}::numeric`,
        params: [String(value)],
        nextParamIndex: paramIndex + 1,
      };
    case "lte":
      return {
        clause: `NULLIF(${jsonPath}, '')::numeric <= $${paramIndex}::numeric`,
        params: [String(value)],
        nextParamIndex: paramIndex + 1,
      };
    case "in": {
      const values = Array.isArray(value) ? value : value.split(",").map((v) => v.trim());
      const placeholders = values.map((_, i) => `$${paramIndex + i}`).join(",");
      return {
        clause: `${jsonPath} IN (${placeholders})`,
        params: values.map(String),
        nextParamIndex: paramIndex + values.length,
      };
    }
    case "not_in": {
      const values = Array.isArray(value) ? value : value.split(",").map((v) => v.trim());
      const placeholders = values.map((_, i) => `$${paramIndex + i}`).join(",");
      return {
        clause: `(${jsonPath} NOT IN (${placeholders}) OR ${jsonPath} IS NULL)`,
        params: values.map(String),
        nextParamIndex: paramIndex + values.length,
      };
    }
    case "is_null":
      return {
        clause: `(${jsonPath} IS NULL OR ${jsonPath} = '')`,
        params: [],
        nextParamIndex: paramIndex,
      };
    case "is_not_null":
      return {
        clause: `(${jsonPath} IS NOT NULL AND ${jsonPath} != '')`,
        params: [],
        nextParamIndex: paramIndex,
      };
    // Date-aware comparison (casts to timestamptz instead of numeric)
    case "date_gte":
      return {
        clause: `NULLIF(${jsonPath}, '')::timestamptz >= $${paramIndex}::timestamptz`,
        params: [String(value)],
        nextParamIndex: paramIndex + 1,
      };
    case "date_lte":
      return {
        clause: `NULLIF(${jsonPath}, '')::timestamptz <= $${paramIndex}::timestamptz`,
        params: [String(value)],
        nextParamIndex: paramIndex + 1,
      };
    default:
      // Fallback to equality
      return {
        clause: `${jsonPath} = $${paramIndex}`,
        params: [String(value)],
        nextParamIndex: paramIndex + 1,
      };
  }
}
