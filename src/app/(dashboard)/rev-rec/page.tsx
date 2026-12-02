"use client";

import { useState, useMemo, useEffect, useCallback } from "react";
import {
  aggregateSchedules,
  computeStraightLineSchedule,
} from "@/lib/rev-rec/engine";
import type { RevRecSchedule } from "@/lib/rev-rec/engine";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { RelativeDatePicker } from "@/components/filters/relative-date-picker";
import type { DateRange } from "@/lib/date-presets";
import { useOrgSettings } from "@/hooks/use-org-settings";
import { fetchJson } from "@/lib/fetch-json";
import {
  RefreshCw,
  DollarSign,
  TrendingUp,
  Clock,
  BarChart3,
  ChevronDown,
  ChevronRight,
  Package,
  Info,
  AlertTriangle,
  ShieldCheck,
} from "lucide-react";

// ─── Types ──────────────────────────────────────────────────────

interface LeakageAlert {
  type: "no_schedule" | "amount_mismatch";
  dealName: string | null;
  hubspotId: string;
  amount: number;
  discrepancy: number;
}

interface LeakageResponse {
  alerts: LeakageAlert[];
  totalLeakage: number;
}

interface ScheduleRow {
  id: string;
  deal_hubspot_id: string;
  deal_name: string | null;
  line_item_hubspot_id: string | null;
  line_item_name: string | null;
  owner: string | null;
  total_amount: number;
  start_date: string;
  duration_months: number | null;
  recognition_method: string;
  monthly_schedule: { month: string; amount: number; cumulative: number; percentOfTotal: number; recognized: boolean }[];
  status: string;
}

interface StatsGroup {
  totalBooked: number;
  totalRecognized: number;
  totalDeferred: number;
}

interface SchedulesResponse {
  schedules: ScheduleRow[];
  count: number;
  dealCount: number;
  mode: string;
  filters?: { products: string[]; countries: string[] };
  stats: { closed: StatsGroup; projected: StatsGroup; combined: StatsGroup };
}

// ─── Helpers ──────────────────────────────────────────────────────

function fmt(n: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);
}
function fmtMonth(ym: string): string {
  const [y, m] = ym.split("-");
  return new Date(Number(y), Number(m) - 1).toLocaleDateString("en-US", { month: "short", year: "numeric" });
}

// ─── Stat Card ────────────────────────────────────────────────────

function StatCard({ label, value, sub, icon, color, tooltip }: { label: string; value: string; sub?: string; icon: React.ReactNode; color: string; tooltip?: string }) {
  const [showTip, setShowTip] = useState(false);
  return (
    <Card className="border-[var(--border)] bg-[var(--surface)] transition-colors duration-150 hover:border-[var(--border-subtle)]">
      <CardContent className="relative py-5">
        {tooltip && (
          <div className="absolute right-3 top-3">
            <div
              className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--background-tertiary)] cursor-pointer transition-colors duration-150 hover:bg-[var(--border)]"
              onMouseEnter={() => setShowTip(true)}
              onMouseLeave={() => setShowTip(false)}
            >
              <Info className="h-3 w-3 text-[var(--foreground-muted)]" />
            </div>
            {showTip && (
              <div className="absolute right-0 top-full z-50 mt-1.5 w-64 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 shadow-lg">
                <p className="text-xs leading-relaxed text-[var(--foreground-secondary)]">{tooltip}</p>
              </div>
            )}
          </div>
        )}
        <div className="flex items-center gap-4">
          <div className={`flex h-10 w-10 items-center justify-center rounded-lg ${color} dark:opacity-90`}>{icon}</div>
          <div>
            <p className="text-xs font-medium text-[var(--foreground-muted)] tracking-wide">{label}</p>
            <p className="text-lg font-semibold text-[var(--foreground)] tabular-nums tracking-tight">{value}</p>
            {sub && <p className="text-[11px] text-[var(--foreground-muted)]">{sub}</p>}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

// ─── Revenue Leakage Card ──────────────────────────────────────────

function LeakageCard({ leakage }: { leakage: LeakageResponse }) {
  const [expanded, setExpanded] = useState(false);
  const hasLeakage = leakage.totalLeakage > 0;

  return (
    <Card className={hasLeakage ? "border-danger bg-danger-muted/20" : "border-success bg-success-muted/20"}>
      <CardContent className="py-5">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${
                hasLeakage ? "bg-danger-muted" : "bg-success-muted"
              }`}
            >
              {hasLeakage ? (
                <AlertTriangle className="h-5 w-5 text-danger" />
              ) : (
                <ShieldCheck className="h-5 w-5 text-success" />
              )}
            </div>
            <div>
              <p className="text-xs font-medium uppercase tracking-[0.05em] text-[var(--foreground-muted)]">
                Revenue Leakage
              </p>
              {hasLeakage ? (
                <>
                  <p className="text-lg font-semibold tabular-nums tracking-tight text-danger">
                    {fmt(leakage.totalLeakage)} at risk
                  </p>
                  <p className="mt-0.5 text-sm text-[var(--foreground-secondary)]">
                    {leakage.alerts.length} closed-won deal{leakage.alerts.length !== 1 ? "s" : ""} flagged for missing or mismatched revenue recognition.
                  </p>
                </>
              ) : (
                <>
                  <p className="text-lg font-semibold tracking-tight text-success">
                    No leakage detected
                  </p>
                  <p className="mt-0.5 text-sm text-[var(--foreground-secondary)]">
                    Every closed-won deal has a rev-rec schedule that reconciles to its deal amount.
                  </p>
                </>
              )}
            </div>
          </div>
          {hasLeakage && (
            <Button variant="outline" size="sm" onClick={() => setExpanded(!expanded)} className="shrink-0 gap-1.5">
              {expanded ? "Hide details" : "View flagged deals"}
              {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            </Button>
          )}
        </div>

        {hasLeakage && expanded && (
          <div className="mt-4 overflow-x-auto rounded-lg border border-[var(--border)]">
            <table className="w-full text-[13px]">
              <thead>
                <tr className="border-b border-[var(--border)] bg-[var(--background-secondary)] text-left text-xs font-medium uppercase tracking-[0.05em] text-[var(--foreground-muted)]">
                  <th className="px-3 py-2">Deal</th>
                  <th className="px-3 py-2">HubSpot ID</th>
                  <th className="px-3 py-2">Issue</th>
                  <th className="px-3 py-2 text-right">Deal Amount</th>
                  <th className="px-3 py-2 text-right">Discrepancy</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)] bg-[var(--surface)]">
                {leakage.alerts.map((alert, idx) => (
                  <tr key={`${alert.hubspotId}-${idx}`}>
                    <td className="max-w-[220px] truncate px-3 py-2 font-medium text-[var(--foreground)]">
                      {alert.dealName || "Unknown Deal"}
                    </td>
                    <td className="px-3 py-2 text-[var(--foreground-muted)]">{alert.hubspotId}</td>
                    <td className="px-3 py-2">
                      <span className="rounded-full bg-[var(--background-tertiary)] px-2 py-0.5 text-[11px] font-medium text-[var(--foreground-secondary)]">
                        {alert.type === "no_schedule" ? "No schedule" : "Amount mismatch"}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-[var(--foreground)]">{fmt(alert.amount)}</td>
                    <td className="px-3 py-2 text-right tabular-nums font-medium text-danger">{fmt(alert.discrepancy)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ─── Deal Group ──────────────────────────────────────────────────

function DealGroup({ dealName, items, isProjected }: { dealName: string; items: ScheduleRow[]; isProjected: boolean }) {
  const [open, setOpen] = useState(false);
  const total = items.reduce((s, li) => s + Number(li.total_amount), 0);
  const recognized = items.reduce((s, li) => {
    const allocs = li.monthly_schedule ?? [];
    return s + allocs.filter((a) => a.recognized).reduce((sum, a) => sum + a.amount, 0);
  }, 0);
  return (
    <>
      <tr className={`cursor-pointer transition-colors duration-100 ${isProjected ? "bg-[var(--accent-light)]" : "hover:bg-[var(--surface-hover)]"}`} onClick={() => setOpen(!open)}>
        <td className="px-3 py-2.5 font-medium text-[var(--foreground)]">
          <div className="flex items-center gap-1.5">
            {open ? <ChevronDown className="h-4 w-4 text-[var(--foreground-muted)]" /> : <ChevronRight className="h-4 w-4 text-[var(--foreground-muted)]" />}
            <span className="max-w-[200px] truncate">{dealName}</span>
            {isProjected && <span className="ml-1.5 rounded-full bg-[var(--accent-light)] px-2 py-0.5 text-[10px] font-medium text-[var(--accent)]">Projected (weighted)</span>}
          </div>
        </td>
        <td className="px-3 py-2.5 text-right text-xs text-[var(--foreground-muted)]">{items.length} item{items.length !== 1 ? "s" : ""}</td>
        <td className="px-3 py-2.5 text-right tabular-nums text-[var(--foreground)]">{fmt(total)}</td>
        <td className="px-3 py-2.5 text-right tabular-nums text-[var(--success)]">{fmt(recognized)}</td>
        <td className="px-3 py-2.5 text-right tabular-nums text-[var(--warning)]">{fmt(total - recognized)}</td>
      </tr>
      {open && items.map((li) => {
        const liRec = (li.monthly_schedule ?? []).filter((a) => a.recognized).reduce((s, a) => s + a.amount, 0);
        const sm = li.monthly_schedule?.[0]?.month ?? "";
        const em = li.monthly_schedule?.[li.monthly_schedule.length - 1]?.month ?? "";
        const oneTime = (li.duration_months ?? 1) <= 1;
        return (
          <tr key={li.id} className="bg-[var(--background-secondary)] text-[13px]">
            <td className="px-3 py-1.5 pl-10 text-[var(--foreground-secondary)]">
              <div className="flex items-center gap-1.5">
                <Package className="h-3.5 w-3.5 text-[var(--foreground-muted)]" />
                <span className="max-w-[180px] truncate">{li.line_item_name || "Deal-level"}</span>
                {oneTime && <span className="ml-1.5 rounded-full bg-[var(--background-tertiary)] px-2 py-0.5 text-[10px] font-medium text-[var(--foreground-muted)]">One-time</span>}
              </div>
            </td>
            <td className="px-3 py-1.5 text-right text-xs text-[var(--foreground-muted)]">{sm && em ? `${fmtMonth(sm)} – ${fmtMonth(em)}` : "—"}</td>
            <td className="px-3 py-1.5 text-right tabular-nums text-[var(--foreground-secondary)]">{fmt(Number(li.total_amount))}</td>
            <td className="px-3 py-1.5 text-right tabular-nums text-[var(--success)]">{fmt(liRec)}</td>
            <td className="px-3 py-1.5 text-right tabular-nums text-[var(--warning)]">{fmt(Number(li.total_amount) - liRec)}</td>
          </tr>
        );
      })}
    </>
  );
}

// ─── Product Group ─────────────────────────────────────────────────

function ProductGroup({ productName, items, total, recognized }: { productName: string; items: ScheduleRow[]; total: number; recognized: number }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <tr className="cursor-pointer transition-colors duration-100 hover:bg-[var(--surface-hover)]" onClick={() => setOpen(!open)}>
        <td className="px-3 py-2.5 font-medium text-[var(--foreground)]">
          <div className="flex items-center gap-1.5">
            {open ? <ChevronDown className="h-4 w-4 text-[var(--foreground-muted)]" /> : <ChevronRight className="h-4 w-4 text-[var(--foreground-muted)]" />}
            <Package className="h-3.5 w-3.5 text-[var(--foreground-muted)]" />
            <span className="max-w-[200px] truncate">{productName}</span>
          </div>
        </td>
        <td className="px-3 py-2.5 text-right text-xs text-[var(--foreground-muted)]">{items.length} across {new Set(items.map((i) => i.deal_hubspot_id)).size} deal{new Set(items.map((i) => i.deal_hubspot_id)).size !== 1 ? "s" : ""}</td>
        <td className="px-3 py-2.5 text-right tabular-nums text-[var(--foreground)]">{fmt(total)}</td>
        <td className="px-3 py-2.5 text-right tabular-nums text-[var(--success)]">{fmt(recognized)}</td>
        <td className="px-3 py-2.5 text-right tabular-nums text-[var(--warning)]">{fmt(total - recognized)}</td>
      </tr>
      {open && items.map((li) => {
        const liRec = (li.monthly_schedule ?? []).filter((a) => a.recognized).reduce((s, a) => s + a.amount, 0);
        return (
          <tr key={li.id} className="bg-[var(--background-secondary)] text-[13px]">
            <td className="px-3 py-1.5 pl-10 text-[var(--foreground-secondary)]">
              <span className="max-w-[180px] truncate">{li.deal_name || "Unknown Deal"}</span>
            </td>
            <td className="px-3 py-1.5 text-right text-xs text-[var(--foreground-muted)]">
              {li.duration_months ? `${li.duration_months}mo` : "—"}
            </td>
            <td className="px-3 py-1.5 text-right tabular-nums text-[var(--foreground-secondary)]">{fmt(Number(li.total_amount))}</td>
            <td className="px-3 py-1.5 text-right tabular-nums text-[var(--success)]">{fmt(liRec)}</td>
            <td className="px-3 py-1.5 text-right tabular-nums text-[var(--warning)]">{fmt(Number(li.total_amount) - liRec)}</td>
          </tr>
        );
      })}
    </>
  );
}

// ─── Main Page ────────────────────────────────────────────────────

export default function RevRecPage() {
  const [data, setData] = useState<SchedulesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"closed" | "projected">("closed");
  const [currentArr, setCurrentArr] = useState<{ arr: number; mrr: number; active: number } | null>(null);
  const [leakage, setLeakage] = useState<LeakageResponse | null>(null);
  const [leakageError, setLeakageError] = useState(false);

  // Fetch current ARR from subscriptions engine
  useEffect(() => {
    fetch("/api/subscriptions/arr")
      .then((r) => r.ok ? r.json() : null)
      .then((d) => d && setCurrentArr({ arr: d.totalArr, mrr: d.totalMrr, active: d.activeSubscriptions }))
      .catch(() => {});
  }, []);

  // Fetch revenue leakage detection
  const loadLeakage = useCallback(() => {
    setLeakageError(false);
    fetchJson<LeakageResponse>("/api/rev-rec/leakage")
      .then((d) => setLeakage(d))
      .catch(() => setLeakageError(true));
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadLeakage();
  }, [loadLeakage]);

  // Filters
  const orgSettings = useOrgSettings();
  const [revenueType, setRevenueType] = useState<"all" | "subscription" | "one_time">("all");
  const [selectedProducts, setSelectedProducts] = useState<string[]>([]);
  const [selectedCountries, setSelectedCountries] = useState<string[]>([]);
  const [showProductFilter, setShowProductFilter] = useState(false);
  const [dateRange, setDateRange] = useState<DateRange | null>(null);

  const fetchSchedules = useCallback(async (mode: string) => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ mode: mode === "projected" ? "all" : "closed" });
      if (revenueType !== "all") params.set("revenueType", revenueType);
      if (selectedProducts.length > 0) params.set("products", selectedProducts.join(","));
      if (selectedCountries.length > 0) params.set("country", selectedCountries.join(","));
      // The server scopes the headline stats aggregate (full table, no LIMIT)
      // to this range, so the cards stay correct for orgs whose schedule
      // count exceeds the row-page limit.
      if (dateRange?.from) params.set("from", dateRange.from);
      if (dateRange?.to) params.set("to", dateRange.to);
      const res = await fetch(`/api/rev-rec/schedules?${params}`);
      if (!res.ok) { const e = await res.json(); throw new Error(e.error || "Failed"); }
      setData(await res.json());
    } catch (err) { setError(err instanceof Error ? err.message : "Failed"); }
    finally { setLoading(false); }
  }, [revenueType, selectedProducts, selectedCountries, dateRange]);

  useEffect(() => { fetchSchedules(viewMode); }, [fetchSchedules, viewMode]);

  const handleGenerate = async () => {
    setGenerating(true);
    setError(null);
    try {
      const res = await fetch("/api/rev-rec/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: viewMode === "projected" ? "all" : "closed" }),
      });
      if (!res.ok) { const e = await res.json(); throw new Error(e.error || "Failed"); }
      await fetchSchedules(viewMode);
    } catch (err) { setError(err instanceof Error ? err.message : "Failed"); }
    finally { setGenerating(false); }
  };

  // Build aggregated waterfall
  const { aggregated, dealGroups } = useMemo(() => {
    if (!data?.schedules?.length) return { aggregated: [], dealGroups: [] as [string, ScheduleRow[], boolean][] };

    const revRecSchedules: RevRecSchedule[] = data.schedules.map((row) =>
      computeStraightLineSchedule({ totalAmount: Number(row.total_amount), startDate: new Date(row.start_date), durationMonths: row.duration_months ?? 1 })
    );
    const agg = aggregateSchedules(revRecSchedules);

    const byDeal = new Map<string, ScheduleRow[]>();
    for (const row of data.schedules) {
      const key = row.deal_hubspot_id;
      if (!byDeal.has(key)) byDeal.set(key, []);
      byDeal.get(key)!.push(row);
    }

    const groups: [string, ScheduleRow[], boolean][] = Array.from(byDeal.entries()).map(
      ([, items]) => [items[0]?.deal_name || "Unknown Deal", items, items[0]?.status === "projected"]
    );

    return { aggregated: agg, dealGroups: groups };
  }, [data]);

  // Product grouping
  const productGroups = useMemo(() => {
    if (!data?.schedules?.length) return [] as [string, ScheduleRow[]][];
    const byProduct = new Map<string, ScheduleRow[]>();
    for (const row of data.schedules) {
      const productName = row.line_item_name || "Deal-level (no line item)";
      if (!byProduct.has(productName)) byProduct.set(productName, []);
      byProduct.get(productName)!.push(row);
    }
    return Array.from(byProduct.entries()).sort((a, b) => {
      const aTotal = a[1].reduce((s, r) => s + Number(r.total_amount), 0);
      const bTotal = b[1].reduce((s, r) => s + Number(r.total_amount), 0);
      return bTotal - aTotal;
    }) as [string, ScheduleRow[]][];
  }, [data]);

  // Date filter: scope the monthly waterfall table to the picked range.
  // Recognition is monthly, so the range is applied at month granularity.
  // Headline cards do NOT read from this — they always use the server-side
  // stats aggregate, which covers every matching schedule (no row LIMIT) and
  // is scoped to the same range via the from/to query params.
  const { filteredAggregated, filteredTotal } = useMemo(() => {
    if (!aggregated.length) return { filteredAggregated: [], filteredTotal: 0 };

    const fromMonth = dateRange?.from ? dateRange.from.slice(0, 7) : null;
    const toMonth = dateRange?.to ? dateRange.to.slice(0, 7) : null;

    if (!fromMonth && !toMonth) {
      return {
        filteredAggregated: aggregated,
        filteredTotal: aggregated.reduce((s, r) => s + r.recognized, 0),
      };
    }

    const filtered = aggregated.filter(
      (row) => (!fromMonth || row.month >= fromMonth) && (!toMonth || row.month <= toMonth)
    );

    // Recompute cumulative within the filtered range
    let cumulative = 0;
    const recomputed = filtered.map((row) => {
      cumulative += row.recognized;
      return { ...row, cumulative };
    });

    return { filteredAggregated: recomputed, filteredTotal: cumulative };
  }, [aggregated, dateRange]);

  // Month drill-down: click a month to see line items recognized that month
  const [drillMonth, setDrillMonth] = useState<string | null>(null);
  const monthDrillData = useMemo(() => {
    if (!drillMonth || !data?.schedules?.length) return [];
    return data.schedules
      .filter((row) => {
        const allocs = row.monthly_schedule ?? [];
        return allocs.some((a) => a.month === drillMonth && a.amount > 0);
      })
      .map((row) => {
        const alloc = (row.monthly_schedule ?? []).find((a) => a.month === drillMonth);
        return {
          dealName: row.deal_name || "Unknown",
          lineItemName: row.line_item_name || "Deal-level",
          totalAmount: Number(row.total_amount),
          monthAmount: alloc?.amount ?? 0,
          cumulative: alloc?.cumulative ?? 0,
          recognized: alloc?.recognized ?? false,
        };
      })
      .sort((a, b) => b.monthAmount - a.monthAmount);
  }, [drillMonth, data]);

  const [detailView, setDetailView] = useState<"deal" | "product">("deal");

  const stats = viewMode === "projected" ? data?.stats?.combined : data?.stats?.closed;
  const projectedStats = data?.stats?.projected;
  const hasSchedules = (data?.count ?? 0) > 0;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-[var(--foreground)] tracking-tight">Revenue Recognition</h1>
          <p className="text-sm text-[var(--foreground-secondary)]">Line-item-level revenue recognition from HubSpot deals</p>
        </div>
        <div className="flex items-center gap-3">
          {/* View Toggle */}
          <div className="flex rounded-lg border border-[var(--border)] bg-[var(--background-secondary)] p-0.5">
            <button
              onClick={() => setViewMode("closed")}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-all duration-150 ${viewMode === "closed" ? "bg-[var(--surface)] text-[var(--foreground)] shadow-sm" : "text-[var(--foreground-muted)] hover:text-[var(--foreground-secondary)]"}`}
            >
              Active (Guaranteed)
            </button>
            <button
              onClick={() => setViewMode("projected")}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-all duration-150 ${viewMode === "projected" ? "bg-[var(--surface)] text-[var(--foreground)] shadow-sm" : "text-[var(--foreground-muted)] hover:text-[var(--foreground-secondary)]"}`}
            >
              Projected (Weighted)
            </button>
          </div>
          <Button variant={hasSchedules ? "outline" : "default"} size="sm" className="gap-2" onClick={handleGenerate} disabled={generating}>
            <RefreshCw className={`h-4 w-4 ${generating ? "animate-spin" : ""}`} />
            {generating ? "Generating..." : hasSchedules ? "Regenerate" : "Generate Schedules"}
          </Button>
        </div>
      </div>

      {/* Revenue Leakage Alert */}
      {leakageError ? (
        <Card className="border-danger bg-danger-muted/20">
          <CardContent className="flex flex-wrap items-center justify-between gap-3 py-4">
            <div className="flex items-center gap-2 text-sm text-danger">
              <AlertTriangle className="h-4 w-4" />
              We couldn&apos;t run revenue leakage detection, so closed-won deals with missing revenue recognition are not being flagged.
            </div>
            <Button variant="outline" size="sm" onClick={loadLeakage}>Retry</Button>
          </CardContent>
        </Card>
      ) : (
        leakage && <LeakageCard leakage={leakage} />
      )}

      {/* Filters Bar */}
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[var(--border)] bg-[var(--background-secondary)] px-4 py-2.5">
        <span className="text-xs font-medium text-[var(--foreground-muted)] uppercase tracking-[0.05em]">Filters</span>

        {/* Revenue Type Toggle */}
        <div className="flex rounded-md border border-[var(--border)] bg-[var(--surface)] p-0.5">
          {(["all", "subscription", "one_time"] as const).map((rt) => (
            <button
              key={rt}
              onClick={() => setRevenueType(rt)}
              className={`rounded px-2.5 py-1 text-xs font-medium transition-all duration-150 ${
                revenueType === rt
                  ? "bg-[var(--accent-light)] text-[var(--accent)] shadow-sm"
                  : "text-[var(--foreground-muted)] hover:text-[var(--foreground-secondary)]"
              }`}
            >
              {rt === "all" ? "All" : rt === "subscription" ? "Subscription" : "One-Time"}
            </button>
          ))}
        </div>

        {/* Country chips */}
        {data?.filters?.countries && data.filters.countries.length > 0 && (
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-[var(--foreground-muted)]">Country:</span>
            {data.filters.countries.map((c) => (
              <button
                key={c}
                onClick={() =>
                  setSelectedCountries((prev) =>
                    prev.includes(c)
                      ? prev.filter((x) => x !== c)
                      : [...prev, c]
                  )
                }
                className={`rounded-full px-2 py-0.5 text-xs font-medium transition-all duration-150 ${
                  selectedCountries.includes(c)
                    ? "bg-[var(--accent-light)] text-[var(--accent)]"
                    : "bg-[var(--background-tertiary)] text-[var(--foreground-secondary)] hover:bg-[var(--border)]"
                }`}
              >
                {c}
              </button>
            ))}
          </div>
        )}

        {/* Product picker */}
        <div className="relative">
          <button
            onClick={() => setShowProductFilter(!showProductFilter)}
            className="flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs font-medium text-[var(--foreground-secondary)] hover:bg-[var(--surface-hover)] transition-colors duration-150"
          >
            Products {selectedProducts.length > 0 && `(${selectedProducts.length})`}
            <ChevronDown className="h-3 w-3" />
          </button>
          {showProductFilter && data?.filters?.products && (
            <div className="absolute left-0 top-full mt-1 z-50 max-h-64 w-72 overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--surface)] shadow-lg">
              <div className="p-2">
                {selectedProducts.length > 0 && (
                  <button
                    onClick={() => setSelectedProducts([])}
                    className="mb-1 text-xs text-[var(--accent)] hover:opacity-80"
                  >
                    Clear all
                  </button>
                )}
                {data.filters.products.map((p) => (
                  <label key={p} className="flex items-center gap-2 rounded px-2 py-1 text-xs hover:bg-[var(--surface-hover)] cursor-pointer text-[var(--foreground-secondary)] transition-colors duration-100">
                    <input
                      type="checkbox"
                      checked={selectedProducts.includes(p)}
                      onChange={() =>
                        setSelectedProducts((prev) =>
                          prev.includes(p)
                            ? prev.filter((x) => x !== p)
                            : [...prev, p]
                        )
                      }
                      className="h-3 w-3 rounded border-[var(--border)]"
                    />
                    <span className="truncate">{p}</span>
                  </label>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Recognition period — shared picker with calendar + fiscal presets */}
        <div className="flex items-center gap-1.5 border-l border-[var(--border)] pl-3">
          <RelativeDatePicker
            label="Recognition Period"
            value={dateRange}
            onChange={setDateRange}
            fiscalYearStartMonth={orgSettings.fiscalYearStartMonth}
            compact
          />
        </div>

        {/* Clear filters */}
        {(revenueType !== "all" || selectedProducts.length > 0 || selectedCountries.length > 0 || dateRange) && (
          <button
            onClick={() => {
              setRevenueType("all");
              setSelectedProducts([]);
              setSelectedCountries([]);
              setDateRange(null);
            }}
            className="text-xs text-[var(--danger)] hover:opacity-80 transition-opacity duration-150"
          >
            Clear all filters
          </button>
        )}
      </div>

      {error && (
        <Card className="border-red-200 bg-red-50/50">
          <CardContent className="py-4"><p className="text-sm text-red-700">{error}</p></CardContent>
        </Card>
      )}

      {loading ? (
        <Card className="border-[var(--border)] bg-[var(--surface)]"><CardContent className="flex items-center justify-center py-16"><div className="animate-pulse text-sm text-[var(--foreground-muted)]">Loading schedules...</div></CardContent></Card>
      ) : !hasSchedules ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-16 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-full bg-[var(--background-tertiary)] mb-4"><BarChart3 className="h-7 w-7 text-[var(--foreground-muted)]" /></div>
            <h3 className="text-sm font-semibold text-[var(--foreground)]">No revenue recognition schedules</h3>
            <p className="mt-1 text-sm text-[var(--foreground-secondary)] max-w-sm">Click &ldquo;Generate Schedules&rdquo; to compute rev-rec from your deals and line items.</p>
          </CardContent>
        </Card>
      ) : (
        <>
          {/* Stats */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
            <StatCard
              label="Current ARR"
              value={currentArr ? fmt(currentArr.arr) : "\u2014"}
              sub={currentArr ? `${currentArr.active} active subscriptions` : undefined}
              icon={<TrendingUp className="h-5 w-5 text-purple-600" />}
              color="bg-purple-50"
              tooltip="Annual Recurring Revenue from active subscriptions. Calculated as MRR \u00D7 12, where MRR is derived from closed-won deals with active billing periods. Only counts deals within their effective contract window."
            />
            <StatCard
              label={viewMode === "projected" ? "Active Revenue (Guaranteed)" : "Total Booked"}
              value={fmt(data?.stats?.closed?.totalBooked ?? 0)}
              sub={viewMode === "projected" ? "Closed-won deals at 100% weight" : undefined}
              icon={<DollarSign className="h-5 w-5 text-green-600" />}
              color="bg-green-50"
              tooltip={viewMode === "projected"
                ? "Total contract value of closed-won deals (guaranteed revenue at 100% weight). This is revenue you can count on \u2014 the deals are signed and closed."
                : "Total contract value of all closed-won deals with rev-rec schedules. This is the full booked amount before recognition timing is applied. New Bookings in the waterfall below shows when each contract\u2019s value was booked."}
            />
            {viewMode === "projected" && projectedStats && (
              <StatCard
                label="Projected Revenue (Weighted)"
                value={fmt(projectedStats.totalBooked)}
                sub="Open deals \u00D7 stage probability"
                icon={<DollarSign className="h-5 w-5 text-indigo-600" />}
                color="bg-indigo-50"
                tooltip="Revenue from open (not yet closed) deals, weighted by their deal stage probability. A $100K deal at 40% stage probability contributes $40K projected. Updates when deals move stages."
              />
            )}
            <StatCard
              label="Recognized"
              value={fmt(stats?.totalRecognized ?? 0)}
              icon={<TrendingUp className="h-5 w-5 text-blue-600" />}
              color="bg-blue-50"
              tooltip="Revenue that has been recognized (earned) to date. Each contract\u2019s total value is spread evenly across its term using straight-line recognition. Only months that have passed count as recognized."
            />
            <StatCard
              label="Deferred"
              value={fmt(stats?.totalDeferred ?? 0)}
              icon={<Clock className="h-5 w-5 text-amber-600" />}
              color="bg-amber-50"
              tooltip="Revenue that has been booked but not yet recognized. This is the remaining contract value that will be recognized in future months as the service is delivered. Deferred = Total Booked \u2212 Recognized."
            />
          </div>

          {/* Monthly Waterfall */}
          <Card className="border-[var(--border)] bg-[var(--surface)]">
            <CardHeader><CardTitle className="text-sm font-semibold text-[var(--foreground)]">Monthly Revenue Recognition Schedule</CardTitle></CardHeader>
            <CardContent>
              <div className="overflow-x-auto">
                <table className="w-full text-[13px]">
                  <thead>
                    <tr className="border-b border-[var(--border)] text-left text-xs font-medium uppercase tracking-[0.05em] text-[var(--foreground-muted)]">
                      <th className="px-3 py-2.5">Month</th>
                      <th className="px-3 py-2.5 text-right">Recognized</th>
                      <th className="px-3 py-2.5 text-right">Deferred</th>
                      <th className="px-3 py-2.5 text-right">
                        <span className="group relative cursor-help">
                          New Bookings
                          <span className="pointer-events-none absolute right-0 top-full z-50 mt-1 w-60 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2.5 text-left text-[11px] font-normal normal-case tracking-normal text-[var(--foreground-secondary)] opacity-0 shadow-lg transition-opacity duration-150 group-hover:opacity-100 group-hover:pointer-events-auto">
                            Total contract value (TCV) of deals whose revenue recognition starts this month. Appears once per contract in the month it begins, not in subsequent months.
                          </span>
                        </span>
                      </th>
                      <th className="px-3 py-2.5 text-right">Cumulative</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {filteredAggregated.map((row) => (
                      <tr
                        key={row.month}
                        className={`cursor-pointer transition-colors duration-100 ${drillMonth === row.month ? "bg-[var(--accent-light)]" : "hover:bg-[var(--surface-hover)]"}`}
                        onClick={() => setDrillMonth(drillMonth === row.month ? null : row.month)}
                      >
                        <td className="px-3 py-2.5 font-medium text-[var(--foreground)]">
                          <div className="flex items-center gap-1.5">
                            {drillMonth === row.month ? <ChevronDown className="h-3 w-3 text-[var(--accent)]" /> : <ChevronRight className="h-3 w-3 text-[var(--foreground-muted)]" />}
                            {fmtMonth(row.month)}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-[var(--success)]">{fmt(row.recognized)}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-[var(--warning)]">{fmt(row.deferred)}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-[var(--accent)]">{row.newBookings > 0 ? fmt(row.newBookings) : <span className="text-[var(--foreground-muted)]">—</span>}</td>
                        <td className="px-3 py-2.5 text-right font-medium tabular-nums text-[var(--foreground)]">{fmt(row.cumulative)}</td>
                      </tr>
                    ))}
                    {/* Period totals row */}
                    {dateRange && filteredAggregated.length > 0 && (
                      <tr className="border-t-2 border-[var(--border)] bg-[var(--background-secondary)] font-semibold">
                        <td className="px-3 py-2.5 text-[var(--foreground)]">
                          Period Total
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-[var(--success)]">
                          {fmt(filteredAggregated.reduce((s, r) => s + r.recognized, 0))}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-[var(--warning)]">
                          {fmt(filteredAggregated.reduce((s, r) => s + r.deferred, 0))}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-[var(--accent)]">
                          {fmt(filteredAggregated.reduce((s, r) => s + r.newBookings, 0))}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-[var(--foreground)]">{fmt(filteredTotal)}</td>
                      </tr>
                    )}
                    {/* Month drill-down detail */}
                    {drillMonth && monthDrillData.length > 0 && (
                      <tr>
                        <td colSpan={5} className="bg-[var(--background-secondary)] p-0">
                          <div className="px-6 py-3 border-t border-b border-[var(--border)]">
                            <p className="text-xs font-medium text-[var(--foreground-muted)] mb-2">
                              {fmtMonth(drillMonth)} — {monthDrillData.length} items recognized
                            </p>
                            <table className="w-full text-xs">
                              <thead>
                                <tr className="text-[var(--foreground-muted)]">
                                  <th className="text-left pb-1">Deal</th>
                                  <th className="text-left pb-1">Line Item</th>
                                  <th className="text-right pb-1">This Month</th>
                                  <th className="text-right pb-1">Total</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-[var(--border-subtle)]">
                                {monthDrillData.map((item, i) => (
                                  <tr key={i}>
                                    <td className="py-1 text-[var(--foreground-secondary)] max-w-[150px] truncate">{item.dealName}</td>
                                    <td className="py-1 text-[var(--foreground-muted)] max-w-[150px] truncate">{item.lineItemName}</td>
                                    <td className="py-1 text-right text-[var(--success)] font-medium tabular-nums">{fmt(item.monthAmount)}</td>
                                    <td className="py-1 text-right text-[var(--foreground-muted)] tabular-nums">{fmt(item.totalAmount)}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>

          {/* Detail View — Deal or Product */}
          <Card className="border-[var(--border)] bg-[var(--surface)]">
            <CardHeader>
              <div className="flex items-center justify-between">
                <CardTitle className="text-sm font-semibold text-[var(--foreground)]">
                  {detailView === "deal" ? "Deal" : "Product"} Schedules ({data?.dealCount ?? 0} deals, {data?.count ?? 0} items)
                </CardTitle>
                <div className="flex rounded-lg border border-[var(--border)] bg-[var(--background-secondary)] p-0.5">
                  <button
                    onClick={() => setDetailView("deal")}
                    className={`rounded-md px-3 py-1 text-xs font-medium transition-all duration-150 ${detailView === "deal" ? "bg-[var(--surface)] text-[var(--foreground)] shadow-sm" : "text-[var(--foreground-muted)] hover:text-[var(--foreground-secondary)]"}`}
                  >
                    By Deal
                  </button>
                  <button
                    onClick={() => setDetailView("product")}
                    className={`rounded-md px-3 py-1 text-xs font-medium transition-all duration-150 ${detailView === "product" ? "bg-[var(--surface)] text-[var(--foreground)] shadow-sm" : "text-[var(--foreground-muted)] hover:text-[var(--foreground-secondary)]"}`}
                  >
                    By Product
                  </button>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <div className="overflow-x-auto">
                <table className="w-full text-[13px]">
                  <thead>
                    <tr className="border-b border-[var(--border)] text-left text-xs font-medium uppercase tracking-[0.05em] text-[var(--foreground-muted)]">
                      <th className="px-3 py-2.5">{detailView === "deal" ? "Deal / Line Item" : "Product / Deal"}</th>
                      <th className="px-3 py-2.5 text-right">{detailView === "deal" ? "Period" : "Count"}</th>
                      <th className="px-3 py-2.5 text-right">Total</th>
                      <th className="px-3 py-2.5 text-right">Recognized</th>
                      <th className="px-3 py-2.5 text-right">Remaining</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {detailView === "deal" ? (
                      dealGroups.map(([name, items, projected], idx) => (
                        <DealGroup key={idx} dealName={name} items={items} isProjected={projected} />
                      ))
                    ) : (
                      productGroups.map(([productName, items], idx) => {
                        const total = items.reduce((s, r) => s + Number(r.total_amount), 0);
                        const recognized = items.reduce((s, r) => {
                          return s + (r.monthly_schedule ?? []).filter((a) => a.recognized).reduce((sum, a) => sum + a.amount, 0);
                        }, 0);
                        return (
                          <ProductGroup key={idx} productName={productName} items={items} total={total} recognized={recognized} />
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
