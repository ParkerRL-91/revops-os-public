/**
 * Shared close-date / create-date → advancedFilters builder.
 *
 * Team, Pipeline, and Funnel pages each build the same close-date/create-date
 * filter pairs inline. found the copy-pasted block on the Team page
 * had `.to` wired to the wrong field (`closedate` instead of `createdate`)
 * this helper is the single place that mapping lives now, so the class of
 * bug can't recur per-page.
 */

export interface AdvancedFilter {
  field: string;
  op: string;
  value: string | string[];
}

interface PartialDateRange {
  from?: string | null;
  to?: string | null;
}

/**
 * Builds `advancedFilters` entries for a close-date range and a create-date
 * range. Ranges with neither bound set contribute nothing.
 */
export function buildDateRangeFilters(
  closeDateRange: PartialDateRange | null | undefined,
  createDateRange: PartialDateRange | null | undefined
): AdvancedFilter[] {
  const filters: AdvancedFilter[] = [];
  if (closeDateRange?.from) filters.push({ field: "closedate", op: "date_gte", value: closeDateRange.from });
  if (closeDateRange?.to) filters.push({ field: "closedate", op: "date_lte", value: closeDateRange.to });
  if (createDateRange?.from) filters.push({ field: "createdate", op: "date_gte", value: createDateRange.from });
  if (createDateRange?.to) filters.push({ field: "createdate", op: "date_lte", value: createDateRange.to });
  return filters;
}
