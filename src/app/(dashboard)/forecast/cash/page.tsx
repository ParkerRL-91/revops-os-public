"use client";

import { useState, useEffect, useCallback } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { MetricCard } from "@/components/charts/metric-card";
import { LineChart } from "@/components/charts/line-chart";
import { StackedBarChart } from "@/components/charts/stacked-bar-chart";
import { DataTable } from "@/components/charts/data-table";
import { DrillDownPanel } from "@/components/dashboard/drill-down-panel";
import type { DrillDownEvent } from "@/lib/dashboard/drill-down";
import { buildForecastDrillDownFilters, type ForecastFieldMapping } from "@/lib/forecast/drill-down";
import { useScenarioStore } from "@/lib/forecast/scenario-store";
import { SetupGate } from "@/components/setup-gate";
import { Button } from "@/components/ui/button";
import { fetchJson } from "@/lib/fetch-json";
import { DollarSign, TrendingUp, Banknote, Wallet, AlertTriangle } from "lucide-react";

function formatCurrency(n: number) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(n);
}

type CashOutput = { segmentKey?: string; periodMonth: string; cashTotal?: number; cashContracted?: number; cashPipelineRenewal?: number; cashPipelineNewBusiness?: number; cashForecasted?: number };

export default function CashPage() {
  const { activeScenarioId } = useScenarioStore();
  const [outputs, setOutputs] = useState<CashOutput[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [fieldMappings, setFieldMappings] = useState<ForecastFieldMapping[]>([]);
  const [drillDownEvent, setDrillDownEvent] = useState<DrillDownEvent | null>(null);

  useEffect(() => {
    // Drill-down field mappings — enrichment for deal deep links only; a
    // failure just disables drill-down, it is not primary cash content.
    fetch("/api/forecast/field-mappings")
      .then((r) => r.json())
      .then((data) => setFieldMappings(data.mappings || []))
      .catch(() => {});
  }, []);

  const loadOutputs = useCallback(async () => {
    if (!activeScenarioId) return;
    setLoading(true);
    setLoadError(false);
    try {
      const data = await fetchJson<{ outputs?: CashOutput[] }>(
        `/api/forecast/scenarios/${activeScenarioId}?segment=_total`
      );
      setOutputs(
        (data.outputs || []).filter((o: CashOutput) => o.segmentKey === "_total")
      );
    } catch {
      setOutputs([]);
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, [activeScenarioId]);

  useEffect(() => { loadOutputs(); }, [loadOutputs]);

  useEffect(() => {
    const handler = () => loadOutputs();
    window.addEventListener("forecast-recomputed", handler);
    return () => window.removeEventListener("forecast-recomputed", handler);
  }, [loadOutputs]);

  const currentYear = new Date().getFullYear();
  const yearOutputs = outputs.filter((o) =>
    o.periodMonth.startsWith(String(currentYear))
  );

  const totalCash = yearOutputs.reduce((s, o) => s + (o.cashTotal || 0), 0);
  const totalContracted = yearOutputs.reduce((s, o) => s + (o.cashContracted || 0), 0);
  const totalPipeline = yearOutputs.reduce(
    (s, o) => s + (o.cashPipelineRenewal || 0) + (o.cashPipelineNewBusiness || 0),
    0
  );

  const chartData = yearOutputs.map((o) => ({
    name: o.periodMonth,
    value: o.cashTotal || 0,
  }));

  const breakdownData = yearOutputs.map((o) => ({
    name: o.periodMonth,
    Contracted: o.cashContracted || 0,
    "Pipeline Renewal": o.cashPipelineRenewal || 0,
    "Pipeline New": o.cashPipelineNewBusiness || 0,
    Forecasted: o.cashForecasted || 0,
  }));

  const tableData = yearOutputs.map((o) => ({
    Month: o.periodMonth,
    Contracted: formatCurrency(o.cashContracted || 0),
    "Pipeline Renewal": formatCurrency(o.cashPipelineRenewal || 0),
    "Pipeline New Business": formatCurrency(o.cashPipelineNewBusiness || 0),
    Forecasted: formatCurrency(o.cashForecasted || 0),
    Total: formatCurrency(o.cashTotal || 0),
  }));

  // Cash is spread across a deal's billing schedule, so a month's cash total can
  // include deals that closed in earlier months. The layer's underlying deals
  // (closed-won vs open, closing in this month) is the slice that reconciles
  // exactly to a CRM filter — same scoping as the Revenue Summary drill-down.
  const handleBreakdownSegmentClick = useCallback(
    (periodMonth: string, seriesName: string) => {
      if (seriesName !== "Contracted" && seriesName !== "Pipeline") return;
      const layer = seriesName === "Contracted" ? "contracted" : "pipeline";
      const filters = buildForecastDrillDownFilters({
        layer,
        periodMonth,
        segmentKey: "_total",
        fieldMappings,
      });
      setDrillDownEvent({
        widgetId: "forecast-cash-breakdown",
        widgetTitle: `${seriesName} — Deals Closing`,
        groupByField: "",
        groupByValue: "",
        groupByLabel: periodMonth,
        dataSource: "builtin",
        objectType: "deals",
        existingFilters: filters,
      });
    },
    [fieldMappings]
  );

  if (!activeScenarioId) return null;

  if (!loading && loadError) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center justify-center gap-3 py-16 text-center">
          <AlertTriangle className="h-10 w-10 text-danger" />
          <p className="text-sm text-danger max-w-md">
            We couldn&apos;t load this scenario&apos;s cash flow. This is a load error, not a
            missing configuration — retry, and if it keeps happening the scenario service may be down.
          </p>
          <Button variant="outline" size="sm" onClick={loadOutputs}>
            Retry
          </Button>
        </CardContent>
      </Card>
    );
  }

  if (!loading && outputs.length === 0) {
    return (
      <Card>
        <CardContent className="py-4">
          <SetupGate
            icon={Wallet}
            title="This cash flow forecast has no computed output yet."
            description="Cash projections are derived from the assumptions on this scenario. Configure your win rates, deal sizes, and renewal settings on the Assumptions tab, then run Recompute to populate the monthly cash flow."
            actionLabel="Configure your assumptions"
            actionHref="/forecast/assumptions?mode=scenarios"
          />
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <MetricCard
          title={`Total Cash (${currentYear})`}
          value={formatCurrency(totalCash)}
          loading={loading}
          icon={<DollarSign className="h-4 w-4" />}
        />
        <MetricCard
          title="Contracted Cash"
          value={formatCurrency(totalContracted)}
          loading={loading}
          icon={<Banknote className="h-4 w-4" />}
        />
        <MetricCard
          title="Pipeline Cash"
          value={formatCurrency(totalPipeline)}
          loading={loading}
          icon={<TrendingUp className="h-4 w-4" />}
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Monthly Cash Flow ({currentYear})</CardTitle>
        </CardHeader>
        <CardContent>
          <LineChart data={chartData} valueFormatter={formatCurrency} loading={loading} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Cash Breakdown by Source</CardTitle>
        </CardHeader>
        <CardContent>
          <StackedBarChart
            categories={breakdownData.map((d) => d.name)}
            series={[
              { name: "Contracted", data: breakdownData.map((d) => d.Contracted) },
              {
                name: "Pipeline",
                data: breakdownData.map((d) => d["Pipeline Renewal"] + d["Pipeline New"]),
              },
              { name: "Forecasted", data: breakdownData.map((d) => d.Forecasted) },
            ]}
            loading={loading}
            onSegmentClick={handleBreakdownSegmentClick}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Monthly Detail</CardTitle>
        </CardHeader>
        <CardContent>
          <DataTable data={tableData} loading={loading} />
        </CardContent>
      </Card>

      <DrillDownPanel event={drillDownEvent} onClose={() => setDrillDownEvent(null)} />
    </div>
  );
}
