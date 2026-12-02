"use client";

import React, { useState, useEffect, useRef } from "react";
import { resolveFieldLabel } from "@/lib/field-labels";
import { X, Sparkles, BarChart3, Hash, Table, Target, Trophy, TrendingUp, Calculator, Filter, Plus, ChevronDown, ChevronRight, Grid3x3, AlertTriangle } from "lucide-react";
import { fetchJson, FetchJsonError } from "@/lib/fetch-json";
import { FORMULA_PRESETS, parseFormula } from "@/lib/dashboard/formula-engine";
import { Button } from "@/components/ui/button";
import { BarChart } from "@/components/charts/bar-chart";
import { PieChart } from "@/components/charts/pie-chart";
import { MetricCard } from "@/components/charts/metric-card";
import { useDebounce } from "@/hooks/use-debounce";
import {
  checkChartCompatibility,
  autoSelectChartType,
  type ChartType,
  type CompatibilityConfig,
} from "@/lib/dashboard/chart-compatibility";
import { FormattingPanel } from "@/components/dashboard/formatting-panel";
import { aggregateDatasetRows, missingWidgetColumns } from "@/lib/dashboard/dataset-transforms";
import { humanizeEnumValue } from "@/lib/labels/humanize";
import { useOwnerMap } from "@/hooks/use-owner-map";
import { useStageMap } from "@/hooks/use-stage-map";
import type { WidgetFormatting } from "@/lib/dashboard/number-format";

// ─── Types ─────────────────────────────────────────────────────────────────

interface DashboardWidget {
  id: string;
  type: string;
  title: string;
  objectType?: string;
  groupBy?: string;
  aggregation?: string;
  dataSource?: "builtin" | "dataset";
  datasetId?: string;
  xField?: string;
  yField?: string;
  groupByField?: string;
  dataAggregation?: "sum" | "count" | "count_distinct" | "avg" | "min" | "max";
  dateGranularity?: string;
  formatting?: WidgetFormatting;
  calculatedField?: {
    formula: string;
    aggregations: { name: string; aggregation: string; objectType?: string }[];
  };
  filters?: WidgetFilter[];
  pivotConfig?: {
    rows: string[];
    cols: string[];
    vals: string[];
    aggregatorName: string;
    rendererName: string;
  };
  col: number;
  row: number;
  width: number;
  height: number;
}

interface WidgetFilter {
  id: string;
  field: string;
  op: string;
  value: string;
}

const FILTER_OPERATORS = [
  { value: "eq", label: "equals" },
  { value: "neq", label: "not equals" },
  { value: "contains", label: "contains" },
  { value: "gt", label: "greater than" },
  { value: "gte", label: "≥" },
  { value: "lt", label: "less than" },
  { value: "lte", label: "≤" },
  { value: "in", label: "in (comma-separated)" },
  { value: "not_in", label: "not in (comma-separated)" },
  { value: "is_null", label: "is empty" },
  { value: "is_not_null", label: "is not empty" },
];

const FILTER_FIELDS: Record<string, { value: string; label: string }[]> = {
  deals: [
    { value: "dealstage", label: "Deal Stage" },
    { value: "pipeline", label: "Pipeline" },
    { value: "hubspot_owner_id", label: "Owner" },
    { value: "amount", label: "Amount" },
    { value: "closedate", label: "Close Date" },
    { value: "createdate", label: "Create Date" },
    { value: "hs_is_closed", label: "Is Closed" },
    { value: "hs_is_closed_won", label: "Is Closed Won" },
    { value: "hs_deal_type", label: "Deal Type" },
    { value: "hs_forecast_category", label: "Forecast Category" },
    { value: "deal_currency_code", label: "Currency" },
    { value: "hs_analytics_source", label: "Source" },
    { value: "days_to_close", label: "Days to Close" },
    { value: "hs_lastmodifieddate", label: "Last Modified" },
  ],
  contacts: [
    { value: "hubspot_owner_id", label: "Owner" },
    { value: "lifecyclestage", label: "Lifecycle Stage" },
    { value: "hs_lead_status", label: "Lead Status" },
    { value: "country", label: "Country" },
    { value: "industry", label: "Industry" },
    { value: "createdate", label: "Create Date" },
    { value: "email", label: "Email" },
  ],
  companies: [
    { value: "hubspot_owner_id", label: "Owner" },
    { value: "industry", label: "Industry" },
    { value: "lifecyclestage", label: "Lifecycle Stage" },
    { value: "country", label: "Country" },
    { value: "annualrevenue", label: "Annual Revenue" },
    { value: "domain", label: "Domain" },
  ],
  tickets: [
    { value: "hs_pipeline_stage", label: "Stage" },
    { value: "hubspot_owner_id", label: "Owner" },
    { value: "hs_ticket_priority", label: "Priority" },
    { value: "createdate", label: "Create Date" },
  ],
};

interface WidgetDrawerProps {
  open: boolean;
  onClose: () => void;
  onSave: (widget: DashboardWidget) => void;
  initialWidget?: DashboardWidget;
}

// ─── Data configs ────────────────────────────────────────────────────────────

const WIDGET_TYPES: { type: ChartType; label: string; icon: React.ElementType; description: string }[] = [
  { type: "metric_card", label: "Metric", icon: Hash, description: "Single KPI value" },
  { type: "bar_chart", label: "Bar", icon: BarChart3, description: "Compare categories vertically" },
  { type: "bar_chart_horizontal", label: "H. Bar", icon: BarChart3, description: "Long labels, horizontal bars" },
  { type: "line_chart", label: "Line", icon: TrendingUp, description: "Trends over time" },
  { type: "area_chart", label: "Area", icon: TrendingUp, description: "Filled area trend" },
  { type: "pie_chart", label: "Pie", icon: Target, description: "Part-to-whole, ≤ 7 slices" },
  { type: "stacked_bar", label: "Stacked", icon: BarChart3, description: "Stacked bar by category" },
  { type: "scatter", label: "Scatter", icon: Sparkles, description: "Correlation between two measures" },
  { type: "funnel", label: "Funnel", icon: Trophy, description: "Ordered stage conversion" },
  { type: "data_table", label: "Table", icon: Table, description: "Sortable rows and columns" },
  { type: "pivot_table", label: "Pivot", icon: Grid3x3, description: "Drag fields to rows/columns/values" },
  { type: "leaderboard", label: "Rank", icon: Trophy, description: "Top N ranked" },
];

const WIDGET_DEFAULT_SIZES: Record<string, { w: number; h: number }> = {
  metric_card: { w: 3, h: 2 },
  bar_chart: { w: 6, h: 4 },
  bar_chart_horizontal: { w: 6, h: 5 },
  line_chart: { w: 6, h: 4 },
  area_chart: { w: 6, h: 4 },
  pie_chart: { w: 6, h: 4 },
  stacked_bar: { w: 8, h: 4 },
  scatter: { w: 6, h: 4 },
  funnel: { w: 6, h: 4 },
  data_table: { w: 12, h: 5 },
  pivot_table: { w: 12, h: 6 },
  leaderboard: { w: 4, h: 5 },
};

const GROUP_BY_KEYS: Record<string, string[]> = {
  deals: ["dealstage", "pipeline", "hubspot_owner_id", "hs_forecast_category", "deal_currency_code", "hs_deal_type", "closedate"],
  contacts: ["hubspot_owner_id", "hs_lead_status", "lifecyclestage", "country", "industry"],
  companies: ["hubspot_owner_id", "industry", "lifecyclestage", "country"],
  tickets: ["hs_pipeline_stage", "hubspot_owner_id", "hs_ticket_priority"],
};
const GROUP_BY_OPTIONS: Record<string, { value: string; label: string }[]> = Object.fromEntries(
  Object.entries(GROUP_BY_KEYS).map(([objType, keys]) => [
    objType,
    keys.map((k) => ({ value: k, label: resolveFieldLabel(k) })),
  ])
);

const DATE_GROUP_FIELDS = new Set([
  "closedate", "createdate", "hs_closed_won_date", "hs_lastmodifieddate", "notes_last_updated",
]);

const DATE_GRANULARITY_OPTIONS = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "quarter", label: "Quarter" },
  { value: "year", label: "Year" },
];

const AGGREGATION_OPTIONS: Record<string, { value: string; label: string }[]> = {
  deals: [
    { value: "count", label: "Count (# of deals)" },
    { value: "count_distinct:hubspot_owner_id", label: "Count Unique (Owners)" },
    { value: "count_distinct:dealstage", label: "Count Unique (Stages)" },
    { value: "sum:amount", label: "Sum of Amount" },
    { value: "sum:hs_arr", label: "Sum of ARR" },
    { value: "sum:hs_mrr", label: "Sum of MRR" },
    { value: "avg:amount", label: "Average Amount" },
    { value: "avg:hs_arr", label: "Average ARR" },
  ],
  contacts: [
    { value: "count", label: "Count (# of contacts)" },
    { value: "count_distinct:hubspot_owner_id", label: "Count Unique (Owners)" },
  ],
  companies: [
    { value: "count", label: "Count (# of companies)" },
    { value: "count_distinct:hubspot_owner_id", label: "Count Unique (Owners)" },
    { value: "sum:annualrevenue", label: "Sum of Annual Revenue" },
  ],
  tickets: [
    { value: "count", label: "Count (# of tickets)" },
  ],
};

// ─── Title auto-suggest ───────────────────────────────────────────────────────

function fieldLabel(field: string): string {
  const map: Record<string, string> = {
    dealstage: "Stage", pipeline: "Pipeline", hubspot_owner_id: "Owner",
    hs_forecast_category: "Forecast Category", deal_currency_code: "Currency",
    hs_deal_type: "Deal Type", closedate: "Close Date", createdate: "Create Date",
    hs_lead_status: "Lead Status", lifecyclestage: "Lifecycle Stage",
    country: "Country", industry: "Industry", hs_pipeline_stage: "Stage",
    hs_ticket_priority: "Priority", amount: "Amount", hs_arr: "ARR", hs_mrr: "MRR",
    annualrevenue: "Annual Revenue",
  };
  return map[field] || field.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function buildTitleSuggestion(
  dataSource: "builtin" | "dataset",
  objectType: string,
  groupBy: string,
  aggregation: string,
  granularity: string,
): string | null {
  if (dataSource === "dataset") return null;
  if (!aggregation) return null;

  let aggLabel = "Value";
  if (aggregation === "count") {
    const objMap: Record<string, string> = { deals: "Deal", contacts: "Contact", companies: "Company", tickets: "Ticket" };
    aggLabel = `${objMap[objectType] || objectType} Count`;
  } else if (aggregation.startsWith("count_distinct:")) {
    aggLabel = `Unique ${fieldLabel(aggregation.split(":")[1])}`;
  } else if (aggregation.startsWith("sum:")) {
    aggLabel = `Total ${fieldLabel(aggregation.split(":")[1])}`;
  } else if (aggregation.startsWith("avg:")) {
    aggLabel = `Avg ${fieldLabel(aggregation.split(":")[1])}`;
  }

  const groupLabel = groupBy
    ? ` by ${fieldLabel(groupBy)}${granularity ? ` (${granularity.charAt(0).toUpperCase() + granularity.slice(1)})` : ""}`
    : "";

  return `${aggLabel}${groupLabel}`;
}

// ─── Preview helpers ──────────────────────────────────────────────────────────

function PreviewSkeleton({ chartType }: { chartType: string }) {
  if (chartType === "pie_chart" || chartType === "donut") {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="h-28 w-28 rounded-full bg-skeleton animate-pulse" />
      </div>
    );
  }
  if (chartType === "metric_card") {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-2">
        <div className="h-10 w-24 rounded bg-skeleton animate-pulse" />
        <div className="h-3 w-16 rounded bg-skeleton animate-pulse" />
      </div>
    );
  }
  // Bar chart default
  return (
    <div className="flex items-end gap-1.5 px-4 pb-4 pt-6 h-full">
      {[60, 85, 45, 100, 70, 55, 90].map((h, i) => (
        <div
          key={i}
          className="flex-1 rounded-t bg-skeleton animate-pulse"
          style={{ height: `${h}%` }}
        />
      ))}
    </div>
  );
}

interface PreviewConfig {
  dataSource: "builtin" | "dataset";
  objectType: string;
  groupBy: string;
  aggregation: string;
  dateGranularity: string;
  datasetId: string;
  xField: string;
  yField: string;
  dataAggregation: string;
}

function PreviewPanel({ config, chartType }: { config: PreviewConfig; chartType: string }) {
  const [previewData, setPreviewData] = useState<{ name: string; value: number }[]>([]);
  const [state, setState] = useState<"idle" | "loading" | "ready" | "empty" | "error">("idle");
  const [errorMessage, setErrorMessage] = useState<string>("");
  const { resolveOwner } = useOwnerMap();
  const { resolveStage } = useStageMap();

  const debouncedConfig = useDebounce(config, 500);

  // resolve the grouped field's raw IDs/enums to labels for the preview,
  // matching how the rendered widget resolves them (owner → name, stage id →
  // stage label, CONSTANT_CASE enum → readable text).
  const resolveLabel = (field: string, raw: string): string => {
    if (field.includes("owner") || field === "hubspot_owner_id") return resolveOwner(raw);
    if (field.includes("dealstage") || field.includes("pipeline_stage")) return resolveStage(raw);
    return humanizeEnumValue(raw);
  };

  useEffect(() => {
    const isConfigured = debouncedConfig.dataSource === "dataset"
      ? !!debouncedConfig.datasetId && !!debouncedConfig.xField
      : !!debouncedConfig.objectType && !!debouncedConfig.aggregation;

    if (!isConfigured) {
      setState("idle");
      setPreviewData([]);
      return;
    }

    setState("loading");

    // Error ≠ empty (D-F11): a failed preview fetch reports the failure instead
    // of masquerading as "No data returned".
    const handleError = (e: unknown) => {
      setPreviewData([]);
      setErrorMessage(
        e instanceof FetchJsonError
          ? e.code === "dataset_deleted"
            ? "This dataset was deleted — re-run its recipe or pick another dataset."
            : e.message
          : "Could not reach the server."
      );
      setState("error");
    };

    if (debouncedConfig.dataSource === "builtin") {
      const params = new URLSearchParams({
        objectType: debouncedConfig.objectType,
        aggregation: debouncedConfig.aggregation,
        limit: "10",
      });
      if (debouncedConfig.groupBy) params.set("groupBy", debouncedConfig.groupBy);
      if (debouncedConfig.dateGranularity) params.set("dateGranularity", debouncedConfig.dateGranularity);

      fetchJson<{ data?: { group: unknown; value: unknown }[] }>(`/api/crm/query?${params}`)
        .then((d) => {
          const gb = debouncedConfig.groupBy;
          const rows = (d.data || []).map((r: { group: unknown; value: unknown }) => ({
            name: gb ? resolveLabel(gb, String(r.group ?? "Unknown")) : String(r.group ?? "Unknown"),
            value: Number(r.value ?? 0),
          }));
          setPreviewData(rows);
          setState(rows.length === 0 ? "empty" : "ready");
        })
        .catch(handleError);
    } else {
      // Dataset source: fetch dataset and aggregate
      fetchJson<{ dataset?: { data?: unknown } }>(`/api/recipes/datasets/${debouncedConfig.datasetId}`)
        .then((d) => {
          const rows: Record<string, unknown>[] = Array.isArray(d.dataset?.data) ? d.dataset.data as Record<string, unknown>[] : [];
          if (rows.length === 0 || !debouncedConfig.xField) {
            setPreviewData([]);
            setState("empty");
            return;
          }
          // D-F3/D-F20: preview MUST use the same aggregation the saved widget
          // renders with — real yField, shared function, sorted before slicing.
          const agg = debouncedConfig.dataAggregation || "count";
          const aggregated = aggregateDatasetRows(
            rows,
            debouncedConfig.xField,
            debouncedConfig.yField,
            agg,
            debouncedConfig.dateGranularity || undefined,
          ).slice(0, 10);
          // Date groupings are already formatted labels; only resolve IDs/enums.
          const result = debouncedConfig.dateGranularity
            ? aggregated
            : aggregated.map((r) => ({
                ...r,
                name: resolveLabel(debouncedConfig.xField, r.name),
              }));
          setPreviewData(result);
          setState(result.length === 0 ? "empty" : "ready");
        })
        .catch(handleError);
    }
    // resolveLabel closes over the owner/stage maps; re-running only on
    // debouncedConfig is intentional — the maps are module-cached and stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedConfig]);

  return (
    <div className="rounded-lg border border-border bg-background-secondary overflow-hidden" style={{ height: 180 }}>
      {state === "idle" && (
        <div className="flex items-center justify-center h-full">
          <p className="text-xs text-foreground-muted text-center px-4">
            Configure the fields above to see a preview
          </p>
        </div>
      )}
      {state === "loading" && <PreviewSkeleton chartType={chartType} />}
      {state === "empty" && (
        <div className="flex flex-col items-center justify-center h-full gap-2">
          <BarChart3 className="h-6 w-6 text-foreground-muted" />
          <p className="text-xs text-foreground-muted">No data returned</p>
        </div>
      )}
      {state === "error" && (
        <div className="flex flex-col items-center justify-center h-full gap-2 px-4">
          <AlertTriangle className="h-5 w-5 text-danger" />
          <p className="text-xs text-foreground-secondary text-center">
            Preview failed to load: {errorMessage}
          </p>
        </div>
      )}
      {state === "ready" && previewData.length > 0 && (
        chartType === "pie_chart" ? (
          <PieChart data={previewData} height={176} donut />
        ) : chartType === "metric_card" ? (
          <MetricCard
            title=""
            value={previewData.reduce((s, d) => s + d.value, 0).toLocaleString()}
            loading={false}
          />
        ) : (
          <BarChart data={previewData} height={176} />
        )
      )}
    </div>
  );
}

// ─── Drawer component ─────────────────────────────────────────────────────────

const INPUT_CLASS =
  "w-full rounded-lg border border-border bg-background-secondary px-3 py-2 text-sm text-foreground placeholder:text-foreground-muted focus:border-accent focus:ring-1 focus:ring-ring outline-none";
const LABEL_CLASS = "text-xs font-medium text-foreground-secondary mb-1 block";

// D-F19: a dataset is selected but has no rows (so no columns to pick). Never
// degrade the column selects to free-text with the wrong "Select a dataset
// first" placeholder — explain why the columns are unavailable instead.
const EMPTY_COLUMNS_MSG = "This dataset has no rows yet — run its recipe to populate columns.";
const EMPTY_COLUMNS_CLASS =
  "rounded-lg border border-border bg-background-secondary px-3 py-2 text-xs text-foreground-secondary";

export function WidgetDrawer({ open, onClose, onSave, initialWidget }: WidgetDrawerProps) {
  // Configuration state
  const [widgetType, setWidgetType] = useState(initialWidget?.type ?? "bar_chart");
  const [title, setTitle] = useState(initialWidget?.title ?? "");
  const [dataSource, setDataSource] = useState<"builtin" | "dataset">(initialWidget?.dataSource ?? "builtin");
  const [objectType, setObjectType] = useState(initialWidget?.objectType ?? "deals");
  const [groupBy, setGroupBy] = useState(initialWidget?.groupBy ?? "dealstage");
  const [aggregation, setAggregation] = useState(initialWidget?.aggregation ?? "sum:amount");
  const [dateGranularity, setDateGranularity] = useState(initialWidget?.dateGranularity ?? "");
  const [datasetId, setDatasetId] = useState(initialWidget?.datasetId ?? "");
  const [xField, setXField] = useState(initialWidget?.xField ?? "");
  const [yField, setYField] = useState(initialWidget?.yField ?? "");
  const [groupByField, setGroupByField] = useState(initialWidget?.groupByField ?? "");
  const [dataAggregation, setDataAggregation] = useState<"sum" | "count" | "count_distinct" | "avg" | "min" | "max">(initialWidget?.dataAggregation ?? "sum");
  const [formatting, setFormatting] = useState<WidgetFormatting>(initialWidget?.formatting ?? {});
  const [useCalculatedField, setUseCalculatedField] = useState(!!initialWidget?.calculatedField);
  const [calcFormula, setCalcFormula] = useState(initialWidget?.calculatedField?.formula ?? "");
  const [calcAggregations, setCalcAggregations] = useState<{ name: string; aggregation: string; objectType?: string }[]>(
    initialWidget?.calculatedField?.aggregations ?? [],
  );
  const [formulaError, setFormulaError] = useState<string | null>(null);
  const [availableDatasets, setAvailableDatasets] = useState<{ id: string; recipeName: string; rowCount: number }[]>([]);
  const [datasetsError, setDatasetsError] = useState<string | null>(null);
  const [datasetsRetryKey, setDatasetsRetryKey] = useState(0);
  const [datasetColumns, setDatasetColumns] = useState<string[]>([]);
  const [datasetColumnsLoading, setDatasetColumnsLoading] = useState(false);
  const [datasetColumnsError, setDatasetColumnsError] = useState<string | null>(null);
  const [widgetFilters, setWidgetFilters] = useState<WidgetFilter[]>(initialWidget?.filters ?? []);
  const [filtersExpanded, setFiltersExpanded] = useState(false);
  const [saveAttempted, setSaveAttempted] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);

  // Reset / pre-fill when drawer opens
  useEffect(() => {
    if (open) {
      if (initialWidget) {
        setWidgetType(initialWidget.type);
        setTitle(initialWidget.title);
        setDataSource(initialWidget.dataSource ?? "builtin");
        setObjectType(initialWidget.objectType ?? "deals");
        setGroupBy(initialWidget.groupBy ?? "dealstage");
        setAggregation(initialWidget.aggregation ?? "sum:amount");
        setDateGranularity(initialWidget.dateGranularity ?? "");
        setDatasetId(initialWidget.datasetId ?? "");
        setXField(initialWidget.xField ?? "");
        setYField(initialWidget.yField ?? "");
        setGroupByField(initialWidget.groupByField ?? "");
        setDataAggregation(initialWidget.dataAggregation ?? "sum");
        setFormatting(initialWidget.formatting ?? {});
        setUseCalculatedField(!!initialWidget.calculatedField);
        setCalcFormula(initialWidget.calculatedField?.formula ?? "");
        setCalcAggregations(initialWidget.calculatedField?.aggregations ?? []);
        setFormulaError(null);
        setWidgetFilters(initialWidget.filters ?? []);
        setFiltersExpanded((initialWidget.filters ?? []).length > 0);
      }
      setSaveAttempted(false);
      // Auto-focus title after transition
      setTimeout(() => titleRef.current?.focus(), 50);
    }
  }, [open, initialWidget]);

  // Load datasets list when drawer opens. Error ≠ empty (D-F11): a failed
  // fetch must not render as "No datasets yet".
  useEffect(() => {
    if (!open) return;
    setDatasetsError(null);
    fetchJson<{ datasets?: { id: string; recipeName: string; rowCount: number }[] }>("/api/recipes/datasets")
      .then((d) => setAvailableDatasets(
        (d.datasets || []).map((ds: { id: string; recipeName: string; rowCount: number }) => ({
          id: ds.id, recipeName: ds.recipeName, rowCount: ds.rowCount,
        }))
      ))
      .catch((e: unknown) => {
        setAvailableDatasets([]);
        setDatasetsError(
          e instanceof FetchJsonError
            ? `Failed to load datasets: ${e.message}`
            : "Could not reach the server. Check your connection and try again."
        );
      });
  }, [open, datasetsRetryKey]);

  // Load dataset columns when datasetId changes
  useEffect(() => {
    if (!datasetId) { setDatasetColumns([]); setDatasetColumnsError(null); return; }
    setDatasetColumnsLoading(true);
    setDatasetColumnsError(null);
    // Clear stale columns from a previously-selected dataset so the selects
    // don't show the wrong dataset's fields while the new one loads.
    setDatasetColumns([]);
    // /meta returns the first row's keys without the rows.
    fetchJson<{ dataset?: { columns?: unknown } }>(`/api/recipes/datasets/${datasetId}/meta`)
      .then((d) => {
        const cols = Array.isArray(d.dataset?.columns) ? d.dataset.columns.map(String) : [];
        setDatasetColumns(cols);
        if (cols.length > 0 && !xField) setXField(cols[0] ?? "");
      })
      .catch((e: unknown) => {
        setDatasetColumns([]);
        setDatasetColumnsError(
          e instanceof FetchJsonError
            ? e.code === "dataset_deleted"
              ? "This dataset was deleted — re-run its recipe or pick another dataset."
              : `Failed to load dataset columns: ${e.message}`
            : "Could not reach the server. Check your connection and try again."
        );
      })
      .finally(() => setDatasetColumnsLoading(false));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [datasetId]);

  // Validate formula on change
  useEffect(() => {
    if (!useCalculatedField || !calcFormula.trim()) { setFormulaError(null); return; }
    try {
      parseFormula(calcFormula);
      setFormulaError(null);
    } catch (e) {
      setFormulaError(e instanceof Error ? e.message : "Invalid formula");
    }
  }, [calcFormula, useCalculatedField]);

  // Title auto-suggest
  const suggestion = buildTitleSuggestion(dataSource, objectType, groupBy, aggregation, dateGranularity);

  // Compatibility config for chart type grid
  const groupByFieldType: CompatibilityConfig["groupByFieldType"] = !groupBy
    ? null
    : DATE_GROUP_FIELDS.has(groupBy)
      ? "date"
      : "string";
  const compatibilityConfig: CompatibilityConfig = {
    groupByField: groupBy || null,
    groupByFieldType,
    aggregationCount: aggregation ? 1 : 0,
  };

  // Auto-select chart type when groupby/aggregation changes (only for builtin source, no manual override)
  const [userSelectedType, setUserSelectedType] = useState<ChartType | null>(null);
  useEffect(() => {
    if (dataSource !== "builtin") return;
    const auto = autoSelectChartType(compatibilityConfig);
    // Only auto-select if user hasn't manually picked a different compatible type
    if (!userSelectedType) {
      setWidgetType(auto);
    } else {
      // If current type is now incompatible, override
      const { compatible } = checkChartCompatibility(widgetType as ChartType, compatibilityConfig);
      if (!compatible) {
        setUserSelectedType(null);
        setWidgetType(auto);
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupBy, aggregation, dataSource]);

  function handleObjectTypeChange(val: string) {
    setObjectType(val);
    const groupOpts = GROUP_BY_OPTIONS[val] || [];
    if (groupOpts.length > 0) setGroupBy(groupOpts[0].value);
    const aggOpts = AGGREGATION_OPTIONS[val] || [];
    if (aggOpts.length > 0) setAggregation(aggOpts[0].value);
  }

  function handleGroupByChange(val: string) {
    setGroupBy(val);
    if (!DATE_GROUP_FIELDS.has(val)) setDateGranularity("");
    else if (!dateGranularity) setDateGranularity("month");
  }

  // a field naming a column the dataset no longer has (its recipe
  // dropped or renamed it) is flagged inline and blocks save. Unknown columns
  // (still loading, or a dataset with no rows) are not treated as missing.
  const staleColumns =
    dataSource === "dataset" && !datasetColumnsLoading
      ? missingWidgetColumns(
          {
            dataSource,
            xField,
            yField,
            groupByField: widgetType === "stacked_bar" ? groupByField : undefined,
            pivotConfig: widgetType === "pivot_table" ? initialWidget?.pivotConfig : undefined,
            filters: widgetFilters,
          },
          datasetColumns
        )
      : [];
  const isStale = (field: string | undefined) => !!field && staleColumns.includes(field);
  const staleMessage = (field: string) =>
    `The column "${field}" is not in this dataset (its recipe may have dropped or renamed it). Pick a current column before saving.`;
  const staleFilterFields = widgetFilters.map((f) => f.field).filter((f) => isStale(f));
  const stalePivotFields =
    widgetType === "pivot_table"
      ? [
          ...(initialWidget?.pivotConfig?.rows ?? []),
          ...(initialWidget?.pivotConfig?.cols ?? []),
          ...(initialWidget?.pivotConfig?.vals ?? []),
        ].filter((f, i, all) => isStale(f) && all.indexOf(f) === i)
      : [];

  // Per-widget-type save validation (D-F17): a dataset widget saved
  // without the fields its renderer needs is a permanent "No data" card.
  // Builtin sources keep their existing behavior (title only).
  function computeValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (!title.trim()) errors.title = "Enter a widget title.";
    if (dataSource === "dataset") {
      if (!datasetId) errors.datasetId = "Select a dataset for this widget.";
      // data_table renders raw rows and pivot_table configures itself by
      // drag-and-drop after adding — neither needs X/Y fields. metric_card is a
      // single-KPI total over all rows (D-F18): it needs Y + aggregation but no X.
      const needsX = !["data_table", "pivot_table", "metric_card"].includes(widgetType);
      // scatter plots raw X/Y pairs and stacked_bar sums Y per series, so both
      // need Y regardless of aggregation; metric_card and grouped charts can
      // count rows without Y but need Y for every other aggregation.
      const needsY =
        widgetType === "scatter" ||
        widgetType === "stacked_bar" ||
        ((needsX || widgetType === "metric_card") && dataAggregation !== "count");
      if (needsX && !xField) errors.xField = "Select an X axis column.";
      if (needsY && !yField) {
        errors.yField =
          dataAggregation === "count"
            ? "Select a Y axis column."
            : `Select a Y axis column — the ${dataAggregation} aggregation needs a value to aggregate.`;
      }
      if (widgetType === "stacked_bar" && !groupByField) {
        errors.groupByField = "Select a series column to stack by.";
      }
      if (isStale(xField)) errors.xField = staleMessage(xField);
      if (isStale(yField)) errors.yField = staleMessage(yField);
      if (widgetType === "stacked_bar" && isStale(groupByField)) {
        errors.groupByField = staleMessage(groupByField);
      }
      if (staleFilterFields.length > 0) {
        errors.filters = `These filters use columns that are not in this dataset: ${staleFilterFields.join(", ")}. Change or remove them before saving.`;
      }
    }
    return errors;
  }

  const validationErrors: Record<string, string> = saveAttempted ? computeValidationErrors() : {};

  function handleSave() {
    if (Object.keys(computeValidationErrors()).length > 0) {
      setSaveAttempted(true);
      return;
    }
    const defaults = WIDGET_DEFAULT_SIZES[widgetType] || { w: 6, h: 4 };
    const widget: DashboardWidget = initialWidget
      ? {
          ...initialWidget,
          type: widgetType,
          title: title.trim(),
          dataSource,
          objectType: dataSource === "builtin" ? objectType : undefined,
          groupBy: dataSource === "builtin" ? groupBy || undefined : undefined,
          aggregation: dataSource === "builtin" ? aggregation || undefined : undefined,
          dateGranularity: dateGranularity || undefined,
          datasetId: dataSource === "dataset" ? datasetId || undefined : undefined,
          xField: dataSource === "dataset" ? xField || undefined : undefined,
          yField: dataSource === "dataset" ? yField || undefined : undefined,
          groupByField: dataSource === "dataset" && widgetType === "stacked_bar" ? groupByField || undefined : undefined,
          dataAggregation: dataSource === "dataset" ? (dataAggregation as DashboardWidget["dataAggregation"]) : undefined,
          formatting: Object.keys(formatting).length > 0 ? formatting : undefined,
          calculatedField: useCalculatedField && calcFormula.trim() && !formulaError
            ? { formula: calcFormula.trim(), aggregations: calcAggregations }
            : undefined,
          filters: widgetFilters.length > 0 ? widgetFilters.filter(f => f.field && f.op) : undefined,
        }
      : {
          id: crypto.randomUUID(),
          type: widgetType,
          title: title.trim(),
          dataSource,
          objectType: dataSource === "builtin" ? objectType : undefined,
          groupBy: dataSource === "builtin" ? groupBy || undefined : undefined,
          aggregation: dataSource === "builtin" ? aggregation || undefined : undefined,
          dateGranularity: dateGranularity || undefined,
          datasetId: dataSource === "dataset" ? datasetId || undefined : undefined,
          xField: dataSource === "dataset" ? xField || undefined : undefined,
          yField: dataSource === "dataset" ? yField || undefined : undefined,
          groupByField: dataSource === "dataset" && widgetType === "stacked_bar" ? groupByField || undefined : undefined,
          dataAggregation: dataSource === "dataset" ? (dataAggregation as DashboardWidget["dataAggregation"]) : undefined,
          formatting: Object.keys(formatting).length > 0 ? formatting : undefined,
          calculatedField: useCalculatedField && calcFormula.trim() && !formulaError
            ? { formula: calcFormula.trim(), aggregations: calcAggregations }
            : undefined,
          filters: widgetFilters.length > 0 ? widgetFilters.filter(f => f.field && f.op) : undefined,
          col: 0,
          row: Infinity,
          width: defaults.w,
          height: defaults.h,
        };
    onSave(widget);
  }

  const previewConfig: PreviewConfig = {
    dataSource, objectType, groupBy, aggregation, dateGranularity, datasetId, xField, yField, dataAggregation,
  };

  return (
    <>
      {/* Backdrop */}
      <div
        className={`fixed inset-0 bg-black/40 z-40 transition-opacity duration-300 ${open ? "opacity-100 pointer-events-auto" : "opacity-0 pointer-events-none"}`}
        onClick={onClose}
      />

      {/* Drawer */}
      <div
        className={`fixed right-0 top-0 h-full w-[420px] bg-surface border-l border-border z-50
          shadow-xl flex flex-col transition-transform duration-300 ease-in-out
          ${open ? "translate-x-0" : "translate-x-full"}`}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-border shrink-0">
          <h2 className="text-sm font-semibold text-foreground">
            {initialWidget ? "Edit Widget" : "Add Widget"}
          </h2>
          <button
            onClick={onClose}
            className="rounded-md p-1 hover:bg-surface-hover text-foreground-muted hover:text-foreground transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable body */}
        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-5">
          {/* Title field */}
          <div>
            <label className={LABEL_CLASS}>Widget Title *</label>
            <input
              ref={titleRef}
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Enter a title for this widget..."
              className={INPUT_CLASS}
            />
            {validationErrors.title && (
              <p className="mt-1 text-xs text-danger">{validationErrors.title}</p>
            )}
            {suggestion && !title && (
              <button
                onClick={() => setTitle(suggestion)}
                className="mt-1.5 text-xs text-accent hover:underline flex items-center gap-1"
              >
                <Sparkles className="h-3 w-3" />
                Suggest: &ldquo;{suggestion}&rdquo;
              </button>
            )}
          </div>

          {/* Chart type grid */}
          <div>
            <label className={LABEL_CLASS}>Chart Type</label>
            <div className="grid grid-cols-3 gap-1.5">
              {WIDGET_TYPES.map((wt) => {
                const Icon = wt.icon;
                const { compatible, reason } = dataSource === "builtin"
                  ? checkChartCompatibility(wt.type, compatibilityConfig)
                  : { compatible: true, reason: undefined };
                const isSelected = widgetType === wt.type;
                const autoType = dataSource === "builtin" ? autoSelectChartType(compatibilityConfig) : null;
                const isAuto = wt.type === autoType && !userSelectedType;
                return (
                  <div
                    key={wt.type}
                    title={!compatible ? reason : wt.description}
                    onClick={() => {
                      if (!compatible) return;
                      setWidgetType(wt.type);
                      setUserSelectedType(wt.type);
                    }}
                    className={`relative flex flex-col items-center gap-1 rounded-lg border px-2 py-2.5 text-xs font-medium transition-colors select-none
                      ${isSelected
                        ? "border-accent bg-accent-muted text-accent"
                        : compatible
                          ? "border-border bg-background-secondary text-foreground-secondary hover:border-accent-muted hover:text-foreground cursor-pointer"
                          : "border-border bg-background-secondary text-foreground-secondary opacity-50 cursor-not-allowed"
                      }`}
                  >
                    {isAuto && (
                      <span className="absolute top-0.5 right-0.5 text-[8px] font-bold text-accent bg-accent-muted rounded px-0.5 leading-tight">
                        Auto
                      </span>
                    )}
                    <Icon className="h-4 w-4" />
                    {wt.label}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Data Source toggle */}
          <div>
            <label className={LABEL_CLASS}>Data Source</label>
            <div className="flex rounded-lg border border-border bg-background-secondary p-0.5">
              {(["builtin", "dataset"] as const).map((src) => (
                <button
                  key={src}
                  onClick={() => {
                    setDataSource(src);
                    if (src === "dataset") { setXField(""); setYField(""); setGroupByField(""); setDatasetColumns([]); setDatasetId(""); }
                  }}
                  className={`flex-1 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors
                    ${dataSource === src ? "bg-surface text-foreground shadow-sm" : "text-foreground-secondary hover:text-foreground"}`}
                >
                  {src === "builtin" ? "Built-in CRM" : "Dataset"}
                </button>
              ))}
            </div>
          </div>

          {/* Built-in CRM config */}
          {dataSource === "builtin" && (
            <div className="space-y-3">
              <div>
                <label className={LABEL_CLASS}>Object Type</label>
                <select value={objectType} onChange={(e) => handleObjectTypeChange(e.target.value)} className={INPUT_CLASS}>
                  <option value="deals">Deals</option>
                  <option value="contacts">Contacts</option>
                  <option value="companies">Companies</option>
                  <option value="tickets">Tickets</option>
                </select>
              </div>
              <div>
                <label className={LABEL_CLASS}>Group By</label>
                <select value={groupBy} onChange={(e) => handleGroupByChange(e.target.value)} className={INPUT_CLASS}>
                  {(GROUP_BY_OPTIONS[objectType] || []).map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className={LABEL_CLASS}>Aggregation</label>
                <select value={aggregation} onChange={(e) => setAggregation(e.target.value)} className={INPUT_CLASS}>
                  {(AGGREGATION_OPTIONS[objectType] || []).map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </div>
              {DATE_GROUP_FIELDS.has(groupBy) && (
                <div>
                  <label className={LABEL_CLASS}>Date Granularity</label>
                  <select value={dateGranularity || "month"} onChange={(e) => setDateGranularity(e.target.value)} className={INPUT_CLASS}>
                    {DATE_GRANULARITY_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}

          {/* Dataset config */}
          {dataSource === "dataset" && (
            <div className="space-y-3">
              {datasetsError ? (
                <div className="rounded-lg border border-danger/40 bg-danger-muted px-4 py-3 text-xs text-foreground space-y-2">
                  <p className="flex items-center gap-1.5">
                    <AlertTriangle className="h-3.5 w-3.5 text-danger shrink-0" />
                    {datasetsError}
                  </p>
                  <button
                    onClick={() => setDatasetsRetryKey((k) => k + 1)}
                    className="text-accent underline-offset-4 hover:underline"
                  >
                    Retry
                  </button>
                </div>
              ) : availableDatasets.length === 0 ? (
                <div className="rounded-lg border border-border bg-background-secondary px-4 py-3 text-xs text-foreground-secondary">
                  No datasets yet — run a recipe first.{" "}
                  <a href="/recipes" className="text-accent underline-offset-4 hover:underline">Run a recipe →</a>
                </div>
              ) : (
                <>
                  <div>
                    <label className={LABEL_CLASS}>Dataset</label>
                    <select value={datasetId} onChange={(e) => setDatasetId(e.target.value)} className={INPUT_CLASS}>
                      <option value="">Select a dataset…</option>
                      {availableDatasets.map((ds) => (
                        <option key={ds.id} value={ds.id}>
                          {ds.recipeName} ({ds.rowCount.toLocaleString()} rows)
                        </option>
                      ))}
                    </select>
                    {validationErrors.datasetId && (
                      <p className="mt-1 text-xs text-danger">{validationErrors.datasetId}</p>
                    )}
                    {datasetColumnsError && (
                      <p className="mt-1 text-xs text-danger flex items-center gap-1">
                        <AlertTriangle className="h-3 w-3 shrink-0" />
                        {datasetColumnsError}
                      </p>
                    )}
                    {stalePivotFields.length > 0 && (
                      <p className="mt-1 text-xs text-danger flex items-start gap-1">
                        <AlertTriangle className="h-3 w-3 shrink-0 mt-0.5" />
                        The pivot uses columns that are not in this dataset: {stalePivotFields.join(", ")}. Drag current columns into the pivot after saving.
                      </p>
                    )}
                  </div>
                  <div>
                    <label className={LABEL_CLASS}>Aggregation</label>
                    <select value={dataAggregation} onChange={(e) => setDataAggregation(e.target.value as "sum" | "count" | "count_distinct" | "avg" | "min" | "max")} className={INPUT_CLASS}>
                      <option value="sum">Sum</option>
                      <option value="count">Count</option>
                      <option value="count_distinct">Count Unique</option>
                      <option value="avg">Average</option>
                      <option value="min">Min</option>
                      <option value="max">Max</option>
                    </select>
                  </div>
                  <div>
                    <label className={LABEL_CLASS}>X Axis (Category)</label>
                    {datasetColumnsLoading ? (
                      <div className="h-9 rounded-lg border border-border bg-background-secondary animate-pulse" />
                    ) : datasetColumns.length > 0 ? (
                      <select value={xField} onChange={(e) => setXField(e.target.value)} className={INPUT_CLASS}>
                        <option value="">Select column…</option>
                        {isStale(xField) && <option value={xField}>{xField} (not in this dataset)</option>}
                        {datasetColumns.map((col) => <option key={col} value={col}>{col}</option>)}
                      </select>
                    ) : datasetId ? (
                      <p className={EMPTY_COLUMNS_CLASS}>{EMPTY_COLUMNS_MSG}</p>
                    ) : (
                      <input type="text" value={xField} readOnly className={INPUT_CLASS} placeholder="Select a dataset first" disabled />
                    )}
                    {(validationErrors.xField || isStale(xField)) && (
                      <p className="mt-1 text-xs text-danger">{validationErrors.xField ?? staleMessage(xField)}</p>
                    )}
                  </div>
                  <div>
                    <label className={LABEL_CLASS}>Y Axis (Value)</label>
                    {datasetColumnsLoading ? (
                      <div className="h-9 rounded-lg border border-border bg-background-secondary animate-pulse" />
                    ) : datasetColumns.length > 0 ? (
                      <select value={yField} onChange={(e) => setYField(e.target.value)} className={INPUT_CLASS}>
                        <option value="">Select column…</option>
                        {isStale(yField) && <option value={yField}>{yField} (not in this dataset)</option>}
                        {datasetColumns.map((col) => <option key={col} value={col}>{col}</option>)}
                      </select>
                    ) : datasetId ? (
                      <p className={EMPTY_COLUMNS_CLASS}>{EMPTY_COLUMNS_MSG}</p>
                    ) : (
                      <input type="text" value={yField} readOnly className={INPUT_CLASS} placeholder="Select a dataset first" disabled />
                    )}
                    {(validationErrors.yField || isStale(yField)) && (
                      <p className="mt-1 text-xs text-danger">{validationErrors.yField ?? staleMessage(yField)}</p>
                    )}
                  </div>
                  {widgetType === "stacked_bar" && (
                    <div>
                      <label className={LABEL_CLASS}>Group By (Series)</label>
                      {datasetColumnsLoading ? (
                        <div className="h-9 rounded-lg border border-border bg-background-secondary animate-pulse" />
                      ) : datasetColumns.length > 0 ? (
                        <select value={groupByField} onChange={(e) => setGroupByField(e.target.value)} className={INPUT_CLASS}>
                          <option value="">Select column…</option>
                          {isStale(groupByField) && <option value={groupByField}>{groupByField} (not in this dataset)</option>}
                          {datasetColumns.map((col) => <option key={col} value={col}>{col}</option>)}
                        </select>
                      ) : datasetId ? (
                        <p className={EMPTY_COLUMNS_CLASS}>{EMPTY_COLUMNS_MSG}</p>
                      ) : (
                        <input type="text" value={groupByField} readOnly className={INPUT_CLASS} placeholder="Select a dataset first" disabled />
                      )}
                      {(validationErrors.groupByField || isStale(groupByField)) && (
                        <p className="mt-1 text-xs text-danger">{validationErrors.groupByField ?? staleMessage(groupByField)}</p>
                      )}
                    </div>
                  )}
                  <div>
                    <label className={LABEL_CLASS}>Date Granularity <span className="font-normal text-foreground-muted">(optional)</span></label>
                    <select value={dateGranularity} onChange={(e) => setDateGranularity(e.target.value)} className={INPUT_CLASS}>
                      <option value="">None (exact value)</option>
                      {DATE_GRANULARITY_OPTIONS.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                    </select>
                  </div>
                </>
              )}
            </div>
          )}

          {/* Calculated Field */}
          {dataSource === "builtin" && widgetType === "metric_card" && (
            <div>
              <div className="flex items-center justify-between mb-2">
                <label className={LABEL_CLASS + " mb-0 flex items-center gap-1.5"}>
                  <Calculator className="h-3.5 w-3.5" /> Calculated Field
                </label>
                <button
                  onClick={() => setUseCalculatedField(!useCalculatedField)}
                  className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${useCalculatedField ? "bg-accent" : "bg-background-tertiary"}`}
                >
                  <span className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${useCalculatedField ? "translate-x-4.5" : "translate-x-0.5"}`} />
                </button>
              </div>
              {useCalculatedField && (
                <div className="space-y-3 rounded-lg border border-border bg-background-secondary p-3">
                  {/* Preset selector */}
                  <div>
                    <label className={LABEL_CLASS}>Preset Formula</label>
                    <select
                      className={INPUT_CLASS}
                      value=""
                      onChange={(e) => {
                        const preset = FORMULA_PRESETS.find((p) => p.id === e.target.value);
                        if (preset) {
                          setCalcFormula(preset.formula);
                          if (!title) setTitle(preset.name);
                        }
                      }}
                    >
                      <option value="">Select a preset...</option>
                      {FORMULA_PRESETS.map((p) => (
                        <option key={p.id} value={p.id}>{p.name} — {p.description}</option>
                      ))}
                    </select>
                  </div>
                  {/* Formula input */}
                  <div>
                    <label className={LABEL_CLASS}>Formula</label>
                    <textarea
                      value={calcFormula}
                      onChange={(e) => setCalcFormula(e.target.value)}
                      placeholder="e.g., IF([Count] > 0, [Sum of Amount] / [Count], 0)"
                      className={INPUT_CLASS + " font-mono text-xs min-h-[60px] resize-y"}
                      rows={2}
                    />
                    {formulaError && (
                      <p className="mt-1 text-xs text-danger">{formulaError}</p>
                    )}
                    <p className="mt-1 text-[10px] text-foreground-muted">
                      Use [brackets] for references, +−*/ for math, IF/ROUND/ABS/MIN/MAX functions
                    </p>
                  </div>
                  {/* Aggregation inputs */}
                  <div>
                    <div className="flex items-center justify-between">
                      <label className={LABEL_CLASS}>Aggregation Inputs</label>
                      <button
                        onClick={() => setCalcAggregations([...calcAggregations, { name: "", aggregation: "count", objectType }])}
                        className="text-xs text-accent hover:underline"
                      >
                        + Add
                      </button>
                    </div>
                    <div className="space-y-2">
                      {calcAggregations.map((agg, i) => (
                        <div key={i} className="flex gap-1.5 items-center">
                          <input
                            type="text"
                            value={agg.name}
                            onChange={(e) => {
                              const updated = [...calcAggregations];
                              updated[i] = { ...updated[i], name: e.target.value };
                              setCalcAggregations(updated);
                            }}
                            placeholder="Name (e.g., Sum of Amount)"
                            className={INPUT_CLASS + " text-xs flex-1"}
                          />
                          <select
                            value={agg.aggregation}
                            onChange={(e) => {
                              const updated = [...calcAggregations];
                              updated[i] = { ...updated[i], aggregation: e.target.value };
                              setCalcAggregations(updated);
                            }}
                            className={INPUT_CLASS + " text-xs w-32"}
                          >
                            {(AGGREGATION_OPTIONS[objectType] || []).map((opt) => (
                              <option key={opt.value} value={opt.value}>{opt.label}</option>
                            ))}
                          </select>
                          <button
                            onClick={() => setCalcAggregations(calcAggregations.filter((_, j) => j !== i))}
                            className="text-foreground-muted hover:text-danger"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Data Filters */}
          <div>
            <button
              onClick={() => setFiltersExpanded(!filtersExpanded)}
              className="flex items-center gap-1.5 text-xs font-medium text-foreground-secondary hover:text-foreground transition-colors w-full"
            >
              {filtersExpanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              <Filter className="h-3.5 w-3.5" />
              Data Filters
              {widgetFilters.length > 0 && (
                <span className="ml-auto rounded-full bg-accent-muted text-accent text-[10px] font-bold px-1.5 py-0.5">
                  {widgetFilters.length}
                </span>
              )}
            </button>
            {staleFilterFields.length > 0 && (
              <p className="mt-1 text-xs text-danger flex items-start gap-1">
                <AlertTriangle className="h-3 w-3 shrink-0 mt-0.5" />
                {validationErrors.filters ??
                  `These filters use columns that are not in this dataset: ${staleFilterFields.join(", ")}. Change or remove them before saving.`}
              </p>
            )}
            {filtersExpanded && (
              <div className="mt-2 space-y-2">
                {widgetFilters.map((filter, i) => {
                  // Show x/y axis fields at top of field list
                  const currentFields = dataSource === "builtin"
                    ? FILTER_FIELDS[objectType] || []
                    : datasetColumns.map(c => ({ value: c, label: c }));
                  const inUseFields = dataSource === "builtin"
                    ? [groupBy, aggregation?.split(":")[1]].filter(Boolean)
                    : [xField, yField].filter(Boolean);
                  const sortedFields = [
                    ...currentFields.filter(f => inUseFields.includes(f.value)),
                    ...currentFields.filter(f => !inUseFields.includes(f.value)),
                  ];
                  const needsValue = !["is_null", "is_not_null"].includes(filter.op);

                  return (
                    <div key={filter.id} className="rounded-lg border border-border bg-background-secondary p-2.5 space-y-1.5">
                      <div className="flex gap-1.5 items-center">
                        <select
                          value={filter.field}
                          onChange={(e) => {
                            const updated = [...widgetFilters];
                            updated[i] = { ...updated[i], field: e.target.value };
                            setWidgetFilters(updated);
                          }}
                          className={INPUT_CLASS + " text-xs flex-1"}
                        >
                          <option value="">Field…</option>
                          {isStale(filter.field) && (
                            <option value={filter.field}>{filter.field} (not in this dataset)</option>
                          )}
                          {inUseFields.length > 0 && <option disabled>── In Use ──</option>}
                          {sortedFields.map((f, fi) => (
                            <React.Fragment key={f.value}>
                              {fi === inUseFields.length && inUseFields.length > 0 && (
                                <option disabled>── All Fields ──</option>
                              )}
                              <option value={f.value}>{f.label}</option>
                            </React.Fragment>
                          ))}
                        </select>
                        <button
                          onClick={() => setWidgetFilters(widgetFilters.filter((_, j) => j !== i))}
                          className="text-foreground-muted hover:text-danger shrink-0"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <div className="flex gap-1.5">
                        <select
                          value={filter.op}
                          onChange={(e) => {
                            const updated = [...widgetFilters];
                            updated[i] = { ...updated[i], op: e.target.value };
                            setWidgetFilters(updated);
                          }}
                          className={INPUT_CLASS + " text-xs w-[45%]"}
                        >
                          {FILTER_OPERATORS.map(op => (
                            <option key={op.value} value={op.value}>{op.label}</option>
                          ))}
                        </select>
                        {needsValue && (
                          <input
                            type="text"
                            value={filter.value}
                            onChange={(e) => {
                              const updated = [...widgetFilters];
                              updated[i] = { ...updated[i], value: e.target.value };
                              setWidgetFilters(updated);
                            }}
                            placeholder="Value"
                            className={INPUT_CLASS + " text-xs flex-1"}
                          />
                        )}
                      </div>
                    </div>
                  );
                })}
                <button
                  onClick={() => setWidgetFilters([...widgetFilters, { id: crypto.randomUUID(), field: "", op: "eq", value: "" }])}
                  className="flex items-center gap-1 text-xs text-accent hover:underline"
                >
                  <Plus className="h-3 w-3" /> Add Filter
                </button>
              </div>
            )}
          </div>

          {/* Formatting options */}
          <FormattingPanel
            formatting={formatting}
            onChange={setFormatting}
            chartType={widgetType}
            hasDateGroupBy={dataSource === "builtin" ? DATE_GROUP_FIELDS.has(groupBy) : !!dateGranularity}
          />

          {/* Live Preview */}
          <div>
            <label className={LABEL_CLASS}>Preview</label>
            <PreviewPanel config={previewConfig} chartType={widgetType} />
          </div>
        </div>

        {/* Sticky footer */}
        <div className="border-t border-border px-4 py-3 flex gap-2 shrink-0 bg-surface">
          <Button
            onClick={handleSave}
            disabled={!title.trim()}
            className="flex-1"
          >
            {initialWidget ? "Save Changes" : "Add to Dashboard"}
          </Button>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
        </div>
      </div>
    </>
  );
}

// Re-export for convenience
export type { DashboardWidget };
