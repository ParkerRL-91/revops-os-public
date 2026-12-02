"use client";

import { useState, useMemo, useEffect, useCallback, Fragment, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useCrmQuery } from "@/hooks/use-crm-query";
import { usePipelineMetrics, type PipelineMetricCard } from "@/hooks/use-pipeline-metrics";
import { useOwnerMap } from "@/hooks/use-owner-map";
import { useOrgSettings } from "@/hooks/use-org-settings";
import { usePrerequisites } from "@/hooks/use-prerequisites";
import { Card, CardContent } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EmptyState } from "@/components/empty-state";
import { SetupGate } from "@/components/setup-gate";
import { Button } from "@/components/ui/button";
import { Settings, DollarSign, Hash, TrendingUp, Target, Plus, AlertTriangle, ArrowRightLeft, X, Brain, Timer, HeartPulse, ChevronDown, ChevronUp, Info, CalendarClock, ExternalLink, Circle } from "lucide-react";
import type { DealHealthScore, HealthComponent } from "@/lib/pipeline/deal-health";
import { MetricCard } from "@/components/charts/metric-card";
import { ComparisonMetricCard } from "@/components/charts/comparison-metric-card";
import { BarChart } from "@/components/charts/bar-chart";
import { FunnelChart } from "@/components/charts/funnel-chart";
import { ScatterChart } from "@/components/charts/scatter-chart";
import { WaterfallChart, type WaterfallSegment } from "@/components/charts/waterfall-chart";
import { DataTable } from "@/components/charts/data-table";
import { MetricCardConfig } from "@/components/pipeline/metric-card-config";
import { MetricDrillDown } from "@/components/pipeline/metric-drill-down";
import { cardFiltersToAdvanced } from "@/lib/pipeline/metric-drill-down";
import { toast } from "sonner";
import { RelativeDatePicker } from "@/components/filters/relative-date-picker";
import type { DateRange } from "@/lib/date-presets";
import { buildDateRangeFilters } from "@/lib/filters/date-range-filters";
import { AIInsightsPanel } from "@/components/pipeline/ai-insights-panel";
import { PipelineCoverageWidget } from "@/components/charts/pipeline-coverage-widget";
import { ComparisonToggle } from "@/components/comparison-toggle";
import { ErrorState } from "@/components/error-state";
import { fetchJson } from "@/lib/fetch-json";
import { useComparisonStore } from "@/lib/comparison-context";
import {
  crossFlagLabel,
  type RiskPanelFlaggedIds,
  type RiskPanelId,
} from "@/lib/pipeline/risk-cross-reference";
import { RISK_VERDICT_REASON_LABELS, type RiskVerdict } from "@/lib/pipeline/risk-verdict";

function CrossFlagNote({
  dealId,
  panel,
  flaggedByPanel,
}: {
  dealId: string;
  panel: RiskPanelId;
  flaggedByPanel: RiskPanelFlaggedIds;
}) {
  const label = crossFlagLabel(dealId, panel, flaggedByPanel);
  if (!label) return null;
  return (
    <span
      className="inline-flex items-center rounded-full border border-violet-500/30 bg-violet-500/10 px-1.5 py-0.5 text-[10px] font-medium text-violet-400 whitespace-nowrap"
      title={`${label} — other lenses agree this deal is at risk.`}
    >
      {label}
    </span>
  );
}

/** Canonical at-risk verdict badge (P2.1) — the shared headline determination. */
function VerdictBadge({ verdict }: { verdict?: RiskVerdict }) {
  if (!verdict || !verdict.atRisk) return null;
  const reasonText = verdict.reasons.map((r) => RISK_VERDICT_REASON_LABELS[r]).join("; ");
  return (
    <span
      className="inline-flex items-center rounded-full border border-red-500/30 bg-red-500/10 px-1.5 py-0.5 text-[10px] font-medium text-red-400 whitespace-nowrap"
      title={`Canonical verdict: at risk — ${reasonText}`}
    >
      At risk
    </span>
  );
}

function formatCurrency(n: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(n);
}

const ICONS: Record<string, React.ReactNode> = {
  amount: <DollarSign className="h-4 w-4 text-accent" />,
  hs_arr: <TrendingUp className="h-4 w-4 text-accent" />,
  hs_mrr: <TrendingUp className="h-4 w-4 text-accent" />,
};

function getIcon(field: string, agg: string) {
  if (agg === "count") return <Hash className="h-4 w-4 text-accent" />;
  return ICONS[field] ?? <Target className="h-4 w-4 text-accent" />;
}

interface PipelineOption {
  id: string;
  label: string;
  stages: { id: string; label: string }[];
}

// ─── Metric Registry Value ──────────────────

/**
 * Resolves a card's value from the org's metric registry when `metricKey`
 * is set, instead of the field/aggregation/filters path below. Independent
 * of `useCrmQuery` so a card with no `metricKey` (every DEFAULT_CARDS entry
 * and any pre-existing saved card) never issues this fetch at all.
 */
function useMetricCardValue(metricKey: string | undefined) {
  const [value, setValue] = useState(0);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!metricKey) return;
    let cancelled = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true);
    fetch(`/api/metrics/${encodeURIComponent(metricKey)}`)
      .then((r) => r.json())
      .then((d) => {
        if (cancelled) return;
        setValue(typeof d?.metric?.value === "number" ? d.metric.value : 0);
      })
      .catch(() => {
        if (!cancelled) setValue(0);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [metricKey]);

  return { value, loading };
}

// ─── Single Dynamic Metric Card ──────────────────────────────────

function DynamicMetricCard({
  card,
  onEdit,
  globalFilters,
}: {
  card: PipelineMetricCard;
  onEdit: () => void;
  globalFilters?: { field: string; op: string; value: string | string[] }[];
}) {
  const [drillOpen, setDrillOpen] = useState(false);

  // The exact filter set behind this card's number: card-level filters
  // (operator-aware — previously ops were dropped and array values were
  // comma-joined into a never-matching equality) merged with the page-level
  // global filters. The drill-down drawer reuses this same list verbatim so
  // the deal list always matches the aggregate.
  const mergedFilters = useMemo(
    () => [...cardFiltersToAdvanced(card.filters), ...(globalFilters ?? [])],
    [card.filters, globalFilters]
  );

  // Scalar aggregation (no groupBy) — a single true SUM/COUNT/AVG/MIN/MAX row that
  // never truncates, regardless of how many distinct deals/values match the filters.
  const aggregationParam =
    card.aggregation === "count" || card.aggregation === "weighted_pipeline"
      ? card.aggregation
      : `${card.aggregation}:${card.field}`;

  const { data, loading: fieldLoading } = useCrmQuery("deals", {
    aggregation: aggregationParam,
    advancedFilters: mergedFilters.length > 0 ? mergedFilters : undefined,
  });

  const { value: metricValue, loading: metricLoading } = useMetricCardValue(card.metricKey);

  // metricKey (when present) takes priority over field/aggregation/filters
  // absent, every existing card's value/loading is exactly what it was
  // before this change (useCrmQuery's own result), since useMetricCardValue
  // short-circuits to a static { value: 0, loading: false }.
  const value = useMemo(() => {
    if (card.metricKey) return metricValue;
    if (!data || data.length === 0) return 0;
    return Number(data[0].value) || 0;
  }, [card.metricKey, metricValue, data]);
  const loading = card.metricKey ? metricLoading : fieldLoading;

  const formatted = card.aggregation === "count" ? value.toLocaleString() : formatCurrency(value);

  // Map standard pipeline aggregations to help-registry entries so the card
  // shows the shared metric explanation. Custom cards keep their own tooltip.
  const helpId =
    card.aggregation === "count"
      ? "deal_count"
      : card.aggregation === "sum" && card.field === "amount"
      ? "total_pipeline"
      : card.aggregation === "avg" && card.field === "amount"
      ? "avg_deal_size"
      : undefined;

  return (
    <div className="relative group">
      <button
        onClick={onEdit}
        className="absolute top-2 right-2 z-10 opacity-0 group-hover:opacity-100 transition-opacity rounded p-1 hover:bg-surface-hover"
        title="Configure"
      >
        <Settings className="h-3.5 w-3.5 text-foreground-muted" />
      </button>
      <MetricCard
        title={card.title}
        value={formatted}
        icon={getIcon(card.field, card.aggregation)}
        tooltip={card.tooltip}
        helpId={helpId}
        loading={loading}
        onClick={() => setDrillOpen(true)}
      />
      {drillOpen && (
        <MetricDrillDown
          card={card}
          filters={mergedFilters}
          onClose={() => setDrillOpen(false)}
        />
      )}
    </div>
  );
}

// ─── Risks Panel ─────────────────────────────────────────────────

function RisksPanel({
  filterParams,
  flaggedByPanel,
  onFlaggedIds,
}: {
  filterParams: string;
  flaggedByPanel: RiskPanelFlaggedIds;
  onFlaggedIds: (ids: Set<string>) => void;
}) {
  const [risks, setRisks] = useState<{
    deals: { hubspotId: string; dealName: string; amount: number; stage: string; closeDate: string | null; flags: string[]; daysInStage: number | null; hubspotUrl: string | null; verdict?: RiskVerdict }[];
    summary: { staleCount: number; slippedCount: number; noCloseDateCount: number; noStageHistoryCount: number; totalAtRisk: number; valueAtRisk: number };
  } | null>(null);

  useEffect(() => {
    fetch(`/api/pipeline/risks${filterParams ? `?${filterParams}` : ""}`)
      .then((r) => r.json())
      .then((d) => {
        if (d.error) { toast.error("Failed to load risk data"); return; }
        setRisks(d);
        onFlaggedIds(new Set(d.deals.map((deal: { hubspotId: string }) => deal.hubspotId)));
      })
      .catch(() => { toast.error("Failed to load risk data"); });
  }, [filterParams, onFlaggedIds]);

  if (!risks) return <Card><CardContent className="py-8 text-center text-sm text-foreground-muted">Loading risk analysis...</CardContent></Card>;
  if (risks.deals.length === 0) return <Card><CardContent className="py-8 text-center text-sm text-foreground-muted">No at-risk deals found</CardContent></Card>;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <MetricCard title="Stale Deals" value={String(risks.summary.staleCount)} icon={<AlertTriangle className="h-4 w-4 text-warning" />} />
        <MetricCard title="Slipped Close Date" value={String(risks.summary.slippedCount)} icon={<AlertTriangle className="h-4 w-4 text-danger" />} />
        <MetricCard title="Value at Risk" value={formatCurrency(risks.summary.valueAtRisk)} icon={<DollarSign className="h-4 w-4 text-danger" />} />
      </div>
      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs font-medium text-foreground-secondary">
                <th className="px-3 py-2.5">Deal</th>
                <th className="px-3 py-2.5 text-right">Amount</th>
                <th className="px-3 py-2.5">Stage</th>
                <th className="px-3 py-2.5 text-right">Days in Stage</th>
                <th className="px-3 py-2.5">Risk Flags</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {risks.deals.map((d) => (
                <tr key={d.hubspotId} className="hover:bg-surface-hover">
                  <td className="px-3 py-2.5">
                    <div className="flex items-center gap-1.5">
                      <span className="font-medium text-foreground truncate max-w-[220px]">{d.dealName}</span>
                      {d.hubspotUrl && (
                        <a href={d.hubspotUrl} target="_blank" rel="noopener noreferrer" className="text-foreground-muted hover:text-primary shrink-0" title="Open in HubSpot">
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{formatCurrency(d.amount)}</td>
                  <td className="px-3 py-2.5 text-foreground-secondary">{d.stage || "-"}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-foreground-secondary">
                    {d.daysInStage === null ? "—" : d.daysInStage}
                  </td>
                  <td className="px-3 py-2.5 text-foreground-secondary">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span>{d.flags.filter((f) => f !== "no_stage_history").join(", ")}</span>
                      {d.flags.includes("no_stage_history") && (
                        <span
                          className="inline-flex items-center rounded-full border border-border bg-background-secondary px-1.5 py-0.5 text-[10px] font-medium text-foreground-muted whitespace-nowrap"
                          title="No stage history recorded yet for this deal — stage age is unknown, not counted toward risk."
                        >
                          no stage history yet
                        </span>
                      )}
                      <CrossFlagNote dealId={d.hubspotId} panel="risks" flaggedByPanel={flaggedByPanel} />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}

// ─── Movement Panel ──────────────────────────────────────────────

function MovementPanel({ filterParams }: { filterParams: string }) {
  const [movement, setMovement] = useState<{
    weeks: { weekStart: string; weekEnd: string; added: { count: number; value: number }; won: { count: number; value: number }; lost: { count: number; value: number }; moved: { count: number; value: number }; net: number }[];
  } | null>(null);

  useEffect(() => {
    fetch(`/api/pipeline/movement${filterParams ? `?${filterParams}` : ""}`)
      .then((r) => r.json())
      .then((d) => { if (d.error) toast.error("Failed to load movement data"); else setMovement(d); })
      .catch(() => { toast.error("Failed to load movement data"); });
  }, [filterParams]);

  if (!movement) return <Card><CardContent className="py-8 text-center text-sm text-foreground-muted">Loading pipeline movement...</CardContent></Card>;

  return (
    <Card>
      <CardContent className="p-4 overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-left text-xs font-medium text-foreground-secondary">
              <th className="px-3 py-2">Week</th>
              <th className="px-3 py-2 text-right text-success">Added</th>
              <th className="px-3 py-2 text-right text-accent">Won</th>
              <th className="px-3 py-2 text-right text-danger">Lost</th>
              <th className="px-3 py-2 text-right text-foreground-secondary">Moved</th>
              <th className="px-3 py-2 text-right font-semibold">Net</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border-subtle">
            {movement.weeks.map((w) => (
              <tr key={w.weekStart} className="hover:bg-surface-hover">
                <td className="px-3 py-2 font-medium text-foreground">{new Date(w.weekStart).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</td>
                <td className="px-3 py-2 text-right text-success">+{w.added.count} ({formatCurrency(w.added.value)})</td>
                <td className="px-3 py-2 text-right text-accent">{w.won.count} ({formatCurrency(w.won.value)})</td>
                <td className="px-3 py-2 text-right text-danger">-{w.lost.count} ({formatCurrency(w.lost.value)})</td>
                <td className="px-3 py-2 text-right text-foreground-secondary">{w.moved.count}</td>
                <td className={`px-3 py-2 text-right font-semibold ${w.net >= 0 ? "text-success" : "text-danger"}`}>{w.net >= 0 ? "+" : ""}{formatCurrency(w.net)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}

// ─── Stage Velocity Panel ────────────────────────────────────────

const STUCK_DISPLAY_LIMIT = 10;

function StageVelocityPanel({ pipeline }: { pipeline?: string }) {
  const [data, setData] = useState<{
    stages: { stageId: string; stageLabel: string; avgDays: number; benchmarkDays: number; dealCount: number; status: string }[];
    stuckDeals: { dealHubspotId: string; dealName: string | null; ownerId: string | null; currentStageLabel: string; daysInCurrentStage: number; comparisonLabel: string | null }[];
  } | null>(null);
  const [showAllStuck, setShowAllStuck] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const { resolveOwner } = useOwnerMap();

  useEffect(() => {
    const params = new URLSearchParams();
    if (pipeline) params.set("pipeline", pipeline);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoadError(null);
    fetchJson<NonNullable<typeof data>>(`/api/analytics/stage-velocity?${params}`)
      .then((d) => setData(d))
      .catch((e: unknown) => setLoadError(e instanceof Error ? e.message : "Failed to load stage velocity"));
  }, [pipeline, retryCount]);

  if (loadError) return <ErrorState compact title="Could not load stage velocity" message={loadError} onRetry={() => setRetryCount((n) => n + 1)} />;
  if (!data) return <Card><CardContent className="py-8 text-center text-sm text-foreground-muted">Loading stage velocity...</CardContent></Card>;
  if (data.stages.length === 0) return <Card><CardContent className="py-8 text-center text-sm text-foreground-muted">No stage transition data yet. Stage velocity appears after deals move through pipeline stages.</CardContent></Card>;

  const statusBadge = (status: string) => {
    if (status === "on-track") return <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-green-100 text-green-700 dark:bg-green-950 dark:text-green-300 font-medium">On track</span>;
    if (status === "slow") return <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300 font-medium">Slow</span>;
    return <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300 font-medium">Stuck</span>;
  };

  const visibleStuck = showAllStuck
    ? data.stuckDeals
    : data.stuckDeals.slice(0, STUCK_DISPLAY_LIMIT);
  const hiddenCount = data.stuckDeals.length - STUCK_DISPLAY_LIMIT;

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="p-4">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold text-foreground">Stage Velocity</h3>
            <span className="text-xs text-foreground-secondary">Benchmark = 12-month rolling average for this org</span>
          </div>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs font-medium text-foreground-secondary">
                <th className="px-2 py-2">Stage</th>
                <th className="px-2 py-2 text-right">Avg Days</th>
                <th className="px-2 py-2 text-right">Benchmark</th>
                <th className="px-2 py-2 text-right">Transitions</th>
                <th className="px-2 py-2">
                  Status
                  <span className="ml-1 font-normal text-foreground-muted">(Slow &gt;1.2× · Stuck &gt;1.5×)</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {data.stages.map((s) => (
                <tr key={s.stageId} className="hover:bg-surface-hover">
                  <td className="px-2 py-2 text-foreground font-medium">{s.stageLabel}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{s.avgDays}d</td>
                  <td className="px-2 py-2 text-right tabular-nums text-foreground-secondary">{s.benchmarkDays}d</td>
                  <td className="px-2 py-2 text-right text-foreground-secondary">{s.dealCount}</td>
                  <td className="px-2 py-2">{statusBadge(s.status)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-3 text-xs text-foreground-muted">
            Data source: HubSpot stage transition history (deal_stage_history table). Each row represents actual time between stage changes, not snapshot approximations.
          </p>
        </CardContent>
      </Card>

      {data.stuckDeals.length > 0 && (
        <Card>
          <CardContent className="p-4">
            <h3 className="text-sm font-semibold text-foreground mb-3">
              Stuck Deals{" "}
              <span className="ml-1 text-xs font-normal text-foreground-secondary">
                ({data.stuckDeals.length} deal{data.stuckDeals.length !== 1 ? "s" : ""} &gt;1.5× stage average)
              </span>
            </h3>
            <div className="space-y-2">
              {visibleStuck.map((d) => {
                const ownerName = resolveOwner(d.ownerId);
                const dealLabel = d.dealName || d.dealHubspotId;
                return (
                  <div key={d.dealHubspotId} className="rounded-lg border border-border-subtle bg-background-secondary px-3 py-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-foreground truncate">{dealLabel}</p>
                        <p className="text-[10px] text-foreground-secondary mt-0.5">
                          {d.currentStageLabel} · {ownerName}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <span className="text-xs font-semibold text-amber-600 dark:text-amber-400">{d.daysInCurrentStage}d</span>
                        {d.comparisonLabel && (
                          <p className="text-[10px] text-foreground-muted mt-0.5">{d.comparisonLabel}</p>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
            {!showAllStuck && hiddenCount > 0 && (
              <button
                onClick={() => setShowAllStuck(true)}
                className="mt-2 text-xs text-primary hover:underline"
              >
                Show {hiddenCount} more stuck deal{hiddenCount !== 1 ? "s" : ""}
              </button>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

// ─── Prioritization Panel (bubble chart) ─────────────────────────

interface BubbleDeal {
  id: string;
  hubspotId: string;
  name: string | null;
  amount: number;
  stage: string | null;
  probability: number;
  daysInStage: number | null;
  owner: string | null;
}

function PrioritizationPanel({ pipeline, owner }: { pipeline?: string; owner?: string }) {
  const [deals, setDeals] = useState<BubbleDeal[] | null>(null);
  const [error, setError] = useState(false);
  const { resolveOwner } = useOwnerMap();

  useEffect(() => {
    setError(false);
    const params = new URLSearchParams();
    if (pipeline) params.set("pipeline", pipeline);
    if (owner) params.set("owner", owner);
    const qs = params.toString();
    fetch(`/api/pipeline/bubble-data${qs ? `?${qs}` : ""}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("bubble-data fetch failed"))))
      .then((d) => setDeals(d.deals ?? []))
      .catch(() => setError(true));
  }, [pipeline, owner]);

  if (error) return <Card><CardContent className="py-8 text-center text-sm text-foreground-muted">Failed to load prioritization data</CardContent></Card>;
  if (!deals) return <Card><CardContent className="py-8 text-center text-sm text-foreground-muted">Loading prioritization view...</CardContent></Card>;

  // Only deals with known stage age plot meaningfully on the x-axis — a null
  // daysInStage (no deal_stage_history row yet) has no honest x position.
  const plottable = deals.filter((d) => d.daysInStage !== null);
  const skippedForNoHistory = deals.length - plottable.length;

  if (plottable.length === 0) {
    return (
      <EmptyState
        title="No prioritization data yet"
        description="Bubble positions need stage-transition history. This appears once deals have moved through at least one stage."
      />
    );
  }

  const scatterData = plottable.map((d) => ({
    name: d.name || d.hubspotId,
    x: d.daysInStage as number,
    y: d.amount,
    size: (d.amount * d.probability) / 100, // weighted amount — bubble size
  }));

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="p-4">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-foreground">Deal Prioritization</h3>
            <div className="flex items-center gap-1.5 text-xs text-foreground-muted">
              <Circle className="h-2.5 w-2.5 fill-current" />
              Bubble size = weighted amount (amount × probability)
            </div>
          </div>
          <ScatterChart
            data={scatterData}
            xLabel="Days in Stage"
            yLabel="Amount"
            sizeLabel="Weighted Amount"
            height={420}
          />
          {skippedForNoHistory > 0 && (
            <p className="mt-3 text-xs text-foreground-muted">
              {skippedForNoHistory} deal{skippedForNoHistory !== 1 ? "s" : ""} not shown — no stage history yet.
            </p>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs font-medium text-foreground-secondary">
                <th className="px-3 py-2.5">Deal</th>
                <th className="px-3 py-2.5 text-right">Amount</th>
                <th className="px-3 py-2.5 text-right">Probability</th>
                <th className="px-3 py-2.5 text-right">Days in Stage</th>
                <th className="px-3 py-2.5">Owner</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {[...deals]
                .sort((a, b) => (b.amount * b.probability) - (a.amount * a.probability))
                .slice(0, 20)
                .map((d) => (
                  <tr key={d.id} className="hover:bg-surface-hover">
                    <td className="px-3 py-2.5 font-medium text-foreground truncate max-w-[220px]">{d.name || d.hubspotId}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{formatCurrency(d.amount)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-foreground-secondary">{Math.round(d.probability)}%</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-foreground-secondary">
                      {d.daysInStage === null ? "—" : d.daysInStage}
                    </td>
                    <td className="px-3 py-2.5 text-foreground-secondary">{resolveOwner(d.owner)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}

// ─── Deal Health Panel ──────────────────────────────────────────

function HealthBadge({ score, rating }: { score: number; rating: "green" | "amber" | "red" }) {
  const colors = {
    green: "bg-green-100 text-green-700 dark:bg-green-950 dark:text-green-300 border-green-200 dark:border-green-800",
    amber: "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300 border-amber-200 dark:border-amber-800",
    red: "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300 border-red-200 dark:border-red-800",
  };
  return (
    <span className={`inline-flex items-center justify-center w-9 h-9 rounded-full text-xs font-bold border ${colors[rating]}`}>
      {score}
    </span>
  );
}

function ComponentBar({ component }: { component: HealthComponent }) {
  const barColor =
    component.score >= 70 ? "bg-green-500" : component.score >= 40 ? "bg-amber-500" : "bg-red-500";
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-xs">
        <span className="text-foreground-secondary">{component.name} ({Math.round(component.weight * 100)}%)</span>
        <span className="font-medium tabular-nums">{component.score}</span>
      </div>
      <div className="h-1.5 rounded-full bg-background-elevated overflow-hidden">
        <div className={`h-full rounded-full ${barColor} transition-all`} style={{ width: `${component.score}%` }} />
      </div>
      <p className="text-[10px] text-foreground-muted">{component.evidence}</p>
    </div>
  );
}

type HealthSortField = "score" | "dealName" | "amount" | "stageLabel" | "owner" | "daysInStage" | "lastActivity";
type HealthSortDir = "asc" | "desc";

function DealHealthPanel({
  filterParams,
  flaggedByPanel,
  onFlaggedIds,
}: {
  filterParams: string;
  flaggedByPanel: RiskPanelFlaggedIds;
  onFlaggedIds: (ids: Set<string>) => void;
}) {
  const [data, setData] = useState<{
    deals: (DealHealthScore & { hubspotUrl: string | null })[];
    summary: { total: number; green: number; amber: number; red: number; avgScore: number };
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [atRiskOnly, setAtRiskOnly] = useState(false);
  const [expandedDeal, setExpandedDeal] = useState<string | null>(null);
  const [sortField, setSortField] = useState<HealthSortField>("score");
  const [sortDir, setSortDir] = useState<HealthSortDir>("asc");
  const { resolveOwner } = useOwnerMap();

  useEffect(() => {
    setLoading(true);
    const params = new URLSearchParams(filterParams);
    if (atRiskOnly) params.set("threshold", "60");
    fetch(`/api/pipeline/deal-health?${params}`)
      .then((r) => r.json())
      .then((d) => {
        if (d.error) { toast.error("Failed to load deal health data"); return; }
        setData(d);
        // Cross-flag against the canonical verdict (P2.1), not the
        // amber/red rating band alone — keeps "also flagged by" consistent
        // with what the Risks tab and AI Insights panel now report.
        onFlaggedIds(new Set(
          d.deals
            .filter((deal: DealHealthScore) => deal.verdict?.atRisk)
            .map((deal: DealHealthScore) => deal.dealHubspotId)
        ));
      })
      .catch(() => toast.error("Failed to load deal health data"))
      .finally(() => setLoading(false));
  }, [atRiskOnly, filterParams, onFlaggedIds]);

  const sortedDeals = useMemo(() => {
    if (!data) return [];
    const deals = [...data.deals];
    deals.sort((a, b) => {
      let cmp = 0;
      switch (sortField) {
        case "score": cmp = a.score - b.score; break;
        case "dealName": cmp = (a.dealName ?? "").localeCompare(b.dealName ?? ""); break;
        case "amount": cmp = a.amount - b.amount; break;
        case "stageLabel": cmp = (a.stageLabel ?? "").localeCompare(b.stageLabel ?? ""); break;
        case "owner": cmp = (resolveOwner(a.ownerId) ?? "").localeCompare(resolveOwner(b.ownerId) ?? ""); break;
        case "daysInStage": cmp = (a.daysInStage ?? -1) - (b.daysInStage ?? -1); break;
        case "lastActivity": {
          const aDate = a.lastActivityDate ? new Date(a.lastActivityDate).getTime() : 0;
          const bDate = b.lastActivityDate ? new Date(b.lastActivityDate).getTime() : 0;
          cmp = aDate - bDate;
          break;
        }
      }
      return sortDir === "asc" ? cmp : -cmp;
    });
    return deals;
  }, [data, sortField, sortDir, resolveOwner]);

  const toggleSort = (field: HealthSortField) => {
    if (sortField === field) {
      setSortDir(sortDir === "asc" ? "desc" : "asc");
    } else {
      setSortField(field);
      setSortDir(field === "score" || field === "daysInStage" ? "asc" : "desc");
    }
  };

  const SortIcon = ({ field }: { field: HealthSortField }) => {
    if (sortField !== field) return null;
    return sortDir === "asc"
      ? <ChevronUp className="inline h-3 w-3 ml-0.5" />
      : <ChevronDown className="inline h-3 w-3 ml-0.5" />;
  };

  if (loading) return <Card><CardContent className="py-8 text-center text-sm text-foreground-muted">Scoring deal health...</CardContent></Card>;
  if (!data || data.deals.length === 0) return <Card><CardContent className="py-8 text-center text-sm text-foreground-muted">No open deals to score. Health scores appear once deals are in your pipeline.</CardContent></Card>;

  return (
    <div className="space-y-4">
      {/* Summary cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
        <MetricCard title="Avg Health Score" value={String(data.summary.avgScore)} icon={<HeartPulse className="h-4 w-4 text-accent" />} />
        <MetricCard title="Healthy (70+)" value={String(data.summary.green)} icon={<span className="h-3 w-3 rounded-full bg-green-500 inline-block" />} />
        <MetricCard title="At Risk (40-69)" value={String(data.summary.amber)} icon={<span className="h-3 w-3 rounded-full bg-amber-500 inline-block" />} />
        <MetricCard title="Critical (<40)" value={String(data.summary.red)} icon={<span className="h-3 w-3 rounded-full bg-red-500 inline-block" />} />
      </div>

      {/* Controls */}
      <div className="flex items-center justify-between flex-wrap gap-2">
        <button
          onClick={() => setAtRiskOnly(!atRiskOnly)}
          className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
            atRiskOnly
              ? "border-red-500/30 bg-red-500/10 text-red-400"
              : "border-border bg-background-secondary text-foreground-secondary hover:text-foreground"
          }`}
        >
          <AlertTriangle className="h-3.5 w-3.5" />
          At-Risk Only (&lt;60)
        </button>
        <div className="flex items-center gap-2 text-[11px] text-foreground-muted">
          <Info className="h-3.5 w-3.5 shrink-0" />
          <span>Stage Age 25% · Activity 25% · Close Date 20% · Contacts 20% · Momentum 10%</span>
        </div>
      </div>

      {/* Deal table */}
      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs font-medium text-foreground-secondary">
                <th className="px-3 py-2 cursor-pointer select-none whitespace-nowrap" onClick={() => toggleSort("score")}>
                  Health <SortIcon field="score" />
                </th>
                <th className="px-3 py-2 cursor-pointer select-none whitespace-nowrap" onClick={() => toggleSort("dealName")}>
                  Deal <SortIcon field="dealName" />
                </th>
                <th className="px-3 py-2 text-right cursor-pointer select-none whitespace-nowrap" onClick={() => toggleSort("amount")}>
                  Amount <SortIcon field="amount" />
                </th>
                <th className="px-3 py-2 cursor-pointer select-none whitespace-nowrap" onClick={() => toggleSort("stageLabel")}>
                  Stage <SortIcon field="stageLabel" />
                </th>
                <th className="px-3 py-2 cursor-pointer select-none whitespace-nowrap" onClick={() => toggleSort("owner")}>
                  Owner <SortIcon field="owner" />
                </th>
                <th className="px-3 py-2 text-right cursor-pointer select-none whitespace-nowrap" onClick={() => toggleSort("daysInStage")}>
                  Days in Stage <SortIcon field="daysInStage" />
                </th>
                <th className="px-3 py-2 text-right cursor-pointer select-none whitespace-nowrap" onClick={() => toggleSort("lastActivity")}>
                  Last Activity <SortIcon field="lastActivity" />
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {sortedDeals.map((deal) => {
                const isExpanded = expandedDeal === deal.dealHubspotId;
                const ownerName = resolveOwner(deal.ownerId);
                const lastActivityDays = deal.lastActivityDate
                  ? Math.round((Date.now() - new Date(deal.lastActivityDate).getTime()) / (1000 * 60 * 60 * 24))
                  : null;
                return (
                  <tr key={deal.dealHubspotId} className="group">
                    <td colSpan={7} className="p-0">
                      <button
                        className="w-full text-left hover:bg-surface-hover transition-colors"
                        onClick={() => setExpandedDeal(isExpanded ? null : deal.dealHubspotId)}
                      >
                        <div className="grid grid-cols-[56px_1fr_120px_140px_140px_100px_110px] items-center">
                          <div className="px-3 py-2.5 flex justify-center">
                            <HealthBadge score={deal.score} rating={deal.rating} />
                          </div>
                          <div className="px-3 py-2.5 min-w-0 flex items-center gap-1.5">
                            <span className="font-medium text-foreground truncate block">{deal.dealName}</span>
                            {deal.hubspotUrl && (
                              <a
                                href={deal.hubspotUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                className="text-foreground-muted hover:text-primary shrink-0"
                                title="Open in HubSpot"
                              >
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            )}
                            <VerdictBadge verdict={deal.verdict} />
                            <CrossFlagNote dealId={deal.dealHubspotId} panel="dealHealth" flaggedByPanel={flaggedByPanel} />
                          </div>
                          <div className="px-3 py-2.5 text-right tabular-nums text-foreground-secondary whitespace-nowrap">
                            {formatCurrency(deal.amount)}
                          </div>
                          <div className="px-3 py-2.5 text-foreground-secondary whitespace-nowrap truncate">
                            {deal.stageLabel}
                          </div>
                          <div className="px-3 py-2.5 text-foreground-secondary whitespace-nowrap truncate">
                            {ownerName}
                          </div>
                          <div className="px-3 py-2.5 text-right tabular-nums text-foreground-secondary whitespace-nowrap">
                            {deal.daysInStage === null ? "no history yet" : `${deal.daysInStage}d`}
                          </div>
                          <div className="px-3 py-2.5 text-right tabular-nums text-foreground-secondary whitespace-nowrap">
                            {lastActivityDays !== null ? `${lastActivityDays}d ago` : "\u2014"}
                          </div>
                        </div>
                      </button>
                      {/* Expanded component breakdown */}
                      {isExpanded && (
                        <div className="px-4 pb-4 pt-2 bg-background-secondary/50 border-t border-border-subtle">
                          <div className="grid grid-cols-1 sm:grid-cols-5 gap-4">
                            {deal.components.map((c) => (
                              <ComponentBar key={c.name} component={c} />
                            ))}
                          </div>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}


// ─── Slipping Deals Panel ───────────────────────────────────────

interface SlippingDealRow { dealHubspotId: string; dealName: string; company: string | null; ownerId: string | null; amount: number; oldCloseDate: string; newCloseDate: string; pushCount: number; daysPushed: number; lastPushDate: string; hubspotUrl: string | null; }
interface PushEventRow { changedAt: string; oldDate: string; newDate: string; daysMoved: number; }
interface SlippingDealsData { deals: SlippingDealRow[]; summary: { count: number; totalAmount: number; vsLastWeek: { countDelta: number; amountDelta: number }; }; }
type SlippingSortField = "pushCount" | "amount" | "daysPushed" | "lastPushDate" | "dealName" | "company";

function SlippingDealsPanel({
  filterParams,
  flaggedByPanel,
  onFlaggedIds,
}: {
  filterParams: string;
  flaggedByPanel: RiskPanelFlaggedIds;
  onFlaggedIds: (ids: Set<string>) => void;
}) {
  const [data, setData] = useState<SlippingDealsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [minPushes, setMinPushes] = useState(1);
  const [pushedWithinDays, setPushedWithinDays] = useState<number | null>(30);
  const [sortField, setSortField] = useState<SlippingSortField>("pushCount");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [expandedDeal, setExpandedDeal] = useState<string | null>(null);
  const [pushHistory, setPushHistory] = useState<PushEventRow[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const { resolveOwner } = useOwnerMap();

  useEffect(() => {
    setLoading(true);
    const params = new URLSearchParams(filterParams);
    params.set("minPushes", String(minPushes));
    if (pushedWithinDays !== null) params.set("pushedWithinDays", String(pushedWithinDays));
    fetch(`/api/pipeline/slipping-deals?${params}`)
      .then((r) => r.json())
      .then((d) => {
        if (d.error) { toast.error("Failed to load slipping deals"); return; }
        setData(d);
        onFlaggedIds(new Set(d.deals.map((deal: SlippingDealRow) => deal.dealHubspotId)));
      })
      .catch(() => toast.error("Failed to load slipping deals"))
      .finally(() => setLoading(false));
  }, [minPushes, pushedWithinDays, filterParams, onFlaggedIds]);

  useEffect(() => {
    if (!expandedDeal) { setPushHistory([]); return; }
    setHistoryLoading(true);
    fetch(`/api/pipeline/slipping-deals?dealId=${expandedDeal}`)
      .then((r) => r.json())
      .then((d) => { if (d.history) setPushHistory(d.history); })
      .catch(() => {})
      .finally(() => setHistoryLoading(false));
  }, [expandedDeal]);

  const sortedDeals = useMemo(() => {
    if (!data) return [];
    return [...data.deals].sort((a, b) => {
      let cmp = 0;
      switch (sortField) {
        case "pushCount": cmp = a.pushCount - b.pushCount; break;
        case "amount": cmp = a.amount - b.amount; break;
        case "daysPushed": cmp = a.daysPushed - b.daysPushed; break;
        case "lastPushDate": cmp = new Date(a.lastPushDate).getTime() - new Date(b.lastPushDate).getTime(); break;
        case "dealName": cmp = (a.dealName || "").localeCompare(b.dealName || ""); break;
        case "company": cmp = (a.company || "").localeCompare(b.company || ""); break;
      }
      return sortDir === "desc" ? -cmp : cmp;
    });
  }, [data, sortField, sortDir]);

  const toggleSort = (field: SlippingSortField) => {
    if (sortField === field) setSortDir(sortDir === "desc" ? "asc" : "desc");
    else { setSortField(field); setSortDir("desc"); }
  };

  const SortIcon = ({ field }: { field: SlippingSortField }) => {
    if (sortField !== field) return null;
    return sortDir === "desc" ? <ChevronDown className="inline h-3 w-3 ml-0.5" /> : <ChevronUp className="inline h-3 w-3 ml-0.5" />;
  };

  const fmtSlipDate = (d: string) => { try { return new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }); } catch { return d; } };
  const fmtSlipShort = (d: string) => { try { return new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric" }); } catch { return d; } };

  if (loading) return <Card><CardContent className="py-8 text-center text-sm text-foreground-muted">Loading slipping deals...</CardContent></Card>;
  if (!data) return <Card><CardContent className="py-8 text-center text-sm text-foreground-muted">Failed to load slipping deals</CardContent></Card>;

  return (
    <div className="space-y-4">
      <Card className="border-amber-500/30 bg-amber-500/5">
        <CardContent className="p-4">
          <div className="flex items-center gap-3">
            <CalendarClock className="h-5 w-5 text-amber-500 shrink-0" />
            <div>
              <p className="text-sm font-semibold text-foreground">{data.summary.count} deal{data.summary.count !== 1 ? "s" : ""} ({formatCurrency(data.summary.totalAmount)}) slipped{pushedWithinDays ? ` in the last ${pushedWithinDays} days` : ""}</p>
              {(data.summary.vsLastWeek.countDelta !== 0 || data.summary.vsLastWeek.amountDelta !== 0) && (
                <p className="text-xs text-foreground-secondary mt-0.5">{data.summary.vsLastWeek.countDelta >= 0 ? "+" : ""}{data.summary.vsLastWeek.countDelta} vs. last week ({data.summary.vsLastWeek.amountDelta >= 0 ? "+" : ""}{formatCurrency(data.summary.vsLastWeek.amountDelta)})</p>
              )}
            </div>
          </div>
        </CardContent>
      </Card>
      <div className="flex flex-wrap items-center gap-3">
        <label className="text-xs text-foreground-secondary">Pushed in last:</label>
        <div className="flex rounded-lg border border-border bg-background-secondary p-0.5">
          {([{ value: 7 as number | null, label: "7d" }, { value: 30 as number | null, label: "30d" }, { value: 90 as number | null, label: "90d" }, { value: null as number | null, label: "All" }]).map((opt) => (
            <button key={String(opt.value)} onClick={() => setPushedWithinDays(opt.value)} className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${pushedWithinDays === opt.value ? "bg-surface text-foreground shadow-sm" : "text-foreground-secondary hover:text-foreground"}`}>{opt.label}</button>
          ))}
        </div>
        <label className="text-xs text-foreground-secondary ml-2">Min pushes:</label>
        <div className="flex rounded-lg border border-border bg-background-secondary p-0.5">
          {[{ value: 1, label: "1+" }, { value: 2, label: "2+" }, { value: 3, label: "3+" }, { value: 5, label: "5+" }].map((opt) => (
            <button key={opt.value} onClick={() => setMinPushes(opt.value)} className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${minPushes === opt.value ? "bg-surface text-foreground shadow-sm" : "text-foreground-secondary hover:text-foreground"}`}>{opt.label}</button>
          ))}
        </div>
      </div>
      {sortedDeals.length === 0 ? (
        <Card><CardContent className="py-8 text-center text-sm text-foreground-muted">No slipping deals found with current filters.</CardContent></Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs font-medium text-foreground-secondary">
                    <th className="px-3 py-2.5 cursor-pointer hover:text-foreground" onClick={() => toggleSort("dealName")}>Deal <SortIcon field="dealName" /></th>
                    <th className="px-3 py-2.5 cursor-pointer hover:text-foreground" onClick={() => toggleSort("company")}>Company <SortIcon field="company" /></th>
                    <th className="px-3 py-2.5">Owner</th>
                    <th className="px-3 py-2.5 text-right cursor-pointer hover:text-foreground" onClick={() => toggleSort("amount")}>Amount <SortIcon field="amount" /></th>
                    <th className="px-3 py-2.5">Old Close</th>
                    <th className="px-3 py-2.5">New Close</th>
                    <th className="px-3 py-2.5 text-right cursor-pointer hover:text-foreground" onClick={() => toggleSort("pushCount")}># Pushes <SortIcon field="pushCount" /></th>
                    <th className="px-3 py-2.5 text-right cursor-pointer hover:text-foreground" onClick={() => toggleSort("daysPushed")}>Days Pushed <SortIcon field="daysPushed" /></th>
                    <th className="px-3 py-2.5 w-8"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-subtle">
                  {sortedDeals.map((deal) => (
                    <Fragment key={deal.dealHubspotId}>
                      <tr className={`hover:bg-surface-hover cursor-pointer transition-colors ${expandedDeal === deal.dealHubspotId ? "bg-surface-hover" : ""}`} onClick={() => setExpandedDeal(expandedDeal === deal.dealHubspotId ? null : deal.dealHubspotId)}>
                        <td className="px-3 py-2.5"><div className="flex items-center gap-1.5"><span className="font-medium text-foreground truncate max-w-[200px]">{deal.dealName}</span>{deal.hubspotUrl && <a href={deal.hubspotUrl} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} className="text-foreground-muted hover:text-primary shrink-0" title="Open in HubSpot"><ExternalLink className="h-3 w-3" /></a>}<CrossFlagNote dealId={deal.dealHubspotId} panel="slipping" flaggedByPanel={flaggedByPanel} /></div></td>
                        <td className="px-3 py-2.5 text-foreground-secondary">{deal.company || "-"}</td>
                        <td className="px-3 py-2.5 text-foreground-secondary">{resolveOwner(deal.ownerId)}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums font-medium">{formatCurrency(deal.amount)}</td>
                        <td className="px-3 py-2.5 text-foreground-secondary tabular-nums">{fmtSlipDate(deal.oldCloseDate)}</td>
                        <td className="px-3 py-2.5 tabular-nums"><span className="text-amber-600 dark:text-amber-400">{fmtSlipDate(deal.newCloseDate)}</span></td>
                        <td className="px-3 py-2.5 text-right"><span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${deal.pushCount >= 5 ? "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300" : deal.pushCount >= 3 ? "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300" : "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300"}`}>{deal.pushCount}</span></td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-foreground-secondary">{deal.daysPushed}d</td>
                        <td className="px-3 py-2.5 text-center">{expandedDeal === deal.dealHubspotId ? <ChevronUp className="h-3.5 w-3.5 text-foreground-muted" /> : <ChevronDown className="h-3.5 w-3.5 text-foreground-muted" />}</td>
                      </tr>
                      {expandedDeal === deal.dealHubspotId && (
                        <tr><td colSpan={9} className="px-3 py-3 bg-background-secondary"><div className="ml-4">
                          <p className="text-xs font-semibold text-foreground mb-2">Close Date Push History</p>
                          {historyLoading ? <p className="text-xs text-foreground-muted">Loading history...</p> : pushHistory.length === 0 ? <p className="text-xs text-foreground-muted">No close date changes recorded</p> : (
                            <div className="relative border-l-2 border-border pl-4 space-y-3">
                              {pushHistory.map((event, idx) => { const isPush = event.daysMoved > 0; return (
                                <div key={idx} className="relative">
                                  <div className={`absolute -left-[21px] top-1 h-2.5 w-2.5 rounded-full border-2 ${isPush ? "border-amber-500 bg-amber-200 dark:bg-amber-800" : "border-green-500 bg-green-200 dark:bg-green-800"}`} />
                                  <div className="flex items-center gap-2 text-xs">
                                    <span className="text-foreground-muted w-20 shrink-0">{fmtSlipShort(event.changedAt)}</span>
                                    <span className="text-foreground-secondary">{fmtSlipShort(event.oldDate)}</span>
                                    <span className="text-foreground-muted">&rarr;</span>
                                    <span className={isPush ? "text-amber-600 dark:text-amber-400 font-medium" : "text-green-600 dark:text-green-400 font-medium"}>{fmtSlipShort(event.newDate)}</span>
                                    <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-medium ${isPush ? "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300" : "bg-green-100 text-green-700 dark:bg-green-950 dark:text-green-300"}`}>{isPush ? `+${event.daysMoved}d` : `${event.daysMoved}d`}</span>
                                  </div>
                                </div>
                              ); })}
                            </div>
                          )}
                        </div></td></tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}
      <p className="text-xs text-foreground-muted">Data source: property_change_log table tracking HubSpot closedate changes during sync. A &quot;push&quot; = close date moved to a later date. Multiple changes on the same day count as one push.</p>
    </div>
  );
}

// ─── Pipeline Page ───────────────────────────────────────────────

const PIPELINE_TAB_VALUES = [
  "waterfall",
  "funnel",
  "summary",
  "risks",
  "movement",
  "velocity",
  "slipping",
  "deal-health",
  "prioritization",
] as const;
type PipelineTabValue = (typeof PIPELINE_TAB_VALUES)[number];
const DEFAULT_PIPELINE_TAB: PipelineTabValue = "waterfall";

function isPipelineTabValue(value: string | null): value is PipelineTabValue {
  return !!value && (PIPELINE_TAB_VALUES as readonly string[]).includes(value);
}

function PipelinePageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();

  // URL-addressable tab (?tab=risks etc, P2.5) — falls back to the
  // waterfall tab for missing/invalid values so an old or hand-typed link
  // never lands on a blank pane.
  const tabParam = searchParams.get("tab");
  const activeTab = isPipelineTabValue(tabParam) ? tabParam : DEFAULT_PIPELINE_TAB;
  const setActiveTab = useCallback(
    (value: string) => {
      const params = new URLSearchParams(searchParams.toString());
      if (value === DEFAULT_PIPELINE_TAB) {
        params.delete("tab");
      } else {
        params.set("tab", value);
      }
      const query = params.toString();
      router.replace(`/pipeline${query ? `?${query}` : ""}`, { scroll: false });
    },
    [router, searchParams]
  );

  const { cards, loading: cardsLoading, saveCards } = usePipelineMetrics();
  const [editingCard, setEditingCard] = useState<PipelineMetricCard | null>(null);
  const [stageMap, setStageMap] = useState<Record<string, string>>({});
  const { ownerOptions } = useOwnerMap();
  const orgSettings = useOrgSettings();
  const prerequisites = usePrerequisites();

  // Fresh-org gate: fires ONLY when zero deals are synced — the one case where
  // every card would show a bare zero and the waterfall would render nothing.
  // Invariant: an org with synced deals always falls through to the real page,
  // even when its HubSpot token has expired (hubspotConnected=false)
  // expired-token-with-data is a staleness problem, and staleness is the
  // SyncFreshnessBar's job. hubspotConnected only selects the gate's copy.
  const freshOrg =
    !prerequisites.loading &&
    !prerequisites.error &&
    prerequisites.data !== null &&
    (prerequisites.data.objectCounts.deals ?? 0) === 0;

  // Filter state
  const [closeDateRange, setCloseDateRange] = useState<DateRange | null>(null);
  const [createDateRange, setCreateDateRange] = useState<DateRange | null>(null);
  const [pipelineFilter, setPipelineFilter] = useState<string>("");
  const [ownerFilter, setOwnerFilter] = useState<string>("");
  const [pipelines, setPipelines] = useState<PipelineOption[]>([]);
  const [closedFilter, setClosedFilter] = useState<"open" | "closed" | "all">("open");

  // AI insights state
  const [insightsOpen, setInsightsOpen] = useState(false);

  // Risk cross-reference state — which deal IDs each of the four "at risk"
  // panels (Risks/Deal Health/Slipping/AI Insights) currently flags. Used only
  // to show a lightweight "also flagged by X" note; the panels keep their own
  // independent risk definitions.
  const [flaggedByPanel, setFlaggedByPanel] = useState<RiskPanelFlaggedIds>({});
  const setPanelFlaggedIds = useCallback((panel: RiskPanelId, ids: Set<string>) => {
    setFlaggedByPanel((prev) => ({ ...prev, [panel]: ids }));
  }, []);
  const onRisksFlagged = useCallback((ids: Set<string>) => setPanelFlaggedIds("risks", ids), [setPanelFlaggedIds]);
  const onDealHealthFlagged = useCallback((ids: Set<string>) => setPanelFlaggedIds("dealHealth", ids), [setPanelFlaggedIds]);
  const onSlippingFlagged = useCallback((ids: Set<string>) => setPanelFlaggedIds("slipping", ids), [setPanelFlaggedIds]);
  const onAIInsightsFlagged = useCallback((ids: Set<string>) => setPanelFlaggedIds("aiInsights", ids), [setPanelFlaggedIds]);

  // Waterfall state
  const [waterfallViewMode, setWaterfallViewMode] = useState<"revenue" | "count">("revenue");
  const [waterfallWeighted, setWaterfallWeighted] = useState(false);
  const [waterfallDateRange, setWaterfallDateRange] = useState<DateRange>(() => {
    const end = new Date();
    const start = new Date(end.getTime() - 30 * 24 * 60 * 60 * 1000);
    return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
  });
  const [waterfallCloseDateRange, setWaterfallCloseDateRange] = useState<DateRange | null>(null);
  interface WaterfallDealData { id: string; name: string; amount: number; closeDate: string | null; stage: string | null; nextStep: string | null; previousAmount?: number; previousCloseDate?: string | null; delta?: number }
  interface WaterfallSegData { total: number; count: number; deals: WaterfallDealData[] }
  const [waterfallData, setWaterfallData] = useState<{
    startingValue: number;
    endingValue: number;
    segments: {
      created: WaterfallSegData;
      pulledIn: WaterfallSegData;
      valueIncreased: WaterfallSegData;
      pushedOut: WaterfallSegData;
      valueDecreased: WaterfallSegData;
      won: WaterfallSegData;
      lost: WaterfallSegData;
    };
  } | null>(null);
  const [waterfallLoading, setWaterfallLoading] = useState(false);
  const [expandedSegment, setExpandedSegment] = useState<string | null>(null);

  // Comparison mode
  const { comparisonEnabled, comparisonStartDate, comparisonEndDate } = useComparisonStore();
  const [comparisonData, setComparisonData] = useState<{
    primary: { totalPipeline: number; dealCount: number; avgDealSize: number; winRate: number; totalWonRevenue: number };
    comparison: { totalPipeline: number; dealCount: number; avgDealSize: number; winRate: number; totalWonRevenue: number };
    deltas: Record<string, { delta: number; deltaPct: number }>;
  } | null>(null);
  const [comparisonLoading, setComparisonLoading] = useState(false);
  const [comparisonError, setComparisonError] = useState<string | null>(null);
  const [comparisonRetry, setComparisonRetry] = useState(0);

  // Fetch comparison data when comparison mode is active
  useEffect(() => {
    if (!comparisonEnabled || !comparisonStartDate || !comparisonEndDate) {
      setComparisonData(null);
      return;
    }
    setComparisonLoading(true);
    setComparisonError(null);
    const params = new URLSearchParams();
    // Primary period: use create date range or default to current quarter
    const now = new Date();
    const qStart = new Date(now.getFullYear(), Math.floor(now.getMonth() / 3) * 3, 1);
    params.set("startDate", createDateRange?.from ?? qStart.toISOString().slice(0, 10));
    params.set("endDate", createDateRange?.to ?? now.toISOString().slice(0, 10));
    params.set("compStartDate", comparisonStartDate);
    params.set("compEndDate", comparisonEndDate);
    if (pipelineFilter) params.set("pipeline", pipelineFilter);
    if (ownerFilter) params.set("owner", ownerFilter);

    fetchJson<NonNullable<typeof comparisonData>>(`/api/analytics/compare?${params}`)
      .then((d) => setComparisonData(d))
      .catch((e: unknown) => {
        setComparisonData(null);
        setComparisonError(e instanceof Error ? e.message : "Failed to load comparison");
      })
      .finally(() => setComparisonLoading(false));
  }, [comparisonEnabled, comparisonStartDate, comparisonEndDate, createDateRange, pipelineFilter, ownerFilter, comparisonRetry]);

  // Load pipeline/stage metadata
  useEffect(() => {
    fetch("/api/pipelines")
      .then((r) => r.json())
      .then((data) => {
        if (data.error) { toast.error("Failed to load pipeline configuration"); return; }
        const map: Record<string, string> = {};
        const pipeList: PipelineOption[] = [];
        for (const p of data.pipelines ?? []) {
          map[p.id] = p.label;
          pipeList.push({ id: p.id, label: p.label, stages: p.stages ?? [] });
          for (const s of p.stages ?? []) {
            map[s.id] = s.label;
          }
        }
        setStageMap(map);
        setPipelines(pipeList);
      })
      .catch(() => { toast.error("Failed to load pipeline configuration"); });
  }, []);

  const resolveLabel = useCallback(
    (id: string) => stageMap[id] ?? id,
    [stageMap]
  );

  // Build advanced filters from filter state
  const advancedFilters = useMemo(() => {
    const filters: { field: string; op: string; value: string | string[] }[] = [];
    if (closedFilter === "open") filters.push({ field: "hs_is_closed", op: "neq", value: "true" });
    if (closedFilter === "closed") filters.push({ field: "hs_is_closed", op: "eq", value: "true" });
    filters.push(...buildDateRangeFilters(closeDateRange, createDateRange));
    if (pipelineFilter) filters.push({ field: "pipeline", op: "eq", value: pipelineFilter });
    if (ownerFilter) filters.push({ field: "hubspot_owner_id", op: "eq", value: ownerFilter });
    return filters;
  }, [closedFilter, closeDateRange, createDateRange, pipelineFilter, ownerFilter]);

  const hasFilters = closeDateRange || createDateRange || pipelineFilter || ownerFilter || closedFilter !== "open";

  // Build query string for API endpoints (risks, movement)
  const filterQueryParams = useMemo(() => {
    const params = new URLSearchParams();
    if (closeDateRange?.from) params.set("closeDateFrom", closeDateRange.from);
    if (closeDateRange?.to) params.set("closeDateTo", closeDateRange.to);
    if (createDateRange?.from) params.set("createDateFrom", createDateRange.from);
    if (createDateRange?.to) params.set("createDateTo", createDateRange.to);
    if (pipelineFilter) params.set("pipeline", pipelineFilter);
    if (ownerFilter) params.set("owner", ownerFilter);
    return params.toString();
  }, [closeDateRange, createDateRange, pipelineFilter, ownerFilter]);

  const clearFilters = () => {
    setClosedFilter("open");
    setCloseDateRange(null);
    setCreateDateRange(null);
    setPipelineFilter("");
    setOwnerFilter("");
  };

  // Fetch waterfall data
  useEffect(() => {
    if (!waterfallDateRange.from || !waterfallDateRange.to) return;
    setWaterfallLoading(true);
    setExpandedSegment(null);
    const params = new URLSearchParams();
    params.set("startDate", waterfallDateRange.from);
    params.set("endDate", waterfallDateRange.to);
    if (pipelineFilter) params.set("pipeline", pipelineFilter);
    if (ownerFilter) params.set("owner", ownerFilter);
    if (waterfallCloseDateRange?.from) params.set("closeDateFrom", waterfallCloseDateRange.from);
    if (waterfallCloseDateRange?.to) params.set("closeDateTo", waterfallCloseDateRange.to);
    if (waterfallWeighted) params.set("weighted", "true");
    fetch(`/api/pipeline/waterfall?${params}`)
      .then((r) => r.json())
      .then((d) => { if (d.error) toast.error("Failed to load waterfall data"); else setWaterfallData(d); })
      .catch(() => { toast.error("Failed to load waterfall data"); })
      .finally(() => setWaterfallLoading(false));
  }, [waterfallDateRange, waterfallCloseDateRange, pipelineFilter, ownerFilter, waterfallWeighted]);

  // Build waterfall chart segments (9 bars: starting + 7 movements + ending)
  const waterfallSegments = useMemo<WaterfallSegment[]>(() => {
    if (!waterfallData) return [];
    const s = waterfallData.segments;
    const isCount = waterfallViewMode === "count";
    return [
      { name: "Starting", value: isCount ? 0 : waterfallData.startingValue, type: "total" as const },
      { name: "Created", value: isCount ? s.created.count : s.created.total, type: "increase" as const },
      { name: "Pulled In", value: isCount ? s.pulledIn.count : s.pulledIn.total, type: "increase" as const },
      { name: "Increased", value: isCount ? s.valueIncreased.count : s.valueIncreased.total, type: "increase" as const },
      { name: "Pushed Out", value: isCount ? s.pushedOut.count : s.pushedOut.total, type: "decrease" as const },
      { name: "Decreased", value: isCount ? s.valueDecreased.count : s.valueDecreased.total, type: "decrease" as const },
      { name: "Won", value: isCount ? s.won.count : s.won.total, type: "decrease" as const },
      { name: "Lost", value: isCount ? s.lost.count : s.lost.total, type: "decrease" as const },
      { name: "Current", value: isCount ? 0 : waterfallData.endingValue, type: "total" as const },
    ];
  }, [waterfallData, waterfallViewMode]);

  // Stage data for charts — respects filters
  const { data: stageData, loading: stageLoading } = useCrmQuery("deals", {
    groupBy: "dealstage",
    aggregation: "sum:amount",
    advancedFilters: advancedFilters.length > 0 ? advancedFilters : undefined,
  });

  // Chart data with resolved labels
  const chartData = useMemo(() => {
    if (!stageData || stageData.length === 0) return [];
    return stageData.map((row) => ({
      name: resolveLabel(String(row.group || "Unknown")),
      value: Number(row.value) || 0,
    }));
  }, [stageData, resolveLabel]);

  const funnelData = useMemo(() => {
    return [...chartData].sort((a, b) => b.value - a.value);
  }, [chartData]);

  // Summary table data
  const tableData = useMemo(() => {
    if (!stageData || stageData.length === 0) return [];
    return stageData.map((row) => ({
      stage: resolveLabel(String(row.group || "Unknown")),
      totalValue: formatCurrency(Number(row.value) || 0),
      dealCount: Number(row.count) || 0,
      avgDeal: Number(row.count) > 0
        ? formatCurrency((Number(row.value) || 0) / Number(row.count))
        : "$0",
    }));
  }, [stageData, resolveLabel]);

  const tableColumns = useMemo(() => [
    { field: "stage", headerName: "Stage", width: 250 },
    { field: "totalValue", headerName: "Total Value", width: 180 },
    { field: "dealCount", headerName: "Deals", width: 100 },
    { field: "avgDeal", headerName: "Avg Deal", width: 180 },
  ], []);

  // Card management
  const handleSaveCard = (updated: PipelineMetricCard) => {
    const newCards = cards.map((c) => (c.id === updated.id ? updated : c));
    saveCards(newCards);
    setEditingCard(null);
  };

  const handleDeleteCard = (id: string) => {
    saveCards(cards.filter((c) => c.id !== id));
    setEditingCard(null);
  };

  const handleAddCard = () => {
    const newCard: PipelineMetricCard = {
      id: String(Date.now()),
      title: "New Metric",
      field: "amount",
      aggregation: "sum",
      filters: [],
    };
    saveCards([...cards, newCard]);
    setEditingCard(newCard);
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Pipeline</h1>
          <p className="text-sm text-foreground-secondary">
            High-level analytics of your sales pipeline from HubSpot
          </p>
        </div>
        <button
          onClick={() => setInsightsOpen(!insightsOpen)}
          className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-sm transition-colors ${
            insightsOpen
              ? "border-violet-500/30 bg-violet-500/10 text-violet-400"
              : "border-border text-foreground-secondary hover:bg-background-elevated"
          }`}
        >
          <Brain className="h-4 w-4" />
          AI Insights
        </button>
      </div>

      {freshOrg ? (
        <Card>
          <CardContent>
            <SetupGate
              icon={DollarSign}
              title="Connect HubSpot and run a sync to see your pipeline"
              description={
                prerequisites.data && !prerequisites.data.hubspotConnected
                  ? "This page reads deal amounts, stages, and close dates from your synced HubSpot deals. Connect HubSpot and run a sync to populate pipeline analytics."
                  : "HubSpot is connected but no deals have synced yet. Run a sync from the integrations tab to populate pipeline analytics."
              }
              actionLabel="Connect HubSpot and run a sync"
              actionHref="/settings#integrations"
            />
          </CardContent>
        </Card>
      ) : (
        <>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-3">
        <select
          value={closedFilter}
          onChange={(e) => setClosedFilter(e.target.value as "open" | "closed" | "all")}
          className="h-9 rounded-lg border border-border bg-surface px-3 text-sm text-foreground"
        >
          <option value="open">Open Deals</option>
          <option value="closed">Closed Deals</option>
          <option value="all">All Deals</option>
        </select>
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
        <select
          value={pipelineFilter}
          onChange={(e) => setPipelineFilter(e.target.value)}
          className="h-9 rounded-lg border border-border bg-surface px-3 text-sm text-foreground"
        >
          <option value="">All Pipelines</option>
          {pipelines.map((p) => (
            <option key={p.id} value={p.id}>{p.label}</option>
          ))}
        </select>
        <select
          value={ownerFilter}
          onChange={(e) => setOwnerFilter(e.target.value)}
          className="h-9 rounded-lg border border-border bg-surface px-3 text-sm text-foreground"
        >
          <option value="">All Reps</option>
          {ownerOptions.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
        <ComparisonToggle />
        {hasFilters && (
          <Button variant="ghost" size="sm" onClick={clearFilters} className="gap-1 text-xs text-foreground-muted">
            <X className="h-3 w-3" /> Clear
          </Button>
        )}
      </div>

      {/* Pipeline Coverage Ratio — the first number a RevOps lead looks for on Monday morning */}
      <div className="grid grid-cols-1">
        <PipelineCoverageWidget />
      </div>

      {comparisonEnabled && comparisonError && (
        <ErrorState compact title="Could not load the comparison period" message={comparisonError} onRetry={() => setComparisonRetry((n) => n + 1)} />
      )}

      {/* Comparison Metric Cards — shown when comparison mode is active */}
      {comparisonEnabled && comparisonData && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <ComparisonMetricCard
            title="Total Pipeline"
            value={formatCurrency(comparisonData.primary.totalPipeline)}
            comparisonValue={formatCurrency(comparisonData.comparison.totalPipeline)}
            rawValue={comparisonData.primary.totalPipeline}
            rawComparisonValue={comparisonData.comparison.totalPipeline}
            icon={<DollarSign className="h-4 w-4 text-accent" />}
            tooltip="Sum of all deal amounts created in the primary period vs comparison period"
            loading={comparisonLoading}
          />
          <ComparisonMetricCard
            title="Deal Count"
            value={comparisonData.primary.dealCount.toLocaleString()}
            comparisonValue={comparisonData.comparison.dealCount.toLocaleString()}
            rawValue={comparisonData.primary.dealCount}
            rawComparisonValue={comparisonData.comparison.dealCount}
            icon={<Hash className="h-4 w-4 text-accent" />}
            tooltip="Number of deals created in each period"
            loading={comparisonLoading}
          />
          <ComparisonMetricCard
            title="Avg Deal Size"
            value={formatCurrency(comparisonData.primary.avgDealSize)}
            comparisonValue={formatCurrency(comparisonData.comparison.avgDealSize)}
            rawValue={comparisonData.primary.avgDealSize}
            rawComparisonValue={comparisonData.comparison.avgDealSize}
            icon={<Target className="h-4 w-4 text-accent" />}
            tooltip="Average deal amount across deals in each period"
            loading={comparisonLoading}
          />
          <ComparisonMetricCard
            title="Win Rate"
            value={`${comparisonData.primary.winRate.toFixed(1)}%`}
            comparisonValue={`${comparisonData.comparison.winRate.toFixed(1)}%`}
            rawValue={comparisonData.primary.winRate}
            rawComparisonValue={comparisonData.comparison.winRate}
            icon={<TrendingUp className="h-4 w-4 text-accent" />}
            tooltip="Won deals / total closed deals in each period"
            loading={comparisonLoading}
          />
          <ComparisonMetricCard
            title="Won Revenue"
            value={formatCurrency(comparisonData.primary.totalWonRevenue)}
            comparisonValue={formatCurrency(comparisonData.comparison.totalWonRevenue)}
            rawValue={comparisonData.primary.totalWonRevenue}
            rawComparisonValue={comparisonData.comparison.totalWonRevenue}
            icon={<DollarSign className="h-4 w-4 text-success" />}
            tooltip="Total revenue from closed-won deals in each period"
            loading={comparisonLoading}
          />
        </div>
      )}

      {/* Customizable Metric Cards */}
      {cardsLoading ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <MetricCard key={i} title="" value="" loading />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {cards.map((card) => (
            <DynamicMetricCard
              key={card.id}
              card={card}
              onEdit={() => setEditingCard(card)}
              globalFilters={advancedFilters.length > 0 ? advancedFilters : undefined}
            />
          ))}
          {cards.length < 8 && (
            <button
              onClick={handleAddCard}
              className="flex items-center justify-center gap-2 rounded-xl border-2 border-dashed border-border bg-background-secondary/50 p-6 text-sm text-foreground-muted hover:border-accent hover:text-accent hover:bg-accent-light transition-colors"
            >
              <Plus className="h-4 w-4" />
              Add Metric
            </button>
          )}
        </div>
      )}

      {/* Charts */}
      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <div className="overflow-x-auto">
        <TabsList>
          <TabsTrigger value="waterfall">Waterfall</TabsTrigger>
          <TabsTrigger value="funnel">Funnel</TabsTrigger>
          <TabsTrigger value="summary">Summary Table</TabsTrigger>
          <TabsTrigger value="risks" className="gap-1"><AlertTriangle className="h-3.5 w-3.5" />Risks</TabsTrigger>
          <TabsTrigger value="movement" className="gap-1"><ArrowRightLeft className="h-3.5 w-3.5" />Movement</TabsTrigger>
          <TabsTrigger value="velocity" className="gap-1"><Timer className="h-3.5 w-3.5" />Stage Velocity</TabsTrigger>
          <TabsTrigger value="slipping" className="gap-1"><CalendarClock className="h-3.5 w-3.5" />Slipping</TabsTrigger>
          <TabsTrigger value="deal-health" className="gap-1"><HeartPulse className="h-3.5 w-3.5" />Deal Health</TabsTrigger>
          <TabsTrigger value="prioritization" className="gap-1"><Circle className="h-3.5 w-3.5" />Prioritization</TabsTrigger>
        </TabsList>
        </div>

        <TabsContent value="waterfall">
          <Card>
            <CardContent className="p-4">
              {/* Waterfall controls: date range + view toggle */}
              <div className="mb-4 space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-foreground">Pipeline Movement</h3>
                  <div className="flex items-center gap-2">
                    {/* Weighted toggle */}
                    <button
                      onClick={() => setWaterfallWeighted(!waterfallWeighted)}
                      className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        waterfallWeighted
                          ? "border-accent/40 bg-accent/10 text-accent"
                          : "border-border bg-background-secondary text-foreground-secondary hover:text-foreground"
                      }`}
                      title="Weighted pipeline — multiply each deal by its probability"
                    >
                      <span>Weighted</span>
                    </button>
                    {/* Revenue / Count toggle */}
                    <div className="flex rounded-lg border border-border bg-background-secondary p-0.5">
                      {[
                        { value: "revenue" as const, label: "$" },
                        { value: "count" as const, label: "#" },
                      ].map((opt) => (
                        <button
                          key={opt.value}
                          onClick={() => setWaterfallViewMode(opt.value)}
                          className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                            waterfallViewMode === opt.value
                              ? "bg-surface text-foreground shadow-sm"
                              : "text-foreground-secondary hover:text-foreground"
                          }`}
                          title={opt.value === "revenue" ? "Revenue view" : "Deal count view"}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <RelativeDatePicker
                    label="Compare"
                    value={waterfallDateRange}
                    onChange={(range) => {
                      if (range && range.from && range.to) {
                        setWaterfallDateRange(range);
                      }
                    }}
                    fiscalYearStartMonth={orgSettings?.fiscalYearStartMonth}
                  />
                  <RelativeDatePicker
                    label="Close Date"
                    value={waterfallCloseDateRange}
                    onChange={setWaterfallCloseDateRange}
                    fiscalYearStartMonth={orgSettings?.fiscalYearStartMonth}
                    compact
                  />
                  {waterfallCloseDateRange && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setWaterfallCloseDateRange(null)}
                      className="gap-1 text-xs text-foreground-muted h-7"
                    >
                      <X className="h-3 w-3" /> Clear
                    </Button>
                  )}
                </div>
              </div>

              {waterfallLoading ? (
                <div className="flex items-center justify-center py-16">
                  <div className="animate-pulse text-sm text-foreground-muted">Loading waterfall...</div>
                </div>
              ) : waterfallSegments.length === 0 ? (
                <EmptyState
                  title="No pipeline data"
                  description="Sync your HubSpot deals to see pipeline movement."
                />
              ) : (
                <>
                  <WaterfallChart
                    data={waterfallSegments}
                    height={380}
                    valueFormatter={waterfallViewMode === "count" ? (n: number) => String(Math.round(n)) : formatCurrency}
                  />

                  {/* Clickable segment buttons */}
                  <div className="mt-4 flex flex-wrap gap-2">
                    {(() => {
                      const isCount = waterfallViewMode === "count";
                      const s = waterfallData?.segments;
                      const fmt = isCount ? (n: number) => `${n} deal${n !== 1 ? "s" : ""}` : formatCurrency;
                      return [
                        { key: "starting", label: "Starting", color: "bg-accent/10 text-accent border-accent/20", value: isCount ? 0 : (waterfallData?.startingValue ?? 0) },
                        { key: "created", label: "Created", color: "bg-success/10 text-success border-success/20", value: isCount ? (s?.created.count ?? 0) : (s?.created.total ?? 0) },
                        { key: "pulledIn", label: "Pulled In", color: "bg-success/10 text-success border-success/20", value: isCount ? (s?.pulledIn.count ?? 0) : (s?.pulledIn.total ?? 0) },
                        { key: "valueIncreased", label: "Increased", color: "bg-success/10 text-success border-success/20", value: isCount ? (s?.valueIncreased.count ?? 0) : (s?.valueIncreased.total ?? 0) },
                        { key: "pushedOut", label: "Pushed Out", color: "bg-danger/10 text-danger border-danger/20", value: isCount ? (s?.pushedOut.count ?? 0) : (s?.pushedOut.total ?? 0) },
                        { key: "valueDecreased", label: "Decreased", color: "bg-danger/10 text-danger border-danger/20", value: isCount ? (s?.valueDecreased.count ?? 0) : (s?.valueDecreased.total ?? 0) },
                        { key: "won", label: "Won", color: "bg-accent/10 text-accent border-accent/20", value: isCount ? (s?.won.count ?? 0) : (s?.won.total ?? 0) },
                        { key: "lost", label: "Lost", color: "bg-danger/10 text-danger border-danger/20", value: isCount ? (s?.lost.count ?? 0) : (s?.lost.total ?? 0) },
                        { key: "ending", label: "Current", color: "bg-accent/10 text-accent border-accent/20", value: isCount ? 0 : (waterfallData?.endingValue ?? 0) },
                      ].map((seg) => (
                        <button
                          key={seg.key}
                          onClick={() => setExpandedSegment(expandedSegment === seg.key ? null : seg.key)}
                          className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${seg.color} ${
                            expandedSegment === seg.key ? "ring-2 ring-accent ring-offset-1 ring-offset-background" : ""
                          }`}
                        >
                          {seg.label}: {fmt(seg.value)}
                        </button>
                      ));
                    })()}
                  </div>

                  {/* Expanded deal list */}
                  {expandedSegment && waterfallData && (
                    <div className="mt-4 rounded-lg border border-border bg-background-secondary/50 overflow-hidden">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="border-b border-border bg-background-tertiary/50">
                            <th className="px-3 py-2 text-left text-xs font-semibold text-foreground-secondary">Deal</th>
                            <th className="px-3 py-2 text-right text-xs font-semibold text-foreground-secondary">Amount</th>
                            <th className="px-3 py-2 text-left text-xs font-semibold text-foreground-secondary">Change</th>
                            <th className="px-3 py-2 text-right text-xs font-semibold text-foreground-secondary">Close Date</th>
                            <th className="px-3 py-2 text-left text-xs font-semibold text-foreground-secondary">Next Step</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(() => {
                            const segKey = expandedSegment as keyof typeof waterfallData.segments;
                            const segment = waterfallData.segments[segKey];
                            const deals = segment ? segment.deals : [];
                            if (!segment || deals.length === 0) {
                              return (
                                <tr>
                                  <td colSpan={5} className="px-3 py-4 text-center text-xs text-foreground-muted">
                                    {expandedSegment === "starting" || expandedSegment === "ending"
                                      ? "Use the stage-by-stage view in the Summary tab to explore these deals."
                                      : "No deals in this segment."}
                                  </td>
                                </tr>
                              );
                            }
                            // Build contextual "change" text per segment type
                            const changeText = (deal: WaterfallDealData): { text: string; className: string } => {
                              switch (expandedSegment) {
                                case "created":
                                  return { text: "New deal", className: "text-success" };
                                case "won":
                                  return { text: "Closed won", className: "text-accent" };
                                case "lost":
                                  return { text: "Closed lost", className: "text-danger" };
                                case "valueIncreased":
                                  return {
                                    text: deal.delta != null ? `+${formatCurrency(deal.delta)}` : "Value increased",
                                    className: "text-success",
                                  };
                                case "valueDecreased":
                                  return {
                                    text: deal.delta != null ? formatCurrency(deal.delta) : "Value decreased",
                                    className: "text-danger",
                                  };
                                case "pulledIn":
                                  return {
                                    text: deal.previousCloseDate
                                      ? `Moved from ${new Date(deal.previousCloseDate).toLocaleDateString()}`
                                      : "Close date pulled in",
                                    className: "text-success",
                                  };
                                case "pushedOut":
                                  return {
                                    text: deal.previousCloseDate
                                      ? `Moved from ${new Date(deal.previousCloseDate).toLocaleDateString()}`
                                      : "Close date pushed out",
                                    className: "text-danger",
                                  };
                                default:
                                  return { text: "—", className: "text-foreground-muted" };
                              }
                            };
                            return deals.map((deal) => {
                              const change = changeText(deal);
                              return (
                                <tr key={deal.id} className="border-b border-border/50 hover:bg-background-tertiary/30">
                                  <td className="px-3 py-2 text-foreground font-medium">{deal.name}</td>
                                  <td className="px-3 py-2 text-right font-medium text-foreground">{formatCurrency(deal.amount)}</td>
                                  <td className={`px-3 py-2 text-xs font-medium ${change.className}`}>{change.text}</td>
                                  <td className="px-3 py-2 text-right text-foreground-secondary">
                                    {deal.closeDate ? new Date(deal.closeDate).toLocaleDateString() : "—"}
                                  </td>
                                  <td className="px-3 py-2 text-foreground-secondary text-xs max-w-[200px] truncate" title={deal.nextStep || ""}>
                                    {deal.nextStep || "—"}
                                  </td>
                                </tr>
                              );
                            });
                          })()}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="funnel">
          {stageLoading ? (
            <Card>
              <CardContent className="flex items-center justify-center py-16">
                <div className="animate-pulse text-sm text-foreground-muted">Loading chart...</div>
              </CardContent>
            </Card>
          ) : funnelData.length === 0 ? (
            <EmptyState
              title="No pipeline data"
              description="Sync your HubSpot deals to see the stage conversion funnel."
            />
          ) : (
            <Card>
              <CardContent className="p-4">
                <FunnelChart
                  data={funnelData}
                  title="Stage Conversion Funnel"
                  height={400}
                />
              </CardContent>
            </Card>
          )}
        </TabsContent>

        <TabsContent value="summary">
          {stageLoading ? (
            <Card>
              <CardContent className="flex items-center justify-center py-16">
                <div className="animate-pulse text-sm text-foreground-muted">Loading data...</div>
              </CardContent>
            </Card>
          ) : tableData.length === 0 ? (
            <EmptyState
              title="No pipeline data"
              description="Sync your HubSpot deals to see the stage summary."
            />
          ) : (
            <Card>
              <CardContent className="p-4">
                <DataTable
                  data={tableData}
                  columns={tableColumns}
                  height={400}
                />
              </CardContent>
            </Card>
          )}
        </TabsContent>

        <TabsContent value="risks" forceMount>
          <RisksPanel filterParams={filterQueryParams} flaggedByPanel={flaggedByPanel} onFlaggedIds={onRisksFlagged} />
        </TabsContent>

        <TabsContent value="movement">
          <MovementPanel filterParams={filterQueryParams} />
        </TabsContent>

        <TabsContent value="velocity">
          <StageVelocityPanel pipeline={pipelineFilter || undefined} />
        </TabsContent>

        <TabsContent value="slipping" forceMount>
          <SlippingDealsPanel filterParams={filterQueryParams} flaggedByPanel={flaggedByPanel} onFlaggedIds={onSlippingFlagged} />
        </TabsContent>

        <TabsContent value="deal-health" forceMount>
          <DealHealthPanel filterParams={filterQueryParams} flaggedByPanel={flaggedByPanel} onFlaggedIds={onDealHealthFlagged} />
        </TabsContent>

        <TabsContent value="prioritization">
          <PrioritizationPanel pipeline={pipelineFilter || undefined} owner={ownerFilter || undefined} />
        </TabsContent>
      </Tabs>
      </>
      )}

      {/* Edit metric card modal */}
      {editingCard && (
        <MetricCardConfig
          card={editingCard}
          onSave={handleSaveCard}
          onDelete={() => handleDeleteCard(editingCard.id)}
          onClose={() => setEditingCard(null)}
        />
      )}

      {/* AI Insights Panel */}
      <AIInsightsPanel
        filterParams={filterQueryParams}
        open={insightsOpen}
        onClose={() => setInsightsOpen(false)}
        flaggedByPanel={flaggedByPanel}
        onFlaggedIds={onAIInsightsFlagged}
      />
    </div>
  );
}

/** Suspense wrapper required because PipelinePageContent uses useSearchParams() */
export default function PipelinePage() {
  return (
    <Suspense fallback={null}>
      <PipelinePageContent />
    </Suspense>
  );
}
