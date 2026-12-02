"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { MetricCard } from "@/components/charts/metric-card";
import { BarChart } from "@/components/charts/bar-chart";
import { WaterfallChart, type WaterfallSegment } from "@/components/charts/waterfall-chart";
import { Button } from "@/components/ui/button";
import { DollarSign, TrendingUp, Target, AlertTriangle, Filter, X, TrendingDown, ArrowUpRight, Zap, Trophy, HelpCircle, Layers } from "lucide-react";
import { useOwnerMap } from "@/hooks/use-owner-map";
import { useStageMap } from "@/hooks/use-stage-map";
import { useOrgSettings } from "@/hooks/use-org-settings";
import { DealDrawer, type DrillDeal } from "@/components/deal-drawer";
import { toast } from "sonner";
import { RelativeDatePicker } from "@/components/filters/relative-date-picker";
import type { DateRange } from "@/lib/date-presets";
import { fetchJson } from "@/lib/fetch-json";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { MetricTooltip } from "@/components/onboarding/metric-tooltip";
import { AnomalyBanner } from "@/components/anomaly-banner";

function fmt(n: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);
}

function pct(n: number) {
  return `${Math.round(n * 100)}%`;
}

interface PipelineOption {
  id: string;
  label: string;
}

interface MovementWeek {
  weekStart: string;
  weekEnd: string;
  added: { count: number; value: number };
  won: { count: number; value: number };
  lost: { count: number; value: number };
  moved: { count: number; value: number };
  net: number;
}

async function loadDrillDeals(params: URLSearchParams): Promise<DrillDeal[]> {
  const data = await fetchJson<{ data?: Record<string, unknown>[] }>(`/api/crm/query?${params}`);
  return (data.data ?? []).map((d) => ({
    hubspotId: d.hubspot_id as string,
    dealName: (d.dealname as string) || "Untitled",
    amount: Number(d.amount) || 0,
    stage: d.dealstage as string,
    closeDate: d.closedate as string | null,
    owner: d.hubspot_owner_id as string,
  }));
}

export default function AnalyticsPage() {
  const { ownerOptions, resolveOwner } = useOwnerMap();
  const { resolveStage } = useStageMap();
  const orgSettings = useOrgSettings();

  // Filter state
  const [closedFilter, setClosedFilter] = useState<"open" | "closed" | "all">("all");
  const [closeDateRange, setCloseDateRange] = useState<DateRange | null>(null);
  const [createDateRange, setCreateDateRange] = useState<DateRange | null>(null);
  const [pipelineFilter, setPipelineFilter] = useState<string>("");
  const [ownerFilter, setOwnerFilter] = useState<string>("");
  const [segmentFilter, setSegmentFilter] = useState<string>("");
  const [pipelines, setPipelines] = useState<PipelineOption[]>([]);

  // Segment state
  interface SegmentOption { name: string; color: string }
  const [segmentOptions, setSegmentOptions] = useState<SegmentOption[]>([]);
  interface SegmentRow { name: string; color: string; dealCount: number; winRate: number; avgCycleDays: number; avgAcv: number; totalPipeline: number; wonCount: number; lostCount: number; openCount: number }
  const [segmentData, setSegmentData] = useState<SegmentRow[] | null>(null);
  const [segmentError, setSegmentError] = useState<string | null>(null);
  const [segmentRetry, setSegmentRetry] = useState(0);

  useEffect(() => {
    fetch("/api/pipelines")
      .then((r) => r.json())
      .then((data) => {
        setPipelines(
          (data.pipelines ?? []).map((p: PipelineOption) => ({ id: p.id, label: p.label }))
        );
      })
      .catch(() => { toast.error("Failed to load pipeline list"); });
  }, []);

  // Load segment definitions for filter dropdown
  useEffect(() => {
    fetch("/api/segments")
      .then((r) => r.json())
      .then((data) => {
        const defs = (data.definitions ?? []).filter((d: { type: string }) => d.type === "segment");
        setSegmentOptions(defs.map((d: { name: string; color: string }) => ({ name: d.name, color: d.color })));
      })
      .catch(() => {});
  }, []);

  const hasFilters = closeDateRange || createDateRange || pipelineFilter || ownerFilter || segmentFilter || closedFilter !== "all";

  const buildQs = useCallback(() => {
    const params = new URLSearchParams();
    if (closedFilter === "open") params.set("closed", "false");
    if (closedFilter === "closed") params.set("closed", "true");
    if (closeDateRange?.from) params.set("closeDateFrom", closeDateRange.from);
    if (closeDateRange?.to) params.set("closeDateTo", closeDateRange.to);
    if (createDateRange?.from) params.set("createDateFrom", createDateRange.from);
    if (createDateRange?.to) params.set("createDateTo", createDateRange.to);
    if (pipelineFilter) params.set("pipeline", pipelineFilter);
    if (ownerFilter) params.set("owner", ownerFilter);
    const qs = params.toString();
    return qs ? `?${qs}` : "";
  }, [closedFilter, closeDateRange, createDateRange, pipelineFilter, ownerFilter]);

  // Data state
  const [quarterData, setQuarterData] = useState<{ quarter: string; totalClosed: number; quota: number; weeks: { weekStart: string; closedWon: number; quota: number }[] } | null>(null);
  const [bridgeData, setBridgeData] = useState<{ pipeline: { weightedValue: number; dealCount: number }; bookings: { value: number } } | null>(null);
  const [risksData, setRisksData] = useState<{ summary: { staleCount: number; slippedCount: number; valueAtRisk: number; totalAtRisk: number } } | null>(null);
  const [movementData, setMovementData] = useState<{ weeks: MovementWeek[] } | null>(null);
  const [arrData, setArrData] = useState<{ months: { month: string; newArr: number; churn: number; netChange: number; endingArr: number }[] } | null>(null);
  const [changesData, setChangesData] = useState<{ type: string; dealName: string; description: string; value: number | null; timestamp: string }[]>([]);
  const [velocityData, setVelocityData] = useState<{
    velocity: number;
    opportunities: number;
    avgDealSize: number;
    winRate: number;
    avgSalesCycle: number;
    trend?: { period: string; velocity: number; opportunities: number; avgDealSize: number; winRate: number; avgSalesCycle: number }[];
  } | null>(null);
  const [velocityDays, setVelocityDays] = useState<number>(90);

  // Win rate state
  interface WinRateData {
    overall: { winRate: number; wonCount: number; lostCount: number; totalClosed: number; priorWinRate: number | null; trend: string | null; trendDelta: number | null };
    byRep: { ownerId: string; wonCount: number; lostCount: number; winRate: number; avgDaysToCloseLost: number | null; avgDealSizeWon: number }[];
    bySource: { source: string; wonCount: number; lostCount: number; winRate: number }[];
    byAcvBand: { band: string; wonCount: number; lostCount: number; winRate: number }[];
  }
  const [winRateData, setWinRateData] = useState<WinRateData | null>(null);
  const [winRateError, setWinRateError] = useState<string | null>(null);
  const [winRateRetry, setWinRateRetry] = useState(0);
  const [winRateView, setWinRateView] = useState<"rep" | "source" | "band">("rep");

  // Drill-down state
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTitle, setDrawerTitle] = useState("");
  const [drawerSubtitle, setDrawerSubtitle] = useState("");
  const [drawerDeals, setDrawerDeals] = useState<DrillDeal[]>([]);
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [riskDeals, setRiskDeals] = useState<DrillDeal[]>([]);

  useEffect(() => {
    const qs = buildQs();
    // Use fetchJson so network failures and non-2xx responses surface as toast errors
    // rather than silently returning null and zeroing all metrics.
    const f = async (url: string) => {
      try {
        return await fetchJson(url + qs);
      } catch (e) {
        toast.error(e instanceof Error ? e.message : String(e));
        return null;
      }
    };
    Promise.all([
      f("/api/dashboard/quarter-progression"),
      f("/api/dashboard/revenue-bridge"),
      f("/api/pipeline/risks"),
      f("/api/pipeline/movement"),
      f("/api/analytics/arr-movement"),
      f("/api/dashboard/changes"),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ]).then(([q, b, r, m, a, c]: any[]) => {
      if (q && !q.error) setQuarterData(q);
      if (b && !b.error) setBridgeData(b);
      if (r && !r.error) {
        setRisksData(r);
        if (r.deals) setRiskDeals(r.deals.map((d: Record<string, unknown>) => ({
          hubspotId: d.hubspotId as string,
          dealName: d.dealName as string,
          amount: Number(d.amount) || 0,
          stage: d.stage as string,
          closeDate: d.closeDate as string | null,
          flags: d.flags as string[],
          daysInStage: d.daysInStage as number,
        })));
      }
      if (m && !m.error) setMovementData(m);
      if (a && !a.error) setArrData(a);
      if (c?.changes) setChangesData(c.changes.slice(0, 8));
    });
  }, [buildQs]);

  // Revenue velocity — separate effect since it has its own timeframe param
  useEffect(() => {
    const qs = buildQs();
    const sep = qs ? "&" : "?";
    fetch(`/api/analytics/revenue-velocity${qs}${sep}days=${velocityDays}`)
      .then((r) => r.json())
      .then((data) => { if (data && !data.error) setVelocityData(data); else if (data?.error) toast.error("Failed to load velocity data"); })
      .catch(() => { toast.error("Failed to load velocity data"); });
  }, [buildQs, velocityDays]);

  // Win rate — separate effect with date range
  useEffect(() => {
    const params = new URLSearchParams();
    if (closeDateRange?.from) params.set("startDate", closeDateRange.from);
    if (closeDateRange?.to) params.set("endDate", closeDateRange.to);
    if (pipelineFilter) params.set("pipeline", pipelineFilter);
    if (ownerFilter) params.set("owner", ownerFilter);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setWinRateError(null);
    fetchJson<WinRateData>(`/api/analytics/win-rate?${params}`)
      .then((d) => { setWinRateData(d); })
      .catch((e: unknown) => { setWinRateData(null); setWinRateError(e instanceof Error ? e.message : String(e)); });
  }, [closeDateRange, pipelineFilter, ownerFilter, winRateRetry]);

  // Segment analytics — fetch metrics broken out by segment
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (segmentOptions.length === 0) { setSegmentData(null); setSegmentError(null); return; }
    const params = new URLSearchParams();
    params.set("type", "segment");
    if (closeDateRange?.from) params.set("startDate", closeDateRange.from);
    if (closeDateRange?.to) params.set("endDate", closeDateRange.to);
    if (pipelineFilter) params.set("pipeline", pipelineFilter);
    if (ownerFilter) params.set("owner", ownerFilter);
    setSegmentError(null);
    fetchJson<{ segments?: SegmentRow[] }>(`/api/analytics/by-segment?${params}`)
      .then((d) => { if (d?.segments) setSegmentData(d.segments); })
      .catch((e: unknown) => { setSegmentData(null); setSegmentError(e instanceof Error ? e.message : String(e)); });
  }, [closeDateRange, pipelineFilter, ownerFilter, segmentOptions, segmentRetry]);

  // Derive waterfall data from movement
  const waterfallData: WaterfallSegment[] = useMemo(() => {
    if (!movementData?.weeks?.length) return [];
    const weeks = movementData.weeks;
    const totalAdded = weeks.reduce((s, w) => s + w.added.value, 0);
    const totalWon = weeks.reduce((s, w) => s + w.won.value, 0);
    const totalLost = weeks.reduce((s, w) => s + w.lost.value, 0);
    const totalMoved = weeks.reduce((s, w) => s + w.moved.value, 0);

    // Estimate starting value: first week net minus that week's added, since we don't have a separate starting pipeline endpoint
    // Alternatively compute: ending = starting + added - won - lost
    // We'll derive starting from: ending - added + won + lost
    const ending = totalAdded - totalLost + totalMoved;
    const starting = ending - totalAdded + totalLost;

    return [
      { name: "Starting Value", value: Math.abs(starting) || 0, type: "total" },
      { name: "New Deals", value: totalAdded, type: "increase" },
      { name: "Won", value: totalWon, type: "decrease" },
      { name: "Lost", value: totalLost, type: "decrease" },
      { name: "Ending Value", value: Math.abs(ending) || 0, type: "total" },
    ];
  }, [movementData]);

  // Derived metrics from movement
  const movementMetrics = useMemo(() => {
    if (!movementData?.weeks?.length) return null;
    const weeks = movementData.weeks;
    const totalAdded = weeks.reduce((s, w) => s + w.added.value, 0);
    const totalWon = weeks.reduce((s, w) => s + w.won.value, 0);
    const totalLost = weeks.reduce((s, w) => s + w.lost.value, 0);
    const totalPipelineValue = totalAdded + totalWon;
    const slippedDeals = weeks.reduce((s, w) => s + w.lost.count, 0);
    const totalDeals = weeks.reduce((s, w) => s + w.added.count + w.won.count + w.lost.count, 0);
    const slippedPct = totalDeals > 0 ? slippedDeals / totalDeals : 0;
    const leakagePct = totalPipelineValue > 0 ? totalLost / totalPipelineValue : 0;
    return { slippedPct, leakagePct, newPipeline: totalAdded };
  }, [movementData]);

  // ─── Drill-down helpers ───

  const openRiskDrawer = useCallback(() => {
    setDrawerTitle("Deals at Risk");
    setDrawerSubtitle(`${riskDeals.length} deals flagged as stale, slipped, or missing close date`);
    setDrawerDeals(riskDeals);
    setDrawerOpen(true);
  }, [riskDeals]);

  const openWaterfallDrillRef = useRef<((segmentName: string) => void) | null>(null);
  const openMovementDrillRef = useRef<((week: MovementWeek, category: "added" | "won" | "lost") => void) | null>(null);
  // DealDrawer has no error slot: an empty drawer would read as "no deals", so close it and surface the failure with a Retry.
  const failDrill = useCallback((e: unknown, retry: () => void) => {
    setDrawerOpen(false);
    toast.error(e instanceof Error ? e.message : "Could not load deals", { action: { label: "Retry", onClick: retry } });
  }, []);

  const openWaterfallDrill = useCallback((segmentName: string) => {
    setDrawerTitle(`${segmentName} — Deals`);
    setDrawerSubtitle("Deals matching this waterfall segment");
    setDrawerDeals([]);
    setDrawerLoading(true);
    setDrawerOpen(true);

    // Map segment name to CRM query filters
    let filters: { field: string; op: string; value: string }[] = [];
    if (segmentName === "Won") {
      filters = [{ field: "dealstage", op: "eq", value: "closedwon" }];
    } else if (segmentName === "Lost") {
      filters = [{ field: "dealstage", op: "eq", value: "closedlost" }];
    } else if (segmentName === "New Deals") {
      // New deals = recently created
      filters = [];
    }

    const params = new URLSearchParams();
    params.set("objectType", "deals");
    params.set("fields", "dealname,amount,dealstage,closedate,hubspot_owner_id");
    params.set("limit", "100");
    if (filters.length > 0) params.set("filters", JSON.stringify(filters));

    // Carry over page-level date filters
    if (closeDateRange?.from) params.append("filters", ""); // handled below
    const allFilters = [...filters];
    if (closeDateRange?.from) allFilters.push({ field: "closedate", op: "date_gte", value: closeDateRange.from });
    if (closeDateRange?.to) allFilters.push({ field: "closedate", op: "date_lte", value: closeDateRange.to });
    if (pipelineFilter) allFilters.push({ field: "pipeline", op: "eq", value: pipelineFilter });
    if (ownerFilter) allFilters.push({ field: "hubspot_owner_id", op: "eq", value: ownerFilter });

    const drillParams = new URLSearchParams();
    drillParams.set("objectType", "deals");
    drillParams.set("fields", "dealname,amount,dealstage,closedate,hubspot_owner_id");
    drillParams.set("limit", "100");
    if (allFilters.length > 0) drillParams.set("filters", JSON.stringify(allFilters));

    loadDrillDeals(drillParams)
      .then(setDrawerDeals)
      .catch((e: unknown) => failDrill(e, () => openWaterfallDrillRef.current?.(segmentName)))
      .finally(() => setDrawerLoading(false));
  }, [closeDateRange, pipelineFilter, ownerFilter, failDrill]);
  useEffect(() => { openWaterfallDrillRef.current = openWaterfallDrill; }, [openWaterfallDrill]);

  const openMovementDrill = useCallback((week: MovementWeek, category: "added" | "won" | "lost") => {
    const weekLabel = new Date(week.weekStart).toLocaleDateString("en-US", { month: "short", day: "numeric" });
    const labels = { added: "Added", won: "Won", lost: "Lost" };
    setDrawerTitle(`${labels[category]} Deals — Week of ${weekLabel}`);
    setDrawerSubtitle(`${week[category].count} deals, ${fmt(week[category].value)}`);
    setDrawerDeals([]);
    setDrawerLoading(true);
    setDrawerOpen(true);

    const filters: { field: string; op: string; value: string }[] = [];

    if (category === "won") {
      filters.push({ field: "dealstage", op: "eq", value: "closedwon" });
      filters.push({ field: "closedate", op: "date_gte", value: week.weekStart });
      filters.push({ field: "closedate", op: "date_lte", value: week.weekEnd });
    } else if (category === "lost") {
      filters.push({ field: "dealstage", op: "eq", value: "closedlost" });
      filters.push({ field: "closedate", op: "date_gte", value: week.weekStart });
      filters.push({ field: "closedate", op: "date_lte", value: week.weekEnd });
    } else {
      // Added = created that week
      filters.push({ field: "createdate", op: "date_gte", value: week.weekStart });
      filters.push({ field: "createdate", op: "date_lte", value: week.weekEnd });
    }

    if (pipelineFilter) filters.push({ field: "pipeline", op: "eq", value: pipelineFilter });
    if (ownerFilter) filters.push({ field: "hubspot_owner_id", op: "eq", value: ownerFilter });

    const params = new URLSearchParams();
    params.set("objectType", "deals");
    params.set("fields", "dealname,amount,dealstage,closedate,hubspot_owner_id");
    params.set("limit", "100");
    params.set("filters", JSON.stringify(filters));

    loadDrillDeals(params)
      .then(setDrawerDeals)
      .catch((e: unknown) => failDrill(e, () => openMovementDrillRef.current?.(week, category)))
      .finally(() => setDrawerLoading(false));
  }, [pipelineFilter, ownerFilter, failDrill]);
  useEffect(() => { openMovementDrillRef.current = openMovementDrill; }, [openMovementDrill]);

  const clearFilters = () => {
    setClosedFilter("all");
    setCloseDateRange(null);
    setCreateDateRange(null);
    setPipelineFilter("");
    setOwnerFilter("");
    setSegmentFilter("");
  };

  return (
    <div className="space-y-6">
      {/* Anomaly Alerts Banner */}
      <AnomalyBanner />

      <div>
        <h1 className="text-2xl font-bold text-foreground">Analytics</h1>
        <p className="text-sm text-foreground-secondary">Revenue performance, pipeline health, and key metrics</p>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-surface px-4 py-2.5">
        <div className="flex items-center gap-2 text-sm text-foreground-secondary">
          <Filter className="h-3.5 w-3.5" />
          <span className="text-xs font-medium">Filters</span>
        </div>
        <select
          value={closedFilter}
          onChange={(e) => setClosedFilter(e.target.value as "open" | "closed" | "all")}
          className="rounded-md border border-border bg-surface px-2 py-1.5 text-xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent-muted"
        >
          <option value="all">All Deals</option>
          <option value="open">Open Only</option>
          <option value="closed">Closed Only</option>
        </select>

        <div className="h-4 w-px bg-skeleton" />

        <RelativeDatePicker
          label="Close Date"
          value={closeDateRange}
          onChange={setCloseDateRange}
          fiscalYearStartMonth={orgSettings.fiscalYearStartMonth}
          compact
        />

        <RelativeDatePicker
          label="Create Date"
          value={createDateRange}
          onChange={setCreateDateRange}
          fiscalYearStartMonth={orgSettings.fiscalYearStartMonth}
          compact
        />

        <div className="h-4 w-px bg-skeleton" />

        <select
          value={pipelineFilter}
          onChange={(e) => setPipelineFilter(e.target.value)}
          className="rounded-md border border-border bg-surface px-2 py-1.5 text-xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent-muted"
        >
          <option value="">All Pipelines</option>
          {pipelines.map((p) => (
            <option key={p.id} value={p.id}>{p.label}</option>
          ))}
        </select>

        <select
          value={ownerFilter}
          onChange={(e) => setOwnerFilter(e.target.value)}
          className="rounded-md border border-border bg-surface px-2 py-1.5 text-xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent-muted"
        >
          <option value="">All Reps</option>
          {ownerOptions.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>

        {segmentOptions.length > 0 && (
          <>
            <div className="h-4 w-px bg-skeleton" />
            <select
              value={segmentFilter}
              onChange={(e) => setSegmentFilter(e.target.value)}
              className="rounded-md border border-border bg-surface px-2 py-1.5 text-xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent-muted"
            >
              <option value="">All Segments</option>
              {segmentOptions.map((s) => (
                <option key={s.name} value={s.name}>{s.name}</option>
              ))}
            </select>
          </>
        )}

        {hasFilters && (
          <Button variant="ghost" size="sm" className="gap-1 text-xs text-foreground-secondary ml-auto" onClick={clearFilters}>
            <X className="h-3 w-3" /> Clear
          </Button>
        )}
      </div>

      {/* Revenue Summary */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <MetricCard
          title={`Closed-Won ${quarterData?.quarter || "This Quarter"}`}
          value={fmt(quarterData?.totalClosed ?? 0)}
          icon={<DollarSign className="h-4 w-4 text-success" />}
          tooltip="Total value of all deals marked as 'Closed Won' in the current quarter. Calculated by summing deal amounts (converted to the HubSpot home currency) with close dates within the quarter."
          loading={!quarterData || !bridgeData || !risksData}
        />
        <MetricCard
          title="Pipeline (Weighted)"
          value={fmt(bridgeData?.pipeline?.weightedValue ?? 0)}
          icon={<TrendingUp className="h-4 w-4 text-accent" />}
          tooltip="Total pipeline value weighted by deal stage probability. Each deal's amount is multiplied by its stage probability (e.g., a $100K deal at 40% probability = $40K weighted)."
          loading={!quarterData || !bridgeData || !risksData}
        />
        <div onClick={riskDeals.length > 0 ? openRiskDrawer : undefined} className={riskDeals.length > 0 ? "cursor-pointer" : ""}>
          <MetricCard
            title="Deals at Risk"
            value={String(risksData?.summary?.totalAtRisk ?? 0)}
            icon={<AlertTriangle className="h-4 w-4 text-warning" />}
            tooltip="Number of open deals carrying at least one risk flag: stale (in its current stage longer than 1.5x the org's per-stage benchmark, or 14+ days when a stage has no history), slipped (close date has passed but the deal is still open), or missing a close date. Click to see individual deals."
            loading={!quarterData || !bridgeData || !risksData}
          />
        </div>
        <div onClick={riskDeals.length > 0 ? openRiskDrawer : undefined} className={riskDeals.length > 0 ? "cursor-pointer" : ""}>
          <MetricCard
            title="Value at Risk"
            value={fmt(risksData?.summary?.valueAtRisk ?? 0)}
            icon={<Target className="h-4 w-4 text-danger" />}
            tooltip="Total dollar value of open deals carrying at least one risk flag (stale, slipped, or missing close date), quantifying potential revenue loss. Click to see individual deals."
            loading={!quarterData || !bridgeData || !risksData}
          />
        </div>
      </div>

      {/* Waterfall Analysis Section */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <MetricCard
          title="Slipped Deals %"
          value={movementMetrics ? pct(movementMetrics.slippedPct) : "-"}
          icon={<TrendingDown className="h-4 w-4 text-warning" />}
          tooltip="Percentage of deals that were lost out of all deals that moved (added + won + lost) in the period. High slippage indicates deals are falling out of the pipeline."
          loading={!movementData}
        />
        <MetricCard
          title="Pipeline Value Leakage %"
          value={movementMetrics ? pct(movementMetrics.leakagePct) : "-"}
          icon={<AlertTriangle className="h-4 w-4 text-danger" />}
          tooltip="Percentage of total pipeline value that was lost. Calculated as: Lost Value / (Added Value + Won Value). Shows how much dollar value is leaking from your pipeline."
          loading={!movementData}
        />
        <MetricCard
          title="New Pipeline Added"
          value={movementMetrics ? fmt(movementMetrics.newPipeline) : "-"}
          icon={<ArrowUpRight className="h-4 w-4 text-success" />}
          tooltip="Total value of new deals created during the period. Based on the deal's HubSpot create date. Shows how much fresh pipeline is being generated."
          loading={!movementData}
        />
      </div>

      {waterfallData.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm font-semibold">
              Waterfall Chart
              <span className="ml-2 text-xs font-normal text-foreground-muted">
                Pipeline amount changes over the selected period
              </span>
            </CardTitle>
            <p className="text-xs text-foreground-muted mt-1">
              Shows how pipeline value changed: Starting Value + New Deals - Won - Lost = Ending Value.
              {(closeDateRange || createDateRange) ? (
                <span className="font-medium text-accent ml-1">
                  Filtered by {closeDateRange ? `close date (${closeDateRange.from} to ${closeDateRange.to})` : ""}{closeDateRange && createDateRange ? " and " : ""}{createDateRange ? `create date (${createDateRange.from} to ${createDateRange.to})` : ""}
                </span>
              ) : (
                <span className="ml-1">Use the Close Date and Create Date filters above to scope the analysis period.</span>
              )}
            </p>
          </CardHeader>
          <CardContent>
            <WaterfallChart
              data={waterfallData}
              valueFormatter={fmt}
              height={380}
              onSegmentClick={(seg) => openWaterfallDrill(seg.name)}
            />
          </CardContent>
        </Card>
      )}

      {/* Win Rate Section */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="text-sm font-semibold flex items-center gap-2">
                <Trophy className="h-4 w-4 text-accent" />
                <MetricTooltip helpId="win_rate">Win Rate</MetricTooltip>
              </CardTitle>
              <p className="text-xs text-foreground-muted mt-1 flex items-center gap-1">
                Closed-won ÷ (closed-won + closed-lost). Open deals excluded from denominator.
                <span title="Validation: match this against HubSpot by filtering Deals to closed status only for the same date range">
                  <HelpCircle className="h-3 w-3 text-foreground-muted cursor-help inline ml-1" />
                </span>
              </p>
            </div>
            {winRateData && (
              <div className="flex items-center gap-1 rounded-lg border border-border bg-background-secondary p-0.5">
                {(["rep", "source", "band"] as const).map((v) => (
                  <button
                    key={v}
                    onClick={() => setWinRateView(v)}
                    className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${winRateView === v ? "bg-surface text-foreground shadow-sm" : "text-foreground-secondary hover:text-foreground"}`}
                  >
                    {v === "rep" ? "By Rep" : v === "source" ? "By Source" : "By Deal Size"}
                  </button>
                ))}
              </div>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {winRateError ? (
            <ErrorState compact title="Could not load win rate" message={winRateError} onRetry={() => setWinRateRetry((n) => n + 1)} />
          ) : !winRateData ? (
            <EmptyState compact title="No win rate data" description="Win rate appears after closed-won and closed-lost deals are synced from HubSpot." />
          ) : (
            <div className="space-y-4">
              {/* Headline metric */}
              <div className="flex items-baseline gap-4">
                <span className="text-3xl font-bold text-foreground">
                  {Math.round(winRateData.overall.winRate * 100)}%
                </span>
                {winRateData.overall.trend && (
                  <span className={`text-sm font-medium flex items-center gap-1 ${winRateData.overall.trend === "up" ? "text-success" : winRateData.overall.trend === "down" ? "text-danger" : "text-foreground-secondary"}`}>
                    {winRateData.overall.trend === "up" ? <ArrowUpRight className="h-3.5 w-3.5" /> : winRateData.overall.trend === "down" ? <TrendingDown className="h-3.5 w-3.5" /> : null}
                    {winRateData.overall.trendDelta !== null && `${winRateData.overall.trendDelta > 0 ? "+" : ""}${Math.round(winRateData.overall.trendDelta * 100)} ppt vs prior period`}
                  </span>
                )}
                <span className="text-xs text-foreground-muted">
                  {winRateData.overall.wonCount}W / {winRateData.overall.lostCount}L ({winRateData.overall.totalClosed} closed)
                </span>
              </div>

              {/* Breakdown table */}
              {winRateView === "rep" && winRateData.byRep.length > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-border text-left text-xs font-medium text-foreground-secondary">
                        <th className="px-2 py-2">Rep</th>
                        <th className="px-2 py-2 text-right">Win Rate</th>
                        <th className="px-2 py-2 text-right">Won</th>
                        <th className="px-2 py-2 text-right">Lost</th>
                        <th className="px-2 py-2 text-right">Avg $ Won</th>
                        <th className="px-2 py-2 text-right">Avg Days to Lost</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border-subtle">
                      {[...winRateData.byRep]
                        .sort((a, b) => a.winRate - b.winRate)
                        .map((r) => (
                          <tr key={r.ownerId} className="hover:bg-surface-hover">
                            <td className="px-2 py-1.5 text-foreground">{resolveOwner(r.ownerId) || r.ownerId}</td>
                            <td className="px-2 py-1.5 text-right">
                              <span className={`font-medium ${r.winRate >= 0.30 ? "text-success" : r.winRate >= 0.20 ? "text-foreground" : "text-danger"}`}>
                                {Math.round(r.winRate * 100)}%
                              </span>
                            </td>
                            <td className="px-2 py-1.5 text-right text-success">{r.wonCount}</td>
                            <td className="px-2 py-1.5 text-right text-danger">{r.lostCount}</td>
                            <td className="px-2 py-1.5 text-right">{fmt(r.avgDealSizeWon)}</td>
                            <td className="px-2 py-1.5 text-right text-foreground-secondary">
                              {r.avgDaysToCloseLost !== null ? `${r.avgDaysToCloseLost}d` : "—"}
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              )}

              {winRateView === "source" && winRateData.bySource.length > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-border text-left text-xs font-medium text-foreground-secondary">
                        <th className="px-2 py-2">Lead Source</th>
                        <th className="px-2 py-2 text-right">Win Rate</th>
                        <th className="px-2 py-2 text-right">Won</th>
                        <th className="px-2 py-2 text-right">Lost</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border-subtle">
                      {[...winRateData.bySource]
                        .sort((a, b) => b.winRate - a.winRate)
                        .map((r) => (
                          <tr key={r.source} className="hover:bg-surface-hover">
                            <td className="px-2 py-1.5 text-foreground">{r.source}</td>
                            <td className="px-2 py-1.5 text-right font-medium">{Math.round(r.winRate * 100)}%</td>
                            <td className="px-2 py-1.5 text-right text-success">{r.wonCount}</td>
                            <td className="px-2 py-1.5 text-right text-danger">{r.lostCount}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              )}

              {winRateView === "band" && (
                <div className="overflow-x-auto">
                  {winRateData.byAcvBand.length > 0 ? (
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-border text-left text-xs font-medium text-foreground-secondary">
                          <th className="px-2 py-2">Deal Size</th>
                          <th className="px-2 py-2 text-right">Win Rate</th>
                          <th className="px-2 py-2 text-right">Won</th>
                          <th className="px-2 py-2 text-right">Lost</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border-subtle">
                        {winRateData.byAcvBand.map((r) => (
                          <tr key={r.band} className="hover:bg-surface-hover">
                            <td className="px-2 py-1.5 text-foreground font-medium">{r.band}</td>
                            <td className="px-2 py-1.5 text-right font-medium">{Math.round(r.winRate * 100)}%</td>
                            <td className="px-2 py-1.5 text-right text-success">{r.wonCount}</td>
                            <td className="px-2 py-1.5 text-right text-danger">{r.lostCount}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : (
                    <p className="text-sm text-foreground-muted py-4">No closed deals with amount data in this period.</p>
                  )}
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* By Segment Breakdown */}
      {segmentError && (
        <ErrorState compact title="Could not load metrics by segment" message={segmentError} onRetry={() => setSegmentRetry((n) => n + 1)} />
      )}
      {!segmentError && segmentData && segmentData.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <Layers className="h-4 w-4 text-accent" />
              Metrics by Segment
            </CardTitle>
            <p className="text-xs text-foreground-muted mt-1">
              Key metrics broken out by defined segments. Configure segments in Settings &rarr; Segmentation.
            </p>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs font-medium text-foreground-secondary">
                    <th className="px-2 py-2">Segment</th>
                    <th className="px-2 py-2 text-right">Win Rate</th>
                    <th className="px-2 py-2 text-right">Avg Sales Cycle</th>
                    <th className="px-2 py-2 text-right">Avg ACV</th>
                    <th className="px-2 py-2 text-right">Open Pipeline</th>
                    <th className="px-2 py-2 text-right">Deal Count</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-subtle">
                  {segmentData.map((s) => (
                    <tr key={s.name} className="hover:bg-surface-hover">
                      <td className="px-2 py-2">
                        <span className="flex items-center gap-2">
                          <span className="h-2.5 w-2.5 rounded-full shrink-0" style={{ backgroundColor: s.color }} />
                          <span className="font-medium text-foreground">{s.name}</span>
                        </span>
                      </td>
                      <td className="px-2 py-2 text-right">
                        <span className={`font-medium ${s.winRate >= 0.3 ? "text-success" : s.winRate >= 0.15 ? "text-foreground" : "text-danger"}`}>
                          {Math.round(s.winRate * 100)}%
                        </span>
                        <span className="text-xs text-foreground-muted ml-1">({s.wonCount}W/{s.lostCount}L)</span>
                      </td>
                      <td className="px-2 py-2 text-right text-foreground">{s.avgCycleDays > 0 ? `${s.avgCycleDays} days` : "--"}</td>
                      <td className="px-2 py-2 text-right text-foreground">{s.avgAcv > 0 ? fmt(s.avgAcv) : "--"}</td>
                      <td className="px-2 py-2 text-right text-foreground">{s.totalPipeline > 0 ? fmt(s.totalPipeline) : "--"}</td>
                      <td className="px-2 py-2 text-right text-foreground-secondary">{s.dealCount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Quarter Progression */}
        <Card>
          <CardHeader>
            <CardTitle className="text-sm font-semibold">Quarter Progression</CardTitle>
            <p className="text-xs text-foreground-muted mt-1">
              Cumulative closed-won revenue by week within {quarterData?.quarter || "the current quarter"}.
              Each bar shows the running total of deals closed so far — tracking your pace toward the quarterly quota.
            </p>
          </CardHeader>
          <CardContent>
            {quarterData?.weeks ? (
              <BarChart
                data={quarterData.weeks.map((w, i) => ({ name: `W${i + 1}`, value: w.closedWon }))}
                valueFormatter={fmt}
              />
            ) : (
              <EmptyState compact title="No quarter data" description="Sync your HubSpot deals to see closed-won revenue by week." />
            )}
          </CardContent>
        </Card>

        {/* Pipeline Movement Table */}
        <Card>
          <CardHeader><CardTitle className="text-sm font-semibold">Pipeline Movement (Weekly)</CardTitle></CardHeader>
          <CardContent>
            {movementData?.weeks ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-xs font-medium text-foreground-secondary">
                      <th className="px-2 py-2">Week</th>
                      <th className="px-2 py-2 text-right text-success">Added</th>
                      <th className="px-2 py-2 text-right text-accent">Won</th>
                      <th className="px-2 py-2 text-right text-danger">Lost</th>
                      <th className="px-2 py-2 text-right font-semibold">Net</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-subtle">
                    {movementData.weeks.map((w) => (
                      <tr key={w.weekStart} className="hover:bg-surface-hover">
                        <td className="px-2 py-1.5 text-foreground">{new Date(w.weekStart).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</td>
                        <td className="px-2 py-1.5 text-right text-success">
                          <button onClick={() => openMovementDrill(w, "added")} className="hover:underline cursor-pointer">
                            +{w.added.count} ({fmt(w.added.value)})
                          </button>
                        </td>
                        <td className="px-2 py-1.5 text-right text-accent">
                          <button onClick={() => openMovementDrill(w, "won")} className="hover:underline cursor-pointer">
                            {w.won.count} ({fmt(w.won.value)})
                          </button>
                        </td>
                        <td className="px-2 py-1.5 text-right text-danger">
                          <button onClick={() => openMovementDrill(w, "lost")} className="hover:underline cursor-pointer">
                            {w.lost.count} ({fmt(w.lost.value)})
                          </button>
                        </td>
                        <td className={`px-2 py-1.5 text-right font-semibold ${w.net >= 0 ? "text-success" : "text-danger"}`}>{w.net >= 0 ? "+" : ""}{fmt(w.net)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState compact title="No movement data" description="Pipeline movement appears after your first sync. Run a sync in Settings." />
            )}
          </CardContent>
        </Card>

        {/* ARR Movement */}
        <Card>
          <CardHeader><CardTitle className="text-sm font-semibold">ARR Movement (Monthly)</CardTitle></CardHeader>
          <CardContent>
            {arrData?.months ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-xs font-medium text-foreground-secondary">
                      <th className="px-2 py-2">Month</th>
                      <th className="px-2 py-2 text-right text-success">New</th>
                      <th className="px-2 py-2 text-right text-danger">Churn</th>
                      <th className="px-2 py-2 text-right">Net</th>
                      <th className="px-2 py-2 text-right font-semibold">Ending ARR</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-subtle">
                    {arrData.months.map((m) => (
                      <tr key={m.month} className="hover:bg-surface-hover">
                        <td className="px-2 py-1.5 text-foreground">{m.month}</td>
                        <td className="px-2 py-1.5 text-right text-success">{fmt(m.newArr)}</td>
                        <td className="px-2 py-1.5 text-right text-danger">{m.churn > 0 ? `-${fmt(m.churn)}` : "-"}</td>
                        <td className={`px-2 py-1.5 text-right ${m.netChange >= 0 ? "text-success" : "text-danger"}`}>{m.netChange >= 0 ? "+" : ""}{fmt(m.netChange)}</td>
                        <td className="px-2 py-1.5 text-right font-semibold text-foreground">{fmt(m.endingArr)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState compact title="No ARR movement data" description="ARR movement appears after syncing subscription data. Run a sync in Settings." />
            )}
          </CardContent>
        </Card>

        {/* Revenue Velocity */}
        <Card className="lg:col-span-2">
          <CardHeader>
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="text-sm font-semibold flex items-center gap-2">
                  <Zap className="h-4 w-4 text-accent" />
                  <MetricTooltip helpId="sales_velocity">Revenue Velocity</MetricTooltip>
                </CardTitle>
                <p className="text-xs text-foreground-muted mt-1">
                  Measures how fast you generate revenue. Formula: (# Opportunities x Avg Deal Size x Win Rate) / Avg Sales Cycle (days).
                </p>
              </div>
              <select
                value={velocityDays}
                onChange={(e) => setVelocityDays(Number(e.target.value))}
                className="rounded-md border border-border bg-surface px-2 py-1.5 text-xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent-muted"
              >
                <option value={30}>Last 30 days</option>
                <option value={60}>Last 60 days</option>
                <option value={90}>Last 90 days</option>
                <option value={180}>Last 6 months</option>
                <option value={365}>Last 12 months</option>
              </select>
            </div>
          </CardHeader>
          <CardContent>
            {velocityData ? (
              <div className="space-y-4">
                <div className="flex items-baseline gap-3">
                  <span className="text-3xl font-bold text-foreground">{fmt(velocityData.velocity)}</span>
                  <span className="text-xs text-foreground-muted">revenue per day</span>
                </div>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-lg border border-border-subtle p-3">
                    <p className="text-[10px] font-medium text-foreground-muted uppercase tracking-wider">Opportunities</p>
                    <p className="mt-1 text-lg font-semibold text-foreground">{velocityData.opportunities}</p>
                  </div>
                  <div className="rounded-lg border border-border-subtle p-3">
                    <p className="text-[10px] font-medium text-foreground-muted uppercase tracking-wider">Avg Deal Size</p>
                    <p className="mt-1 text-lg font-semibold text-foreground">{fmt(velocityData.avgDealSize)}</p>
                  </div>
                  <div className="rounded-lg border border-border-subtle p-3">
                    <p className="text-[10px] font-medium text-foreground-muted uppercase tracking-wider">Win Rate</p>
                    <p className="mt-1 text-lg font-semibold text-foreground">{pct(velocityData.winRate)}</p>
                  </div>
                  <div className="rounded-lg border border-border-subtle p-3">
                    <p className="text-[10px] font-medium text-foreground-muted uppercase tracking-wider">Avg Sales Cycle</p>
                    <p className="mt-1 text-lg font-semibold text-foreground">{Math.round(velocityData.avgSalesCycle)} days</p>
                  </div>
                </div>
                {velocityData.trend && velocityData.trend.length > 1 && (
                  <div className="mt-2">
                    <p className="text-xs font-medium text-foreground-secondary mb-2">Velocity Trend</p>
                    <BarChart
                      data={velocityData.trend.map((t) => ({ name: t.period, value: t.velocity }))}
                      valueFormatter={fmt}
                    />
                  </div>
                )}
              </div>
            ) : (
              <EmptyState compact title="No velocity data yet" description="Revenue velocity requires closed-won deals. Sync your HubSpot deals and check back." />
            )}
          </CardContent>
        </Card>

        {/* Recent Changes */}
        <Card>
          <CardHeader><CardTitle className="text-sm font-semibold">Recent Changes</CardTitle></CardHeader>
          <CardContent>
            {changesData.length > 0 ? (
              <div className="space-y-2 max-h-[300px] overflow-y-auto">
                {changesData.map((c, i) => {
                  const icons: Record<string, string> = { stage_change: "\u{1F504}", amount_change: "\u{1F4B0}", close_date_change: "\u{1F4C5}", new_deal: "\u{2728}" };
                  return (
                    <div key={i} className="flex items-start gap-2 rounded-lg border border-border-subtle p-2">
                      <span className="text-sm">{icons[c.type] || "\u{1F4CC}"}</span>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-foreground truncate">{c.dealName}</p>
                        <p className="text-xs text-foreground-secondary">{c.description}</p>
                      </div>
                      <div className="text-right shrink-0">
                        {c.value != null && <p className="text-xs font-medium">{fmt(c.value)}</p>}
                        <p className="text-[10px] text-foreground-muted">{new Date(c.timestamp).toLocaleDateString()}</p>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="py-8 text-center text-sm text-foreground-muted">No changes in the last 7 days</p>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Deal Drill-Down Drawer */}
      <DealDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title={drawerTitle}
        subtitle={drawerSubtitle}
        deals={drawerDeals}
        loading={drawerLoading}
        resolveStage={resolveStage}
        resolveOwner={resolveOwner}
        formatCurrency={fmt}
      />
    </div>
  );
}
