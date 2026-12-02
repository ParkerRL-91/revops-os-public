"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Layers,
  DollarSign,
  TrendingUp,
  RefreshCw,
  X,
  SlidersHorizontal,
  Users,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatCurrency } from "@/lib/utils";
import { RelativeDatePicker } from "@/components/filters/relative-date-picker";
import type { DateRange } from "@/lib/date-presets";
import { useOrgSettings } from "@/hooks/use-org-settings";
import { useOwnerMap } from "@/hooks/use-owner-map";
import { usePrerequisites } from "@/hooks/use-prerequisites";
import { SetupGate } from "@/components/setup-gate";
import { PipelineToCashWaterfall } from "@/components/revenue-intelligence/pipeline-to-cash-waterfall";
import { ProjectedRevRecTable } from "@/components/revenue-intelligence/projected-rev-rec-table";
import { RenewalImpactPanel } from "@/components/revenue-intelligence/renewal-impact-panel";
import { ScenarioSlider } from "@/components/revenue-intelligence/scenario-slider";
import { NRRCard, NRRPeriodSelector } from "@/components/charts/nrr-card";
import { CohortHeatmap } from "@/components/charts/cohort-heatmap";
import type { CohortRetentionResult } from "@/lib/rev-rec/cohort-retention";
import {
  applyScenario,
  compareScenarios,
  DEFAULT_OVERRIDES,
  type ScenarioOverrides,
} from "@/lib/revenue-intelligence/scenario-engine";
import type { RevenueIntelligence } from "@/lib/revenue-intelligence/types";
import type { NRRResult } from "@/lib/rev-rec/nrr";

interface PipelineOption {
  id: string;
  label: string;
}

// ─── Drill-Down Modal ───────────────────────────────────────────

function DrillDownModal({
  title,
  deals,
  onClose,
}: {
  title: string;
  deals: {
    dealName: string;
    amount: number;
    probability: number;
    stage: string;
    closeDate: string;
    owner: string | null;
    isClosedWon: boolean;
  }[];
  onClose: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm">
      <div className="w-full max-w-2xl rounded-lg border border-[var(--border)] bg-[var(--surface)] shadow-xl">
        <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-4">
          <h3 className="text-base font-semibold text-[var(--foreground)]">
            {title}
          </h3>
          <button
            onClick={onClose}
            className="rounded p-1 hover:bg-[var(--surface-hover)] transition-colors"
          >
            <X className="h-4 w-4 text-[var(--foreground-muted)]" />
          </button>
        </div>
        <div className="max-h-96 overflow-y-auto p-5">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-[var(--border)] text-left text-xs font-medium text-[var(--foreground-muted)]">
                <th className="pb-2 pr-3">Deal</th>
                <th className="pb-2 pr-3 text-right">Amount</th>
                <th className="pb-2 pr-3 text-right">Probability</th>
                <th className="pb-2 pr-3">Stage</th>
                <th className="pb-2">Close Date</th>
              </tr>
            </thead>
            <tbody>
              {deals.map((d, i) => (
                <tr
                  key={i}
                  className="border-b border-[var(--border-subtle)] hover:bg-[var(--surface-hover)]"
                >
                  <td className="py-2 pr-3 text-[var(--foreground)]">
                    {d.dealName}
                  </td>
                  <td className="py-2 pr-3 text-right tabular-nums text-[var(--foreground)]">
                    {formatCurrency(Math.round(d.amount))}
                  </td>
                  <td className="py-2 pr-3 text-right tabular-nums text-[var(--foreground-secondary)]">
                    {d.probability}%
                  </td>
                  <td className="py-2 pr-3 text-[var(--foreground-secondary)]">
                    {d.stage || "—"}
                  </td>
                  <td className="py-2 text-[var(--foreground-muted)]">
                    {d.closeDate
                      ? new Date(d.closeDate).toLocaleDateString("en-US", {
                          month: "short",
                          day: "numeric",
                          year: "numeric",
                        })
                      : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {deals.length === 0 && (
            <div className="py-8 text-center text-sm text-[var(--foreground-muted)]">
              No deals in this segment
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Page ───────────────────────────────────────────────────────

export default function RevenueIntelligencePage() {
  const [data, setData] = useState<RevenueIntelligence | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [includeProjected, setIncludeProjected] = useState(true);

  // Platform setup signals — distinguish "not set up" from "genuinely empty" from "error".
  const prerequisites = usePrerequisites();

  // Org settings for fiscal year
  const orgSettings = useOrgSettings();

  // Owner map for dropdown
  const { ownerOptions } = useOwnerMap();

  // Pipeline options for dropdown
  const [pipelines, setPipelines] = useState<PipelineOption[]>([]);
  useEffect(() => {
    fetch("/api/pipelines")
      .then((r) => r.json())
      .then((d) => {
        if (d.pipelines) {
          setPipelines(
            d.pipelines.map((p: { id: string; label: string }) => ({
              id: p.id,
              label: p.label,
            }))
          );
        }
      })
      .catch(() => {});
  }, []);

  // Filters
  const [dateRange, setDateRange] = useState<DateRange | null>(null);
  const [pipeline, setPipeline] = useState("");
  const [owner, setOwner] = useState("");

  // NRR/GRR state
  const [nrrData, setNrrData] = useState<NRRResult | null>(null);
  const [nrrLoading, setNrrLoading] = useState(true);
  const [nrrPeriod, setNrrPeriod] = useState(12);

  // Cohort retention state
  const [cohortData, setCohortData] = useState<CohortRetentionResult | null>(null);
  const [cohortLoading, setCohortLoading] = useState(true);
  const [cohortType, setCohortType] = useState<"revenue" | "logo">("revenue");

  // Fetch cohort data
  const fetchCohort = useCallback(async () => {
    setCohortLoading(true);
    try {
      const params = new URLSearchParams({ type: cohortType });
      if (pipeline) params.set("pipeline", pipeline);
      if (owner) params.set("owner", owner);
      const res = await fetch(`/api/revenue-intelligence/cohort?${params}`);
      if (res.ok) {
        setCohortData(await res.json());
      }
    } catch {
      // Cohort is supplemental — don't block the page on failure
    } finally {
      setCohortLoading(false);
    }
  }, [cohortType, pipeline, owner]);

  useEffect(() => {
    fetchCohort();
  }, [fetchCohort]);

  // Fetch NRR data
  const fetchNRR = useCallback(async () => {
    setNrrLoading(true);
    try {
      const params = new URLSearchParams({ period: String(nrrPeriod) });
      if (pipeline) params.set("pipeline", pipeline);
      if (owner) params.set("owner", owner);
      const res = await fetch(`/api/revenue-intelligence/nrr?${params}`);
      if (res.ok) {
        setNrrData(await res.json());
      }
    } catch {
      // NRR is supplemental — don't block the page on failure
    } finally {
      setNrrLoading(false);
    }
  }, [nrrPeriod, pipeline, owner]);

  useEffect(() => {
    fetchNRR();
  }, [fetchNRR]);

  // Drill-down
  const [drillDown, setDrillDown] = useState<{
    title: string;
    filter: (d: RevenueIntelligence["pipeline"]["deals"][0]) => boolean;
  } | null>(null);

  // Scenario modeling
  const [showScenario, setShowScenario] = useState(false);
  const [scenarioOverrides, setScenarioOverrides] =
    useState<ScenarioOverrides>(DEFAULT_OVERRIDES);

  const scenarioData = useMemo(() => {
    if (!data) return null;
    const isModified =
      scenarioOverrides.winRateOverride !== null ||
      Object.keys(scenarioOverrides.stageOverrides).length > 0 ||
      scenarioOverrides.velocityMultiplier !== 1.0;
    if (!isModified) return null;
    return applyScenario(data, scenarioOverrides);
  }, [data, scenarioOverrides]);

  const comparison = useMemo(() => {
    if (!data || !scenarioData) return null;
    return compareScenarios(data, scenarioData);
  }, [data, scenarioData]);

  // Use scenario data when active, otherwise use base data
  const displayData = scenarioData ?? data;

  // Unique stages for per-stage overrides
  const stages = useMemo(() => {
    if (!data) return [];
    const set = new Set<string>();
    for (const d of data.pipeline.deals) {
      if (!d.isClosedWon && d.stage) set.add(d.stage);
    }
    return Array.from(set).sort();
  }, [data]);

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (dateRange?.from) params.set("startDate", dateRange.from);
      if (dateRange?.to) params.set("endDate", dateRange.to);
      if (pipeline) params.set("pipeline", pipeline);
      if (owner) params.set("owner", owner);
      params.set("includeProjected", String(includeProjected));

      const res = await fetch(`/api/revenue-intelligence?${params}`);
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || "Failed to load data");
      }
      setData(await res.json());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unknown error");
    } finally {
      setLoading(false);
    }
  }, [dateRange, pipeline, owner, includeProjected]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const hasFilters = dateRange || pipeline || owner;

  // Not-set-up gate: only when there is genuinely nothing to show. An org with
  // synced deals but an expired token must still see its data (the global
  // SyncFreshnessBar surfaces staleness) — gating on connection state alone
  // would hide real data behind a setup panel. Filters also bypass the gate:
  // a filtered-to-empty result is a real query outcome, not a missing prereq.
  const prereqData = prerequisites.data;
  const dealCount = prereqData?.objectCounts?.deals ?? 0;
  if (!prerequisites.loading && !prerequisites.error && prereqData && !hasFilters && dealCount === 0) {
    return (
      <div className="p-6">
        {prereqData.hubspotConnected ? (
          <SetupGate
            icon={Layers}
            title="Revenue Intelligence has no synced deals to analyze yet."
            description="Pipeline, bookings, and cash are derived from your synced HubSpot deals, and net revenue retention needs at least 12 months of closed-won ARR history before it can be computed. Run a sync to bring your deals in, and the retention metrics will fill in as your history accumulates."
            actionLabel="Run a HubSpot sync in Settings"
            actionHref="/settings#integrations"
          />
        ) : (
          <SetupGate
            icon={Layers}
            title="Revenue Intelligence needs a connected HubSpot account before it can trace pipeline to cash."
            description="This view is built entirely from your HubSpot deals and their subscription history. Connect HubSpot and run a sync to bring your deals in, then this page will populate pipeline, bookings, recognition, renewals, and cash."
            actionLabel="Connect HubSpot in Settings"
            actionHref="/settings#integrations"
          />
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6 p-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-accent-light">
            <Layers className="h-5 w-5 text-accent" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-foreground">
              Revenue Intelligence
            </h1>
            <p className="text-sm text-foreground-muted">
              Pipeline → Bookings → Recognition → Renewals → Cash
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={includeProjected}
              onChange={(e) => setIncludeProjected(e.target.checked)}
              className="rounded border-border"
            />
            <span className="text-foreground-secondary">
              Include projected
            </span>
          </label>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setShowScenario(!showScenario)}
            className={showScenario ? "border-accent text-accent" : ""}
          >
            <SlidersHorizontal className="h-3.5 w-3.5 mr-1.5" />
            Scenario
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={fetchData}
            disabled={loading}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 mr-1.5 ${loading ? "animate-spin" : ""}`}
            />
            Refresh
          </Button>
        </div>
      </div>

      {/* Filters */}
      <div className="flex items-center gap-3 flex-wrap">
        <RelativeDatePicker
          label="Close Date"
          value={dateRange}
          onChange={setDateRange}
          fiscalYearStartMonth={orgSettings.fiscalYearStartMonth}
          compact
        />
        <select
          value={pipeline}
          onChange={(e) => setPipeline(e.target.value)}
          className="h-9 rounded-lg border border-border bg-surface px-3 text-sm text-foreground"
        >
          <option value="">All Pipelines</option>
          {pipelines.map((p) => (
            <option key={p.id} value={p.id}>{p.label}</option>
          ))}
        </select>
        <select
          value={owner}
          onChange={(e) => setOwner(e.target.value)}
          className="h-9 rounded-lg border border-border bg-surface px-3 text-sm text-foreground"
        >
          <option value="">All Reps</option>
          {ownerOptions.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
        {hasFilters && (
          <Button variant="ghost" size="sm" onClick={() => {
            setDateRange(null);
            setPipeline("");
            setOwner("");
          }} className="gap-1 text-xs text-foreground-muted">
            <X className="h-3 w-3" /> Clear
          </Button>
        )}
      </div>

      {/* Scenario Panel */}
      {showScenario && (
        <ScenarioSlider
          overrides={scenarioOverrides}
          onChange={setScenarioOverrides}
          comparison={comparison}
          stages={stages}
        />
      )}

      {/* Error */}
      {error && (
        <div className="flex items-center justify-between gap-4 rounded-lg border border-red-500/20 bg-red-500/5 px-4 py-3 text-sm text-red-400">
          <span>We could not load Revenue Intelligence: {error}</span>
          <Button variant="outline" size="sm" onClick={fetchData} disabled={loading}>
            Retry loading the data
          </Button>
        </div>
      )}

      {/* NRR / GRR / Logo Retention */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-foreground">
              Revenue Retention
            </h2>
            <span className="text-[10px] text-foreground-muted">
              {hasFilters
                ? "Pipeline/rep filters applied — trailing period is fixed, not scoped by Close Date"
                : "All accounts, trailing period — not scoped by Close Date"}
            </span>
          </div>
          <NRRPeriodSelector value={nrrPeriod} onChange={setNrrPeriod} />
        </div>
        {!nrrLoading && nrrData && nrrData.startingArr === 0 && (
          <div className="rounded-lg border border-border bg-surface px-3 py-2 text-xs text-foreground-secondary">
            Net revenue retention compares each account&rsquo;s ARR today against its ARR{" "}
            {nrrPeriod} months ago, so it needs at least {nrrPeriod} months of closed-won
            subscription history before it can be computed. There is no ARR on record{" "}
            {nrrPeriod} months back yet, so these retention metrics will populate as your
            subscription history accumulates.
          </div>
        )}
        <div className="grid grid-cols-3 gap-3">
          <NRRCard data={nrrData} loading={nrrLoading} metricKey="nrr" />
          <NRRCard data={nrrData} loading={nrrLoading} metricKey="grr" />
          <NRRCard data={nrrData} loading={nrrLoading} metricKey="logo" />
        </div>
      </div>

      {/* Summary Metrics */}
      <div className="grid grid-cols-5 gap-3">
        <MetricCardSmall
          label="Total Pipeline"
          value={displayData?.pipeline.totalAmount}
          icon={<DollarSign className="h-4 w-4 text-accent" />}
          loading={loading}
          tooltip="Open pipeline only — sum of deal amounts for active deals (excludes closed-won and closed-lost)"
          onClick={() =>
            setDrillDown({
              title: "All Pipeline Deals",
              filter: () => true,
            })
          }
        />
        <MetricCardSmall
          label="Weighted Bookings"
          value={
            displayData
              ? displayData.pipeline.closedWonAmount +
                displayData.pipeline.weightedPipelineAmount
              : undefined
          }
          icon={<TrendingUp className="h-4 w-4 text-accent" />}
          loading={loading}
          tooltip="Closed-won bookings plus open deals weighted by their deal-stage probability (a $100K deal at 40% counts as $40K)"
          onClick={() =>
            setDrillDown({
              title: "Weighted Bookings (Closed + Projected)",
              filter: (d) => d.isClosedWon || d.probability > 0,
            })
          }
        />
        <MetricCardSmall
          label="Projected Recognition"
          value={displayData?.revRec.totalCombined}
          icon={<DollarSign className="h-4 w-4 text-green-400" />}
          loading={loading}
          tooltip="Weighted Bookings allocated to revenue recognition periods based on contract terms"
        />
        <MetricCardSmall
          label="Renewal Pipeline"
          value={displayData?.renewals.weightedRenewalValue}
          icon={<RefreshCw className="h-4 w-4 text-blue-400" />}
          loading={loading}
          tooltip="Projected renewals of recurring deals (term over 1 month): each deal's amount counted at its renewal date (billing start + term), weighted by deal-stage probability — closed-won deals count at full value"
        />
        <MetricCardSmall
          label="Net Cash Position"
          value={displayData?.cash.totalNetCash}
          icon={<DollarSign className="h-4 w-4 text-emerald-400" />}
          loading={loading}
          tooltip="Cumulative monthly revenue recognized from rev-rec schedules plus probability-weighted renewal bookings, summed across the full projection window"
        />
      </div>

      {/* Pipeline-to-Cash Waterfall */}
      <Card className="border-[var(--border)] bg-[var(--surface)]">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-semibold text-foreground">
            Pipeline-to-Cash Waterfall
          </CardTitle>
        </CardHeader>
        <CardContent>
          <PipelineToCashWaterfall data={displayData} loading={loading} />
        </CardContent>
      </Card>

      {/* Two-column: Rev-Rec Table + Renewal Impact */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card className="border-[var(--border)] bg-[var(--surface)]">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-semibold text-foreground">
              Revenue Recognition Schedule
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ProjectedRevRecTable data={displayData?.revRec ?? null} loading={loading} />
          </CardContent>
        </Card>

        <Card className="border-[var(--border)] bg-[var(--surface)]">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-semibold text-foreground">
              Renewal Impact
            </CardTitle>
          </CardHeader>
          <CardContent>
            <RenewalImpactPanel data={displayData?.renewals ?? null} loading={loading} />
          </CardContent>
        </Card>
      </div>

      {/* Cohort Analysis */}
      <Card className="border-[var(--border)] bg-[var(--surface)]">
        <CardHeader className="pb-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Users className="h-4 w-4 text-accent" />
              <CardTitle className="text-sm font-semibold text-foreground">
                Cohort Analysis
              </CardTitle>
              <span className="text-[10px] text-foreground-muted">
                Retention by signing quarter — all-time cohorts, not scoped by Close Date
                {hasFilters ? " (pipeline/rep filters applied)" : ""}
              </span>
            </div>
            <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--surface)] p-0.5">
              <button
                onClick={() => setCohortType("revenue")}
                className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                  cohortType === "revenue"
                    ? "bg-accent text-white"
                    : "text-foreground-muted hover:text-foreground"
                }`}
              >
                Revenue
              </button>
              <button
                onClick={() => setCohortType("logo")}
                className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                  cohortType === "logo"
                    ? "bg-accent text-white"
                    : "text-foreground-muted hover:text-foreground"
                }`}
              >
                Logo
              </button>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <CohortHeatmap data={cohortData} loading={cohortLoading} />
        </CardContent>
      </Card>

      {/* Drill-Down Modal */}
      {drillDown && data && (
        <DrillDownModal
          title={drillDown.title}
          deals={data.pipeline.deals
            .filter(drillDown.filter)
            .map((d) => ({
              dealName: d.dealName,
              amount: d.amount,
              probability: d.probability,
              stage: d.stage,
              closeDate: d.closeDate,
              owner: d.owner,
              isClosedWon: d.isClosedWon,
            }))}
          onClose={() => setDrillDown(null)}
        />
      )}
    </div>
  );
}

// ─── Metric Card ────────────────────────────────────────────────

function MetricCardSmall({
  label,
  value,
  icon,
  loading,
  onClick,
  tooltip,
}: {
  label: string;
  value: number | undefined;
  icon: React.ReactNode;
  loading: boolean;
  onClick?: () => void;
  tooltip?: string;
}) {
  const [showTip, setShowTip] = useState(false);
  return (
    <Card
      className={`border-[var(--border)] bg-[var(--surface)] transition-colors ${
        onClick ? "cursor-pointer hover:border-[var(--border-subtle)]" : ""
      }`}
      onClick={onClick}
    >
      <CardContent className="py-4">
        <div className="flex items-center gap-2 mb-1">
          {icon}
          <span className="text-xs text-foreground-muted">{label}</span>
          {tooltip && (
            <div className="relative">
              <div
                className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-gray-300 dark:bg-gray-600 cursor-help select-none"
                onMouseEnter={() => setShowTip(true)}
                onMouseLeave={() => setShowTip(false)}
              >
                <span className="text-[9px] font-bold leading-none text-gray-600 dark:text-gray-300">?</span>
              </div>
              {showTip && (
                <div className="absolute left-1/2 -translate-x-1/2 bottom-full z-50 mb-2 w-56 rounded-lg border border-border bg-gray-900 dark:bg-gray-800 p-2.5 shadow-lg pointer-events-none">
                  <p className="text-[11px] leading-relaxed text-gray-100">{tooltip}</p>
                </div>
              )}
            </div>
          )}
        </div>
        {loading ? (
          <div className="h-7 w-24 animate-pulse rounded bg-[var(--background-tertiary)]" />
        ) : (
          <div className="text-lg font-bold tabular-nums text-foreground">
            {value !== undefined ? formatCurrency(Math.round(value)) : "—"}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
