"use client";

import { useEffect, useState, useCallback } from "react";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { EChartsWrapper } from "@/components/charts/echarts-wrapper";
import {
  Target,
  TrendingUp,
  Info,
  AlertCircle,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import type { EChartsOption } from "echarts";

// ─── Types ──────────────────────────────────────────────────────

interface QuarterAccuracy {
  quarter: string;
  forecastAmount: number;
  actualAmount: number;
  accuracy: number;
  direction: "over" | "under" | "exact";
}

interface QuarterlyAccuracyResult {
  quarters: QuarterAccuracy[];
  hasHistoricalData: boolean;
  nextQuarterEnd: string;
}

interface RepQuarterAccuracy {
  quarter: string;
  forecast: number;
  actual: number;
  accuracy: number;
}

interface RepAccuracyRecord {
  ownerId: string;
  ownerName: string | null;
  quarters: RepQuarterAccuracy[];
  avgAccuracy: number;
}

interface RepAccuracyResult {
  reps: RepAccuracyRecord[];
}

interface AccuracyResponse {
  quarterlyAccuracy: QuarterlyAccuracyResult;
  repAccuracy: RepAccuracyResult;
  mape: number;
  coverage: number;
  coverageHealth: "red" | "yellow" | "green";
  pipeline: number;
  target: number;
}

type WeeksOutOption = 8 | 4 | 1;

// ─── Component ──────────────────────────────────────────────────

export default function AccuracyPage() {
  const [data, setData] = useState<AccuracyResponse | null>(null);
  const [weeksOut, setWeeksOut] = useState<WeeksOutOption>(8);
  const [loading, setLoading] = useState(true);
  const [showMethodology, setShowMethodology] = useState(false);
  const [expandedRep, setExpandedRep] = useState<string | null>(null);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/forecast/accuracy?weeksOut=${weeksOut}`);
      if (res.ok) {
        setData(await res.json());
      }
    } catch {
      /* ignore */
    } finally {
      setLoading(false);
    }
  }, [weeksOut]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const fmt = (n: number) =>
    new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: 0,
    }).format(n);

  const pct = (n: number) => `${n}%`;

  const coverageColor =
    data?.coverageHealth === "green"
      ? "text-green-500 bg-green-500/10"
      : data?.coverageHealth === "yellow"
        ? "text-yellow-500 bg-yellow-500/10"
        : "text-red-500 bg-red-500/10";

  const quarters = data?.quarterlyAccuracy?.quarters ?? [];
  const reps = data?.repAccuracy?.reps ?? [];
  const hasData = data?.quarterlyAccuracy?.hasHistoricalData ?? false;

  // ── Accuracy Bar Chart Options ────────────────────────────────

  const accuracyChartOption: EChartsOption = {
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      formatter: (params: unknown) => {
        const items = params as Array<{
          name: string;
          seriesName: string;
          value: number;
          color: string;
        }>;
        if (!items?.length) return "";
        const q = quarters.find((q) => q.quarter === items[0].name);
        if (!q) return items[0].name;
        return [
          `<strong>${q.quarter}</strong>`,
          `Accuracy: ${pct(q.accuracy)}`,
          `Forecast: ${fmt(q.forecastAmount)}`,
          `Actual: ${fmt(q.actualAmount)}`,
          `Direction: ${q.direction === "over" ? "Over-forecast" : q.direction === "under" ? "Under-forecast" : "Exact"}`,
        ].join("<br/>");
      },
    },
    grid: {
      left: "3%",
      right: "4%",
      bottom: "3%",
      top: "12%",
      containLabel: true,
    },
    xAxis: {
      type: "category" as const,
      data: quarters.map((q) => q.quarter),
      axisLabel: { fontSize: 11 },
    },
    yAxis: {
      type: "value" as const,
      max: 100,
      axisLabel: { formatter: (v: number) => `${v}%` },
    },
    series: [
      {
        type: "bar",
        data: quarters.map((q) => ({
          value: q.accuracy,
          itemStyle: {
            color:
              q.accuracy >= 90
                ? "#22c55e"
                : q.accuracy >= 80
                  ? "#eab308"
                  : "#ef4444",
            borderRadius: [4, 4, 0, 0],
          },
        })),
        barMaxWidth: 50,
        label: {
          show: true,
          position: "top",
          formatter: (p: unknown) => {
            const params = p as { value: number };
            return `${params.value}%`;
          },
          fontSize: 11,
          color: "var(--foreground, #e5e5e5)",
        },
      },
    ],
  };

  // ── Forecast vs Actual grouped bar chart ──────────────────────

  const comparisonChartOption: EChartsOption = {
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      formatter: (params: unknown) => {
        const items = params as Array<{
          name: string;
          seriesName: string;
          value: number;
          marker: string;
        }>;
        if (!items?.length) return "";
        let html = `<strong>${items[0].name}</strong>`;
        for (const item of items) {
          html += `<br/>${item.marker} ${item.seriesName}: ${fmt(item.value)}`;
        }
        return html;
      },
    },
    legend: {
      top: 0,
      textStyle: { fontSize: 11, color: "var(--foreground-secondary, #a1a1aa)" },
    },
    grid: {
      left: "3%",
      right: "4%",
      bottom: "3%",
      top: "12%",
      containLabel: true,
    },
    xAxis: {
      type: "category" as const,
      data: quarters.map((q) => q.quarter),
      axisLabel: { fontSize: 11 },
    },
    yAxis: {
      type: "value" as const,
      axisLabel: {
        formatter: (v: number) =>
          v >= 1_000_000
            ? `$${(v / 1_000_000).toFixed(1)}M`
            : v >= 1_000
              ? `$${(v / 1_000).toFixed(0)}K`
              : `$${v}`,
      },
    },
    series: [
      {
        name: "Forecast",
        type: "bar",
        data: quarters.map((q) => q.forecastAmount),
        itemStyle: { color: "#6366f1", borderRadius: [4, 4, 0, 0] },
        barMaxWidth: 30,
      },
      {
        name: "Actual",
        type: "bar",
        data: quarters.map((q) => q.actualAmount),
        itemStyle: { color: "#22c55e", borderRadius: [4, 4, 0, 0] },
        barMaxWidth: 30,
      },
    ],
  };

  // ── Average accuracy across quarters ──────────────────────────

  const avgAccuracy =
    quarters.length > 0
      ? Math.round(
          (quarters.reduce((sum, q) => sum + q.accuracy, 0) / quarters.length) *
            100
        ) / 100
      : 0;

  return (
    <div className="space-y-6">
      {/* ── Weeks-out Toggle ─────────────────────────────────────── */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <span className="text-sm font-medium text-muted-foreground">
            Forecast horizon:
          </span>
          <div className="inline-flex rounded-lg border border-border p-0.5 bg-muted/40">
            {([8, 4, 1] as WeeksOutOption[]).map((w) => (
              <button
                key={w}
                onClick={() => setWeeksOut(w)}
                className={`px-3 py-1 text-sm font-medium rounded-md transition-colors ${
                  weeksOut === w
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {w}-week
              </button>
            ))}
          </div>
        </div>

        <button
          onClick={() => setShowMethodology(!showMethodology)}
          className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
        >
          <Info className="h-3.5 w-3.5" />
          How is this calculated?
        </button>
      </div>

      {/* ── Methodology Tooltip ───────────────────────────────────── */}
      {showMethodology && (
        <Card className="border-blue-500/20 bg-blue-500/5">
          <CardContent className="pt-4 pb-4">
            <div className="space-y-2 text-sm text-muted-foreground">
              <p className="font-medium text-foreground">
                Forecast Accuracy Methodology
              </p>
              <p>
                For each completed quarter, the platform takes the forecast that
                was submitted{" "}
                <strong className="text-foreground">{weeksOut} weeks</strong>{" "}
                before quarter end and compares it to actual closed-won revenue.
              </p>
              <p>
                <strong className="text-foreground">Accuracy</strong> = 1 -
                |forecast - actual| / actual, expressed as 0-100%.
              </p>
              <p>
                A forecast of $1.2M against $1.1M actual = 90.9% accuracy. An
                over-forecast means you called more than what closed; an
                under-forecast means actuals exceeded your call.
              </p>
              <p>
                <strong className="text-foreground">Data sources</strong>:
                Forecast submissions, weekly snapshots, and scenario model
                outputs are checked in priority order. Actuals come from
                closed-won deals in your CRM.
              </p>
            </div>
          </CardContent>
        </Card>
      )}

      {/* ── No Historical Data Banner ────────────────────────────── */}
      {!loading && !hasData && (
        <Card className="border-amber-500/20 bg-amber-500/5">
          <CardContent className="flex items-start gap-3 pt-4 pb-4">
            <AlertCircle className="h-5 w-5 text-amber-500 mt-0.5 shrink-0" />
            <div>
              <p className="text-sm font-medium text-foreground">
                Accuracy tracking starts this quarter
              </p>
              <p className="text-sm text-muted-foreground mt-1">
                The platform will compare forecast submissions to actual
                closed-won revenue at quarter end. Your first full-quarter
                accuracy result will appear after{" "}
                <strong className="text-foreground">
                  {data?.quarterlyAccuracy?.nextQuarterEnd ?? "this quarter ends"}
                </strong>
                .
              </p>
              <p className="text-xs text-muted-foreground mt-2">
                To build accuracy history faster, submit forecasts via the
                Submissions tab each week.
              </p>
            </div>
          </CardContent>
        </Card>
      )}

      {/* ── Summary Cards ────────────────────────────────────────── */}
      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>
              Average Accuracy ({weeksOut}-week)
            </CardDescription>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold">
              {hasData ? pct(avgAccuracy) : "—"}
            </p>
            <p className="text-xs text-muted-foreground">
              {hasData
                ? `Across ${quarters.length} quarter${quarters.length !== 1 ? "s" : ""}`
                : "No completed quarters yet"}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription>MAPE</CardDescription>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold">
              {hasData ? pct(data?.mape ?? 0) : "—"}
            </p>
            <p className="text-xs text-muted-foreground">
              Mean Absolute % Error
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center gap-1">
              <Target className="h-3 w-3" /> Pipeline Coverage
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex items-center gap-2">
              <p className="text-2xl font-bold">{data?.coverage ?? 0}x</p>
              {data && (
                <Badge className={coverageColor}>
                  {data.coverageHealth}
                </Badge>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {data ? `${fmt(data.pipeline)} / ${fmt(data.target)}` : "—"}
            </p>
          </CardContent>
        </Card>
      </div>

      {/* ── Accuracy Bar Chart ───────────────────────────────────── */}
      {hasData && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <TrendingUp className="h-4 w-4" />
              Accuracy by Quarter ({weeksOut}-week forecast)
            </CardTitle>
            <CardDescription>
              How accurate was the forecast submitted {weeksOut} weeks before
              each quarter ended?
            </CardDescription>
          </CardHeader>
          <CardContent>
            <EChartsWrapper
              option={accuracyChartOption}
              height={300}
              loading={loading}
            />
          </CardContent>
        </Card>
      )}

      {/* ── Forecast vs Actual Chart ─────────────────────────────── */}
      {hasData && (
        <Card>
          <CardHeader>
            <CardTitle>Forecast vs Actual</CardTitle>
            <CardDescription>
              Side-by-side comparison of forecasted and actual closed revenue per
              quarter
            </CardDescription>
          </CardHeader>
          <CardContent>
            <EChartsWrapper
              option={comparisonChartOption}
              height={300}
              loading={loading}
            />
          </CardContent>
        </Card>
      )}

      {/* ── Detail Table ─────────────────────────────────────────── */}
      {hasData && (
        <Card>
          <CardHeader>
            <CardTitle>Quarter Detail</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="pb-2">Quarter</th>
                    <th className="pb-2 text-right">Forecast Submitted</th>
                    <th className="pb-2 text-right">Actual Closed</th>
                    <th className="pb-2 text-right">Accuracy</th>
                    <th className="pb-2 text-right">Error</th>
                    <th className="pb-2">Direction</th>
                  </tr>
                </thead>
                <tbody>
                  {quarters.map((q) => {
                    const error = q.forecastAmount - q.actualAmount;
                    return (
                      <tr
                        key={q.quarter}
                        className="border-b border-border/30"
                      >
                        <td className="py-2 font-medium">{q.quarter}</td>
                        <td className="py-2 text-right font-mono">
                          {fmt(q.forecastAmount)}
                        </td>
                        <td className="py-2 text-right font-mono">
                          {fmt(q.actualAmount)}
                        </td>
                        <td className="py-2 text-right">
                          <span
                            className={`font-semibold ${
                              q.accuracy >= 90
                                ? "text-green-500"
                                : q.accuracy >= 80
                                  ? "text-yellow-500"
                                  : "text-red-500"
                            }`}
                          >
                            {pct(q.accuracy)}
                          </span>
                        </td>
                        <td
                          className={`py-2 text-right font-mono ${
                            error > 0
                              ? "text-yellow-500"
                              : error < 0
                                ? "text-red-500"
                                : "text-green-500"
                          }`}
                        >
                          {fmt(Math.abs(error))}
                        </td>
                        <td className="py-2">
                          <Badge
                            variant="outline"
                            className={`text-xs ${
                              q.direction === "over"
                                ? "border-yellow-500/30 text-yellow-500"
                                : q.direction === "under"
                                  ? "border-red-500/30 text-red-500"
                                  : "border-green-500/30 text-green-500"
                            }`}
                          >
                            {q.direction === "over"
                              ? "Over"
                              : q.direction === "under"
                                ? "Under"
                                : "Exact"}
                          </Badge>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      {/* ── Rep Accuracy Table ────────────────────────────────────── */}
      {reps.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Rep Forecast Accuracy</CardTitle>
            <CardDescription>
              Per-rep track record across completed quarters. Use this to
              calibrate how much to trust each rep&apos;s call.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="pb-2">Rep</th>
                    <th className="pb-2 text-right">Avg Accuracy</th>
                    <th className="pb-2 text-right">Quarters</th>
                    <th className="pb-2 text-right">Tendency</th>
                    <th className="pb-2 w-8"></th>
                  </tr>
                </thead>
                <tbody>
                  {reps.map((rep) => {
                    const overCount = rep.quarters.filter(
                      (q) => q.forecast > q.actual
                    ).length;
                    const underCount = rep.quarters.filter(
                      (q) => q.forecast < q.actual
                    ).length;
                    const tendency =
                      overCount > underCount
                        ? "Over-forecasts"
                        : underCount > overCount
                          ? "Under-forecasts"
                          : "Balanced";
                    const isExpanded = expandedRep === rep.ownerId;

                    return (
                      <>
                        <tr
                          key={rep.ownerId}
                          className="border-b border-border/30 cursor-pointer hover:bg-muted/30 transition-colors"
                          onClick={() =>
                            setExpandedRep(isExpanded ? null : rep.ownerId)
                          }
                        >
                          <td className="py-2 font-medium">
                            {rep.ownerName ?? rep.ownerId}
                          </td>
                          <td className="py-2 text-right">
                            <span
                              className={`font-semibold ${
                                rep.avgAccuracy >= 90
                                  ? "text-green-500"
                                  : rep.avgAccuracy >= 80
                                    ? "text-yellow-500"
                                    : "text-red-500"
                              }`}
                            >
                              {pct(rep.avgAccuracy)}
                            </span>
                          </td>
                          <td className="py-2 text-right text-muted-foreground">
                            {rep.quarters.length}
                          </td>
                          <td className="py-2 text-right">
                            <Badge
                              variant="outline"
                              className={`text-xs ${
                                tendency === "Over-forecasts"
                                  ? "border-yellow-500/30 text-yellow-500"
                                  : tendency === "Under-forecasts"
                                    ? "border-red-500/30 text-red-500"
                                    : "border-green-500/30 text-green-500"
                              }`}
                            >
                              {tendency}
                            </Badge>
                          </td>
                          <td className="py-2 text-center">
                            {isExpanded ? (
                              <ChevronUp className="h-3.5 w-3.5 text-muted-foreground" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
                            )}
                          </td>
                        </tr>
                        {isExpanded && (
                          <tr key={`${rep.ownerId}-detail`}>
                            <td colSpan={5} className="pb-3 pt-0">
                              <div className="bg-muted/20 rounded-lg p-3 ml-4">
                                <table className="w-full text-xs">
                                  <thead>
                                    <tr className="text-muted-foreground">
                                      <th className="pb-1 text-left">
                                        Quarter
                                      </th>
                                      <th className="pb-1 text-right">
                                        Forecast
                                      </th>
                                      <th className="pb-1 text-right">
                                        Actual
                                      </th>
                                      <th className="pb-1 text-right">
                                        Accuracy
                                      </th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {rep.quarters.map((rq) => (
                                      <tr
                                        key={rq.quarter}
                                        className="border-t border-border/20"
                                      >
                                        <td className="py-1">
                                          {rq.quarter}
                                        </td>
                                        <td className="py-1 text-right font-mono">
                                          {fmt(rq.forecast)}
                                        </td>
                                        <td className="py-1 text-right font-mono">
                                          {fmt(rq.actual)}
                                        </td>
                                        <td className="py-1 text-right">
                                          <span
                                            className={`font-medium ${
                                              rq.accuracy >= 90
                                                ? "text-green-500"
                                                : rq.accuracy >= 80
                                                  ? "text-yellow-500"
                                                  : "text-red-500"
                                            }`}
                                          >
                                            {pct(rq.accuracy)}
                                          </span>
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </td>
                          </tr>
                        )}
                      </>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      {/* ── Empty rep state ───────────────────────────────────────── */}
      {hasData && reps.length === 0 && (
        <Card>
          <CardContent className="flex items-center gap-3 pt-4 pb-4">
            <Info className="h-4 w-4 text-muted-foreground shrink-0" />
            <p className="text-sm text-muted-foreground">
              Rep-level accuracy will appear once individual reps submit
              forecasts via the Submissions tab and their quarters close.
            </p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
