"use client";

import { useState, useEffect, useCallback } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Save, Check, RotateCcw, Plus, Info } from "lucide-react";
import { useScenarioStore } from "@/lib/forecast/scenario-store";

interface Assumption {
  segmentKey: string;
  winRate: number;
  avgDealSize: number;
  avgARR: number;
  avgServiceRevenue: number;
  timeToClose: number;
  timeToCloseAdjusted: number;
  nrr: number;
}

interface Segment {
  key: string;
  displayName: string;
  color: string;
}

interface Role {
  key: string;
  displayName: string;
  roleType: string;
}

interface PerfTarget {
  roleKey: string;
  segmentKey: string;
  dealsPerMonth: number;
  customersManaged: number | null;
}

const ASSUMPTION_COLUMNS: ReadonlyArray<{
  key: string;
  label: string;
  format: "percent" | "currency" | "number";
  min: number;
  max?: number;
  step: number;
}> = [
  { key: "winRate", label: "Win Rate", format: "percent", min: 0, max: 1, step: 0.05 },
  { key: "avgDealSize", label: "Avg Deal Size", format: "currency", min: 0, step: 1000 },
  { key: "avgARR", label: "Avg ARR", format: "currency", min: 0, step: 1000 },
  { key: "avgServiceRevenue", label: "Avg Service Revenue", format: "currency", min: 0, step: 1000 },
  { key: "timeToClose", label: "Time to Close (mo)", format: "number", min: 1, step: 1 },
  { key: "timeToCloseAdjusted", label: "Adjusted Close (mo)", format: "number", min: 1, step: 1 },
  { key: "nrr", label: "Net Revenue Retention", format: "percent", min: 0, max: 2, step: 0.05 },
];


export default function AssumptionsPage() {
  const { activeScenarioId } = useScenarioStore();
  const [assumptions, setAssumptions] = useState<Assumption[]>([]);
  const [segments, setSegments] = useState<Segment[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [perfTargets, setPerfTargets] = useState<PerfTarget[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [dirty, setDirty] = useState(false);

  // Global contracted NRR setting
  const [contractedNrr, setContractedNrr] = useState<number>(100);
  const [savingNrr, setSavingNrr] = useState(false);

  const scenarioId = activeScenarioId;

  const loadData = useCallback(async () => {
    if (!scenarioId) return;
    setLoading(true);
    try {
      const [aRes, sRes, rRes, pRes, nrrRes] = await Promise.all([
        fetch(`/api/forecast/scenarios/${scenarioId}/assumptions`).then((r) => r.json()),
        fetch("/api/forecast/segments").then((r) => r.json()),
        fetch("/api/forecast/roles").then((r) => r.json()),
        fetch(`/api/forecast/scenarios/${scenarioId}/performance-targets`).then((r) => r.json()),
        fetch("/api/forecast/contracted-nrr").then((r) => r.json()),
      ]);
      setAssumptions(aRes.assumptions || []);
      setSegments(sRes.segments || []);
      setRoles(rRes.roles || []);
      setPerfTargets(pRes.targets || []);
      setContractedNrr(Math.round((nrrRes.nrr ?? 1.0) * 100));
    } catch (e) {
      console.error("Failed to load assumptions:", e);
    } finally {
      setLoading(false);
    }
  }, [scenarioId]);

  useEffect(() => { loadData(); }, [loadData]);

  const updateAssumption = (segmentKey: string, field: string, value: number) => {
    setAssumptions((prev) =>
      prev.map((a) => (a.segmentKey === segmentKey ? { ...a, [field]: value } : a))
    );
    setDirty(true);
    setSaved(false);
  };

  const updatePerfTarget = (
    roleKey: string,
    segmentKey: string,
    field: "dealsPerMonth" | "customersManaged",
    value: number
  ) => {
    setPerfTargets((prev) => {
      const idx = prev.findIndex((t) => t.roleKey === roleKey && t.segmentKey === segmentKey);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], [field]: value };
        return next;
      }
      return [
        ...prev,
        {
          roleKey,
          segmentKey,
          dealsPerMonth: field === "dealsPerMonth" ? value : 0,
          customersManaged: field === "customersManaged" ? value : null,
        },
      ];
    });
    setDirty(true);
    setSaved(false);
  };

  const save = async () => {
    if (!scenarioId) return;
    setSaving(true);
    try {
      await Promise.all([
        fetch(`/api/forecast/scenarios/${scenarioId}/assumptions`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ assumptions }),
        }),
        fetch(`/api/forecast/scenarios/${scenarioId}/performance-targets`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ targets: perfTargets }),
        }),
      ]);
      setSaved(true);
      setDirty(false);
    } catch (e) {
      console.error("Failed to save:", e);
    } finally {
      setSaving(false);
    }
  };

  const saveContractedNrr = async (value: number) => {
    setSavingNrr(true);
    try {
      await fetch("/api/forecast/contracted-nrr", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nrr: value / 100 }),
      });
    } catch (e) {
      console.error("Failed to save contracted NRR:", e);
    } finally {
      setSavingNrr(false);
    }
  };

  const resetDefaults = () => {
    setAssumptions((prev) =>
      prev.map((a) => ({
        ...a,
        winRate: 0.3,
        avgDealSize: 90000,
        avgARR: 75000,
        avgServiceRevenue: 15000,
        timeToClose: 12,
        timeToCloseAdjusted: 14,
        nrr: 1.0,
      }))
    );
    setDirty(true);
    setSaved(false);
  };

  if (!scenarioId) {
    return (
      <div className="flex flex-col items-center justify-center py-20">
        <p className="text-sm text-foreground-secondary">No scenario selected. Create one first.</p>
        <Button className="mt-4" onClick={() => window.location.href = "/forecast"}>
          Go to Forecast
        </Button>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <div className="animate-pulse text-sm text-foreground-muted">Loading assumptions...</div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Assumptions</h1>
          <p className="text-sm text-foreground-secondary">
            Set market assumptions and role performance targets for this scenario
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" onClick={resetDefaults} className="gap-2">
            <RotateCcw className="h-4 w-4" />
            Reset Defaults
          </Button>
          <Button onClick={save} disabled={saving || !dirty} className="gap-2">
            {saving ? (
              <div className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
            ) : saved ? (
              <Check className="h-4 w-4" />
            ) : (
              <Save className="h-4 w-4" />
            )}
            {saved ? "Saved" : "Save"}
          </Button>
        </div>
      </div>

      {segments.length === 0 && (
        <Card className="border-accent-muted bg-accent-light/40">
          <CardContent className="py-4">
            <div className="flex items-start gap-3">
              <Info className="h-5 w-5 shrink-0 text-accent mt-0.5" />
              <div className="space-y-1.5 text-sm">
                <p className="font-medium text-foreground">
                  Start by adding the market segments this scenario should forecast.
                </p>
                <p className="text-foreground-secondary">
                  Assumptions drive every projection in this scenario: win rates, average deal
                  sizes, time to close, and net revenue retention determine the pipeline,
                  bookings, and cash numbers on the other forecast tabs. Each market segment
                  carries its own set of these assumptions and its own role performance targets.
                </p>
                <p className="text-foreground-secondary">
                  Use the &ldquo;Add Market&rdquo; button below to create your first segment (for
                  example, North America, EMEA, or APAC). Once a segment exists, its assumption
                  row and performance targets become editable.
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Market Segment Management */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base text-foreground">Market Segments</CardTitle>
          <CardDescription>
            Add or remove market segments. Each segment gets its own set of assumptions.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap items-center gap-2">
            {segments.map((s) => (
              <div
                key={s.key}
                className="flex items-center gap-1.5 rounded-full border border-border bg-background-secondary px-3 py-1 text-xs font-medium text-foreground-secondary"
              >
                <div
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: s.color || "#6366f1" }}
                />
                {s.displayName}
                <button
                  onClick={async () => {
                    if (!confirm(`Remove "${s.displayName}" market? This will delete its assumptions.`)) return;
                    const res = await fetch(`/api/forecast/segments/${s.key}`, { method: "DELETE" });
                    if (!res.ok) {
                      let reason = "The market could not be removed. Please try again.";
                      try {
                        const body = await res.json();
                        if (typeof body?.error === "string") reason = body.error;
                      } catch {
                        // Non-JSON error body: keep the generic sentence.
                      }
                      alert(reason);
                      return;
                    }
                    loadData();
                  }}
                  className="ml-1 text-foreground-muted hover:text-danger"
                >
                  ×
                </button>
              </div>
            ))}
            <button
              onClick={async () => {
                const name = prompt("New market name (e.g., EMEA, APAC, LATAM):");
                if (!name) return;
                const key = name.toLowerCase().replace(/[^a-z0-9]+/g, "_");
                await fetch("/api/forecast/segments", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ key, displayName: name }),
                });
                loadData();
              }}
              className="flex items-center gap-1 rounded-full border border-dashed border-border px-3 py-1 text-xs text-foreground-secondary hover:border-accent focus:border-accent hover:text-accent transition-colors"
            >
              <Plus className="h-3 w-3" /> Add Market
            </button>
          </div>
        </CardContent>
      </Card>

      {/* Market Assumptions Grid */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base text-foreground">Market Assumptions</CardTitle>
          <CardDescription>
            Performance assumptions by market segment — these drive pipeline and forecasted revenue calculations
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-background-secondary">
                  <th className="px-3 py-2 text-left font-medium text-foreground-secondary sticky left-0 bg-background-secondary">
                    Market
                  </th>
                  {ASSUMPTION_COLUMNS.map((col) => (
                    <th key={col.key} className="px-3 py-2 text-right font-medium text-foreground-secondary whitespace-nowrap">
                      {col.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {assumptions.map((a) => {
                  const segment = segments.find((s) => s.key === a.segmentKey);
                  return (
                    <tr key={a.segmentKey} className="border-b last:border-0 hover:bg-surface-hover">
                      <td className="px-3 py-2 font-medium text-foreground sticky left-0 bg-surface">
                        <div className="flex items-center gap-2">
                          <div
                            className="h-3 w-3 rounded-full shrink-0"
                            style={{ backgroundColor: segment?.color || "#6366f1" }}
                          />
                          {segment?.displayName || a.segmentKey}
                        </div>
                      </td>
                      {ASSUMPTION_COLUMNS.map((col) => (
                        <td key={col.key} className="px-3 py-1 text-right">
                          <input
                            type="number"
                            value={col.format === "percent" ? (a[col.key as keyof Assumption] as number) * 100 : a[col.key as keyof Assumption] as number}
                            onChange={(e) => {
                              let val = Number(e.target.value);
                              if (col.format === "percent") val = val / 100;
                              updateAssumption(a.segmentKey, col.key, val);
                            }}
                            min={col.min !== undefined ? (col.format === "percent" ? col.min * 100 : col.min) : undefined}
                            max={col.max !== undefined ? (col.format === "percent" ? col.max * 100 : col.max) : undefined}
                            step={col.format === "percent" ? (col.step ?? 0.05) * 100 : col.step}
                            className="w-24 text-right rounded border border-border px-2 py-1 text-sm text-foreground focus:border-accent focus:ring-1 focus:ring-ring bg-transparent"
                          />
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* Performance Targets Grid */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base text-foreground">Performance Targets</CardTitle>
          <CardDescription>
            Role productivity by market — sellers drive new deals per month for the &ldquo;Forecasted&rdquo;
            revenue layer, support roles (e.g. Customer Success) carry a customers-managed capacity target
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-background-secondary">
                  <th className="px-3 py-2 text-left font-medium text-foreground-secondary sticky left-0 bg-background-secondary">
                    Market
                  </th>
                  {roles.map((role) => (
                    <th key={role.key} className="px-3 py-2 text-right font-medium text-foreground-secondary whitespace-nowrap">
                      {role.displayName}
                      <span className="ml-1 text-[10px] font-normal text-foreground-muted">
                        {role.roleType === "seller" ? "(deals/mo)" : "(customers managed)"}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {segments.map((segment) => (
                  <tr key={segment.key} className="border-b last:border-0 hover:bg-surface-hover">
                    <td className="px-3 py-2 font-medium text-foreground sticky left-0 bg-surface">
                      <div className="flex items-center gap-2">
                        <div
                          className="h-3 w-3 rounded-full shrink-0"
                          style={{ backgroundColor: segment.color }}
                        />
                        {segment.displayName}
                      </div>
                    </td>
                    {roles.map((role) => {
                      const target = perfTargets.find(
                        (t) => t.roleKey === role.key && t.segmentKey === segment.key
                      );
                      const isSeller = role.roleType === "seller";
                      return (
                        <td key={role.key} className="px-3 py-1 text-right">
                          <input
                            type="number"
                            value={
                              isSeller
                                ? target?.dealsPerMonth ?? 0
                                : target?.customersManaged ?? 0
                            }
                            onChange={(e) =>
                              updatePerfTarget(
                                role.key,
                                segment.key,
                                isSeller ? "dealsPerMonth" : "customersManaged",
                                Number(e.target.value)
                              )
                            }
                            min={0}
                            step={1}
                            className="w-20 text-right rounded border border-border px-2 py-1 text-sm text-foreground focus:border-accent focus:ring-1 focus:ring-ring bg-transparent"
                          />
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* Subscription Renewal Settings */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base text-foreground">Subscription Renewal Settings</CardTitle>
          <CardDescription>
            Control how existing customer subscriptions project forward in the forecast. All active subscriptions renew indefinitely — the renewal growth rate adjusts the renewal amount each cycle.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex items-end gap-6">
            <div className="space-y-1.5">
              <label className="text-sm font-medium text-foreground">
                Renewal Growth Rate
              </label>
              <p className="text-xs text-foreground-muted">
                Applied each renewal cycle to project contracted ARR. 100% = flat renewal, 105% = 5% growth per term, 90% = 10% contraction.
              </p>
              <div className="flex items-center gap-2 mt-2">
                <input
                  type="number"
                  min={0}
                  max={200}
                  step={1}
                  value={contractedNrr}
                  onChange={(e) => setContractedNrr(Number(e.target.value))}
                  className="w-24 rounded border border-border px-3 py-1.5 text-sm text-foreground text-right focus:border-accent focus:ring-1 focus:ring-ring bg-transparent tabular-nums"
                />
                <span className="text-sm text-foreground-secondary">%</span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => saveContractedNrr(contractedNrr)}
                  disabled={savingNrr}
                  className="gap-2"
                >
                  {savingNrr ? (
                    <div className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  Save
                </Button>
              </div>
            </div>
            <div className="flex items-start gap-2 text-xs text-foreground-muted pb-1">
              <Info className="h-3.5 w-3.5 shrink-0 mt-0.5" />
              <span>Re-run the forecast after changing this setting to see updated projections.</span>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Notes */}
      <Card>
        <CardContent className="py-4">
          <div className="flex items-start gap-2 text-xs text-foreground-secondary">
            <Info className="h-4 w-4 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p>Service revenue is recognized at signing (lump sum in close month)</p>
              <p>Software revenue is the ARR for the deal, spread monthly over the contract term</p>
              <p>Subscription NRR above is a global setting; per-segment NRR in the table above applies to pipeline projections</p>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
