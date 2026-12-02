/**
 * Drill-down query construction for dashboard charts.
 *
 * When a user clicks a chart segment (bar, pie slice, funnel step, etc.),
 * this module builds the filter parameters needed to fetch the underlying
 * CRM records from /api/crm/query.
 */

import type { CrmFilterSpec } from "@/hooks/use-crm-query";

export interface DrillDownEvent {
  widgetId: string;
  widgetTitle: string;
  /** The field used to group data in the chart */
  groupByField: string;
  /** The raw (pre-label-resolved) value of the clicked segment */
  groupByValue: string;
  /** Display label for the clicked segment */
  groupByLabel: string;
  /** For date-grouped charts, the granularity used */
  dateGranularity?: string;
  /** Data source type */
  dataSource: "builtin" | "dataset";
  /** CRM object type (for builtin) */
  objectType?: string;
  /** Dataset ID (for dataset source) */
  datasetId?: string;
  /** Pre-loaded dataset records for client-side drill-down */
  datasetRecords?: Record<string, unknown>[];
  /** Existing widget-level filters to preserve */
  existingFilters?: CrmFilterSpec[];
}

export interface DrillDownQuery {
  objectType: string;
  filters: CrmFilterSpec[];
  fields?: string;
  limit: number;
}

/** Default fields to show for each object type in drill-down */
const DRILL_DOWN_FIELDS: Record<string, string> = {
  deals: "dealname,amount,dealstage,hubspot_owner_id,closedate,pipeline,hs_forecast_category",
  contacts: "firstname,lastname,email,hubspot_owner_id,lifecyclestage,hs_lead_status",
  companies: "name,industry,hubspot_owner_id,annualrevenue,lifecyclestage",
  tickets: "subject,hubspot_owner_id,hs_pipeline_stage,hs_ticket_priority,createdate",
};

/**
 * Build a date range filter for date-granularity grouped charts.
 * E.g., clicking "Jan 2026" on a monthly chart -> date_gte 2026-01-01, date_lte 2026-01-31
 */
export function buildDateRangeFilters(
  field: string,
  dateValue: string,
  granularity: string,
): CrmFilterSpec[] {
  const d = new Date(dateValue);
  if (isNaN(d.getTime())) return [{ field, op: "eq", value: dateValue }];

  // Use UTC accessors so "2026-03-15" (parsed as UTC midnight) stays March 15
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth();
  const day = d.getUTCDate();

  let start: Date;
  let end: Date;

  switch (granularity) {
    case "day":
      start = new Date(Date.UTC(year, month, day));
      end = new Date(Date.UTC(year, month, day + 1));
      break;
    case "week": {
      // dateValue is already truncated to Monday
      start = new Date(Date.UTC(year, month, day));
      end = new Date(Date.UTC(year, month, day + 7));
      break;
    }
    case "month":
      start = new Date(Date.UTC(year, month, 1));
      end = new Date(Date.UTC(year, month + 1, 1));
      break;
    case "quarter": {
      const qMonth = Math.floor(month / 3) * 3;
      start = new Date(Date.UTC(year, qMonth, 1));
      end = new Date(Date.UTC(year, qMonth + 3, 1));
      break;
    }
    case "year":
      start = new Date(Date.UTC(year, 0, 1));
      end = new Date(Date.UTC(year + 1, 0, 1));
      break;
    default:
      return [{ field, op: "eq", value: dateValue }];
  }

  // Subtract 1 day from end for lte (we want inclusive range)
  end.setUTCDate(end.getUTCDate() - 1);

  return [
    { field, op: "date_gte", value: start.toISOString().slice(0, 10) },
    { field, op: "date_lte", value: end.toISOString().slice(0, 10) },
  ];
}

/**
 * Build a drill-down query from a chart click event.
 * Returns the parameters needed to fetch the underlying records.
 */
export function buildDrillDownQuery(event: DrillDownEvent): DrillDownQuery {
  const objectType = event.objectType ?? "deals";
  const filters: CrmFilterSpec[] = [...(event.existingFilters ?? [])];

  // Add the segment filter
  if (event.groupByField) {
    if (event.dateGranularity) {
      // Date-grouped charts: build a date range filter
      filters.push(
        ...buildDateRangeFilters(event.groupByField, event.groupByValue, event.dateGranularity),
      );
    } else {
      // Category-grouped charts: exact match
      filters.push({
        field: event.groupByField,
        op: "eq",
        value: event.groupByValue,
      });
    }
  }

  return {
    objectType,
    filters,
    fields: DRILL_DOWN_FIELDS[objectType] ?? DRILL_DOWN_FIELDS.deals,
    limit: 100,
  };
}

/**
 * Get default display fields for drill-down table.
 */
export function getDrillDownFields(objectType: string): string[] {
  const fieldStr = DRILL_DOWN_FIELDS[objectType] ?? DRILL_DOWN_FIELDS.deals;
  return fieldStr.split(",");
}

// Dataset drill-downs carry arbitrary recipe-result columns, so the table's
// columns must come from the records themselves — the curated CRM field list
// would render every cell as "—". Builtin drill-downs keep the curated list.
export function deriveDrillDownColumns(
  event: Pick<DrillDownEvent, "dataSource" | "objectType">,
  records: Record<string, unknown>[],
): string[] {
  if (event.dataSource === "dataset") {
    const first = records[0];
    if (!first) return [];
    return Object.keys(first).filter((k) => k !== "__drilldown_segment__");
  }
  return getDrillDownFields(event.objectType ?? "deals");
}
