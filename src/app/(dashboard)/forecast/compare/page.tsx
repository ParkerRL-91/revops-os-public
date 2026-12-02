"use client";

import { useState, useMemo, useEffect, useCallback } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useScenarioStore } from "@/lib/forecast/scenario-store";
import { DataTable } from "@/components/charts/data-table";
import { WaterfallChart, type WaterfallSegment } from "@/components/charts/waterfall-chart";
import { GitCompare, Camera } from "lucide-react";
import { buildSnapshotComparisonEntry, type SnapshotRow } from "@/lib/forecast/snapshot-compare";

function formatCurrency(n: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);
}

type ForecastOutput = { segmentKey: string; periodMonth: string } & Record<string, unknown>;
type ComparisonEntry = { scenario: { name: string }; outputs: ForecastOutput[]; assumptions: Array<{ segmentKey: string } & Record<string, unknown>> };
type ComparisonData = Record<string, ComparisonEntry>;

type DecompositionStep = { driver: string; label: string; runningTotal: number; delta: number };
type Decomposition = { totalA: number; totalB: number; totalDelta: number; steps: DecompositionStep[] } | null;

type CompareMode = "scenarios" | "snapshot";

export default function ComparePage() {
  const { scenarios } = useScenarioStore();
  const [mode, setMode] = useState<CompareMode>("scenarios");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [comparison, setComparison] = useState<ComparisonData | null>(null);
  const [decomposition, setDecomposition] = useState<Decomposition>(null);
  const [loading, setLoading] = useState(false);

  const [snapshotScenarioId, setSnapshotScenarioId] = useState<string>("");
  const [snapshots, setSnapshots] = useState<SnapshotRow[]>([]);
  const [selectedSnapshotId, setSelectedSnapshotId] = useState<string>("");
  const [snapshotsLoading, setSnapshotsLoading] = useState(false);

  const activeScenarios = scenarios.filter((s) => s.status !== "archived");

  const toggleScenario = (id: string) => {
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((i) => i !== id);
      if (prev.length >= 3) return prev;
      return [...prev, id];
    });
  };

  const loadComparison = async () => {
    if (selectedIds.length < 2) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/forecast/scenarios/compare?ids=${selectedIds.join(",")}`);
      const data = await res.json();
      setComparison(data.comparison);
      setDecomposition(data.decomposition ?? null);
    } catch (e) {
      console.error("Failed to load comparison:", e);
    } finally {
      setLoading(false);
    }
  };

  const loadSnapshots = useCallback(async (scenarioId: string) => {
    if (!scenarioId) {
      setSnapshots([]);
      return;
    }
    setSnapshotsLoading(true);
    try {
      const res = await fetch(`/api/forecast/snapshots?scenarioId=${scenarioId}`);
      const data = await res.json();
      setSnapshots(data.snapshots || []);
    } catch (e) {
      console.error("Failed to load snapshots:", e);
      setSnapshots([]);
    } finally {
      setSnapshotsLoading(false);
    }
  }, []);

  useEffect(() => {
    setSelectedSnapshotId("");
    setComparison(null);
    setDecomposition(null);
    loadSnapshots(snapshotScenarioId);
  }, [snapshotScenarioId, loadSnapshots]);

  const loadSnapshotComparison = async () => {
    if (!snapshotScenarioId || !selectedSnapshotId) return;
    setLoading(true);
    try {
      const snapshot = snapshots.find((s) => s.id === selectedSnapshotId);
      if (!snapshot) {
        setComparison(null);
        return;
      }

      const [scenarioRes, assumptionsRes] = await Promise.all([
        fetch(`/api/forecast/scenarios/${snapshotScenarioId}`).then((r) => r.json()),
        fetch(`/api/forecast/scenarios/${snapshotScenarioId}/assumptions`).then((r) => r.json()),
      ]);

      const scenarioName = scenarioRes?.scenario?.name || activeScenarios.find((s) => s.id === snapshotScenarioId)?.name || "Scenario";
      const liveEntry: ComparisonEntry = {
        scenario: { name: `${scenarioName} (live)` },
        outputs: scenarioRes?.outputs || [],
        assumptions: assumptionsRes?.assumptions || [],
      };
      const snapshotEntry = buildSnapshotComparisonEntry(snapshot, scenarioName);

      setComparison({ live: liveEntry, snapshot: snapshotEntry });
      setSelectedIds(["live", "snapshot"]);
    } catch (e) {
      console.error("Failed to load snapshot comparison:", e);
    } finally {
      setLoading(false);
    }
  };

  // Build comparison table
  const comparisonTable = useMemo(() => {
    if (!comparison) return [];

    const metrics = [
      { key: "revenueTotal", label: "Total Revenue" },
      { key: "revenueContracted", label: "Contracted Revenue" },
      { key: "revenuePipeline", label: "Pipeline Revenue" },
      { key: "revenueForecasted", label: "Forecasted Revenue" },
      { key: "arrTotal", label: "Total ARR" },
      { key: "bookingsTotal", label: "Total Bookings" },
      { key: "cashTotal", label: "Total Cash" },
      { key: "totalCustomers", label: "Total Customers" },
    ];

    const currentYear = String(new Date().getFullYear());

    return metrics.map((metric) => {
      const row: Record<string, string> = { Metric: metric.label };

      for (const id of selectedIds) {
        const c = comparison[id];
        if (!c) continue;

        const yearOutputs = c.outputs.filter(
          (o) => o.segmentKey === "_total" && o.periodMonth.startsWith(currentYear)
        );

        const value = metric.key === "totalCustomers" || metric.key === "arrTotal"
          ? Number(yearOutputs[yearOutputs.length - 1]?.[metric.key]) || 0
          : yearOutputs.reduce((sum: number, o) => sum + (Number(o[metric.key]) || 0), 0);

        const scenarioName = c.scenario.name;
        row[scenarioName] = metric.key === "totalCustomers" ? String(value) : formatCurrency(value);
      }

      // Compute delta between first two scenarios
      if (selectedIds.length >= 2) {
        const firstId = selectedIds[0];
        const secondId = selectedIds[1];
        const c1 = comparison[firstId];
        const c2 = comparison[secondId];
        if (c1 && c2) {
          const yearOutputs1 = c1.outputs.filter(
            (o) => o.segmentKey === "_total" && o.periodMonth.startsWith(currentYear)
          );
          const yearOutputs2 = c2.outputs.filter(
            (o) => o.segmentKey === "_total" && o.periodMonth.startsWith(currentYear)
          );

          const val1 = metric.key === "totalCustomers" || metric.key === "arrTotal"
            ? Number(yearOutputs1[yearOutputs1.length - 1]?.[metric.key]) || 0
            : yearOutputs1.reduce((sum: number, o) => sum + (Number(o[metric.key]) || 0), 0);
          const val2 = metric.key === "totalCustomers" || metric.key === "arrTotal"
            ? Number(yearOutputs2[yearOutputs2.length - 1]?.[metric.key]) || 0
            : yearOutputs2.reduce((sum: number, o) => sum + (Number(o[metric.key]) || 0), 0);

          const delta = val2 - val1;
          const pct = val1 > 0 ? ((delta / val1) * 100).toFixed(1) : "—";
          row["Delta"] = metric.key === "totalCustomers"
            ? `${delta > 0 ? "+" : ""}${delta} (${pct}%)`
            : `${formatCurrency(delta)} (${pct}%)`;
        }
      }

      return row;
    });
  }, [comparison, selectedIds]);

  // Bridge/waterfall data: Scenario A total → driver deltas → Scenario B total
  const bridgeData = useMemo<WaterfallSegment[]>(() => {
    if (!decomposition || decomposition.steps.length === 0) return [];
    const nameA = comparison?.[selectedIds[0]]?.scenario.name || "Scenario A";
    const nameB = comparison?.[selectedIds[1]]?.scenario.name || "Scenario B";

    const segments: WaterfallSegment[] = [
      { name: nameA, value: decomposition.totalA, type: "total" },
    ];

    for (const step of decomposition.steps) {
      if (Math.round(step.delta) === 0) continue;
      segments.push({
        name: step.label,
        value: Math.abs(step.delta),
        type: step.delta >= 0 ? "increase" : "decrease",
      });
    }

    segments.push({ name: nameB, value: decomposition.totalB, type: "total" });
    return segments;
  }, [decomposition, comparison, selectedIds]);

  // The bridge decomposes arrTotal at the end of the full forecast horizon,
  // not the current-year window the comparison table above
  // uses — derive the actual last period month from the outputs so the
  // caption stays accurate even if the horizon length changes.
  const bridgeHorizonMonth = useMemo(() => {
    if (!comparison) return null;
    const outputs = comparison[selectedIds[0]]?.outputs;
    if (!outputs || outputs.length === 0) return null;
    const totalRows = outputs.filter((o) => o.segmentKey === "_total");
    return totalRows[totalRows.length - 1]?.periodMonth ?? null;
  }, [comparison, selectedIds]);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-foreground">Scenario Comparison</h2>
          <p className="text-sm text-foreground-secondary">
            {mode === "scenarios"
              ? "Select 2-3 scenarios to compare side-by-side"
              : "Compare a scenario's current live state against one of its saved plan snapshots"}
          </p>
        </div>
        <div className="inline-flex rounded-lg border border-border p-0.5 bg-muted/40">
          <button
            onClick={() => { setMode("scenarios"); setComparison(null); setDecomposition(null); }}
            className={`flex items-center gap-1.5 px-3 py-1 text-sm font-medium rounded-md transition-colors ${
              mode === "scenarios"
                ? "bg-background text-foreground shadow-sm"
                : "text-foreground-secondary hover:text-foreground"
            }`}
          >
            <GitCompare className="h-3.5 w-3.5" />
            Scenario vs Scenario
          </button>
          <button
            onClick={() => { setMode("snapshot"); setComparison(null); setDecomposition(null); }}
            className={`flex items-center gap-1.5 px-3 py-1 text-sm font-medium rounded-md transition-colors ${
              mode === "snapshot"
                ? "bg-background text-foreground shadow-sm"
                : "text-foreground-secondary hover:text-foreground"
            }`}
          >
            <Camera className="h-3.5 w-3.5" />
            Live vs Snapshot
          </button>
        </div>
      </div>

      {mode === "scenarios" ? (
        <Card>
          <CardContent className="py-4">
            <div className="flex flex-wrap gap-2">
              {activeScenarios.map((s) => (
                <button
                  key={s.id}
                  onClick={() => toggleScenario(s.id)}
                  className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-sm transition-colors ${
                    selectedIds.includes(s.id)
                      ? "border-accent-muted bg-accent-light text-accent"
                      : "border-border text-foreground-secondary hover:border-border"
                  }`}
                >
                  <div
                    className={`h-2 w-2 rounded-full ${
                      selectedIds.includes(s.id) ? "bg-accent" : "bg-foreground-muted"
                    }`}
                  />
                  {s.name}
                  {s.isBaseline && (
                    <span className="text-[10px] text-accent font-medium">BASE</span>
                  )}
                </button>
              ))}
            </div>
            <div className="mt-3">
              <Button
                onClick={loadComparison}
                disabled={selectedIds.length < 2 || loading}
                className="gap-2"
              >
                <GitCompare className="h-4 w-4" />
                {loading ? "Loading..." : "Compare"}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="py-4 space-y-3">
            <div className="flex flex-wrap gap-2">
              {activeScenarios.map((s) => (
                <button
                  key={s.id}
                  onClick={() => setSnapshotScenarioId(s.id)}
                  className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-sm transition-colors ${
                    snapshotScenarioId === s.id
                      ? "border-accent-muted bg-accent-light text-accent"
                      : "border-border text-foreground-secondary hover:border-border"
                  }`}
                >
                  <div
                    className={`h-2 w-2 rounded-full ${
                      snapshotScenarioId === s.id ? "bg-accent" : "bg-foreground-muted"
                    }`}
                  />
                  {s.name}
                  {s.isBaseline && (
                    <span className="text-[10px] text-accent font-medium">BASE</span>
                  )}
                </button>
              ))}
            </div>

            {snapshotScenarioId && (
              <div className="space-y-2">
                {snapshotsLoading ? (
                  <p className="text-sm text-foreground-muted">Loading snapshots...</p>
                ) : snapshots.length === 0 ? (
                  <p className="text-sm text-foreground-muted">
                    No snapshots yet for this scenario. Use &quot;Lock as Plan Snapshot&quot; in the scenario menu to create one.
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {snapshots.map((snap) => (
                      <button
                        key={snap.id}
                        onClick={() => setSelectedSnapshotId(snap.id)}
                        className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-sm transition-colors ${
                          selectedSnapshotId === snap.id
                            ? "border-accent-muted bg-accent-light text-accent"
                            : "border-border text-foreground-secondary hover:border-border"
                        }`}
                      >
                        <Camera className="h-3.5 w-3.5" />
                        {snap.label || "Untitled snapshot"}
                        <span className="text-[10px] text-foreground-muted">
                          {new Date(snap.createdAt).toLocaleDateString()}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div>
              <Button
                onClick={loadSnapshotComparison}
                disabled={!snapshotScenarioId || !selectedSnapshotId || loading}
                className="gap-2"
              >
                <Camera className="h-4 w-4" />
                {loading ? "Loading..." : "Compare Live vs Snapshot"}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Comparison results */}
      {comparison && comparisonTable.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Comparison — {new Date().getFullYear()}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <DataTable data={comparisonTable} />
          </CardContent>
        </Card>
      )}

      {/* Driver decomposition bridge */}
      {bridgeData.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Why They Differ — ARR Driver Bridge</CardTitle>
            <p className="text-sm text-foreground-secondary">
              This bridge decomposes total ARR at the end of the full forecast horizon
              {bridgeHorizonMonth ? ` (${bridgeHorizonMonth})` : ""} — a different window than the
              current-year comparison table above. Sequential attribution: each step swaps in one
              assumption from the second scenario at a time (win rate, then avg ARR, then avg service
              revenue, then time-to-close, then NRR). Order affects the split when drivers interact.
            </p>
          </CardHeader>
          <CardContent>
            <WaterfallChart data={bridgeData} valueFormatter={formatCurrency} height={340} />
          </CardContent>
        </Card>
      )}

      {/* Assumptions diff */}
      {comparison && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Assumptions Differences</CardTitle>
          </CardHeader>
          <CardContent>
            <AssumptionsDiff comparison={comparison} selectedIds={selectedIds} />
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function AssumptionsDiff({ comparison, selectedIds }: { comparison: ComparisonData; selectedIds: string[] }) {
  const diffs: Record<string, string>[] = [];
  const fields = ["winRate", "avgDealSize", "avgARR", "avgServiceRevenue", "timeToClose", "nrr"];

  if (selectedIds.length < 2) return <p className="text-sm text-foreground-muted">Select scenarios to compare</p>;

  const a1 = comparison[selectedIds[0]]?.assumptions || [];
  const a2 = comparison[selectedIds[1]]?.assumptions || [];

  for (const seg1 of a1) {
    const seg2 = a2.find((a) => a.segmentKey === seg1.segmentKey);
    if (!seg2) continue;

    for (const field of fields) {
      if (seg1[field] !== seg2[field]) {
        diffs.push({
          Segment: seg1.segmentKey,
          Field: field,
          [comparison[selectedIds[0]].scenario.name]: String(seg1[field]),
          [comparison[selectedIds[1]].scenario.name]: String(seg2[field]),
        });
      }
    }
  }

  if (diffs.length === 0) {
    return <p className="text-sm text-foreground-muted">No differences in assumptions</p>;
  }

  return <DataTable data={diffs} />;
}
