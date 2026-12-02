import { formatDateGroup } from "@/lib/dashboard/date-formatters";

// ─── Types (previously inline in dashboards/page.tsx) ────────────────────────

export interface DatasetWidgetShape {
  dataSource?: "builtin" | "dataset";
  objectType?: string;
  xField?: string;
  yField?: string;
  groupByField?: string;
  connectedFilterIds?: string[];
}

export interface DashboardFilterDef {
  id: string;
  name: string;
  type: "date_range" | "category" | "number_range";
  field: string;
  objectType: string;
}

export type DateRangeValue = { from: string; to: string };
export type CategoryValue = string[];
export type NumberRangeValue = { min?: number; max?: number };
export type FilterValue = DateRangeValue | CategoryValue | NumberRangeValue | null;
export type ActiveFilterValues = Record<string, FilterValue>;

// ─── Staleness messaging ──────────────────────────────────────────────

/**
 * Build the user-facing staleness sentence for a dataset whose most recent
 * recipe run failed while a prior successful run's data is still being served.
 *
 * Returns null unless the recipe's last run errored AND there is data to show
 * (a non-null executedAt) — in that case the served numbers are real but stale,
 * so widgets and the datasets detail explain it rather than showing a silently
 * outdated figure. A successful/never-run recipe has no staleness to report.
 */
export function datasetStalenessMessage(input: {
  lastRunStatus: string | null | undefined;
  lastRunError?: string | null;
  executedAt: string | null | undefined;
}): string | null {
  if (input.lastRunStatus !== "error") return null;
  if (!input.executedAt) return null;
  const when = new Date(input.executedAt);
  const whenLabel = isNaN(when.getTime())
    ? "the last successful run"
    : when.toLocaleString();
  const reason = input.lastRunError?.trim()
    ? ` (${input.lastRunError.trim()})`
    : "";
  return `The most recent run failed${reason}; showing data from ${whenLabel}.`;
}

// ─── Stale widget fields ──────────────────────────────────────────

export interface WidgetColumnRefs {
  dataSource?: "builtin" | "dataset";
  xField?: string;
  yField?: string;
  groupByField?: string;
  pivotConfig?: { rows?: string[]; cols?: string[]; vals?: string[] };
  filters?: { field?: string }[];
}

/**
 * The dataset widget fields that name a column the dataset no longer has (its
 * recipe dropped or renamed it), in configuration order, each once. Before
 * this, such a widget rendered every row under "Unknown". An empty `columns`
 * means the columns are unknown (no rows yet), which is not the same as
 * missing, so nothing is flagged.
 */
export function missingWidgetColumns(widget: WidgetColumnRefs, columns: string[]): string[] {
  if (widget.dataSource !== "dataset" || columns.length === 0) return [];
  const present = new Set(columns);
  const configured = [
    widget.xField,
    widget.yField,
    widget.groupByField,
    ...(widget.pivotConfig?.rows ?? []),
    ...(widget.pivotConfig?.cols ?? []),
    ...(widget.pivotConfig?.vals ?? []),
    ...(widget.filters ?? []).map((f) => f.field),
  ];
  const missing: string[] = [];
  for (const field of configured) {
    if (field && !present.has(field) && !missing.includes(field)) missing.push(field);
  }
  return missing;
}

// ─── Numeric coercion (D-F6) ─────────────────────────────────────────────────

/**
 * Coerce a cell to a finite number or null. SQL NULLIF semantics: non-numeric
 * and empty-string values become null and are excluded from aggregation, so
 * dataset aggregates match the recipe's SQL aggregates (sum ignores nulls, avg
 * divides by the numeric count only).
 */
export function toFiniteNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

// ─── Date truncation (D-F8: UTC-stable) ──────────────────────────────────────

export function truncateDate(raw: string, granularity: string): string {
  if (!raw || !/^\d{4}/.test(raw)) return raw;
  const d = new Date(raw);
  if (isNaN(d.getTime())) return raw;
  if (granularity === "year") return `${d.getUTCFullYear()}-01-01`;
  if (granularity === "quarter") {
    const q = Math.floor(d.getUTCMonth() / 3);
    return `${d.getUTCFullYear()}-${String(q * 3 + 1).padStart(2, "0")}-01`;
  }
  if (granularity === "month")
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`;
  if (granularity === "week") {
    const day = d.getUTCDay();
    const monday = new Date(d);
    monday.setUTCDate(d.getUTCDate() - ((day + 6) % 7));
    return monday.toISOString().slice(0, 10);
  }
  return d.toISOString().slice(0, 10);
}

// ─── Aggregation ─────────────────────────────────────────────────────────────

export function aggregateDatasetRows(
  rows: Record<string, unknown>[],
  xField: string,
  yField: string,
  aggregation: string,
  dateGranularity?: string,
): { name: string; value: number }[] {
  const groups = new Map<string, { nums: number[]; rawVals: Set<unknown>; count: number }>();
  for (const row of rows) {
    let key = String(row[xField] ?? "Unknown");
    if (dateGranularity) key = truncateDate(key, dateGranularity);
    // D-F6: exclude non-numeric/empty Y (NULLIF semantics) instead of coercing to 0.
    const val = toFiniteNumber(row[yField]);
    if (!groups.has(key)) groups.set(key, { nums: [], rawVals: new Set(), count: 0 });
    const g = groups.get(key)!;
    g.count += 1;
    if (val !== null) g.nums.push(val);
    g.rawVals.add(row[yField]);
  }

  const entries = Array.from(groups.entries()).map(([key, { nums, rawVals, count }]) => {
    let value = 0;
    if (aggregation === "sum") value = nums.reduce((a, b) => a + b, 0);
    else if (aggregation === "count") value = count;
    else if (aggregation === "count_distinct") value = rawVals.size;
    else if (aggregation === "avg") value = nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : 0;
    else if (aggregation === "min") value = nums.length ? Math.min(...nums) : 0;
    else if (aggregation === "max") value = nums.length ? Math.max(...nums) : 0;
    const name = dateGranularity ? formatDateGroup(key, dateGranularity) : key;
    return { sortKey: key, name, value };
  });

  // Sort chronologically for date-grouped results, by value desc otherwise
  if (dateGranularity) entries.sort((a, b) => a.sortKey.localeCompare(b.sortKey));
  else entries.sort((a, b) => b.value - a.value);

  return entries.map(({ name, value }) => ({ name, value }));
}

/**
 * Aggregate a dataset over ALL rows with no grouping (D-F18). Powers metric
 * cards that report a single KPI (e.g. "Total ARR") without an arbitrary X
 * field. Uses the same NULLIF-style numeric coercion as {@link aggregateDatasetRows}
 * so the total matches the recipe's SQL aggregate.
 *
 * `count` needs no yField (it counts rows). Every other aggregation reduces the
 * finite-numeric yField values.
 */
export function aggregateDatasetTotal(
  rows: Record<string, unknown>[],
  yField: string,
  aggregation: string,
): number {
  if (aggregation === "count") return rows.length;
  if (aggregation === "count_distinct") {
    const seen = new Set<unknown>();
    for (const row of rows) seen.add(row[yField]);
    return seen.size;
  }
  const nums: number[] = [];
  for (const row of rows) {
    const val = toFiniteNumber(row[yField]);
    if (val !== null) nums.push(val);
  }
  if (nums.length === 0) return 0;
  if (aggregation === "avg") return nums.reduce((a, b) => a + b, 0) / nums.length;
  if (aggregation === "min") return Math.min(...nums);
  if (aggregation === "max") return Math.max(...nums);
  return nums.reduce((a, b) => a + b, 0); // sum (default)
}

/**
 * Drill-down producer (D-F16): given the raw dataset rows and the clicked chart
 * segment, return only the rows that fall into that segment's group. For
 * date-grouped charts the row's raw xField value is bucketed with the same
 * {@link truncateDate} logic the chart used, so a click on "Jan 2026" matches
 * every row whose date truncates into that bucket — not just an exact string
 * equality. This is what {@link aggregateDatasetRows} groups by, inverted.
 *
 * `clickedKey` is the raw (pre-label-resolved) bucket key, matching the `name`
 * emitted by aggregateDatasetRows before date/stage/owner label formatting.
 */
export function filterRowsForSegment(
  rows: Record<string, unknown>[],
  xField: string,
  clickedKey: string,
  dateGranularity?: string,
): Record<string, unknown>[] {
  return rows.filter((row) => {
    let key = String(row[xField] ?? "Unknown");
    if (dateGranularity) key = truncateDate(key, dateGranularity);
    return key === clickedKey;
  });
}

/** Build stacked bar data: xField as categories, groupByField as series keys, yField as metric */
export function aggregateDatasetStackedRows(
  rows: Record<string, unknown>[],
  xField: string,
  groupByField: string,
  yField: string,
  aggregation: string,
): { categories: string[]; series: { name: string; data: number[] }[] } {
  const catSet = new Set<string>();
  const seriesSet = new Set<string>();
  for (const row of rows) {
    catSet.add(String(row[xField] ?? "Unknown"));
    seriesSet.add(String(row[groupByField] ?? "Unknown"));
  }

  // Limit to top 8 series by total yField value to avoid chart noise
  const seriesTotals = new Map<string, number>();
  for (const row of rows) {
    const sk = String(row[groupByField] ?? "Unknown");
    seriesTotals.set(sk, (seriesTotals.get(sk) ?? 0) + (toFiniteNumber(row[yField]) ?? 0));
  }
  const topSeries = Array.from(seriesTotals.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([k]) => k);

  const categories = Array.from(catSet).sort();

  // Build a map: seriesKey -> categoryKey -> aggregated value
  const matrix = new Map<string, Map<string, number[]>>();
  for (const sk of topSeries) matrix.set(sk, new Map());

  for (const row of rows) {
    const sk = String(row[groupByField] ?? "Unknown");
    if (!matrix.has(sk)) continue;
    const ck = String(row[xField] ?? "Unknown");
    const catMap = matrix.get(sk)!;
    if (!catMap.has(ck)) catMap.set(ck, []);
    // D-F6: exclude non-numeric/empty Y.
    const val = toFiniteNumber(row[yField]);
    if (val !== null) catMap.get(ck)!.push(val);
  }

  const series = topSeries.map((sk) => {
    const catMap = matrix.get(sk)!;
    const data = categories.map((ck) => {
      const nums = catMap.get(ck) ?? [];
      if (nums.length === 0) return 0;
      if (aggregation === "count") return nums.length;
      if (aggregation === "avg") return nums.reduce((a, b) => a + b, 0) / nums.length;
      if (aggregation === "min") return Math.min(...nums);
      if (aggregation === "max") return Math.max(...nums);
      return nums.reduce((a, b) => a + b, 0); // sum (default)
    });
    return { name: sk, data };
  });

  return { categories, series };
}

/**
 * Map rows directly to scatter points — both axes numeric, no aggregation.
 *
 * (D-F6 sibling): a null/empty/non-numeric axis value is dropped, not
 * coerced to 0. Coercing produced spurious (0, 0) points that distorted the
 * plot. Uses the same NULLIF-style {@link toFiniteNumber} as the aggregators so
 * a row missing either axis is excluded entirely.
 */
export function mapDatasetToScatter(
  rows: Record<string, unknown>[],
  xField: string,
  yField: string,
): { name: string; x: number; y: number }[] {
  const points: { name: string; x: number; y: number }[] = [];
  rows.forEach((row, i) => {
    const x = toFiniteNumber(row[xField]);
    const y = toFiniteNumber(row[yField]);
    if (x === null || y === null) return;
    points.push({ name: String(row[xField] ?? i), x, y });
  });
  return points;
}

// ─── Filter application ──────────────────────────────────────────────────────

export const CROSS_OBJECT_FIELDS = new Set([
  "hubspot_owner_id",
  "createdate",
  "hs_lastmodifieddate",
  "hs_object_id",
  "notes_last_updated",
]);

/** Known fields for each CRM object type — used for auto-matching filters. */
export const OBJECT_TYPE_FIELDS: Record<string, Set<string>> = {
  deals: new Set([
    "dealstage", "pipeline", "hubspot_owner_id", "hs_forecast_category",
    "deal_currency_code", "hs_deal_type", "closedate", "createdate",
    "amount", "hs_arr", "hs_mrr", "hs_closed_won_date",
    "hs_lastmodifieddate", "notes_last_updated",
  ]),
  contacts: new Set([
    "hubspot_owner_id", "hs_lead_status", "lifecyclestage", "country",
    "industry", "createdate", "hs_lastmodifieddate", "notes_last_updated",
  ]),
  companies: new Set([
    "hubspot_owner_id", "industry", "lifecyclestage", "country",
    "annualrevenue", "createdate", "hs_lastmodifieddate", "notes_last_updated",
  ]),
  tickets: new Set([
    "hs_pipeline_stage", "hubspot_owner_id", "hs_ticket_priority",
    "createdate", "hs_lastmodifieddate", "notes_last_updated",
  ]),
};

/** Check if a filter field applies to a widget via auto-matching. */
export function filterAppliesToWidget(
  filterField: string,
  filterObjectType: string,
  widget: DatasetWidgetShape,
): boolean {
  // Cross-object fields match ANY widget regardless of object type
  if (CROSS_OBJECT_FIELDS.has(filterField)) return true;

  // For builtin widgets: check if the field exists on the widget's object type
  if (widget.dataSource !== "dataset" && widget.objectType) {
    const widgetFields = OBJECT_TYPE_FIELDS[widget.objectType];
    if (widgetFields?.has(filterField)) return true;
    // Same object type means all fields match
    if (widget.objectType === filterObjectType) return true;
  }

  // For dataset widgets: field name match against known dataset columns
  if (widget.dataSource === "dataset") {
    if (widget.xField === filterField) return true;
    if (widget.yField === filterField) return true;
    if (widget.groupByField === filterField) return true;
  }

  return false;
}

/** Apply dashboard-level filters to dataset rows client-side. */
export function filterDatasetRows(
  rows: Record<string, unknown>[],
  widget: DatasetWidgetShape,
  dashboardFilters: DashboardFilterDef[],
  activeValues: ActiveFilterValues,
): Record<string, unknown>[] {
  if (dashboardFilters.length === 0) return rows;

  const hasExplicit = (widget.connectedFilterIds ?? []).length > 0;
  let filtered = rows;

  for (const df of dashboardFilters) {
    const applies = hasExplicit
      ? widget.connectedFilterIds!.includes(df.id)
      : filterAppliesToWidget(df.field, df.objectType, widget);
    if (!applies) continue;

    const val = activeValues[df.id];
    if (!val) continue;

    if (df.type === "date_range") {
      const v = val as DateRangeValue;
      filtered = filtered.filter((row) => {
        const rv = String(row[df.field] ?? "");
        if (!rv) return true;
        // D-F5: compare date-only so ISO timestamps don't exclude the end day
        // ("2026-07-02T14:00:00Z" > "2026-07-02" lexically). Normalize both sides.
        const rvDay = rv.slice(0, 10);
        if (v.from && rvDay < v.from.slice(0, 10)) return false;
        if (v.to && rvDay > v.to.slice(0, 10)) return false;
        return true;
      });
    } else if (df.type === "category") {
      const v = val as CategoryValue;
      if (v.length > 0) {
        filtered = filtered.filter((row) => {
          // D-F4: a missing column value passes (matches the defensive date/number
          // branches). Only rows that HAVE the column are filtered by membership.
          const cell = row[df.field];
          if (cell === null || cell === undefined) return true;
          return v.includes(String(cell));
        });
      }
    } else if (df.type === "number_range") {
      const v = val as NumberRangeValue;
      filtered = filtered.filter((row) => {
        // A cell with no finite value (null, "", "N/A") is kept, never compared as 0.
        const num = toFiniteNumber(row[df.field]);
        if (num === null) return true;
        if (v.min != null && num < v.min) return false;
        if (v.max != null && num > v.max) return false;
        return true;
      });
    }
  }
  return filtered;
}
