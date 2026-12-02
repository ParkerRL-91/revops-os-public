"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { MetricCard } from "@/components/charts/metric-card";
import { BarChart } from "@/components/charts/bar-chart";
import { StackedBarChart } from "@/components/charts/stacked-bar-chart";
import { LineChart } from "@/components/charts/line-chart";
import { DataTable } from "@/components/charts/data-table";
import { DrillDownPanel } from "@/components/dashboard/drill-down-panel";
import type { DrillDownEvent } from "@/lib/dashboard/drill-down";
import { buildForecastDrillDownFilters, type ForecastFieldMapping } from "@/lib/forecast/drill-down";
import { useScenarioStore } from "@/lib/forecast/scenario-store";
import { toast } from "sonner";
import { fetchJson } from "@/lib/fetch-json";
import { TrendingUp, DollarSign, BarChart3, Users, AlertTriangle } from "lucide-react";
import { EmptyState } from "@/components/empty-state";

function formatCurrency(n: number) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(n);
}

interface ForecastOutput {
  periodMonth: string;
  segmentKey: string;
  revenueTotal: number;
  revenueContracted: number;
  revenuePipeline: number;
  revenueForecasted: number;
  revenueSoftware: number;
  revenueServices: number;
  arrTotal: number;
  arrContracted: number;
  arrPipelineNew: number;
  arrPipelineCumulative: number;
  arrForecasted: number;
  arrNrrChange: number;
  bookingsTotal: number;
  bookingsSoftware: number;
  bookingsServices: number;
  // Layer split — null when the scenario predates the split (recompute to populate)
  bookingsContracted: number | null;
  bookingsPipeline: number | null;
  bookingsForecasted: number | null;
  cashTotal: number;
  cashContracted: number;
  cashPipelineRenewal: number;
  cashPipelineNewBusiness: number;
  cashForecasted: number;
  totalCustomers: number;
  newCustomers: number;
  dealCount: number;
  pipelineTotal: number;
}

interface Segment {
  key: string;
  displayName: string;
  color: string;
}

// Live-mode bookings exclude the Forecasted (staffing-model) layer.
// Falls back to bookingsTotal for scenarios computed before the layer
// split existed (recompute populates the split).
function liveBookings(o: ForecastOutput): number {
  if (o.bookingsContracted == null || o.bookingsPipeline == null) {
    return o.bookingsTotal;
  }
  return o.bookingsContracted + o.bookingsPipeline;
}

interface RiskDeal {
  hubspotId: string;
  dealName: string;
  amount: number;
  stage: string;
  closeDate: string | null;
  flags: string[];
  daysInStage: number | null; // null = no deal_stage_history row yet (unknown, not 0)
  hubspotUrl: string | null;
}

interface RiskData {
  deals: RiskDeal[];
  summary: {
    staleCount: number;
    slippedCount: number;
    noCloseDateCount: number;
    totalAtRisk: number;
    valueAtRisk: number;
  };
}

const RISK_FLAG_LABELS: Record<string, string> = {
  stale: "Stale",
  slipped: "Slipped",
  no_close_date: "No close date",
};

export default function ForecastSummaryPage() {
  const searchParams = useSearchParams();
  const isScenarioMode = searchParams.get("mode") === "scenarios";
  const { activeScenarioId, scenarios } = useScenarioStore();
  const activeScenario = scenarios.find((s) => s.id === activeScenarioId);
  const [outputs, setOutputs] = useState<ForecastOutput[]>([]);
  const [loading, setLoading] = useState(true);
  const [segments, setSegments] = useState<Segment[]>([]);
  const [activeSegment, setActiveSegment] = useState<string>("_total");
  const [fieldMappings, setFieldMappings] = useState<ForecastFieldMapping[]>([]);
  const [drillDownEvent, setDrillDownEvent] = useState<DrillDownEvent | null>(null);
  const [risks, setRisks] = useState<RiskData | null>(null);
  const [risksError, setRisksError] = useState(false);

  // At-risk open deals feed the forecast's Pipeline layer — same source as
  // the Pipeline page's Risks tab, unfiltered to match the forecast's deal set.
  useEffect(() => {
    fetch("/api/pipeline/risks")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("risks fetch failed"))))
      .then((data) => {
        if (data.deals && data.summary) setRisks(data);
        else setRisksError(true);
      })
      .catch(() => setRisksError(true));
  }, []);

  // Load segments, and reload them when the guided setup adds or renames markets.
  useEffect(() => {
    const load = () =>
      fetch("/api/forecast/segments")
        .then((r) => r.json())
        .then((data) => {
          if (data.segments) setSegments(data.segments);
          else if (data.error) toast.error("Failed to load forecast segments");
        })
        .catch(() => { toast.error("Failed to load forecast segments"); });
    load();
    window.addEventListener("scenario-config-changed", load);
    return () => window.removeEventListener("scenario-config-changed", load);
  }, []);

  // Load field mappings — needed to resolve real CRM property names for drill-down filters
  useEffect(() => {
    fetch("/api/forecast/field-mappings")
      .then((r) => r.json())
      .then((data) => setFieldMappings(data.mappings || []))
      .catch(() => {});
  }, []);

  const loadOutputs = useCallback(async () => {
    if (!activeScenarioId) return;
    setLoading(true);
    try {
      const data = await fetchJson<{ outputs?: ForecastOutput[] }>(
        `/api/forecast/scenarios/${activeScenarioId}`
      );
      setOutputs(data.outputs || []);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to load forecast data");
    } finally {
      setLoading(false);
    }
  }, [activeScenarioId]);

  useEffect(() => { loadOutputs(); }, [loadOutputs]);

  // Listen for recompute events
  useEffect(() => {
    const handler = () => loadOutputs();
    window.addEventListener("forecast-recomputed", handler);
    return () => window.removeEventListener("forecast-recomputed", handler);
  }, [loadOutputs]);

  // Determine which segment keys actually have data in outputs
  const availableSegmentKeys = useMemo(
    () => new Set(outputs.map((o) => o.segmentKey)),
    [outputs]
  );

  const totalRows = useMemo(
    () => outputs.filter((o) => o.segmentKey === activeSegment),
    [outputs, activeSegment]
  );

  // If selected segment has no data, fall back to _total
  const effectiveRows = totalRows.length > 0 ? totalRows : outputs.filter((o) => o.segmentKey === "_total");
  const effectiveSegmentKey = effectiveRows[0]?.segmentKey ?? "_total";

  // Current year filter
  const currentYear = new Date().getFullYear();
  const currentYearRows = effectiveRows.filter((o) =>
    o.periodMonth.startsWith(String(currentYear))
  );

  // KPI summaries — in Forecast mode, revenue = contracted + pipeline only
  const totalRevenue = isScenarioMode
    ? currentYearRows.reduce((s, o) => s + o.revenueTotal, 0)
    : currentYearRows.reduce((s, o) => s + o.revenueContracted + o.revenuePipeline, 0);
  const lastCurrentYearRow = currentYearRows[currentYearRows.length - 1];
  const currentARR = isScenarioMode
    ? lastCurrentYearRow?.arrTotal || 0
    : (lastCurrentYearRow?.arrContracted || 0) + (lastCurrentYearRow?.arrPipelineCumulative || 0);
  const totalBookings = isScenarioMode
    ? currentYearRows.reduce((s, o) => s + o.bookingsTotal, 0)
    : currentYearRows.reduce((s, o) => s + liveBookings(o), 0);
  const totalCustomers = currentYearRows[currentYearRows.length - 1]?.totalCustomers || 0;

  // Live-mode Bookings KPI/chart silently falls back to bookingsTotal (which
  // includes the Forecasted layer) for any row computed before the
  // bookings-layer split shipped — see liveBookings() above. Surface that so
  // the number doesn't look authoritative when it's actually the pre-split
  // total until the scenario is recomputed.
  const bookingsLayerSplitUnavailable =
    !isScenarioMode &&
    currentYearRows.some((o) => o.bookingsContracted == null || o.bookingsPipeline == null);

  // Revenue chart data — stacked layers (Forecast mode excludes Forecasted layer)
  const revenueChartData = useMemo(() => {
    return effectiveRows.map((o) => ({
      name: o.periodMonth,
      Contracted: o.revenueContracted,
      Pipeline: o.revenuePipeline,
      ...(isScenarioMode ? { Forecasted: o.revenueForecasted } : {}),
    }));
  }, [effectiveRows, isScenarioMode]);

  // Revenue chart click: only Contracted/Pipeline layers reconcile to a deal-level
  // filter (bookings recognized in that close month) — Forecasted has no underlying deals.
  const handleRevenueSegmentClick = useCallback(
    (periodMonth: string, seriesName: string) => {
      if (seriesName !== "Contracted" && seriesName !== "Pipeline") return;
      const layer = seriesName === "Contracted" ? "contracted" : "pipeline";
      const filters = buildForecastDrillDownFilters({
        layer,
        periodMonth,
        segmentKey: effectiveSegmentKey,
        fieldMappings,
      });
      setDrillDownEvent({
        widgetId: "forecast-revenue",
        widgetTitle: `${seriesName} — Deals Closing`,
        groupByField: "",
        groupByValue: "",
        groupByLabel: periodMonth,
        dataSource: "builtin",
        objectType: "deals",
        existingFilters: filters,
      });
    },
    [effectiveSegmentKey, fieldMappings]
  );

  // ARR chart data (Forecast mode excludes Forecasted layer, matching the KPI card)
  const arrChartData = useMemo(() => {
    return effectiveRows.map((o) => ({
      name: o.periodMonth,
      value: isScenarioMode ? o.arrTotal : o.arrContracted + o.arrPipelineCumulative,
    }));
  }, [effectiveRows, isScenarioMode]);

  // Bookings chart data (Forecast mode excludes the Forecasted layer, matching the KPI card)
  const bookingsChartData = useMemo(() => {
    return currentYearRows.map((o) => ({
      name: o.periodMonth,
      value: isScenarioMode ? o.bookingsSoftware + o.bookingsServices : liveBookings(o),
    }));
  }, [currentYearRows, isScenarioMode]);

  // Cash chart data (Forecast mode excludes Forecasted layer, matching ARR/Revenue)
  const cashChartData = useMemo(() => {
    return currentYearRows.map((o) => ({
      name: o.periodMonth,
      value: isScenarioMode
        ? o.cashTotal
        : o.cashContracted + o.cashPipelineRenewal + o.cashPipelineNewBusiness,
    }));
  }, [currentYearRows, isScenarioMode]);

  // Quarterly summary table
  const quarterlyTable = useMemo(() => {
    const quarters = new Map<string, {
      revenue: number; arr: number; bookings: number; cash: number; customers: number; deals: number;
    }>();

    for (const o of effectiveRows) {
      const [y, m] = o.periodMonth.split("-");
      const q = `Q${Math.ceil(parseInt(m) / 3)} ${y}`;

      const revenue = isScenarioMode ? o.revenueTotal : o.revenueContracted + o.revenuePipeline;
      const arr = isScenarioMode ? o.arrTotal : o.arrContracted + o.arrPipelineCumulative;
      const cash = isScenarioMode
        ? o.cashTotal
        : o.cashContracted + o.cashPipelineRenewal + o.cashPipelineNewBusiness;

      const bookings = isScenarioMode ? o.bookingsTotal : liveBookings(o);

      const existing = quarters.get(q) || { revenue: 0, arr: 0, bookings: 0, cash: 0, customers: 0, deals: 0 };
      existing.revenue += revenue;
      existing.bookings += bookings;
      existing.cash += cash;
      existing.customers = Math.max(existing.customers, o.totalCustomers);
      existing.arr = Math.max(existing.arr, arr);
      existing.deals += o.dealCount;
      quarters.set(q, existing);
    }

    return Array.from(quarters.entries()).map(([quarter, data]) => ({
      Quarter: quarter,
      Revenue: formatCurrency(data.revenue),
      ARR: formatCurrency(data.arr),
      Bookings: formatCurrency(data.bookings),
      Cash: formatCurrency(data.cash),
      Customers: data.customers,
    }));
  }, [effectiveRows, isScenarioMode]);

  if (!activeScenarioId) {
    return null; // Layout handles empty state
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <div className="animate-pulse text-sm text-foreground-muted">Loading forecast data...</div>
      </div>
    );
  }

  if (outputs.length === 0) {
    return (
      <EmptyState
        title="No forecast data yet"
        description="Set your growth, churn, and pricing assumptions, then click Recompute on the Assumptions tab to generate your first forecast."
        actionLabel="Open the Assumptions tab"
        actionHref="/forecast/assumptions?mode=scenarios"
      />
    );
  }

  // Available segment options (Total + segments that have data in outputs)
  const segmentOptions = [
    { key: "_total", label: "All Markets (Total)", hasData: availableSegmentKeys.has("_total") },
    ...segments.map((s) => ({
      key: s.key,
      label: s.displayName,
      hasData: availableSegmentKeys.has(s.key),
    })),
  ];

  return (
    <div className="space-y-6">
      {/* Segment Selector */}
      {segments.length > 0 && (
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-foreground-secondary">Market:</span>
          <div className="flex gap-1">
            {segmentOptions.map((opt) => (
              <button
                key={opt.key}
                onClick={() => setActiveSegment(opt.key)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  activeSegment === opt.key
                    ? "bg-accent-light text-accent border border-accent-muted"
                    : "bg-surface text-foreground-secondary border border-border hover:bg-surface-hover"
                } ${!opt.hasData ? "opacity-50" : ""}`}
                title={!opt.hasData ? "No forecast data for this segment. Run Recompute to generate." : ""}
              >
                {opt.label}
                {!opt.hasData && activeSegment === opt.key && (
                  <span className="ml-1 text-[10px] text-foreground-muted">(showing total)</span>
                )}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
        <MetricCard
          title={`Revenue (${currentYear})`}
          value={formatCurrency(totalRevenue)}
          icon={<DollarSign className="h-4 w-4" />}
        />
        <MetricCard
          title="Current ARR"
          value={formatCurrency(currentARR)}
          icon={<TrendingUp className="h-4 w-4" />}
        />
        <MetricCard
          title={`Bookings (${currentYear})`}
          value={formatCurrency(totalBookings)}
          icon={<BarChart3 className="h-4 w-4" />}
          tooltip={
            bookingsLayerSplitUnavailable
              ? "Layer split unavailable for one or more months in this range — showing the pre-split total (includes the Forecasted layer) until this scenario is recomputed."
              : undefined
          }
        />
        <MetricCard
          title="Total Customers"
          value={String(totalCustomers)}
          icon={<Users className="h-4 w-4" />}
        />
      </div>

      {/* Mode indicator banner */}
      {!isScenarioMode && (
        <div className="flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 dark:border-blue-900 dark:bg-blue-950/30 px-4 py-2.5">
          <BarChart3 className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
          <p className="text-sm text-blue-700 dark:text-blue-300">
            <span className="font-medium">Live Pipeline Forecast</span>
            {activeScenario ? (
              <span className="text-blue-600/80 dark:text-blue-400/80"> — showing contracted + pipeline revenue from &ldquo;{activeScenario.name}&rdquo;. Modeled projections available in Scenarios mode.</span>
            ) : (
              <span className="text-blue-600/80 dark:text-blue-400/80"> — showing contracted + pipeline revenue. Switch to Scenarios mode for assumption-driven modeling.</span>
            )}
          </p>
        </div>
      )}

      {/* Revenue by Layer */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            {isScenarioMode
              ? "Revenue — Contracted + Pipeline + Forecasted"
              : "Revenue — Contracted + Pipeline"}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <StackedBarChart
            categories={revenueChartData.map((d) => d.name)}
            series={[
              { name: "Contracted", data: revenueChartData.map((d) => d.Contracted ?? 0) },
              { name: "Pipeline", data: revenueChartData.map((d) => d.Pipeline ?? 0) },
              ...(isScenarioMode
                ? [{
                    name: "Forecasted",
                    data: revenueChartData.map(
                      (d) => ("Forecasted" in d ? (d as unknown as Record<string, number>).Forecasted ?? 0 : 0)
                    ),
                  }]
                : []),
            ]}
            onSegmentClick={handleRevenueSegmentClick}
          />
        </CardContent>
      </Card>

      {/* ARR Trend + Bookings side by side */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">ARR Trend</CardTitle>
          </CardHeader>
          <CardContent>
            <LineChart data={arrChartData} valueFormatter={formatCurrency} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Monthly Bookings ({currentYear})</CardTitle>
          </CardHeader>
          <CardContent>
            <BarChart data={bookingsChartData} valueFormatter={formatCurrency} />
          </CardContent>
        </Card>
      </div>

      {/* Cash Flow */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Cash Flow ({currentYear})</CardTitle>
        </CardHeader>
        <CardContent>
          <LineChart data={cashChartData} valueFormatter={formatCurrency} />
        </CardContent>
      </Card>

      {/* At-risk pipeline deals feeding the forecast's Pipeline layer */}
      {!risksError && (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0">
            <CardTitle className="flex items-center gap-2 text-base">
              <AlertTriangle className="h-4 w-4 text-warning" />
              At-Risk Pipeline Deals
            </CardTitle>
            <Link
              href="/pipeline?tab=risks"
              className="text-xs font-medium text-accent hover:underline"
            >
              Review all at-risk deals in the Pipeline Risks tab
            </Link>
          </CardHeader>
          <CardContent>
            {!risks ? (
              <p className="py-2 text-sm text-foreground-muted">Loading risk analysis...</p>
            ) : risks.deals.length === 0 ? (
              <p className="py-2 text-sm text-foreground-muted">
                No open deals feeding this forecast are currently flagged as at risk.
              </p>
            ) : (
              <div className="space-y-3">
                <p className="text-sm text-foreground-secondary">
                  {risks.summary.totalAtRisk} open{" "}
                  {risks.summary.totalAtRisk === 1 ? "deal" : "deals"} worth{" "}
                  {formatCurrency(risks.summary.valueAtRisk)} in the Pipeline layer{" "}
                  {risks.summary.totalAtRisk === 1 ? "is" : "are"} stale, slipped, or missing a
                  close date.
                </p>
                <div className="divide-y divide-border-subtle">
                  {risks.deals.slice(0, 5).map((d) => (
                    <div key={d.hubspotId} className="flex items-center justify-between gap-3 py-2">
                      <div className="min-w-0">
                        {d.hubspotUrl ? (
                          <a
                            href={d.hubspotUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="block truncate text-sm font-medium text-foreground hover:text-accent"
                            title="Open this deal in HubSpot"
                          >
                            {d.dealName}
                          </a>
                        ) : (
                          <span className="block truncate text-sm font-medium text-foreground">
                            {d.dealName}
                          </span>
                        )}
                        <span className="text-xs text-foreground-muted">
                          {d.stage || "No stage"} ·{" "}
                          {d.daysInStage === null ? "no stage history yet" : `${d.daysInStage} days in stage`}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <div className="flex gap-1">
                          {d.flags.map((f) => (
                            <span
                              key={f}
                              className="rounded-md border border-border bg-surface px-1.5 py-0.5 text-[10px] font-medium text-foreground-secondary"
                            >
                              {RISK_FLAG_LABELS[f] ?? f}
                            </span>
                          ))}
                        </div>
                        <span className="text-sm tabular-nums text-foreground">
                          {formatCurrency(d.amount)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Quarterly Summary Table */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Quarterly Summary</CardTitle>
        </CardHeader>
        <CardContent>
          <DataTable data={quarterlyTable} />
        </CardContent>
      </Card>

      <DrillDownPanel event={drillDownEvent} onClose={() => setDrillDownEvent(null)} />
    </div>
  );
}
