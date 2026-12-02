"use client";

import { useState, useMemo, useEffect, useCallback } from "react";
import { useOwnerMap } from "@/hooks/use-owner-map";
import { useStageMap } from "@/hooks/use-stage-map";
import { useOrgSettings } from "@/hooks/use-org-settings";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Filter, X, Phone, Users, FileText, CheckSquare, AlertTriangle, TrendingUp, Building } from "lucide-react";
import { MetricCard } from "@/components/charts/metric-card";
import { StackedBarChart } from "@/components/charts/stacked-bar-chart";
import { RelativeDatePicker } from "@/components/filters/relative-date-picker";
import type { DateRange } from "@/lib/date-presets";
import { EChartsWrapper } from "@/components/charts/echarts-wrapper";
import type { EChartsOption } from "echarts";
import { fetchJson } from "@/lib/fetch-json";

/* ─── Types ─── */

interface ActivitySummary {
  counts: { calls: number; meetings: number; notes: number; tasks: number };
  byOwner: { ownerId: string; calls: number; meetings: number; notes: number; tasks: number }[];
  byWeek: { week: string; calls: number; meetings: number; notes: number; tasks: number }[];
}

interface TopDeal {
  hubspotId: string;
  dealname: string;
  amount: number;
  ownerId: string;
  calls: number;
  meetings: number;
  notes: number;
  tasks: number;
  total: number;
}

interface TopAccount {
  hubspotId: string;
  name: string;
  ownerId: string;
  calls: number;
  meetings: number;
  notes: number;
  tasks: number;
  total: number;
}

interface ColdDeal {
  hubspotId: string;
  dealname: string;
  amount: number;
  pipeline: string;
  dealstage: string;
  ownerId: string;
  lastModified: string;
  daysSinceModified: number;
}

function formatCurrency(n: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);
}

function formatWeekLabel(dateStr: string) {
  const d = new Date(dateStr);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/* ─── Activity Page ─── */

export default function ActivityPage() {
  const { ownerMap, ownerOptions, resolveOwner } = useOwnerMap();
  const { resolveStage } = useStageMap();
  const orgSettings = useOrgSettings();

  // Filter state
  const [dateRange, setDateRange] = useState<DateRange | null>(null);
  const [ownerFilter, setOwnerFilter] = useState<string>("");
  const [activeTab, setActiveTab] = useState<"overview" | "cold-deals">("overview");
  const [activeOnly, setActiveOnly] = useState(true);

  // Data state
  const [summary, setSummary] = useState<ActivitySummary | null>(null);
  const [coldDeals, setColdDeals] = useState<ColdDeal[]>([]);
  const [topDeals, setTopDeals] = useState<TopDeal[]>([]);
  const [topAccounts, setTopAccounts] = useState<TopAccount[]>([]);
  const [loadingSummary, setLoadingSummary] = useState(true);
  const [loadingCold, setLoadingCold] = useState(false);
  const [loadingEngaged, setLoadingEngaged] = useState(true);
  const [summaryError, setSummaryError] = useState(false);
  const [coldError, setColdError] = useState(false);

  // Fetch activity summary
  const fetchSummary = useCallback(() => {
    setLoadingSummary(true);
    setSummaryError(false);
    const params = new URLSearchParams();
    if (dateRange?.from) params.set("from", dateRange.from);
    if (dateRange?.to) params.set("to", dateRange.to);
    if (ownerFilter) params.set("owner", ownerFilter);

    fetchJson<ActivitySummary>(`/api/activity/summary?${params}`)
      .then((data) => setSummary(data))
      .catch(() => { setSummary(null); setSummaryError(true); })
      .finally(() => setLoadingSummary(false));
  }, [dateRange, ownerFilter]);

  // Fetch cold deals
  const fetchColdDeals = useCallback(() => {
    setLoadingCold(true);
    setColdError(false);
    fetchJson<{ deals?: ColdDeal[] }>("/api/activity/cold-deals?days=30&limit=50")
      .then((data) => setColdDeals(data.deals ?? []))
      .catch(() => { setColdDeals([]); setColdError(true); })
      .finally(() => setLoadingCold(false));
  }, []);

  // Fetch top deals and accounts by activity count
  const fetchTopEngaged = useCallback(() => {
    setLoadingEngaged(true);
    const params = new URLSearchParams({ limit: "10" });
    if (ownerFilter) params.set("owner", ownerFilter);

    fetchJson<{ topDeals?: TopDeal[]; topAccounts?: TopAccount[] }>(`/api/activity/top-engaged?${params}`)
      .then((data) => {
        setTopDeals(data.topDeals ?? []);
        setTopAccounts(data.topAccounts ?? []);
      })
      .catch(() => { setTopDeals([]); setTopAccounts([]); })
      .finally(() => setLoadingEngaged(false));
  }, [ownerFilter]);

  useEffect(() => { fetchSummary(); }, [fetchSummary]);
  useEffect(() => { fetchTopEngaged(); }, [fetchTopEngaged]);
  useEffect(() => { if (activeTab === "cold-deals") fetchColdDeals(); }, [activeTab, fetchColdDeals]);

  const counts = summary?.counts ?? { calls: 0, meetings: 0, notes: 0, tasks: 0 };
  const totalActivities = counts.calls + counts.meetings + counts.notes + counts.tasks;

  const hasFilters = dateRange || ownerFilter;
  const clearFilters = () => { setDateRange(null); setOwnerFilter(""); };

  // ─── Chart data: Activity by Rep (stacked bar) ───
  const ownerChartData = useMemo(() => {
    if (!summary?.byOwner?.length) return { categories: [] as string[], series: [] as { name: string; data: number[] }[] };
    // Filter to active reps only (those whose ID resolves to a name in ownerMap)
    const filtered = activeOnly
      ? summary.byOwner.filter((o) => ownerMap.has(String(o.ownerId)))
      : summary.byOwner;
    const sorted = [...filtered].sort(
      (a, b) => (b.calls + b.meetings + b.notes + b.tasks) - (a.calls + a.meetings + a.notes + a.tasks)
    );
    const categories = sorted.map((o) => resolveOwner(o.ownerId));
    return {
      categories,
      series: [
        { name: "Calls", data: sorted.map((o) => o.calls) },
        { name: "Meetings", data: sorted.map((o) => o.meetings) },
        { name: "Notes", data: sorted.map((o) => o.notes) },
        { name: "Tasks", data: sorted.map((o) => o.tasks) },
      ],
    };
  }, [summary?.byOwner, resolveOwner, activeOnly, ownerMap]);

  // ─── Chart data: Weekly timeline (stacked area) ───
  const weeklyChartOption = useMemo((): EChartsOption | null => {
    if (!summary?.byWeek?.length) return null;
    const weeks = summary.byWeek.map((w) => formatWeekLabel(w.week));
    const colors = ["#6366f1", "#8b5cf6", "#ec4899", "#22c55e"];
    return {
      tooltip: { trigger: "axis" },
      legend: { top: "bottom", textStyle: { fontSize: 11 } },
      grid: { left: "3%", right: "4%", bottom: "15%", top: "8%", containLabel: true },
      xAxis: { type: "category", data: weeks, axisLabel: { fontSize: 11, rotate: weeks.length > 12 ? 30 : 0 } },
      yAxis: { type: "value" },
      series: [
        { name: "Calls", type: "line", stack: "total", areaStyle: { opacity: 0.3 }, data: summary.byWeek.map((w) => w.calls), lineStyle: { color: colors[0] }, itemStyle: { color: colors[0] } },
        { name: "Meetings", type: "line", stack: "total", areaStyle: { opacity: 0.3 }, data: summary.byWeek.map((w) => w.meetings), lineStyle: { color: colors[1] }, itemStyle: { color: colors[1] } },
        { name: "Notes", type: "line", stack: "total", areaStyle: { opacity: 0.3 }, data: summary.byWeek.map((w) => w.notes), lineStyle: { color: colors[2] }, itemStyle: { color: colors[2] } },
        { name: "Tasks", type: "line", stack: "total", areaStyle: { opacity: 0.3 }, data: summary.byWeek.map((w) => w.tasks), lineStyle: { color: colors[3] }, itemStyle: { color: colors[3] } },
      ],
    };
  }, [summary?.byWeek]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold text-foreground">Activity & Engagement</h1>
        <p className="text-sm text-foreground-secondary">
          Rep activity volume, weekly trends, and cold deal detection
        </p>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 rounded-lg border border-border bg-surface p-1">
        <button
          onClick={() => setActiveTab("overview")}
          className={`rounded-md px-4 py-1.5 text-sm font-medium transition-colors ${
            activeTab === "overview" ? "bg-accent text-white" : "text-foreground-secondary hover:text-foreground"
          }`}
        >
          Activity Overview
        </button>
        <button
          onClick={() => setActiveTab("cold-deals")}
          className={`rounded-md px-4 py-1.5 text-sm font-medium transition-colors flex items-center gap-1.5 ${
            activeTab === "cold-deals" ? "bg-accent text-white" : "text-foreground-secondary hover:text-foreground"
          }`}
        >
          <AlertTriangle className="h-3.5 w-3.5" />
          Cold Deals
          {coldDeals.length > 0 && activeTab !== "cold-deals" && (
            <span className="ml-1 rounded-full bg-warning px-1.5 py-0.5 text-[10px] font-bold text-white">{coldDeals.length}</span>
          )}
        </button>
      </div>

      {/* Filter Bar (overview only) */}
      {activeTab === "overview" && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-surface px-4 py-2.5">
          <div className="flex items-center gap-2 text-sm text-foreground-secondary">
            <Filter className="h-3.5 w-3.5" />
            <span className="text-xs font-medium">Filters</span>
          </div>
          <div className="h-4 w-px bg-skeleton" />

          <RelativeDatePicker
            label="Activity Date"
            value={dateRange}
            onChange={setDateRange}
            fiscalYearStartMonth={orgSettings.fiscalYearStartMonth}
            compact
          />

          <div className="h-4 w-px bg-skeleton" />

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

          <div className="h-4 w-px bg-skeleton" />

          <label className="flex items-center gap-1.5 text-xs text-foreground-secondary cursor-pointer">
            <input
              type="checkbox"
              checked={activeOnly}
              onChange={(e) => setActiveOnly(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-border accent-accent"
            />
            Active reps only
          </label>

          {hasFilters && (
            <Button variant="ghost" size="sm" className="gap-1 text-xs text-foreground-secondary ml-auto" onClick={clearFilters}>
              <X className="h-3 w-3" /> Clear
            </Button>
          )}
        </div>
      )}

      {/* ═══ OVERVIEW TAB ═══ */}
      {activeTab === "overview" && summaryError && !loadingSummary ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center gap-3 py-16 text-center">
            <AlertTriangle className="h-10 w-10 text-danger" />
            <p className="text-sm text-danger max-w-md">
              We couldn&apos;t load your activity data. Retry, and if this keeps happening confirm HubSpot is connected and a sync has completed.
            </p>
            <Button variant="outline" size="sm" onClick={() => { fetchSummary(); fetchTopEngaged(); }}>
              Retry
            </Button>
          </CardContent>
        </Card>
      ) : activeTab === "overview" && (
        <>
          {/* Metric Cards */}
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <MetricCard
              title="Calls"
              value={String(counts.calls)}
              loading={loadingSummary}
              icon={<Phone className="h-4 w-4" />}
            />
            <MetricCard
              title="Meetings"
              value={String(counts.meetings)}
              loading={loadingSummary}
              icon={<Users className="h-4 w-4" />}
            />
            <MetricCard
              title="Notes"
              value={String(counts.notes)}
              loading={loadingSummary}
              icon={<FileText className="h-4 w-4" />}
            />
            <MetricCard
              title="Tasks"
              value={String(counts.tasks)}
              loading={loadingSummary}
              icon={<CheckSquare className="h-4 w-4" />}
            />
          </div>

          {/* Activity by Rep — stacked bar */}
          {ownerChartData.categories.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Activity by Rep</CardTitle>
              </CardHeader>
              <CardContent>
                <StackedBarChart
                  categories={ownerChartData.categories}
                  series={ownerChartData.series}
                  height={380}
                  loading={loadingSummary}
                />
              </CardContent>
            </Card>
          )}

          {/* Weekly Activity Timeline — stacked area */}
          {weeklyChartOption && (
            <Card>
              <CardHeader>
                <CardTitle>Weekly Activity Timeline</CardTitle>
              </CardHeader>
              <CardContent>
                <EChartsWrapper option={weeklyChartOption} height={350} loading={loadingSummary} />
              </CardContent>
            </Card>
          )}

          {/* Top Deals & Accounts by Activities */}
          {(topDeals.length > 0 || topAccounts.length > 0) && (
            <div className="grid gap-4 lg:grid-cols-2">
              {/* Top Deals */}
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <TrendingUp className="h-4 w-4 text-accent" />
                    Top Deals by Activities
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {loadingEngaged ? (
                    <div className="flex items-center justify-center py-8">
                      <div className="animate-pulse text-sm text-foreground-muted">Loading...</div>
                    </div>
                  ) : topDeals.length === 0 ? (
                    <p className="py-8 text-center text-sm text-foreground-secondary">
                      No activity associations synced yet. Run a sync to populate.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="border-b border-border text-left text-xs text-foreground-secondary">
                            <th className="pb-2 pr-3 font-medium">Deal</th>
                            <th className="pb-2 pr-3 font-medium text-right">Amount</th>
                            <th className="pb-2 pr-2 font-medium text-center" title="Calls">C</th>
                            <th className="pb-2 pr-2 font-medium text-center" title="Meetings">M</th>
                            <th className="pb-2 pr-2 font-medium text-center" title="Notes">N</th>
                            <th className="pb-2 pr-2 font-medium text-center" title="Tasks">T</th>
                            <th className="pb-2 font-medium text-right">Total</th>
                          </tr>
                        </thead>
                        <tbody>
                          {topDeals.map((d) => (
                            <tr key={d.hubspotId} className="border-b border-border/50 hover:bg-surface-hover">
                              <td className="py-2 pr-3">
                                <div className="font-medium text-foreground truncate max-w-[180px]" title={d.dealname}>{d.dealname}</div>
                                <div className="text-[11px] text-foreground-secondary">{resolveOwner(d.ownerId)}</div>
                              </td>
                              <td className="py-2 pr-3 text-right text-foreground-secondary">{formatCurrency(d.amount)}</td>
                              <td className="py-2 pr-2 text-center text-foreground-secondary">{d.calls}</td>
                              <td className="py-2 pr-2 text-center text-foreground-secondary">{d.meetings}</td>
                              <td className="py-2 pr-2 text-center text-foreground-secondary">{d.notes}</td>
                              <td className="py-2 pr-2 text-center text-foreground-secondary">{d.tasks}</td>
                              <td className="py-2 text-right font-semibold text-foreground">{d.total}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Top Accounts */}
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <Building className="h-4 w-4 text-accent" />
                    Top Accounts by Activities
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {loadingEngaged ? (
                    <div className="flex items-center justify-center py-8">
                      <div className="animate-pulse text-sm text-foreground-muted">Loading...</div>
                    </div>
                  ) : topAccounts.length === 0 ? (
                    <p className="py-8 text-center text-sm text-foreground-secondary">
                      No activity associations synced yet. Run a sync to populate.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="border-b border-border text-left text-xs text-foreground-secondary">
                            <th className="pb-2 pr-3 font-medium">Account</th>
                            <th className="pb-2 pr-2 font-medium text-center" title="Calls">C</th>
                            <th className="pb-2 pr-2 font-medium text-center" title="Meetings">M</th>
                            <th className="pb-2 pr-2 font-medium text-center" title="Notes">N</th>
                            <th className="pb-2 pr-2 font-medium text-center" title="Tasks">T</th>
                            <th className="pb-2 font-medium text-right">Total</th>
                          </tr>
                        </thead>
                        <tbody>
                          {topAccounts.map((a) => (
                            <tr key={a.hubspotId} className="border-b border-border/50 hover:bg-surface-hover">
                              <td className="py-2 pr-3">
                                <div className="font-medium text-foreground truncate max-w-[200px]" title={a.name}>{a.name}</div>
                                <div className="text-[11px] text-foreground-secondary">{resolveOwner(a.ownerId)}</div>
                              </td>
                              <td className="py-2 pr-2 text-center text-foreground-secondary">{a.calls}</td>
                              <td className="py-2 pr-2 text-center text-foreground-secondary">{a.meetings}</td>
                              <td className="py-2 pr-2 text-center text-foreground-secondary">{a.notes}</td>
                              <td className="py-2 pr-2 text-center text-foreground-secondary">{a.tasks}</td>
                              <td className="py-2 text-right font-semibold text-foreground">{a.total}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>
          )}

          {/* Empty state */}
          {!loadingSummary && totalActivities === 0 && (
            <Card>
              <CardContent className="flex flex-col items-center justify-center py-16 text-center">
                <Phone className="h-10 w-10 text-foreground-muted mb-3" />
                <h3 className="text-sm font-semibold text-foreground">No activity data</h3>
                <p className="mt-1 text-sm text-foreground-secondary max-w-sm">
                  Sync calls, meetings, notes, and tasks from HubSpot to see rep activity analytics.
                </p>
              </CardContent>
            </Card>
          )}
        </>
      )}

      {/* ═══ COLD DEALS TAB ═══ */}
      {activeTab === "cold-deals" && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-warning" />
              Cold Deals — No Activity in 30+ Days
            </CardTitle>
          </CardHeader>
          <CardContent>
            {loadingCold ? (
              <div className="flex items-center justify-center py-12">
                <div className="animate-pulse text-sm text-foreground-muted">Loading cold deals...</div>
              </div>
            ) : coldError ? (
              <div className="flex flex-col items-center justify-center gap-3 py-12 text-center">
                <AlertTriangle className="h-10 w-10 text-danger" />
                <p className="text-sm text-danger max-w-md">
                  We couldn&apos;t load cold deals. Retry, and if this keeps happening confirm HubSpot is connected.
                </p>
                <Button variant="outline" size="sm" onClick={fetchColdDeals}>Retry</Button>
              </div>
            ) : coldDeals.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 text-center">
                <CheckSquare className="h-10 w-10 text-success mb-3" />
                <h3 className="text-sm font-semibold text-foreground">No cold deals</h3>
                <p className="mt-1 text-sm text-foreground-secondary">All open deals have been modified in the last 30 days.</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border text-left text-xs text-foreground-secondary">
                      <th className="pb-2 pr-4 font-medium">Deal</th>
                      <th className="pb-2 pr-4 font-medium">Amount</th>
                      <th className="pb-2 pr-4 font-medium">Stage</th>
                      <th className="pb-2 pr-4 font-medium">Owner</th>
                      <th className="pb-2 pr-4 font-medium">Days Cold</th>
                      <th className="pb-2 font-medium">Last Modified</th>
                    </tr>
                  </thead>
                  <tbody>
                    {coldDeals.map((deal) => (
                      <tr key={deal.hubspotId} className="border-b border-border/50 hover:bg-surface-hover">
                        <td className="py-2.5 pr-4 font-medium text-foreground">{deal.dealname}</td>
                        <td className="py-2.5 pr-4 text-foreground-secondary">{formatCurrency(deal.amount)}</td>
                        <td className="py-2.5 pr-4 text-foreground-secondary">{resolveStage(deal.dealstage)}</td>
                        <td className="py-2.5 pr-4 text-foreground-secondary">{resolveOwner(deal.ownerId)}</td>
                        <td className="py-2.5 pr-4">
                          <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
                            deal.daysSinceModified > 60
                              ? "bg-error/10 text-error"
                              : deal.daysSinceModified > 45
                              ? "bg-warning/10 text-warning"
                              : "bg-warning-muted text-foreground-secondary"
                          }`}>
                            {deal.daysSinceModified}d
                          </span>
                        </td>
                        <td className="py-2.5 text-foreground-secondary text-xs">
                          {new Date(deal.lastModified).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
