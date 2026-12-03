"use client";

import { useState, useEffect, useCallback, useRef, useMemo, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { resolveFieldLabel } from "@/lib/field-labels";
import { useFieldLabels } from "@/hooks/use-field-labels";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Plus,
  Trash2,
  Pencil,
  ArrowLeft,
  RefreshCw,
  LayoutGrid,
  SlidersHorizontal,
  Clock,
  FileDown,
  AlertTriangle,
  Sparkles,
} from "lucide-react";
import { fetchJson, FetchJsonError } from "@/lib/fetch-json";
import { loadWidgetMetricValue } from "@/lib/dashboard/widget-metric-value";
import { toast } from "sonner";
import { WidgetDrawer } from "@/components/dashboard/widget-drawer";
import { FilterBar, type DashboardFilter, type ActiveFilterValues, type DateRangeValue, type CategoryValue, type NumberRangeValue } from "@/components/dashboard/filter-bar";
import { ExportButton } from "@/components/dashboard/export-button";
import type { CrmFilterSpec } from "@/hooks/use-crm-query";
import { formatDateGroup } from "@/lib/dashboard/date-formatters";
import {
  aggregateDatasetRows,
  aggregateDatasetStackedRows,
  aggregateDatasetTotal,
  mapDatasetToScatter,
  filterDatasetRows,
  filterRowsForSegment,
  filterAppliesToWidget,
  truncateDate,
  datasetStalenessMessage,
} from "@/lib/dashboard/dataset-transforms";
import { humanizeEnumValue } from "@/lib/labels/humanize";
import { formatWidgetValue, sortChartData, applyMaxCategories, type WidgetFormatting } from "@/lib/dashboard/number-format";
import { DrillDownPanel } from "@/components/dashboard/drill-down-panel";
import { TemplatePicker } from "@/components/dashboard/template-picker";
import { SchedulePanel } from "@/components/dashboard/schedule-panel";
import { PresetSelector } from "@/components/dashboard/preset-selector";
import { PresetSectionCard } from "@/components/dashboard/preset-section";
import type { DashboardPreset } from "@/lib/dashboard/presets";
import type { DrillDownEvent } from "@/lib/dashboard/drill-down";
import { computeFormula } from "@/lib/dashboard/formula-engine";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { useHomeQuoteSlot } from "@/components/quoting/home-quote-slot-context";
import { MetricCard } from "@/components/charts/metric-card";
import { BarChart } from "@/components/charts/bar-chart";
import { LineChart } from "@/components/charts/line-chart";
import { ScatterChart } from "@/components/charts/scatter-chart";
import { StackedBarChart } from "@/components/charts/stacked-bar-chart";
import { PieChart } from "@/components/charts/pie-chart";
import { FunnelChart } from "@/components/charts/funnel-chart";
import { DataTable } from "@/components/charts/data-table";
import { PivotTableWidget, type PivotTableState } from "@/components/charts/pivot-table-widget";
import { buildPivotCsv } from "@/lib/dashboard/pivot-utils";
import { downloadCsv, isoToday, slugify } from "@/lib/dashboard/export-utils";
import { useCrmQuery } from "@/hooks/use-crm-query";
import { useOwnerMap } from "@/hooks/use-owner-map";
import { useStageMap } from "@/hooks/use-stage-map";
import { useOrgSettings } from "@/hooks/use-org-settings";
import {
  ResponsiveGridLayout,
  useContainerWidth,
  verticalCompactor,
} from "react-grid-layout";
import type { LayoutItem, Layout } from "react-grid-layout";
import "react-grid-layout/css/styles.css";
import "react-resizable/css/styles.css";

interface Dashboard {
  id: string;
  name: string;
  description: string | null;
  config: DashboardConfig;
  createdAt: string;
}

interface DashboardWidget {
  id: string;
  type: string;
  title: string;
  // Built-in CRM data source
  objectType?: string;
  groupBy?: string;
  aggregation?: string;
  /**
   * optional, `metric_card`-only. When set, the widget
   * resolves its value from the org's metric registry (GET /api/metrics/:key)
   * instead of objectType/aggregation/filters. Additive — every existing
   * widget config and DEFAULT_CARDS-style template omits it.
   */
  metricKey?: string;
  // Dataset source
  dataSource?: "builtin" | "dataset";
  datasetId?: string;
  xField?: string;
  yField?: string;
  groupByField?: string;
  dataAggregation?: "sum" | "count" | "count_distinct" | "avg" | "min" | "max";
  // Date options (both sources)
  dateGranularity?: string;
  formatting?: WidgetFormatting;
  connectedFilterIds?: string[];
  filters?: { id: string; field: string; op: string; value: string }[];
  calculatedField?: {
    formula: string;
    aggregations: { name: string; aggregation: string; objectType?: string }[];
  };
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

interface DashboardConfig {
  widgets: DashboardWidget[];
  filters?: DashboardFilterDef[];
}

interface DashboardFilterDef {
  id: string;
  name: string;
  type: "date_range" | "category" | "number_range";
  field: string;
  objectType: string;
}

function getDefaultDashboardConfig(): DashboardConfig {
  return {
    widgets: [
      {
        id: crypto.randomUUID(),
        type: "bar_chart",
        title: "Pipeline by Stage",
        objectType: "deals",
        groupBy: "dealstage",
        aggregation: "sum:amount",
        col: 0,
        row: 0,
        width: 6,
        height: 4,
      },
      {
        id: crypto.randomUUID(),
        type: "metric_card",
        title: "Deal Count",
        objectType: "deals",
        aggregation: "count",
        col: 6,
        row: 0,
        width: 3,
        height: 2,
      },
      {
        id: crypto.randomUUID(),
        type: "metric_card",
        title: "Pipeline Value",
        objectType: "deals",
        aggregation: "sum:amount",
        col: 9,
        row: 0,
        width: 3,
        height: 2,
      },
      {
        id: crypto.randomUUID(),
        type: "pie_chart",
        title: "Deals by Owner",
        objectType: "deals",
        groupBy: "hubspot_owner_id",
        aggregation: "count",
        col: 6,
        row: 2,
        width: 6,
        height: 4,
      },
    ],
  };
}

// ─── Dataset fetching (error ≠ empty, truncation, refresh) ────────

/**
 * Window CustomEvent name announcing that a recipe run refreshed a dataset.
 * Dispatch with `detail: { datasetId }` (omit datasetId to refresh all).
 * Dataset widgets listen and refetch without a page reload (D-F14).
 */
export const DATASET_REFRESHED_EVENT = "revops:dataset-refreshed";

/**
 * BroadcastChannel name for cross-route/cross-tab dataset refresh signals.
 * The recipes page posts `{ datasetId }` after a successful run; every
 * dashboard widget bound to that dataset re-fetches. Unlike the window
 * CustomEvent, this crosses the recipes→dashboards page boundary and other tabs.
 */
export const DATASET_REFRESH_CHANNEL = "revops-datasets";

/** Fallback staleness poll — only fires while the tab is visible. */
const DATASET_STALE_REFETCH_MS = 60_000;

interface DatasetFetchError {
  code?: string;
  message: string;
}

interface DatasetPayload {
  rows: Record<string, unknown>[];
  truncated: boolean;
  // the recipe's live run state + the served data's timestamp, so a widget
  // can flag "showing data from {executedAt}" when the latest rerun failed.
  lastRunStatus: string | null;
  lastRunError: string | null;
  executedAt: string | null;
}

/**
 * Module-level in-flight request cache (D-F13). N widgets bound to the same
 * dataset on one dashboard would otherwise each GET the full result set. This
 * de-dupes concurrent fetches: the first widget starts the request, the rest
 * await the same promise. The entry is cleared once the request settles, so a
 * later refetch (refresh event / staleness poll / re-run) starts a fresh shared
 * request rather than serving a stale response.
 */
const datasetFetchCache = new Map<string, Promise<DatasetPayload>>();

function fetchDatasetShared(datasetId: string): Promise<DatasetPayload> {
  const existing = datasetFetchCache.get(datasetId);
  if (existing) return existing;
  const p = fetchJson<{
    dataset: {
      data: unknown;
      truncated?: boolean;
      lastRunStatus?: string | null;
      lastRunError?: string | null;
      executedAt?: string | null;
    };
  }>(`/api/recipes/datasets/${datasetId}`)
    .then((d) => ({
      rows: Array.isArray(d.dataset?.data)
        ? (d.dataset.data as Record<string, unknown>[])
        : [],
      truncated: Boolean(d.dataset?.truncated),
      lastRunStatus: d.dataset?.lastRunStatus ?? null,
      lastRunError: d.dataset?.lastRunError ?? null,
      executedAt: d.dataset?.executedAt ?? null,
    }))
    .finally(() => {
      datasetFetchCache.delete(datasetId);
    });
  datasetFetchCache.set(datasetId, p);
  return p;
}

/** Drop any in-flight shared request so the next fetch bypasses the cache. */
function invalidateDatasetCache(datasetId: string) {
  datasetFetchCache.delete(datasetId);
}

function useDatasetRows(datasetId: string | undefined) {
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [staleness, setStaleness] = useState<{
    lastRunStatus: string | null;
    lastRunError: string | null;
    executedAt: string | null;
  }>({ lastRunStatus: null, lastRunError: null, executedAt: null });
  const [loading, setLoading] = useState(Boolean(datasetId));
  const [error, setError] = useState<DatasetFetchError | null>(null);
  const [fetchKey, setFetchKey] = useState(0);
  // Background refetches (event/poll) skip the spinner so widgets don't flash.
  const silentRef = useRef(false);

  const refetch = useCallback((opts?: { silent?: boolean }) => {
    silentRef.current = Boolean(opts?.silent);
    setFetchKey((k) => k + 1);
  }, []);

  useEffect(() => {
    if (!datasetId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLoading(false);
      return;
    }
    let cancelled = false;
    const silent = silentRef.current;
    silentRef.current = false;
    if (!silent) setLoading(true);
    // a fresh mount (dashboard navigation) must bypass any stale shared
    // promise so navigating back always fetches current data.
    if (fetchKey === 0) invalidateDatasetCache(datasetId);
    fetchDatasetShared(datasetId)
      .then((payload) => {
        if (cancelled) return;
        setRows(payload.rows);
        setTruncated(payload.truncated);
        setStaleness({
          lastRunStatus: payload.lastRunStatus,
          lastRunError: payload.lastRunError,
          executedAt: payload.executedAt,
        });
        setError(null);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setRows([]);
        setTruncated(false);
        setError(
          e instanceof FetchJsonError
            ? { code: e.code, message: e.message }
            : { message: "Could not reach the server." }
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [datasetId, fetchKey]);

  // Refresh propagation (D-F14): refetch when a recipe run announces
  // fresh data for this dataset, plus a visibility-aware staleness poll so
  // widgets pick up cron/other-tab runs even without an event. The signal now
  // rides a BroadcastChannel so a run on the recipes page reaches dashboard
  // widgets in another route/tab; a window CustomEvent is the fallback when
  // BroadcastChannel is unavailable.
  useEffect(() => {
    if (!datasetId) return;
    const onRefreshedId = (id?: string) => {
      if (!id || id === datasetId) {
        // Drop the shared cache so all widgets on this dataset re-fetch fresh
        // data (one shared GET, not one per widget).
        invalidateDatasetCache(datasetId);
        refetch({ silent: true });
      }
    };
    const onRefreshedEvent = (e: Event) => {
      onRefreshedId((e as CustomEvent<{ datasetId?: string }>).detail?.datasetId);
    };
    window.addEventListener(DATASET_REFRESHED_EVENT, onRefreshedEvent);

    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== "undefined") {
      channel = new BroadcastChannel(DATASET_REFRESH_CHANNEL);
      channel.onmessage = (e: MessageEvent<{ datasetId?: string }>) => {
        onRefreshedId(e.data?.datasetId);
      };
    }

    const interval = setInterval(() => {
      if (document.visibilityState === "visible") {
        invalidateDatasetCache(datasetId);
        refetch({ silent: true });
      }
    }, DATASET_STALE_REFETCH_MS);
    return () => {
      window.removeEventListener(DATASET_REFRESHED_EVENT, onRefreshedEvent);
      channel?.close();
      clearInterval(interval);
    };
  }, [datasetId, refetch]);

  return {
    rows,
    truncated,
    lastRunStatus: staleness.lastRunStatus,
    lastRunError: staleness.lastRunError,
    executedAt: staleness.executedAt,
    loading,
    error,
    refetch,
  };
}

/** Compact truncation indicator for widget headers (D-F7). */
function TruncationBadge({ truncated }: { truncated: boolean }) {
  if (!truncated) return null;
  return (
    <span
      title="This dataset hit the recipe's row limit — rows beyond it are not included, so this widget may undercount."
      className="inline-flex shrink-0"
      data-testid="widget-truncated"
    >
      <AlertTriangle className="h-3.5 w-3.5 text-warning" />
    </span>
  );
}

/**
 * Staleness indicator for widget headers. Mirrors TruncationBadge: a
 * small icon whose tooltip carries the "last refresh failed — showing data from
 * {time}" sentence. Rendered only when the recipe's most recent run errored but
 * a prior successful run's data is still being served.
 */
function StalenessBadge({
  lastRunStatus,
  lastRunError,
  executedAt,
}: {
  lastRunStatus: string | null;
  lastRunError: string | null;
  executedAt: string | null;
}) {
  const message = datasetStalenessMessage({ lastRunStatus, lastRunError, executedAt });
  if (!message) return null;
  return (
    <span title={message} className="inline-flex shrink-0" data-testid="widget-stale">
      <Clock className="h-3.5 w-3.5 text-danger" />
    </span>
  );
}

/** Distinct widget error card: deleted dataset vs HTTP failure with retry (D-F11). */
function WidgetErrorCard({
  title,
  error,
  onRetry,
}: {
  title: string;
  error: DatasetFetchError;
  onRetry: () => void;
}) {
  const deleted = error.code === "dataset_deleted";
  return (
    <Card className="h-full" data-testid="widget-error">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col items-center gap-2 py-6 text-center">
          <AlertTriangle className="h-4 w-4 text-danger" />
          <p className="text-xs text-foreground-secondary max-w-[280px]">
            {deleted
              ? "This widget's dataset was deleted. Re-run its recipe to regenerate the data, or edit the widget to point at another dataset."
              : `Failed to load this widget's data: ${error.message}`}
          </p>
          {!deleted && (
            <Button variant="outline" size="sm" className="h-7 text-xs" onClick={onRetry} data-testid="widget-error-retry">
              Retry
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function DatasetWidget({
  widget,
  dashboardFilters = [],
  activeFilterValues = {},
  onDrillDown,
}: {
  widget: DashboardWidget;
  dashboardFilters?: DashboardFilterDef[];
  activeFilterValues?: ActiveFilterValues;
  onDrillDown?: (event: DrillDownEvent) => void;
}) {
  const {
    rows: rawRows,
    truncated,
    lastRunStatus,
    lastRunError,
    executedAt,
    loading,
    error,
    refetch,
  } = useDatasetRows(widget.datasetId);
  const { resolveStage } = useStageMap();
  const { resolveOwner } = useOwnerMap();

  const stalenessBadge = (
    <StalenessBadge
      lastRunStatus={lastRunStatus}
      lastRunError={lastRunError}
      executedAt={executedAt}
    />
  );

  // Apply dashboard-level filters to dataset rows
  const rows = useMemo(
    () => filterDatasetRows(rawRows, widget, dashboardFilters, activeFilterValues),
    [rawRows, widget, dashboardFilters, activeFilterValues],
  );

  // Drill-down producer (D-F16): clicking a chart segment filters the dataset
  // rows to the clicked group client-side (same date bucketing the chart used)
  // and hands the already-filtered records to the DrillDownPanel. The panel's
  // dataset branch re-filters by groupByField===groupByValue; we pass a sentinel
  // field absent from the rows with an empty value so that identity check keeps
  // every pre-filtered row. `rawKey` is the pre-label-resolution bucket key
  // (aggregateDatasetRows' internal group key).
  const emitDrillDown = (rawKey: string, displayLabel: string) => {
    if (!onDrillDown || !widget.xField) return;
    const segmentRows = filterRowsForSegment(rows, widget.xField, rawKey, widget.dateGranularity);
    onDrillDown({
      widgetId: widget.id,
      widgetTitle: widget.title,
      groupByField: "__drilldown_segment__",
      groupByValue: "",
      groupByLabel: displayLabel,
      dateGranularity: widget.dateGranularity,
      dataSource: "dataset",
      datasetId: widget.datasetId,
      datasetRecords: segmentRows,
    });
  };

  // Shared loading / empty elements
  const loadingEl = (
    <div className="flex items-center justify-center h-[250px]" data-testid="widget-loading">
      <RefreshCw className="h-5 w-5 animate-spin text-foreground-muted" />
    </div>
  );
  const emptyEl = <p className="text-xs text-foreground-muted text-center py-8" data-testid="widget-empty">No data</p>;

  // Error ≠ empty (D-F11): a failed fetch renders an explicit error state,
  // never the generic "No data".
  if (error) {
    return (
      <WidgetErrorCard title={widget.title} error={error} onRetry={() => refetch()} />
    );
  }

  // ── metric_card: sum the y field across all rows ─────────────────
  // count aggregates rows per category, so it needs no Y field — matches the
  // widget-drawer save validation (D-F17).
  if (widget.type === "metric_card") {
    // Total mode (D-F18): a single-KPI metric card needs only yField + aggregation
    // and aggregates over ALL rows — no arbitrary X grouping. count needs no yField.
    const agg = widget.dataAggregation ?? "sum";
    const canAggregate = widget.yField || agg === "count";
    const total = canAggregate
      ? aggregateDatasetTotal(rows, widget.yField ?? "", agg)
      : 0;
    const fmt = widget.formatting ?? {};
    const prefix = (fmt as Record<string, unknown>).prefix as string ?? "";
    const suffix = (fmt as Record<string, unknown>).suffix as string ?? "";
    const compact = (fmt as Record<string, unknown>).compact as boolean ?? false;
    // Optional fixed decimals (guided metric ratios such as 0.4x coverage or 66.7% win rate).
    const decimals = (fmt as Record<string, unknown>).decimals;
    let displayVal: string;
    if (typeof decimals === "number" && decimals >= 0 && decimals <= 4) {
      displayVal = total.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    } else if (compact && Math.abs(total) >= 1_000_000) {
      displayVal = `${(total / 1_000_000).toFixed(1)}M`;
    } else if (compact && Math.abs(total) >= 1_000) {
      displayVal = `${(total / 1_000).toFixed(0)}K`;
    } else {
      displayVal = Math.round(total).toLocaleString();
    }
    const metricClick =
      onDrillDown && rows.length > 0
        ? () =>
            onDrillDown({
              widgetId: widget.id,
              widgetTitle: widget.title,
              groupByField: "__drilldown_segment__",
              groupByValue: "",
              groupByLabel: "All rows",
              dataSource: "dataset",
              datasetId: widget.datasetId,
              datasetRecords: rows,
            })
        : undefined;
    return (
      <div className="relative h-full">
        <div onClick={metricClick} className={metricClick ? "cursor-pointer h-full" : "h-full"}>
          <MetricCard
            title={widget.title}
            value={`${prefix}${displayVal}${suffix}`}
            loading={loading}
          />
        </div>
        <div className="absolute top-3 right-3 flex items-center gap-1">
          {truncated && <TruncationBadge truncated />}
          {stalenessBadge}
        </div>
      </div>
    );
  }

  // ── data_table: render rows with ID resolution ──────────────────
  if (widget.type === "data_table") {
    // Resolve owner/stage IDs in table rows for readability
    const resolvedRows = rows.map(row => {
      const resolved = { ...row };
      for (const [key, val] of Object.entries(resolved)) {
        if (val == null || val === "") continue;
        const s = String(val);
        if (key.includes("owner") || key === "hubspot_owner_id") {
          resolved[key] = resolveOwner(s);
        } else if (key.includes("dealstage") || key.includes("pipeline_stage")) {
          resolved[key] = resolveStage(s);
        } else {
          // humanize CONSTANT_CASE enums (COMPUTER_SOFTWARE →
          // "Computer Software"); non-enum strings pass through untouched.
          const humanized = humanizeEnumValue(s);
          if (humanized !== s) resolved[key] = humanized;
        }
      }
      return resolved;
    });
    return (
      <Card className="h-full">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-1.5">
            {widget.title}
            <TruncationBadge truncated={truncated} />
            {stalenessBadge}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <DataTable data={resolvedRows} height={300} loading={loading} />
        </CardContent>
      </Card>
    );
  }

  // ── scatter: direct x/y mapping, no category aggregation ────────
  if (widget.type === "scatter") {
    const scatterData = widget.xField && widget.yField
      ? mapDatasetToScatter(rows, widget.xField, widget.yField)
      : [];
    return (
      <Card className="h-full">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-1.5">
            {widget.title}
            <TruncationBadge truncated={truncated} />
            {stalenessBadge}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? loadingEl : scatterData.length === 0 ? emptyEl : (
            <ScatterChart
              data={scatterData}
              xLabel={widget.xField ?? "X"}
              yLabel={widget.yField ?? "Y"}
              height={250}
            />
          )}
        </CardContent>
      </Card>
    );
  }

  // ── stacked_bar: requires groupByField to split into series ──────
  if (widget.type === "stacked_bar") {
    const stackedData = widget.xField && widget.yField && widget.groupByField
      ? aggregateDatasetStackedRows(rows, widget.xField, widget.groupByField, widget.yField, widget.dataAggregation ?? "sum")
      : null;
    return (
      <Card className="h-full">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-1.5">
            {widget.title}
            <TruncationBadge truncated={truncated} />
            {stalenessBadge}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? loadingEl : !stackedData || stackedData.categories.length === 0 ? emptyEl : (
            <StackedBarChart
              categories={stackedData.categories}
              series={stackedData.series}
              height={250}
            />
          )}
        </CardContent>
      </Card>
    );
  }

  // ── all { name, value }[] chart types ───────────────────────────
  // count needs no Y field — matches the drawer's save validation (D-F17).
  const chartData =
    widget.xField && (widget.yField || (widget.dataAggregation ?? "sum") === "count")
      ? aggregateDatasetRows(rows, widget.xField, widget.yField ?? "", widget.dataAggregation ?? "sum", widget.dateGranularity)
      : [];

  // Resolve raw IDs (dealstage, owner) to human-readable labels, tracking the
  // display-label → raw-bucket-key map so a drill-down click can recover the key
  // aggregateDatasetRows grouped by (date buckets are already formatted; stage/
  // owner labels are resolved here).
  const xf = widget.xField ?? "";
  const displayToRawKey = new Map<string, string>();
  const resolvedChartData = chartData.map(item => {
    let name = item.name;
    if (xf.includes("dealstage") || xf.includes("pipeline_stage")) {
      name = resolveStage(item.name);
    } else if (xf.includes("owner")) {
      name = resolveOwner(item.name);
    } else {
      // humanize CONSTANT_CASE enum categories for display; the raw
      // bucket key is preserved in displayToRawKey so drill-down still filters
      // by the raw value.
      name = humanizeEnumValue(item.name);
    }
    // For date groupings the aggregator already returns a formatted label; the
    // raw bucket key is recovered below from the rows. For all other groupings
    // item.name is the raw bucket key itself.
    if (!widget.dateGranularity) displayToRawKey.set(name, item.name);
    return { ...item, name };
  });
  // Date groupings: map each formatted label back to its truncated bucket key.
  if (widget.dateGranularity) {
    for (const row of rows) {
      const rawKey = truncateDate(String(row[xf] ?? "Unknown"), widget.dateGranularity);
      displayToRawKey.set(formatDateGroup(rawKey, widget.dateGranularity), rawKey);
    }
  }

  const onSeg =
    onDrillDown && widget.xField && resolvedChartData.length > 0
      ? (name: string) => emitDrillDown(displayToRawKey.get(name) ?? name, name)
      : undefined;

  // Resolve chart element by type
  let chartEl;
  if (widget.type === "line_chart") {
    chartEl = <LineChart data={resolvedChartData} height={250} onSegmentClick={onSeg} />;
  } else if (widget.type === "area_chart") {
    chartEl = <LineChart data={resolvedChartData} area height={250} onSegmentClick={onSeg} />;
  } else if (widget.type === "bar_chart_horizontal") {
    chartEl = <BarChart data={resolvedChartData} horizontal height={250} onSegmentClick={onSeg ? (name) => onSeg(name) : undefined} />;
  } else if (widget.type === "pie_chart") {
    chartEl = <PieChart data={resolvedChartData} height={250} donut onSegmentClick={onSeg} />;
  } else if (widget.type === "funnel") {
    chartEl = <FunnelChart data={resolvedChartData} height={250} onSegmentClick={onSeg} />;
  } else if (widget.type === "leaderboard") {
    chartEl = (
      <div className="space-y-2">
        {resolvedChartData.slice(0, 10).map((item, i) => (
          <div
            key={item.name}
            onClick={onSeg ? () => onSeg(item.name) : undefined}
            className={`flex items-center justify-between rounded-lg border border-border-subtle px-3 py-2${onSeg ? " cursor-pointer hover:bg-background-secondary/50 transition-colors" : ""}`}
          >
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-foreground-muted w-5">#{i + 1}</span>
              <span className="text-sm text-foreground">{item.name}</span>
            </div>
            <span className="text-sm font-semibold text-accent">{item.value.toLocaleString()}</span>
          </div>
        ))}
      </div>
    );
  } else {
    // default: bar_chart and any unknown type
    chartEl = <BarChart data={resolvedChartData} height={250} onSegmentClick={onSeg ? (name) => onSeg(name) : undefined} />;
  }

  return (
    <Card className="h-full">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm flex items-center gap-1.5">
          {widget.title}
          <TruncationBadge truncated={truncated} />
            {stalenessBadge}
        </CardTitle>
      </CardHeader>
      <CardContent>
        {loading ? loadingEl : resolvedChartData.length === 0 ? emptyEl : chartEl}
      </CardContent>
    </Card>
  );
}

// Fields that exist on ALL CRM object types — a filter on any of these should
// apply across deals, contacts, companies, tickets automatically.
function buildAdvancedFiltersForWidget(
  widget: DashboardWidget,
  dashboardFilters: DashboardFilterDef[],
  activeValues: ActiveFilterValues
): CrmFilterSpec[] {
  const specs: CrmFilterSpec[] = [];

  // 1. Widget-level filters (defined in widget editor)
  for (const wf of widget.filters ?? []) {
    if (!wf.field || !wf.op) continue;
    specs.push({ field: wf.field, op: wf.op, value: wf.value });
  }

  // 2. Dashboard-level filters — auto-match OR explicit connectedFilterIds
  const hasExplicitConnections = (widget.connectedFilterIds ?? []).length > 0;

  for (const df of dashboardFilters) {
    // Determine if this filter applies to this widget:
    // - If widget has explicit connectedFilterIds, use those (backward compatible)
    // - Otherwise, auto-match by field name / object type
    const applies = hasExplicitConnections
      ? widget.connectedFilterIds!.includes(df.id)
      : filterAppliesToWidget(df.field, df.objectType, widget);

    if (!applies) continue;

    const val = activeValues[df.id];
    if (!val) continue;
    if (df.type === "date_range") {
      const v = val as DateRangeValue;
      if (v.from) specs.push({ field: df.field, op: "date_gte", value: v.from });
      if (v.to) specs.push({ field: df.field, op: "date_lte", value: v.to });
    } else if (df.type === "category") {
      const v = val as CategoryValue;
      if (v.length > 0) specs.push({ field: df.field, op: "in", value: v });
    } else if (df.type === "number_range") {
      const v = val as NumberRangeValue;
      if (v.min != null) specs.push({ field: df.field, op: "gte", value: String(v.min) });
      if (v.max != null) specs.push({ field: df.field, op: "lte", value: String(v.max) });
    }
  }
  return specs;
}

function WidgetFilterConnector({
  widget,
  dashboardFilters,
  onUpdate,
}: {
  widget: DashboardWidget;
  dashboardFilters: DashboardFilterDef[];
  onUpdate: (ids: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const connected = widget.connectedFilterIds ?? [];
  const hasExplicit = connected.length > 0;

  // Count how many filters auto-match this widget
  const autoMatchCount = dashboardFilters.filter((f) =>
    filterAppliesToWidget(f.field, f.objectType, widget)
  ).length;
  const hasAny = hasExplicit || autoMatchCount > 0;

  function toggle(filterId: string) {
    const next = connected.includes(filterId)
      ? connected.filter((id) => id !== filterId)
      : [...connected, filterId];
    onUpdate(next);
  }

  function clearOverrides() {
    onUpdate([]);
  }

  return (
    <div className="relative">
      <button
        onClick={() => setOpen(!open)}
        title="Filter connections"
        className={`p-1 rounded bg-surface shadow-sm border ${hasAny ? "border-accent" : "border-border"}`}
      >
        <SlidersHorizontal className={`h-3 w-3 ${hasAny ? "text-accent" : "text-foreground-muted hover:text-accent"}`} />
      </button>
      {open && (
        <div className="absolute top-full right-0 mt-1 z-50 w-64 rounded-xl border border-border bg-surface shadow-lg p-3 space-y-2">
          <p className="text-[11px] font-semibold text-foreground-muted uppercase tracking-wide">Filter connections</p>
          {hasExplicit && (
            <p className="text-[10px] text-warning bg-warning/10 rounded px-2 py-1">
              Manual overrides active. Auto-matching is disabled.
            </p>
          )}
          {dashboardFilters.map((f) => {
            const autoMatches = filterAppliesToWidget(f.field, f.objectType, widget);
            const isConnected = hasExplicit ? connected.includes(f.id) : autoMatches;
            return (
              <label key={f.id} className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isConnected}
                  onChange={() => toggle(f.id)}
                  className="accent-accent"
                />
                <span className="text-xs text-foreground flex-1">{f.name}</span>
                {!hasExplicit && autoMatches && (
                  <span className="text-[10px] text-accent bg-accent/10 rounded-full px-1.5">auto</span>
                )}
              </label>
            );
          })}
          {hasExplicit && (
            <button
              onClick={clearOverrides}
              className="w-full text-[11px] text-accent hover:text-accent/80 text-center pt-1 border-t border-border mt-1"
            >
              Clear overrides (use auto-match)
            </button>
          )}
          <button
            onClick={() => setOpen(false)}
            className="w-full text-xs text-foreground-muted hover:text-foreground text-center pt-1"
          >
            Done
          </button>
        </div>
      )}
    </div>
  );
}

function CalculatedMetricWidget({ widget }: { widget: DashboardWidget }) {
  const [result, setResult] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<DatasetFetchError | null>(null);
  const [retryKey, setRetryKey] = useState(0);
  const fmt = widget.formatting ?? {};

  useEffect(() => {
    if (!widget.calculatedField) return;
    const { formula, aggregations } = widget.calculatedField;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (!aggregations.length) { setLoading(false); return; }
    setLoading(true);
    setError(null);
    const objectType = widget.objectType ?? "deals";

    Promise.all(
      aggregations.map(async (agg) => {
        const params = new URLSearchParams({
          objectType: agg.objectType ?? objectType,
          aggregation: agg.aggregation,
        });
        const data = await fetchJson<{ data?: { value?: unknown }[] }>(`/api/crm/query?${params}`);
        const rows = data.data || [];
        const value = rows.length > 0 ? Number(rows[0]?.value ?? 0) : 0;
        return { name: agg.name, value };
      }),
    )
      .then((results) => {
        const context: Record<string, number> = {};
        for (const r of results) {
          context[r.name] = r.value;
        }
        try {
          const val = computeFormula(formula, context);
          setResult(val);
        } catch {
          // Formula evaluation failure (bad reference/division) — N/A is correct.
          setResult(null);
        }
      })
      .catch((e: unknown) => {
        // Error ≠ empty (D-F11): an HTTP failure must not render as "N/A".
        setResult(null);
        setError(
          e instanceof FetchJsonError
            ? { code: e.code, message: e.message }
            : { message: "Could not reach the server." }
        );
      })
      .finally(() => setLoading(false));
  }, [widget.calculatedField, widget.objectType, retryKey]);

  if (error) {
    return (
      <WidgetErrorCard
        title={widget.title}
        error={error}
        onRetry={() => setRetryKey((k) => k + 1)}
      />
    );
  }

  return (
    <MetricCard
      title={widget.title}
      value={result !== null ? (formatWidgetValue(result, fmt) || result.toLocaleString()) : "N/A"}
      loading={loading}
    />
  );
}

// ─── Pivot Table widget ────────────────────────────────────────────────────

/** Flatten a CRM object's nested `properties` JSONB blob into a flat record
 * so react-pivottable (which expects one flat attribute per column) can pivot
 * on any property, not just the ones pre-listed for filter-matching. */
function flattenCrmRow(row: Record<string, unknown>): Record<string, unknown> {
  const { properties, ...rest } = row;
  if (properties && typeof properties === "object") {
    return { ...rest, ...(properties as Record<string, unknown>) };
  }
  return row;
}

function PivotTableWidgetContainer({
  widget,
  dashboardFilters,
  activeFilterValues,
  onPivotConfigChange,
}: {
  widget: DashboardWidget;
  dashboardFilters: DashboardFilterDef[];
  activeFilterValues: ActiveFilterValues;
  onPivotConfigChange?: (pivotConfig: DashboardWidget["pivotConfig"]) => void;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const isDataset = widget.dataSource === "dataset";

  // Dataset source: fetched with error/truncation surfacing + refresh.
  const {
    rows: datasetRows,
    truncated: datasetTruncated,
    lastRunStatus: datasetLastRunStatus,
    lastRunError: datasetLastRunError,
    executedAt: datasetExecutedAt,
    loading: datasetLoading,
    error: datasetError,
    refetch: refetchDataset,
  } = useDatasetRows(isDataset ? widget.datasetId : undefined);

  // Builtin source: fetch raw CRM records (no groupBy/aggregation — full rows).
  const advancedFilters = buildAdvancedFiltersForWidget(widget, dashboardFilters, activeFilterValues);
  const { data: builtinRows, loading: builtinLoading } = useCrmQuery(widget.objectType ?? "deals", {
    advancedFilters: advancedFilters.length > 0 ? advancedFilters : undefined,
  });

  const loading = isDataset ? datasetLoading : builtinLoading;
  const rawRows = isDataset ? datasetRows : builtinRows.map(flattenCrmRow);
  const rows = isDataset
    ? filterDatasetRows(rawRows, widget, dashboardFilters, activeFilterValues)
    : rawRows;

  const pivotState: PivotTableState = {
    rows: widget.pivotConfig?.rows ?? [],
    cols: widget.pivotConfig?.cols ?? [],
    vals: widget.pivotConfig?.vals ?? [],
    aggregatorName: widget.pivotConfig?.aggregatorName ?? "Count",
    rendererName: widget.pivotConfig?.rendererName ?? "Table",
  };

  function handleStateChange(next: PivotTableState) {
    onPivotConfigChange?.(next);
  }

  function handleCsvExport() {
    const csv = buildPivotCsv(rows, {
      rows: pivotState.rows,
      cols: pivotState.cols,
      vals: pivotState.vals,
      aggregatorName: pivotState.aggregatorName,
    });
    downloadCsv(csv, `${slugify(widget.title)}-${isoToday()}.csv`);
  }

  // Error ≠ empty (D-F11): dataset fetch failures render an explicit state.
  if (isDataset && datasetError) {
    return (
      <WidgetErrorCard
        title={widget.title}
        error={datasetError}
        onRetry={() => refetchDataset()}
      />
    );
  }

  return (
    <Card className="h-full" ref={cardRef}>
      <CardHeader className="pb-2 flex-row items-center justify-between space-y-0">
        <CardTitle className="text-sm flex items-center gap-1.5">
          {widget.title}
          <TruncationBadge truncated={isDataset && datasetTruncated} />
          {isDataset && (
            <StalenessBadge
              lastRunStatus={datasetLastRunStatus}
              lastRunError={datasetLastRunError}
              executedAt={datasetExecutedAt}
            />
          )}
        </CardTitle>
        <button
          onClick={handleCsvExport}
          disabled={loading || rows.length === 0}
          title="Download CSV"
          className="p-1 rounded bg-surface shadow-sm border border-border disabled:opacity-40"
        >
          <FileDown className="h-3 w-3 text-foreground-muted hover:text-accent" />
        </button>
      </CardHeader>
      <CardContent>
        {loading ? (
          <div className="flex items-center justify-center h-[250px]">
            <RefreshCw className="h-5 w-5 animate-spin text-foreground-muted" />
          </div>
        ) : rows.length === 0 ? (
          <p className="text-xs text-foreground-muted text-center py-8">No data</p>
        ) : (
          <div className="overflow-x-auto">
            <PivotTableWidget data={rows} state={pivotState} onStateChange={handleStateChange} />
          </div>
        )}
      </CardContent>
    </Card>
  );
}

interface WidgetRendererProps {
  widget: DashboardWidget;
  dashboardFilters: DashboardFilterDef[];
  activeFilterValues: ActiveFilterValues;
  onDrillDown?: (event: DrillDownEvent) => void;
  onPivotConfigChange?: (pivotConfig: DashboardWidget["pivotConfig"]) => void;
}

function WidgetRenderer({ widget, dashboardFilters, activeFilterValues, onDrillDown, onPivotConfigChange }: WidgetRendererProps) {
  // Calculated field widgets use their own renderer
  if (widget.calculatedField && widget.type === "metric_card") {
    return <CalculatedMetricWidget widget={widget} />;
  }

  if (widget.type === "pivot_table") {
    return (
      <PivotTableWidgetContainer
        widget={widget}
        dashboardFilters={dashboardFilters}
        activeFilterValues={activeFilterValues}
        onPivotConfigChange={onPivotConfigChange}
      />
    );
  }

  if (widget.dataSource === "dataset") {
    return <DatasetWidget widget={widget} dashboardFilters={dashboardFilters} activeFilterValues={activeFilterValues} onDrillDown={onDrillDown} />;
  }

  return <BuiltinWidgetRenderer widget={widget} dashboardFilters={dashboardFilters} activeFilterValues={activeFilterValues} onDrillDown={onDrillDown} />;
}

interface BuiltinWidgetRendererProps {
  widget: DashboardWidget;
  dashboardFilters: DashboardFilterDef[];
  activeFilterValues: ActiveFilterValues;
  onDrillDown?: (event: DrillDownEvent) => void;
}

/**
 * resolves a widget's value from the org's metric
 * registry when `metricKey` is set. Independent of `useCrmQuery` so a
 * widget with no `metricKey` (every existing widget config) never issues
 * this fetch — mirrors the pipeline page's `useMetricCardValue`.
 */
function useWidgetMetricValue(metricKey: string | undefined) {
  const [value, setValue] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!metricKey) return;
    let cancelled = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true);
    setError(null);
    loadWidgetMetricValue(metricKey)
      .then((v) => { if (!cancelled) setValue(v); })
      .catch((e: unknown) => {
        if (cancelled) return;
        setValue(null);
        setError(e instanceof Error ? e.message : "Request failed");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [metricKey, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  return { value, loading, error, retry };
}

function buildGroupByLabel(groupBy?: string, dateGranularity?: string, schemaLabels?: Record<string, string>): string {
  const label = groupBy ? resolveFieldLabel(groupBy, schemaLabels) : "Group";
  if (dateGranularity) return `${label} (${dateGranularity.charAt(0).toUpperCase() + dateGranularity.slice(1)})`;
  return label;
}

function buildAggLabel(aggregation?: string, schemaLabels?: Record<string, string>): string {
  if (!aggregation) return "Count";
  const [fn, field] = aggregation.split(":");
  const fieldLabel = field ? resolveFieldLabel(field, schemaLabels) : "";
  switch (fn?.toLowerCase()) {
    case "count": return "Count";
    case "sum": return fieldLabel ? `Sum of ${fieldLabel}` : "Sum";
    case "avg": return fieldLabel ? `Avg ${fieldLabel}` : "Average";
    case "min": return fieldLabel ? `Min ${fieldLabel}` : "Min";
    case "max": return fieldLabel ? `Max ${fieldLabel}` : "Max";
    case "count_distinct": return fieldLabel ? `Unique ${fieldLabel}` : "Count Unique";
    default: return "Value";
  }
}

function BuiltinWidgetRenderer({ widget, dashboardFilters, activeFilterValues, onDrillDown }: BuiltinWidgetRendererProps) {
  const { resolveOwner } = useOwnerMap();
  const { resolveStage } = useStageMap();
  const { schemaLabels } = useFieldLabels();
  const cardRef = useRef<HTMLDivElement>(null);
  const advancedFilters = buildAdvancedFiltersForWidget(widget, dashboardFilters, activeFilterValues);
  const { value: metricValue, loading: metricLoading, error: metricError, retry: retryMetric } = useWidgetMetricValue(
    widget.type === "metric_card" ? widget.metricKey : undefined
  );
  const { data, loading: crmLoading } = useCrmQuery(widget.objectType ?? "deals", {
    groupBy: widget.groupBy,
    aggregation: widget.aggregation,
    dateGranularity: widget.dateGranularity,
    advancedFilters: advancedFilters.length > 0 ? advancedFilters : undefined,
  });

  // metricKey (metric_card only, when present) takes priority over
  // objectType/aggregation/filters — absent, `loading` is exactly
  // `crmLoading`, unchanged from before this change.
  const loading = widget.type === "metric_card" && widget.metricKey ? metricLoading || (metricValue === null && !metricError) : crmLoading;

  const resolveGroupLabel = (rawValue: string): string => {
    if (!rawValue) return "Unknown";
    if (widget.groupBy === "hubspot_owner_id") return resolveOwner(rawValue);
    if (widget.groupBy === "dealstage" || widget.groupBy === "pipeline" || widget.groupBy === "hs_pipeline_stage") return resolveStage(rawValue);
    // Format date-grouped results using the stored granularity
    if (widget.dateGranularity && /^\d{4}-\d{2}-\d{2}/.test(rawValue)) {
      return formatDateGroup(rawValue, widget.dateGranularity);
    }
    return rawValue;
  };

  const fmt = widget.formatting ?? {};
  const isDateGroupby = !!(widget.dateGranularity);

  // Build label→rawValue map and chart data in one pass
  const labelToRaw = new Map<string, string>();
  const rawChartData = data
    .filter((r) => r.group !== null && r.group !== undefined)
    .map((r) => {
      const rawVal = String(r.group || "Unknown");
      const label = resolveGroupLabel(rawVal);
      labelToRaw.set(label, rawVal);
      return { name: label, value: Number(r.value || 0) };
    });

  const handleSegmentClick = onDrillDown && widget.groupBy
    ? (displayLabel: string) => {
        const rawValue = labelToRaw.get(displayLabel) ?? displayLabel;
        onDrillDown({
          widgetId: widget.id,
          widgetTitle: widget.title,
          groupByField: widget.groupBy!,
          groupByValue: rawValue,
          groupByLabel: displayLabel,
          dateGranularity: widget.dateGranularity,
          dataSource: widget.dataSource ?? "builtin",
          objectType: widget.objectType,
          existingFilters: advancedFilters,
        });
      }
    : undefined;

  // Apply sort + max categories (skip for date groupby — chronological order)
  const sortedData = isDateGroupby
    ? rawChartData
    : sortChartData(rawChartData, fmt.sortOrder);
  const chartData = isDateGroupby
    ? sortedData
    : applyMaxCategories(sortedData, fmt.maxCategories ?? 20);

  const groupByLabel = buildGroupByLabel(widget.groupBy, widget.dateGranularity, schemaLabels);
  const valueLabel = buildAggLabel(widget.aggregation, schemaLabels);

  const exportBtn = !loading && chartData.length > 0 && (
    <div className="absolute top-2 right-2 z-10 opacity-0 group-hover:opacity-100 transition-opacity">
      <ExportButton
        widgetRef={cardRef}
        title={widget.title}
        data={chartData}
        groupByLabel={groupByLabel}
        valueLabel={valueLabel}
      />
    </div>
  );

  function wrapCard(inner: React.ReactNode) {
    return (
      <div ref={cardRef} className="relative group h-full">
        {exportBtn}
        {inner}
      </div>
    );
  }

  if (widget.type === "metric_card") {
    // metricKey (when present) takes priority over the objectType/
    // aggregation/filters-derived total below — absent, `total` is exactly
    // what it was before this change.
    if (widget.metricKey && metricError) {
      return wrapCard(
        <ErrorState compact title="Could not load this metric" message={metricError} onRetry={retryMetric} />
      );
    }
    const total = widget.metricKey ? (metricValue ?? 0) : chartData.reduce((s, d) => s + d.value, 0);
    const metricClick = onDrillDown && !widget.metricKey
      ? () => onDrillDown({
          widgetId: widget.id,
          widgetTitle: widget.title,
          groupByField: "",
          groupByValue: "",
          groupByLabel: "All records",
          dataSource: widget.dataSource ?? "builtin",
          objectType: widget.objectType,
          existingFilters: advancedFilters,
        })
      : undefined;
    return wrapCard(
      <div onClick={metricClick} className={metricClick ? "cursor-pointer" : undefined}>
        <MetricCard
          title={widget.title}
          value={formatWidgetValue(total, fmt) || total.toLocaleString()}
          loading={loading}
        />
      </div>
    );
  }

  if (widget.type === "bar_chart" || widget.type === "bar_chart_horizontal") {
    const horizontal = widget.type === "bar_chart_horizontal";
    return wrapCard(
      <Card className="h-full">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">{widget.title}</CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex items-center justify-center h-[250px]">
              <RefreshCw className="h-5 w-5 animate-spin text-foreground-muted" />
            </div>
          ) : chartData.length === 0 ? (
            <p className="text-xs text-foreground-muted text-center py-8">No data</p>
          ) : (
            <BarChart data={chartData} height={250} horizontal={horizontal} color={fmt.primaryColor} onSegmentClick={handleSegmentClick ? (name) => handleSegmentClick(name) : undefined} />
          )}
        </CardContent>
      </Card>
    );
  }

  if (widget.type === "line_chart" || widget.type === "area_chart") {
    return wrapCard(
      <Card className="h-full">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">{widget.title}</CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex items-center justify-center h-[250px]">
              <RefreshCw className="h-5 w-5 animate-spin text-foreground-muted" />
            </div>
          ) : chartData.length === 0 ? (
            <p className="text-xs text-foreground-muted text-center py-8">No data</p>
          ) : (
            <LineChart data={chartData} height={250} area={widget.type === "area_chart"} color={fmt.primaryColor} onSegmentClick={handleSegmentClick ? (name) => handleSegmentClick(name) : undefined} />
          )}
        </CardContent>
      </Card>
    );
  }

  if (widget.type === "scatter") {
    const scatterData = chartData.map((d) => ({ name: d.name, x: d.value, y: d.value }));
    return wrapCard(
      <Card className="h-full">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">{widget.title}</CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex items-center justify-center h-[250px]">
              <RefreshCw className="h-5 w-5 animate-spin text-foreground-muted" />
            </div>
          ) : chartData.length === 0 ? (
            <p className="text-xs text-foreground-muted text-center py-8">No data</p>
          ) : (
            <ScatterChart data={scatterData} height={250} color={fmt.primaryColor} />
          )}
        </CardContent>
      </Card>
    );
  }

  if (widget.type === "stacked_bar") {
    // Group chart data into a single series (simplified — full multi-series requires stackBy field)
    return wrapCard(
      <Card className="h-full">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">{widget.title}</CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex items-center justify-center h-[250px]">
              <RefreshCw className="h-5 w-5 animate-spin text-foreground-muted" />
            </div>
          ) : chartData.length === 0 ? (
            <p className="text-xs text-foreground-muted text-center py-8">No data</p>
          ) : (
            <StackedBarChart
              categories={chartData.map((d) => d.name)}
              series={[{ name: valueLabel, data: chartData.map((d) => d.value) }]}
              height={250}
            />
          )}
        </CardContent>
      </Card>
    );
  }

  if (widget.type === "pie_chart") {
    return wrapCard(
      <Card className="h-full">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">{widget.title}</CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex items-center justify-center h-[250px]">
              <RefreshCw className="h-5 w-5 animate-spin text-foreground-muted" />
            </div>
          ) : chartData.length === 0 ? (
            <p className="text-xs text-foreground-muted text-center py-8">No data</p>
          ) : (
            <PieChart data={chartData} height={250} donut onSegmentClick={handleSegmentClick ? (name) => handleSegmentClick(name) : undefined} />
          )}
        </CardContent>
      </Card>
    );
  }

  if (widget.type === "funnel") {
    return wrapCard(
      <Card className="h-full">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">{widget.title}</CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex items-center justify-center h-[250px]">
              <RefreshCw className="h-5 w-5 animate-spin text-foreground-muted" />
            </div>
          ) : chartData.length === 0 ? (
            <p className="text-xs text-foreground-muted text-center py-8">No data</p>
          ) : (
            <FunnelChart data={chartData} height={250} onSegmentClick={handleSegmentClick ? (name) => handleSegmentClick(name) : undefined} />
          )}
        </CardContent>
      </Card>
    );
  }

  if (widget.type === "data_table") {
    return wrapCard(
      <Card className="h-full">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">{widget.title}</CardTitle>
        </CardHeader>
        <CardContent>
          <DataTable data={data} height={300} loading={loading} />
        </CardContent>
      </Card>
    );
  }

  // leaderboard (renders as a ranked list)
  return wrapCard(
    <Card className="h-full">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">{widget.title}</CardTitle>
      </CardHeader>
      <CardContent>
        {loading ? (
          <div className="flex items-center justify-center h-[200px]">
            <RefreshCw className="h-5 w-5 animate-spin text-foreground-muted" />
          </div>
        ) : chartData.length === 0 ? (
          <p className="text-xs text-foreground-muted text-center py-8">No data</p>
        ) : (
          <div className="space-y-2">
            {chartData.slice(0, 10).map((item, i) => (
              <div
                key={item.name}
                className="flex items-center justify-between rounded-lg border border-border-subtle px-3 py-2 cursor-pointer hover:bg-background-secondary/50 transition-colors"
                onClick={() => handleSegmentClick?.(item.name)}
              >
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold text-foreground-muted w-5">
                    #{i + 1}
                  </span>
                  <span className="text-sm text-foreground">{item.name}</span>
                </div>
                <span className="text-sm font-semibold text-accent">
                  {item.value.toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ─── Quarter Progression Card ────────────────────────────────────

function QuarterProgressionCard() {
  const [data, setData] = useState<{
    quarter: string;
    weeks: { weekStart: string; closedWon: number; quota: number }[];
    totalClosed: number;
    quota: number;
  } | null>(null);

  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    fetchJson<NonNullable<typeof data> & { error?: string }>("/api/dashboard/quarter-progression")
      .then((d) => { if (d.error) throw new Error(d.error); setData(d); })
      .catch((e) => setError(e instanceof Error ? e.message : "Request failed"));
  }, []);

  useEffect(() => { load(); }, [load]);

  const fmt = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);

  if (error) return <ErrorState compact title="Could not load quarter progression" message={error} onRetry={load} />;
  if (!data || data.weeks.length === 0) return null;

  const maxVal = Math.max(...data.weeks.map((w) => Math.max(w.closedWon, w.quota)), 1);

  return (
    <Card data-testid="quarter-progression">
      <CardHeader>
        <CardTitle className="text-sm font-semibold">{data.quarter} Progression</CardTitle>
        <CardDescription className="text-xs" data-testid="quarter-progression-summary">{fmt(data.totalClosed)} closed{data.quota > 0 ? ` of ${fmt(data.quota)} quota` : ""}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex items-end gap-1" style={{ height: 140 }}>
          {data.weeks.map((w, i) => {
            const closedH = (w.closedWon / maxVal) * 100;
            const quotaH = (w.quota / maxVal) * 100;
            return (
              <div key={i} className="flex-1 flex flex-col items-center gap-1">
                <div className="w-full relative" style={{ height: 120 }}>
                  {data.quota > 0 && <div className="absolute bottom-0 w-full bg-skeleton rounded-t" style={{ height: `${quotaH}%` }} />}
                  <div className="absolute bottom-0 w-full bg-success-muted0 rounded-t" style={{ height: `${closedH}%`, zIndex: 1 }} />
                </div>
                <span className="text-[9px] text-foreground-muted">W{i + 1}</span>
              </div>
            );
          })}
        </div>
        <div className="mt-2 flex gap-4 text-[10px] text-foreground-secondary">
          <span className="flex items-center gap-1"><span className="h-2 w-2 rounded bg-success-muted0" /> Closed-Won</span>
          {data.quota > 0 && <span className="flex items-center gap-1"><span className="h-2 w-2 rounded bg-skeleton" /> Quota Pace</span>}
        </div>
      </CardContent>
    </Card>
  );
}

// ─── Change Feed Card ────────────────────────────────────────────

function ChangeFeedCard() {
  const [changes, setChanges] = useState<{
    type: string; dealName: string; description: string; value: number | null; timestamp: string;
  }[]>([]);

  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    fetchJson<{ changes?: typeof changes }>("/api/dashboard/changes")
      .then((d) => { if (d.changes) setChanges(d.changes.slice(0, 10)); })
      .catch((e) => setError(e instanceof Error ? e.message : "Request failed"));
  }, []);

  useEffect(() => { load(); }, [load]);

  const fmt = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);
  const icons: Record<string, string> = { stage_change: "🔄", amount_change: "💰", close_date_change: "📅", new_deal: "✨" };

  if (error) return <ErrorState compact title="Could not load recent changes" message={error} onRetry={load} />;

  if (changes.length === 0) return (
    <Card data-testid="change-feed">
      <CardHeader><CardTitle className="text-sm font-semibold">Recent Changes</CardTitle></CardHeader>
      <CardContent><p className="py-4 text-center text-sm text-foreground-muted" data-testid="change-feed-empty">All quiet — no changes in the last 7 days</p></CardContent>
    </Card>
  );

  return (
    <Card data-testid="change-feed">
      <CardHeader><CardTitle className="text-sm font-semibold">Recent Changes</CardTitle></CardHeader>
      <CardContent>
        <div className="space-y-2 max-h-[280px] overflow-y-auto">
          {changes.map((c, i) => (
            <div key={i} className="flex items-start gap-2 rounded-lg border border-border-subtle p-2.5" data-testid="change-feed-item">
              <span className="text-sm">{icons[c.type] || "📌"}</span>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-foreground truncate">{c.dealName}</p>
                <p className="text-xs text-foreground-secondary">{c.description}</p>
              </div>
              <div className="text-right shrink-0">
                {c.value != null && <p className="text-xs font-medium text-foreground-secondary">{fmt(c.value)}</p>}
                <p className="text-[10px] text-foreground-muted">{new Date(c.timestamp).toLocaleDateString()}</p>
              </div>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

// ─── Revenue Bridge Card ─────────────────────────────────────────

function RevenueBridgeCard() {
  const [data, setData] = useState<{
    pipeline: { weightedValue: number; dealCount: number };
    bookings: { value: number; dealCount: number };
    recognized: { value: number };
    deferred: { value: number };
  } | null>(null);
  const [period, setPeriod] = useState("quarter");

  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    fetchJson<NonNullable<typeof data> & { error?: string }>(`/api/dashboard/revenue-bridge?period=${period}`)
      .then((d) => { if (d.error) throw new Error(d.error); setData(d); })
      .catch((e) => { setData(null); setError(e instanceof Error ? e.message : "Request failed"); });
  }, [period]);

  useEffect(() => { load(); }, [load]);

  const fmt = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);

  if (error) return <ErrorState compact title="Could not load the pipeline to revenue bridge" message={error} onRetry={load} />;
  if (!data) return null;

  const stages = [
    { label: "Pipeline (Weighted)", value: data.pipeline.weightedValue, count: data.pipeline.dealCount, color: "bg-accent-light", textColor: "text-accent" },
    { label: "Bookings", value: data.bookings.value, count: data.bookings.dealCount, color: "bg-success-muted", textColor: "text-success" },
    { label: "Recognized", value: data.recognized.value, color: "bg-success-muted", textColor: "text-success" },
    { label: "Deferred", value: data.deferred.value, color: "bg-warning-muted", textColor: "text-warning" },
  ];

  const maxVal = Math.max(...stages.map((s) => s.value), 1);

  return (
    <Card data-testid="revenue-bridge">
      <CardHeader>
        <div className="flex items-center justify-between">
          <CardTitle className="text-sm font-semibold">Pipeline → Revenue Bridge</CardTitle>
          <div className="flex rounded-lg border border-border bg-background-secondary p-0.5">
            {["month", "quarter", "year"].map((p) => (
              <button key={p} onClick={() => setPeriod(p)} data-testid={`bridge-period-${p}`} className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${period === p ? "bg-surface text-foreground shadow-sm" : "text-foreground-secondary hover:text-foreground-secondary"}`}>
                {p === "month" ? "Month" : p === "quarter" ? "Quarter" : "Year"}
              </button>
            ))}
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <div className="flex items-end gap-3">
          {stages.map((stage, i) => (
            <div key={stage.label} className="flex-1 flex flex-col items-center gap-2" data-testid="bridge-stage">
              <p className={`text-lg font-bold ${stage.textColor}`}>{fmt(stage.value)}</p>
              <div className="w-full rounded-lg overflow-hidden bg-background-tertiary" style={{ height: 120 }}>
                <div
                  className={`w-full ${stage.color} rounded-lg transition-all duration-500`}
                  style={{ height: `${Math.max((stage.value / maxVal) * 100, 4)}%`, marginTop: `${100 - Math.max((stage.value / maxVal) * 100, 4)}%` }}
                />
              </div>
              <p className="text-xs font-medium text-foreground-secondary text-center">{stage.label}</p>
              {"count" in stage && stage.count !== undefined && <p className="text-[10px] text-foreground-muted">{stage.count} deals</p>}
              {i < stages.length - 1 && (
                <div className="absolute" style={{ display: "none" }}>→</div>
              )}
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

// useContainerWidth observes its ref only in a mount-time effect, so it must
// live in a component that mounts together with the grid's container. Called
// from the page it saw the list view's null ref and kept its 1280px default.
function MeasuredGrid({ children }: { children: (width: number) => React.ReactNode }) {
  const { width, mounted, containerRef } = useContainerWidth({ measureBeforeMount: true });
  return <div ref={containerRef}>{mounted && children(width)}</div>;
}

function DashboardsPageContent() {
  const router = useRouter();
  const homeQuoteSlot = useHomeQuoteSlot();
  const searchParams = useSearchParams();

  const [view, setView] = useState<"list" | "create" | "detail">("list");
  const [dashboards, setDashboards] = useState<Dashboard[]>([]);
  const [loadingDashboards, setLoadingDashboards] = useState(true);
  const [dashboardsError, setDashboardsError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [activeDashboard, setActiveDashboard] = useState<Dashboard | null>(
    null
  );

  // Widget drawer state
  const [showDrawer, setShowDrawer] = useState(false);
  const [drawerWidget, setDrawerWidget] = useState<DashboardWidget | null>(null);

  // Org settings (fiscal year start month for filter bar)
  const orgSettings = useOrgSettings();

  // Dashboard filter state
  const [activeFilterValues, setActiveFilterValues] = useState<ActiveFilterValues>({});
  const [editMode, setEditMode] = useState(false);

  // Meeting-view preset state — reconfigures the detail view client-side
  const [activePreset, setActivePreset] = useState<DashboardPreset | null>(null);

  // Pending deep-link from recipe page (?newWidget=1&datasetId=xxx)
  const pendingDeepLinkRef = useRef<string | null>(null);

  // Drill-down state
  const [drillDownEvent, setDrillDownEvent] = useState<DrillDownEvent | null>(null);

  // Schedule panel state
  const [showSchedulePanel, setShowSchedulePanel] = useState(false);

  // Debounced layout save
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fetchDashboards = useCallback(() => {
    setLoadingDashboards(true);
    setDashboardsError(null);
    fetchJson<{ dashboards: Dashboard[] }>("/api/dashboards")
      .then((d) => setDashboards(d.dashboards || []))
      .catch((e: unknown) => {
        setDashboards([]);
        setDashboardsError(
          e instanceof FetchJsonError
            ? `Failed to load dashboards: ${e.message}`
            : "Could not reach the server. Check your connection and try again."
        );
      })
      .finally(() => setLoadingDashboards(false));
  }, []);

  useEffect(() => {
    fetchDashboards();
  }, [fetchDashboards]);

  // Deep-link from recipe page: capture ?newWidget=1&datasetId=xxx immediately, clean URL
  useEffect(() => {
    const newWidget = searchParams.get("newWidget");
    const datasetId = searchParams.get("datasetId");
    if (newWidget === "1" && datasetId) {
      pendingDeepLinkRef.current = datasetId;
      router.replace("/dashboards");
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Deep-link to a specific dashboard (e.g. from a scheduled delivery email/Slack message)
  useEffect(() => {
    const dashboardId = searchParams.get("dashboardId");
    if (!dashboardId || loadingDashboards || dashboards.length === 0) return;
    const target = dashboards.find((d) => d.id === dashboardId);
    if (target) {
      setActiveDashboard(target);
      setView("detail");
      router.replace("/dashboards");
    }
  }, [dashboards, loadingDashboards, searchParams, router]);

  // Guards the auto-create-on-empty branch so a slow POST + fetchDashboards
  // round-trip doesn't fire a second creation while the first is in flight.
  const deepLinkCreatingRef = useRef(false);

  // Apply pending deep-link once dashboards have loaded (D-F21). With at least
  // one dashboard, open the widget drawer on the first one preloaded with the
  // dataset. With ZERO dashboards the intent used to be silently dropped — now
  // we auto-create "My dashboard" and re-run this effect once it lands.
  useEffect(() => {
    if (!pendingDeepLinkRef.current || loadingDashboards) return;

    const openDrawerForDataset = (dashboard: Dashboard, datasetId: string) => {
      setActiveDashboard(dashboard);
      setView("detail");
      setDrawerWidget({
        id: crypto.randomUUID(),
        type: "bar_chart",
        title: "",
        dataSource: "dataset",
        datasetId,
        col: 0,
        row: Infinity,
        width: 6,
        height: 4,
      });
      setShowDrawer(true);
    };

    if (dashboards.length > 0) {
      const datasetId = pendingDeepLinkRef.current;
      pendingDeepLinkRef.current = null;
      deepLinkCreatingRef.current = false;
      openDrawerForDataset(dashboards[0], datasetId);
      return;
    }

    // Zero dashboards: create one, then let the refreshed list re-trigger the
    // branch above (pendingDeepLinkRef is intentionally left set).
    if (deepLinkCreatingRef.current) return;
    deepLinkCreatingRef.current = true;
    toast.info("Creating a dashboard for this widget…");
    fetch("/api/dashboards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "My dashboard",
        description: "Created to hold a widget from a recipe result.",
        config: { widgets: [] },
      }),
    })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("create failed"))))
      .then((data) => {
        const datasetId = pendingDeepLinkRef.current;
        pendingDeepLinkRef.current = null;
        deepLinkCreatingRef.current = false;
        setDashboards((prev) => [data.dashboard, ...prev]);
        if (datasetId) openDrawerForDataset(data.dashboard, datasetId);
      })
      .catch(() => {
        deepLinkCreatingRef.current = false;
        pendingDeepLinkRef.current = null;
        toast.error("Could not create a dashboard for this widget. Create one, then add the widget.");
      });
  }, [dashboards, loadingDashboards]);

  // Cleanup debounce timeout on unmount
  useEffect(() => {
    return () => {
      if (saveTimeoutRef.current) {
        clearTimeout(saveTimeoutRef.current);
      }
    };
  }, []);

  async function handleCreateDefaultDashboard() {
    setSaving(true);
    try {
      const res = await fetch("/api/dashboards", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Pipeline Overview",
          description: "Default dashboard with pipeline charts and key metrics",
          config: getDefaultDashboardConfig(),
        }),
      });
      if (res.ok) {
        const data = await res.json();
        fetchDashboards();
        setActiveDashboard(data.dashboard);
        setView("detail");
      } else {
        const d = await res.json().catch(() => ({}));
        toast.error(d.error || "Failed to create dashboard");
      }
    } catch {
      toast.error("Failed to create dashboard");
    } finally {
      setSaving(false);
    }
  }

  function handleDrawerSave(widget: DashboardWidget) {
    if (!activeDashboard) return;
    const existingWidgets = activeDashboard.config.widgets || [];
    const updatedWidgets = drawerWidget
      ? existingWidgets.map((w) => (w.id === drawerWidget.id ? widget : w))
      : [...existingWidgets, widget];
    const updatedConfig = { ...activeDashboard.config, widgets: updatedWidgets };

    fetch(`/api/dashboards/${activeDashboard.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config: updatedConfig }),
    })
      .then((res) => { if (res.ok) return res.json(); throw new Error("Failed"); })
      .then((data) => {
        setActiveDashboard(data.dashboard);
        setShowDrawer(false);
        setDrawerWidget(null);
        fetchDashboards();
      })
      .catch(() => { toast.error("Failed to save widget"); });
  }

  async function removeWidget(widgetId: string) {
    if (!activeDashboard) return;
    const updatedConfig = {
      ...activeDashboard.config,
      widgets: activeDashboard.config.widgets.filter((w) => w.id !== widgetId),
    };
    try {
      const res = await fetch(`/api/dashboards/${activeDashboard.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ config: updatedConfig }),
      });
      if (res.ok) {
        const data = await res.json();
        setActiveDashboard(data.dashboard);
        fetchDashboards();
      } else {
        toast.error("Failed to remove widget");
      }
    } catch {
      toast.error("Failed to remove widget");
    }
  }

  async function deleteDashboard(id: string) {
    try {
      const res = await fetch(`/api/dashboards/${id}`, { method: "DELETE" });
      if (res.ok) {
        toast.success("Dashboard deleted");
      } else {
        toast.error("Failed to delete dashboard");
      }
      fetchDashboards();
      if (activeDashboard?.id === id) {
        setActiveDashboard(null);
        setView("list");
      }
    } catch {
      toast.error("Failed to delete dashboard");
    }
  }

  function updateWidgetConnectedFilters(widgetId: string, filterIds: string[]) {
    if (!activeDashboard) return;
    const updatedConfig = {
      ...activeDashboard.config,
      widgets: activeDashboard.config.widgets.map((w) =>
        w.id === widgetId ? { ...w, connectedFilterIds: filterIds } : w
      ),
    };
    fetch(`/api/dashboards/${activeDashboard.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config: updatedConfig }),
    })
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .then((d) => { if (d) { setActiveDashboard(d.dashboard); fetchDashboards(); } })
      .catch(() => toast.error("Could not save the dashboard change. Reload the dashboard and try again."));
  }

  function updateWidgetPivotConfig(widgetId: string, pivotConfig: DashboardWidget["pivotConfig"]) {
    if (!activeDashboard) return;
    const updatedConfig = {
      ...activeDashboard.config,
      widgets: activeDashboard.config.widgets.map((w) =>
        w.id === widgetId ? { ...w, pivotConfig } : w
      ),
    };
    fetch(`/api/dashboards/${activeDashboard.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config: updatedConfig }),
    })
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .then((d) => { if (d) setActiveDashboard(d.dashboard); })
      .catch(() => toast.error("Could not save the dashboard change. Reload the dashboard and try again."));
  }

  function handleAddFilter(def: Omit<DashboardFilterDef, "id">) {
    if (!activeDashboard) return;
    const newFilter: DashboardFilterDef = { ...def, id: crypto.randomUUID() };
    const updatedConfig = {
      ...activeDashboard.config,
      filters: [...(activeDashboard.config.filters || []), newFilter],
    };
    fetch(`/api/dashboards/${activeDashboard.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config: updatedConfig }),
    })
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .then((d) => { if (d) { setActiveDashboard(d.dashboard); fetchDashboards(); } })
      .catch(() => toast.error("Could not save the new filter. Reload the dashboard and try again."));
  }

  function handleRemoveFilter(filterId: string) {
    if (!activeDashboard) return;
    const updatedConfig = {
      ...activeDashboard.config,
      filters: (activeDashboard.config.filters || []).filter((f) => f.id !== filterId),
      widgets: activeDashboard.config.widgets.map((w) => ({
        ...w,
        connectedFilterIds: (w.connectedFilterIds || []).filter((id) => id !== filterId),
      })),
    };
    fetch(`/api/dashboards/${activeDashboard.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config: updatedConfig }),
    })
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .then((d) => {
        if (d) {
          setActiveDashboard(d.dashboard);
          setActiveFilterValues((prev) => { const n = { ...prev }; delete n[filterId]; return n; });
          fetchDashboards();
        }
      })
      .catch(() => toast.error("Could not remove the filter. Reload the dashboard and try again."));
  }

  function handleLayoutChange(layout: Layout) {
    if (!activeDashboard) return;

    const widgetMap = new Map(
      activeDashboard.config.widgets.map((w) => [w.id, w])
    );

    const updatedWidgets = layout
      .map((item) => {
        const widget = widgetMap.get(item.i);
        if (!widget) return null;
        return {
          ...widget,
          col: item.x,
          row: item.y,
          width: item.w,
          height: item.h,
        };
      })
      .filter(Boolean) as DashboardWidget[];

    const updatedDashboard = {
      ...activeDashboard,
      config: { ...activeDashboard.config, widgets: updatedWidgets },
    };

    // Update local state immediately for responsiveness
    setActiveDashboard(updatedDashboard);

    // Debounced save to API
    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
    }
    saveTimeoutRef.current = setTimeout(() => {
      fetch(`/api/dashboards/${activeDashboard.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ config: updatedDashboard.config }),
      })
        .then((res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          fetchDashboards();
        })
        .catch(() => toast.error("Could not save the dashboard layout. Your arrangement will be lost on reload."));
    }, 300);
  }

  // ─── Detail view ─────────────────────────────────────────────

  if (view === "detail" && activeDashboard) {
    const widgets = activeDashboard.config.widgets || [];

    const gridLayout: LayoutItem[] = widgets.map((widget) => ({
      i: widget.id,
      x: widget.col,
      y: widget.row,
      w: widget.width,
      h: widget.height,
      minW: 2,
      minH: 2,
    }));

    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => { setActivePreset(null); setView("list"); }}
              className="gap-1.5"
              data-testid="dashboard-back"
            >
              <ArrowLeft className="h-4 w-4" /> Back
            </Button>
            <div>
              <h1 className="text-2xl font-bold text-foreground" data-testid="dashboard-title">
                {activeDashboard.name}
              </h1>
              {activeDashboard.description && (
                <p className="text-sm text-foreground-secondary">
                  {activeDashboard.description}
                </p>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <PresetSelector activePresetId={activePreset?.id ?? null} onSelect={setActivePreset} />
            <Button
              variant="ghost"
              className="gap-2 text-sm"
              onClick={() => setShowSchedulePanel(true)}
              data-testid="dashboard-schedule"
            >
              <Clock className="h-4 w-4" /> Schedule
            </Button>
            <Button
              variant={editMode ? "default" : "ghost"}
              className="gap-2 text-sm"
              onClick={() => setEditMode(!editMode)}
              data-testid="dashboard-edit-toggle"
            >
              {editMode ? "Done editing" : "Edit dashboard"}
            </Button>
            {editMode && (
              <Button
                className="gap-2"
                onClick={() => { setDrawerWidget(null); setShowDrawer(true); }}
                data-testid="dashboard-add-widget"
              >
                <Plus className="h-4 w-4" />
                Add Widget
              </Button>
            )}
            {editMode && (
              // Pick a metric with Guided metrics; it comes back here as a dataset widget.
              <Button
                variant="outline"
                className="gap-2"
                onClick={() => router.push(`/reports/guided?dashboardId=${activeDashboard.id}`)}
                data-testid="dashboard-add-guided-metric"
              >
                <Sparkles className="h-4 w-4" />
                Add a guided metric
              </Button>
            )}
          </div>
        </div>

        {activePreset ? (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            {activePreset.sections.map((section) => (
              <PresetSectionCard key={section.endpoint + section.title} section={section} />
            ))}
          </div>
        ) : (
          <>
            <WidgetDrawer
              open={showDrawer}
              onClose={() => { setShowDrawer(false); setDrawerWidget(null); }}
              onSave={handleDrawerSave}
              initialWidget={drawerWidget ?? undefined}
            />

            {/* Dashboard Filter Bar */}
            <FilterBar
              filters={(activeDashboard.config.filters || []) as DashboardFilter[]}
              activeValues={activeFilterValues}
              onValueChange={(filterId, value) =>
                setActiveFilterValues((prev) => ({ ...prev, [filterId]: value }))
              }
              onClearAll={() => setActiveFilterValues({})}
              editMode={editMode}
              onAddFilter={handleAddFilter}
              onRemoveFilter={handleRemoveFilter}
              fiscalYearStartMonth={orgSettings.fiscalYearStartMonth}
              widgets={widgets}
            />

            {widgets.length === 0 ? (
              <EmptyState
                title="No widgets yet"
                description="Add your first widget to start building this dashboard."
              />
            ) : (
              <MeasuredGrid>
                {(containerWidth) => (
                <ResponsiveGridLayout
                  width={containerWidth}
                  layouts={{ lg: gridLayout }}
                  cols={{ lg: 12, md: 8, sm: 4, xs: 2 }}
                  rowHeight={80}
                  onLayoutChange={(layout: Layout) => handleLayoutChange(layout)}
                  dragConfig={{ cancel: ".widget-remove-btn" }}
                  compactor={verticalCompactor}
                  margin={[16, 16]}
                >
                  {widgets.map((widget) => (
                    <div key={widget.id} className="relative group" data-testid={`dashboard-widget-${widget.id}`}>
                      <WidgetRenderer
                        widget={widget}
                        dashboardFilters={activeDashboard.config.filters || []}
                        activeFilterValues={activeFilterValues}
                        onDrillDown={setDrillDownEvent}
                        onPivotConfigChange={(pivotConfig) => updateWidgetPivotConfig(widget.id, pivotConfig)}
                      />
                      <div className="widget-remove-btn absolute top-2 right-2 opacity-0 group-hover:opacity-100 transition-opacity flex gap-1 z-10">
                        {editMode && (activeDashboard.config.filters || []).length > 0 && (
                          <WidgetFilterConnector
                            widget={widget}
                            dashboardFilters={activeDashboard.config.filters || []}
                            onUpdate={(ids) => updateWidgetConnectedFilters(widget.id, ids)}
                          />
                        )}
                        <button
                          onClick={() => { setDrawerWidget(widget); setShowDrawer(true); }}
                          className="p-1 rounded bg-surface shadow-sm border border-border"
                          data-testid={`widget-edit-${widget.id}`}
                          title="Edit widget"
                        >
                          <Pencil className="h-3 w-3 text-foreground-muted hover:text-accent" />
                        </button>
                        <button
                          onClick={() => removeWidget(widget.id)}
                          className="p-1 rounded bg-surface shadow-sm border border-border"
                          data-testid={`widget-remove-${widget.id}`}
                          title="Remove widget"
                        >
                          <Trash2 className="h-3 w-3 text-foreground-muted hover:text-danger" />
                        </button>
                      </div>
                    </div>
                  ))}
                </ResponsiveGridLayout>
                )}
              </MeasuredGrid>
            )}

            {/* Drill-down panel */}
            <DrillDownPanel
              event={drillDownEvent}
              onClose={() => setDrillDownEvent(null)}
            />
          </>
        )}

        {/* Schedule panel */}
        <SchedulePanel
          dashboardId={activeDashboard.id}
          open={showSchedulePanel}
          onClose={() => setShowSchedulePanel(false)}
        />
      </div>
    );
  }

  // ─── Create view (template picker) ──────────────────────────

  async function handleTemplateSelect(name: string, config: { widgets: unknown[]; filters: unknown[] }) {
    setSaving(true);
    try {
      const res = await fetch("/api/dashboards", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, config }),
      });
      if (res.ok) {
        const data = await res.json();
        fetchDashboards();
        setActiveDashboard(data.dashboard);
        setView("detail");
      }
    } catch {
      // silent
    } finally {
      setSaving(false);
    }
  }

  if (view === "create") {
    return (
      <div className="space-y-6">
        <div className="flex items-center gap-3">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setView("list")}
            className="gap-1.5"
            data-testid="dashboard-create-back"
          >
            <ArrowLeft className="h-4 w-4" /> Back
          </Button>
          <h1 className="text-2xl font-bold text-foreground">New Dashboard</h1>
        </div>

        <TemplatePicker
          onSelect={handleTemplateSelect}
          onCancel={() => setView("list")}
        />
      </div>
    );
  }

  // ─── List view ────────────────────────────────────────────────

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Dashboards</h1>
          <p className="text-sm text-foreground-secondary">
            Custom dashboards with configurable widgets powered by your CRM data
          </p>
        </div>
        <Button className="gap-2" onClick={() => setView("create")} data-testid="dashboards-new">
          <Plus className="h-4 w-4" />
          New Dashboard
        </Button>
      </div>

      {homeQuoteSlot}

      {/* Revenue Bridge */}
      <RevenueBridgeCard />

      {/* Quarter Progression & Change Feed */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <QuarterProgressionCard />
        <ChangeFeedCard />
      </div>

      {loadingDashboards ? (
        <Card>
          <CardContent className="flex items-center justify-center py-16" data-testid="dashboards-loading">
            <div className="animate-pulse text-sm text-foreground-muted">
              Loading dashboards...
            </div>
          </CardContent>
        </Card>
      ) : dashboardsError ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center gap-3 py-16 text-center" data-testid="dashboards-error">
            <AlertTriangle className="h-6 w-6 text-danger" />
            <p className="text-sm text-foreground">{dashboardsError}</p>
            <Button variant="outline" size="sm" onClick={fetchDashboards} data-testid="dashboards-retry">
              Retry
            </Button>
          </CardContent>
        </Card>
      ) : dashboards.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-16 text-center" data-testid="dashboards-empty">
            <div className="flex h-14 w-14 items-center justify-center rounded-full bg-background-tertiary mb-4">
              <LayoutGrid className="h-7 w-7 text-foreground-muted" />
            </div>
            <h3 className="text-sm font-semibold text-foreground">
              No dashboards yet
            </h3>
            <p className="mt-1 text-sm text-foreground-secondary max-w-sm">
              Create your first dashboard to start building custom views of your
              CRM data, or start with a pre-built template.
            </p>
            <div className="flex gap-3 mt-4">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setView("create")}
                data-testid="dashboards-blank"
              >
                <Plus className="h-4 w-4 mr-1" />
                Blank Dashboard
              </Button>
              <Button
                size="sm"
                onClick={handleCreateDefaultDashboard}
                disabled={saving}
                data-testid="dashboards-create-default"
              >
                {saving ? (
                  <RefreshCw className="h-4 w-4 animate-spin mr-1" />
                ) : (
                  <LayoutGrid className="h-4 w-4 mr-1" />
                )}
                Create Default Dashboard
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-2 gap-4" data-testid="dashboards-list">
          {dashboards.map((dashboard) => (
            <Card
              key={dashboard.id}
              className="cursor-pointer hover:shadow-md transition-shadow"
              data-testid="dashboard-card"
              onClick={() => {
                setActiveDashboard(dashboard);
                setView("detail");
              }}
            >
              <CardContent className="p-5">
                <div className="flex items-start justify-between">
                  <div className="flex items-center gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-accent-light">
                      <LayoutGrid className="h-5 w-5 text-accent" />
                    </div>
                    <div>
                      <p className="text-sm font-semibold text-foreground" data-testid="dashboard-card-name">
                        {dashboard.name}
                      </p>
                      {dashboard.description && (
                        <p className="text-xs text-foreground-secondary mt-0.5">
                          {dashboard.description}
                        </p>
                      )}
                      <div className="flex items-center gap-2 mt-1">
                        <Badge variant="secondary" className="text-[10px]" data-testid="dashboard-card-widgets">
                          {dashboard.config.widgets?.length || 0} widget
                          {(dashboard.config.widgets?.length || 0) !== 1
                            ? "s"
                            : ""}
                        </Badge>
                        <span className="text-[10px] text-foreground-muted">
                          Created{" "}
                          {new Date(dashboard.createdAt).toLocaleDateString()}
                        </span>
                      </div>
                    </div>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    data-testid="dashboard-delete"
                    onClick={(e) => {
                      e.stopPropagation();
                      deleteDashboard(dashboard.id);
                    }}
                  >
                    <Trash2 className="h-3.5 w-3.5 text-foreground-muted" />
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

/** Suspense wrapper required because DashboardsPageContent uses useSearchParams() */
export default function DashboardsPage() {
  return (
    <Suspense fallback={null}>
      <DashboardsPageContent />
    </Suspense>
  );
}
