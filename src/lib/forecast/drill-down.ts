/**
 * Drill-down filter construction for the forecast module.
 *
 * Reuses the generic dashboard drill-down system (@/lib/dashboard/drill-down)
 * but resolves org-specific field mappings so the filters match exactly what
 * the contracted/pipeline engines used to bucket a deal into a given
 * (segment, month) cell: closedate in that month, plus the layer's won/open
 * status, plus the segment when a specific one is selected.
 *
 * Scope note: revenue/ARR/cash figures are spread across a contract's active
 * months (see engines/contracted.ts, engines/cash.ts), so a single month's
 * displayed revenue total can include deals that closed in earlier months.
 * That spread isn't reconstructable from stored CRM properties without
 * re-deriving contract term/billing schedule per deal. The bookings/deal
 * count contribution for a cell, however, is attributed strictly to deals
 * whose close date falls in that month — this filter matches that slice
 * exactly, which is what these drill-downs reconcile against.
 *
 * `bookingType` narrows the drill-down to deals
 * classified into a specific bookings taxonomy type (see
 * src/lib/bookings/classify.ts): the matching rule's `FilterGroup` is
 * translated verbatim into `CrmFilterSpec[]` via the same field-mapping
 * resolution used for close_date/market_segment, so a (month, segment, type)
 * cell's drill-down reconciles exactly against `bookingsByType`. Only
 * single-condition, single-level rule groups translate cleanly to the flat
 * `CrmFilterSpec[]` shape the CRM query route consumes; a rule with more
 * than one condition still narrows using its first condition (documented
 * limitation — the common case, mirroring DEFAULT_BOOKINGS_RULES, is one
 * condition per rule).
 */

import type { CrmFilterSpec } from "@/hooks/use-crm-query";
import { buildDateRangeFilters } from "@/lib/dashboard/drill-down";
import type { BookingsRule } from "@/lib/config/registry";
import type { RuleOperator } from "@/lib/rules";

export type ForecastDrillDownLayer = "contracted" | "pipeline";

export interface ForecastFieldMapping {
  modelField: string;
  crmPropertyName: string;
}

function resolveProperty(
  fieldMappings: ForecastFieldMapping[],
  modelField: string,
  fallback: string
): string {
  return fieldMappings.find((m) => m.modelField === modelField)?.crmPropertyName || fallback;
}

// Maps the shared rules module's operator vocabulary onto the CRM query
// route's operator vocabulary (src/lib/filters/operators.ts). Both already
// share "eq"/"neq"/"gt"/"gte"/"lt"/"lte"/"contains" verbatim; only the
// empty-value checks rename.
const RULE_OP_TO_CRM_OP: Partial<Record<RuleOperator, string>> = {
  eq: "eq",
  neq: "neq",
  gt: "gt",
  gte: "gte",
  lt: "lt",
  lte: "lte",
  contains: "contains",
  is_empty: "is_null",
  is_not_empty: "is_not_null",
};

/**
 * Translate a bookings classification rule's first condition into a
 * `CrmFilterSpec`, resolving `dealtype` (the only field the default rules
 * use) through the `deal_type` model field mapping. Returns null when the
 * rule has no rules to translate.
 */
function bookingsRuleToFilter(
  rule: BookingsRule,
  fieldMappings: ForecastFieldMapping[]
): CrmFilterSpec | null {
  const condition = rule.scope.rules[0];
  if (!condition) return null;

  const crmOp = RULE_OP_TO_CRM_OP[condition.operator];
  if (!crmOp) return null;

  // "dealtype" is the field name the bookings rules module addresses (see
  // classify.ts / DEFAULT_BOOKINGS_RULES); resolve it through the deal_type
  // model field mapping so a custom field mapping is honored here too,
  // falling back to the hardcoded default property (hs_deal_type) mapped
  // default when unmapped.
  const field =
    condition.field === "dealtype"
      ? resolveProperty(fieldMappings, "deal_type", "hs_deal_type")
      : condition.field;

  return {
    field,
    op: crmOp,
    value: condition.value !== undefined ? String(condition.value) : "",
  };
}

export function buildForecastDrillDownFilters(params: {
  layer: ForecastDrillDownLayer;
  periodMonth: string; // "yyyy-MM"
  segmentKey: string; // "_total" for the aggregate view
  fieldMappings: ForecastFieldMapping[];
  /** Booking type id to narrow the drill-down to. Omit for byte-identical filters to before this parameter existed. */
  bookingType?: string;
  /** Bookings classification rules (orgConfig.bookingsConfig.rules), required to resolve `bookingType` into filters. */
  bookingsRules?: BookingsRule[];
}): CrmFilterSpec[] {
  const { layer, periodMonth, segmentKey, fieldMappings, bookingType, bookingsRules } = params;

  const closeDateField = resolveProperty(fieldMappings, "close_date", "closedate");
  const filters: CrmFilterSpec[] = [
    ...buildDateRangeFilters(closeDateField, `${periodMonth}-01`, "month"),
  ];

  const isClosedWonField = resolveProperty(fieldMappings, "deal_is_closed_won", "hs_is_closed_won");
  const isClosedField = resolveProperty(fieldMappings, "deal_is_closed", "hs_is_closed");

  if (layer === "contracted") {
    filters.push({ field: isClosedWonField, op: "eq", value: "true" });
  } else {
    filters.push({ field: isClosedField, op: "neq", value: "true" });
  }

  if (segmentKey !== "_total") {
    const segmentField = fieldMappings.find((m) => m.modelField === "market_segment")?.crmPropertyName;
    if (segmentField) {
      filters.push({ field: segmentField, op: "eq", value: segmentKey });
    }
  }

  if (bookingType && bookingsRules) {
    const rule = bookingsRules.find((r) => r.typeId === bookingType);
    if (rule) {
      const filter = bookingsRuleToFilter(rule, fieldMappings);
      if (filter) filters.push(filter);
    }
  }

  return filters;
}
