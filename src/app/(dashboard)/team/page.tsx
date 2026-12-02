"use client";

import { useState, useMemo, useEffect, useCallback } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCrmQuery } from "@/hooks/use-crm-query";
import { useOrgSettings } from "@/hooks/use-org-settings";
import { useOwnerMap } from "@/hooks/use-owner-map";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { X, TrendingUp, Users2, ArrowUpRight, AlertTriangle } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { fetchJson } from "@/lib/fetch-json";
import { BarChart } from "@/components/charts/bar-chart";
import { RelativeDatePicker } from "@/components/filters/relative-date-picker";
import type { DateRange } from "@/lib/date-presets";
import { buildDateRangeFilters } from "@/lib/filters/date-range-filters";

interface PipelineOption {
  id: string;
  label: string;
}

function formatCurrency(n: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);
}

function formatPct(n: number) {
  return `${Math.round(n * 100)}%`;
}

// ─── Attainment Types ───────────────────────────────────────────

interface QuarterAttainment {
  period: string;
  quota: number;
  effectiveQuota: number;
  actual: number;
  attainment: number;
  isRamp: boolean;
}

interface RepAttainmentData {
  ownerId: string;
  quarters: QuarterAttainment[];
  avgAttainment: number;
  calibratedExpected: number | null;
  isCurrentlyRamping: boolean;
}

interface AttainmentResponse {
  reps: RepAttainmentData[];
  teamAvgAttainment: number;
  periods: string[];
}

// ─── Attainment Cell Component ──────────────────────────────────

function AttainmentCell({ quarter }: { quarter: QuarterAttainment }) {
  if (quarter.effectiveQuota === 0) {
    return <span className="text-foreground-muted text-xs">No quota</span>;
  }

  const pct = quarter.attainment;
  const colorClass =
    pct >= 1.0
      ? "text-success"
      : pct >= 0.8
        ? "text-warning"
        : "text-destructive";

  return (
    <div className="flex flex-col items-end gap-0.5">
      <span className={`text-sm font-semibold tabular-nums ${colorClass}`}>
        {formatPct(pct)}
      </span>
      <span className="text-xs text-foreground-muted tabular-nums">
        {formatCurrency(quarter.actual)} / {formatCurrency(quarter.effectiveQuota)}
      </span>
      {quarter.isRamp && (
        <span className="inline-flex items-center rounded-full bg-info-muted px-1.5 py-0.5 text-[10px] font-medium text-info">
          Ramp
        </span>
      )}
    </div>
  );
}

// ─── Attainment Tab Content ─────────────────────────────────────

function AttainmentTab() {
  const { resolveOwner } = useOwnerMap();
  const [data, setData] = useState<AttainmentResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);

  const loadAttainment = useCallback(() => {
    setLoading(true);
    setLoadError(false);
    fetchJson<AttainmentResponse>("/api/team/attainment")
      .then((d) => setData(d))
      .catch(() => {
        setData(null);
        setLoadError(true);
      })
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    loadAttainment();
  }, [loadAttainment]);

  if (loading) {
    return (
      <Card>
        <CardContent className="flex items-center justify-center py-16">
          <div className="animate-pulse text-sm text-foreground-muted">Loading attainment data...</div>
        </CardContent>
      </Card>
    );
  }

  if (loadError) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center justify-center gap-3 py-16 text-center">
          <AlertTriangle className="h-10 w-10 text-danger" />
          <p className="text-sm text-danger max-w-md">
            We couldn&apos;t load attainment data. This is a load error, not missing quotas —
            retry, and if it keeps happening check the server logs.
          </p>
          <Button variant="outline" size="sm" onClick={loadAttainment}>
            Retry
          </Button>
        </CardContent>
      </Card>
    );
  }

  if (!data || data.reps.length === 0) {
    return (
      <EmptyState
        title="No attainment data yet"
        description="Attainment compares each rep's closed-won revenue against their quota. Set per-rep quotas on the Quota Management tab and sync closed-won deals to see attainment history."
        actionLabel="Set up quotas"
        actionHref="/settings#quotas"
      />
    );
  }

  const fullReps = data.reps.filter((r) => !r.isCurrentlyRamping);
  const rampReps = data.reps.filter((r) => r.isCurrentlyRamping);

  return (
    <div className="space-y-6">
      {/* Summary */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Card>
          <CardContent className="pt-6">
            <div className="text-sm text-foreground-secondary">Team Avg Attainment</div>
            <div className="mt-1 text-2xl font-bold text-foreground">
              {formatPct(data.teamAvgAttainment)}
            </div>
            <div className="mt-1 text-xs text-foreground-muted">
              Across {fullReps.length} fully ramped rep{fullReps.length !== 1 ? "s" : ""}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <div className="text-sm text-foreground-secondary">Reps Above 100%</div>
            <div className="mt-1 text-2xl font-bold text-success">
              {fullReps.filter((r) => r.avgAttainment >= 1).length} / {fullReps.length}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <div className="text-sm text-foreground-secondary">Reps Ramping</div>
            <div className="mt-1 text-2xl font-bold text-info">
              {rampReps.length}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Fully Ramped Rep Table */}
      <Card>
        <CardHeader>
          <CardTitle>Rep Attainment History</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border">
                  <th className="pb-3 pr-4 text-left font-medium text-foreground-secondary">Rep</th>
                  {data.periods.map((p) => (
                    <th key={p} className="pb-3 px-3 text-right font-medium text-foreground-secondary">
                      {p}
                    </th>
                  ))}
                  <th className="pb-3 px-3 text-right font-medium text-foreground-secondary">Avg</th>
                  <th className="pb-3 pl-3 text-right font-medium text-foreground-secondary">
                    Calibrated Expected
                  </th>
                </tr>
              </thead>
              <tbody>
                {fullReps.map((rep) => (
                  <tr key={rep.ownerId} className="border-b border-border/50">
                    <td className="py-3 pr-4 font-medium">
                      <Link href={`/team/${encodeURIComponent(rep.ownerId)}`} className="text-accent hover:underline">
                        {resolveOwner(rep.ownerId)}
                      </Link>
                    </td>
                    {data.periods.map((period) => {
                      const q = rep.quarters.find((qq) => qq.period === period);
                      return (
                        <td key={period} className="py-3 px-3 text-right">
                          {q ? <AttainmentCell quarter={q} /> : <span className="text-foreground-muted">--</span>}
                        </td>
                      );
                    })}
                    <td className="py-3 px-3 text-right">
                      <span className={`text-sm font-semibold tabular-nums ${
                        rep.avgAttainment >= 1.0 ? "text-success" : rep.avgAttainment >= 0.8 ? "text-warning" : "text-destructive"
                      }`}>
                        {formatPct(rep.avgAttainment)}
                      </span>
                    </td>
                    <td className="py-3 pl-3 text-right">
                      {rep.calibratedExpected != null ? (
                        <span className="text-sm tabular-nums text-foreground">
                          {formatCurrency(rep.calibratedExpected)}
                        </span>
                      ) : (
                        <span className="text-foreground-muted">--</span>
                      )}
                    </td>
                  </tr>
                ))}
                {/* Team Average Row */}
                {fullReps.length > 0 && (
                  <tr className="border-t-2 border-border font-semibold">
                    <td className="py-3 pr-4 text-foreground">Team Average</td>
                    {data.periods.map((period) => {
                      const periodActuals = fullReps.map(
                        (r) => r.quarters.find((q) => q.period === period)
                      );
                      const withQuota = periodActuals.filter((q) => q && q.effectiveQuota > 0);
                      const avgAtt =
                        withQuota.length > 0
                          ? withQuota.reduce((s, q) => s + q!.attainment, 0) / withQuota.length
                          : 0;
                      return (
                        <td key={period} className="py-3 px-3 text-right">
                          <span className={`text-sm tabular-nums ${
                            avgAtt >= 1.0 ? "text-success" : avgAtt >= 0.8 ? "text-warning" : "text-destructive"
                          }`}>
                            {withQuota.length > 0 ? formatPct(avgAtt) : "--"}
                          </span>
                        </td>
                      );
                    })}
                    <td className="py-3 px-3 text-right">
                      <span className={`text-sm tabular-nums ${
                        data.teamAvgAttainment >= 1.0 ? "text-success" : data.teamAvgAttainment >= 0.8 ? "text-warning" : "text-destructive"
                      }`}>
                        {formatPct(data.teamAvgAttainment)}
                      </span>
                    </td>
                    <td className="py-3 pl-3" />
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* Ramping Reps */}
      {rampReps.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Ramping Reps</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="mb-4 text-xs text-foreground-muted">
              Ramp reps have adjusted quotas and are excluded from team average.
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border">
                    <th className="pb-3 pr-4 text-left font-medium text-foreground-secondary">Rep</th>
                    {data.periods.map((p) => (
                      <th key={p} className="pb-3 px-3 text-right font-medium text-foreground-secondary">
                        {p}
                      </th>
                    ))}
                    <th className="pb-3 px-3 text-right font-medium text-foreground-secondary">Avg</th>
                  </tr>
                </thead>
                <tbody>
                  {rampReps.map((rep) => (
                    <tr key={rep.ownerId} className="border-b border-border/50">
                      <td className="py-3 pr-4 font-medium">
                        <Link href={`/team/${encodeURIComponent(rep.ownerId)}`} className="text-accent hover:underline">
                          {resolveOwner(rep.ownerId)}
                        </Link>
                        <span className="ml-2 inline-flex items-center rounded-full bg-info-muted px-1.5 py-0.5 text-[10px] font-medium text-info">
                          Ramp
                        </span>
                      </td>
                      {data.periods.map((period) => {
                        const q = rep.quarters.find((qq) => qq.period === period);
                        return (
                          <td key={period} className="py-3 px-3 text-right">
                            {q ? <AttainmentCell quarter={q} /> : <span className="text-foreground-muted">--</span>}
                          </td>
                        );
                      })}
                      <td className="py-3 px-3 text-right">
                        <span className="text-sm font-semibold tabular-nums text-foreground">
                          {formatPct(rep.avgAttainment)}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

// ─── Main Page ──────────────────────────────────────────────────

export default function TeamPage() {
  const router = useRouter();
  const { ownerMap, resolveOwner } = useOwnerMap();
  const orgSettings = useOrgSettings();

  // Filter state
  const [closedFilter, setClosedFilter] = useState<"open" | "closed" | "all">("open");
  const [closeDateRange, setCloseDateRange] = useState<DateRange | null>(null);
  const [createDateRange, setCreateDateRange] = useState<DateRange | null>(null);
  const [pipelineFilter, setPipelineFilter] = useState<string>("");
  const [pipelines, setPipelines] = useState<PipelineOption[]>([]);

  // Load pipelines for filter dropdown
  useEffect(() => {
    fetch("/api/pipelines")
      .then((r) => r.json())
      .then((data) => {
        const pipeList: PipelineOption[] = [];
        for (const p of data.pipelines ?? []) {
          pipeList.push({ id: p.id, label: p.label });
        }
        setPipelines(pipeList);
      })
      .catch(() => {});
  }, []);

  // Build advanced filters from filter state
  const advancedFilters = useMemo(() => {
    const filters: { field: string; op: string; value: string | string[] }[] = [];
    if (closedFilter === "open") filters.push({ field: "hs_is_closed", op: "neq", value: "true" });
    if (closedFilter === "closed") filters.push({ field: "hs_is_closed", op: "eq", value: "true" });
    filters.push(...buildDateRangeFilters(closeDateRange, createDateRange));
    if (pipelineFilter) filters.push({ field: "pipeline", op: "eq", value: pipelineFilter });
    return filters;
  }, [closedFilter, closeDateRange, createDateRange, pipelineFilter]);

  const hasFilters = closeDateRange || createDateRange || pipelineFilter || closedFilter !== "open";

  const clearFilters = () => {
    setClosedFilter("open");
    setCloseDateRange(null);
    setCreateDateRange(null);
    setPipelineFilter("");
  };

  const pipelineByRep = useCrmQuery("deals", {
    groupBy: "hubspot_owner_id",
    aggregation: "sum:amount",
    advancedFilters: advancedFilters.length > 0 ? advancedFilters : undefined,
  });

  const dealCountByRep = useCrmQuery("deals", {
    groupBy: "hubspot_owner_id",
    aggregation: "count",
    advancedFilters: advancedFilters.length > 0 ? advancedFilters : undefined,
  });

  // Assigned rows only — the "Unassigned" bucket is excluded from rep comparison
  // views (rank, bar chart) so it doesn't distort per-rep standings. It's still
  // surfaced separately below so unassigned pipeline isn't hidden from the page.
  const assignedRows = useMemo(
    () => (pipelineByRep.data || []).filter((row) => String(row.group || "").trim() !== ""),
    [pipelineByRep.data]
  );
  const unassignedRow = useMemo(
    () => (pipelineByRep.data || []).find((row) => String(row.group || "").trim() === ""),
    [pipelineByRep.data]
  );

  // Rank is fixed to pipeline value descending — the Rep Performance table
  // below has no interactive sort, so rank always matches display order.
  // Both the bar chart and the table are derived from this same sorted array
  // so their row order (and drill-down indices) always agree.
  const sortedRows = useMemo(() => {
    if (!assignedRows.length) return [];
    return [...assignedRows].sort(
      (a, b) => Number(b.value || 0) - Number(a.value || 0)
    );
  }, [assignedRows]);

  const barData = useMemo(() => {
    return sortedRows.map((row) => ({
      name: resolveOwner(String(row.group || "")),
      value: Number(row.value || 0),
    }));
  }, [sortedRows, ownerMap]);

  const countMap = useMemo(
    () => new Map((dealCountByRep.data || []).map((r) => [String(r.group), Number(r.value || 0)])),
    [dealCountByRep.data]
  );

  const tableData = useMemo(() => {
    return sortedRows.map((row, index) => {
      const ownerId = String(row.group || "");
      const rep = resolveOwner(ownerId);
      const pipeline = Number(row.value || 0);
      const deals = countMap.get(ownerId) || 0;
      return {
        Rank: index + 1,
        Rep: rep,
        ownerId,
        "Pipeline Value": formatCurrency(pipeline),
        Deals: deals,
        "Avg Deal Size": deals > 0 ? formatCurrency(pipeline / deals) : "$0",
      };
    });
  }, [sortedRows, countMap, ownerMap]);

  const unassignedSummary = useMemo(() => {
    if (!unassignedRow) return null;
    const pipeline = Number(unassignedRow.value || 0);
    const deals = countMap.get("") || 0;
    return { pipeline, deals };
  }, [unassignedRow, countMap]);

  const hasData = assignedRows.length > 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-foreground">
            Team Performance
          </h1>
          <p className="text-sm text-foreground-secondary">
            Pipeline by rep, quarterly quota attainment, and per-rep drill-down into deals and activity.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/activity"
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-medium text-foreground-secondary hover:bg-surface-hover hover:text-foreground transition-colors"
          >
            <Users2 className="h-3.5 w-3.5" />
            Rep Activity Tracking
            <ArrowUpRight className="h-3 w-3" />
          </Link>
          <Link
            href="/forecast/staffing"
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-medium text-foreground-secondary hover:bg-surface-hover hover:text-foreground transition-colors"
          >
            <TrendingUp className="h-3.5 w-3.5" />
            Capacity Planning
            <ArrowUpRight className="h-3 w-3" />
          </Link>
        </div>
      </div>

      <Tabs defaultValue="pipeline" className="space-y-4">
        <TabsList>
          <TabsTrigger value="pipeline">Pipeline</TabsTrigger>
          <TabsTrigger value="attainment">Attainment</TabsTrigger>
        </TabsList>

          <TabsContent value="pipeline" className="space-y-6">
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
              {hasFilters && (
                <Button variant="ghost" size="sm" onClick={clearFilters} className="gap-1 text-xs text-foreground-muted">
                  <X className="h-3 w-3" /> Clear
                </Button>
              )}
            </div>

            {!hasData && !pipelineByRep.loading ? (
              <EmptyState
                title="No team data"
                description="Sync your HubSpot CRM data to see rep pipeline scorecards and quota attainment."
              />
            ) : (
              <>
                <Card>
                  <CardHeader>
                    <CardTitle>Pipeline by Rep</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <BarChart
                      data={barData}
                      loading={pipelineByRep.loading}
                      valueFormatter={formatCurrency}
                      onSegmentClick={(_name, _value, dataIndex) => {
                        const row = tableData[dataIndex];
                        if (row) router.push(`/team/${encodeURIComponent(row.ownerId)}`);
                      }}
                    />
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle>Rep Performance</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="border-b border-border">
                            <th className="pb-3 pr-3 text-left font-medium text-foreground-secondary w-10">#</th>
                            <th className="pb-3 pr-4 text-left font-medium text-foreground-secondary">Rep</th>
                            <th className="pb-3 px-3 text-right font-medium text-foreground-secondary">Pipeline Value</th>
                            <th className="pb-3 px-3 text-right font-medium text-foreground-secondary">Deals</th>
                            <th className="pb-3 pl-3 text-right font-medium text-foreground-secondary">Avg Deal Size</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(pipelineByRep.loading || dealCountByRep.loading) && tableData.length === 0 ? (
                            <tr>
                              <td colSpan={5} className="py-8 text-center text-foreground-muted">
                                Loading rep performance...
                              </td>
                            </tr>
                          ) : (
                            tableData.map((row) => (
                              <tr
                                key={row.ownerId}
                                onClick={() => router.push(`/team/${encodeURIComponent(row.ownerId)}`)}
                                className="cursor-pointer border-b border-border/50 hover:bg-surface-hover transition-colors"
                              >
                                <td className="py-3 pr-3 text-foreground-muted tabular-nums">{row.Rank}</td>
                                <td className="py-3 pr-4 font-medium text-accent">{row.Rep}</td>
                                <td className="py-3 px-3 text-right tabular-nums text-foreground">{row["Pipeline Value"]}</td>
                                <td className="py-3 px-3 text-right tabular-nums text-foreground">{row.Deals}</td>
                                <td className="py-3 pl-3 text-right tabular-nums text-foreground">{row["Avg Deal Size"]}</td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>

                    {unassignedSummary && (
                      <div className="mt-4 flex items-center justify-between rounded-lg border border-dashed border-border px-4 py-2.5">
                        <div className="text-xs text-foreground-muted">
                          <span className="font-medium text-foreground-secondary">Unassigned</span> — deals with no
                          owner set, excluded from rep rank above
                        </div>
                        <div className="flex items-center gap-4 text-xs tabular-nums text-foreground-secondary">
                          <span>{formatCurrency(unassignedSummary.pipeline)}</span>
                          <span>{unassignedSummary.deals} deal{unassignedSummary.deals !== 1 ? "s" : ""}</span>
                        </div>
                      </div>
                    )}
                  </CardContent>
                </Card>
              </>
            )}
          </TabsContent>

          <TabsContent value="attainment">
            <AttainmentTab />
          </TabsContent>
        </Tabs>
    </div>
  );
}
