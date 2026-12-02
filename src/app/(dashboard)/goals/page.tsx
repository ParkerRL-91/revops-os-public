"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Plus, Target, RefreshCw, TrendingUp, DollarSign, BarChart3, ChevronRight } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { DrillDownPanel } from "@/components/dashboard/drill-down-panel";
import type { DrillDownEvent } from "@/lib/dashboard/drill-down";
import { buildGoalDrillDownEvent } from "@/lib/goals/drill-down";
import { useCrmQuery } from "@/hooks/use-crm-query";
import { useOrgSettings } from "@/hooks/use-org-settings";
import { useOwnerMap } from "@/hooks/use-owner-map";
import { getFiscalYear, getFiscalQuarter } from "@/lib/fiscal";
import { fetchJson } from "@/lib/fetch-json";

interface Goal {
  id: string;
  name: string;
  type: string;
  targetValue: number;
  periodType: string;
  periodStart: string;
  periodEnd: string;
  ownerId: string | null;
  createdAt: string;
}

interface GoalProgress {
  goalId: string;
  currentValue: number;
  targetValue: number;
  percentage: number;
}

const currencyFormatter = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

const numberFormatter = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 0,
});

function formatValue(value: number, type: string) {
  if (type === "revenue" || type === "pipeline") {
    return currencyFormatter.format(value);
  }
  return numberFormatter.format(value);
}

const GOAL_TYPE_LABELS: Record<string, string> = {
  revenue: "Revenue",
  pipeline: "Pipeline",
  activity: "New Deals Created",
  meetings: "New Contacts Created",
};

function goalTypeLabel(type: string): string {
  return GOAL_TYPE_LABELS[type] ?? type;
}

function progressBarColor(percentage: number) {
  if (percentage >= 100) return "bg-green-500";
  if (percentage >= 50) return "bg-accent-light0";
  return "bg-amber-500";
}

function toDateString(d: Date): string {
  return d.toISOString().split("T")[0];
}

interface FiscalPreset {
  key: string;
  label: string;
  getRange: (fiscalMonth: number) => { from: Date; to: Date };
}

function buildFiscalPresets(): FiscalPreset[] {
  return [
    {
      key: "this_fiscal_year",
      label: "This Fiscal Year",
      getRange: (fm) => getFiscalYear(new Date(), fm),
    },
    {
      key: "last_fiscal_year",
      label: "Last Fiscal Year",
      getRange: (fm) => {
        const fy = getFiscalYear(new Date(), fm);
        return getFiscalYear(new Date(fy.from.getTime() - 1), fm);
      },
    },
    {
      key: "next_fiscal_year",
      label: "Next Fiscal Year",
      getRange: (fm) => {
        const fy = getFiscalYear(new Date(), fm);
        return getFiscalYear(new Date(fy.to.getTime() + 86400000), fm);
      },
    },
    {
      key: "this_fiscal_quarter",
      label: "This Fiscal Quarter",
      getRange: (fm) => {
        const fq = getFiscalQuarter(new Date(), fm);
        return { from: fq.from, to: fq.to };
      },
    },
    {
      key: "next_fiscal_quarter",
      label: "Next Fiscal Quarter",
      getRange: (fm) => {
        const fq = getFiscalQuarter(new Date(), fm);
        const nextQStart = new Date(fq.to.getTime() + 86400000);
        const next = getFiscalQuarter(nextQStart, fm);
        return { from: next.from, to: next.to };
      },
    },
    {
      key: "last_fiscal_quarter",
      label: "Last Fiscal Quarter",
      getRange: (fm) => {
        const fq = getFiscalQuarter(new Date(), fm);
        const prevQEnd = new Date(fq.from.getTime() - 1);
        const prev = getFiscalQuarter(prevQEnd, fm);
        return { from: prev.from, to: prev.to };
      },
    },
  ];
}

export default function GoalsPage() {
  const orgSettings = useOrgSettings();
  const fiscalMonth = orgSettings.fiscalYearStartMonth;
  const fiscalPresets = useMemo(() => buildFiscalPresets(), []);
  const { ownerOptions, resolveOwner } = useOwnerMap();

  const [showForm, setShowForm] = useState(false);
  const [goals, setGoals] = useState<Goal[]>([]);
  const [progress, setProgress] = useState<GoalProgress[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [drillDown, setDrillDown] = useState<DrillDownEvent | null>(null);

  // Form state
  const [name, setName] = useState("");
  const [type, setType] = useState("revenue");
  const [targetValue, setTargetValue] = useState("");
  const [periodType, setPeriodType] = useState("quarterly");
  const [periodStart, setPeriodStart] = useState("");
  const [periodEnd, setPeriodEnd] = useState("");
  const [selectedPreset, setSelectedPreset] = useState("");
  const [ownerId, setOwnerId] = useState("");

  // When a fiscal preset is selected, auto-fill period dates
  const handlePresetChange = (presetKey: string) => {
    setSelectedPreset(presetKey);
    if (!presetKey) return;
    const preset = fiscalPresets.find((p) => p.key === presetKey);
    if (preset) {
      const range = preset.getRange(fiscalMonth);
      setPeriodStart(toDateString(range.from));
      setPeriodEnd(toDateString(range.to));
      // Set period type based on preset
      if (presetKey.includes("quarter")) setPeriodType("quarterly");
      else if (presetKey.includes("year")) setPeriodType("annual");
    }
  };

  // Scope pipeline coverage to the first revenue goal's period (or current FQ if none)
  const coveragePeriod = useMemo(() => {
    const revenueGoal = goals.find((g) => g.type === "revenue" && g.periodStart && g.periodEnd);
    if (revenueGoal) {
      return {
        from: revenueGoal.periodStart,
        to: revenueGoal.periodEnd,
        label: `${new Date(revenueGoal.periodStart).toLocaleDateString()} – ${new Date(revenueGoal.periodEnd).toLocaleDateString()}`,
      };
    }
    // Default to current fiscal quarter
    const fq = getFiscalQuarter(new Date(), fiscalMonth);
    return {
      from: toDateString(fq.from),
      to: toDateString(fq.to),
      label: `FQ${fq.quarter} (${toDateString(fq.from)} – ${toDateString(fq.to)})`,
    };
  }, [goals, fiscalMonth]);

  // Pipeline coverage scoped to the coverage period
  const { data: pipelineData, loading: pipelineLoading } = useCrmQuery("deals", {
    groupBy: "dealstage",
    aggregation: "sum:amount",
    advancedFilters: [
      {
        field: "hs_is_closed",
        op: "neq",
        value: "true",
      },
      {
        field: "closedate",
        op: "date_gte",
        value: coveragePeriod.from,
      },
      {
        field: "closedate",
        op: "date_lte",
        value: coveragePeriod.to,
      },
    ],
  });

  const fetchGoals = useCallback(() => {
    setLoading(true);
    setLoadError(false);
    Promise.all([
      fetchJson<{ goals?: Goal[] }>("/api/goals"),
      fetchJson<{ progress?: GoalProgress[] }>("/api/goals/progress"),
    ])
      .then(([goalsData, progressData]) => {
        setGoals(goalsData.goals || []);
        setProgress(progressData.progress || []);
      })
      .catch(() => {
        setGoals([]);
        setProgress([]);
        setLoadError(true);
      })
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    fetchGoals();
  }, [fetchGoals]);

  function getProgress(goalId: string): GoalProgress | undefined {
    return progress.find((p) => p.goalId === goalId);
  }

  // Pipeline coverage calculations — now scoped to period
  const openPipelineTotal = (pipelineData ?? [])
    .reduce((sum, row) => sum + Number(row.value ?? 0), 0);

  const totalQuota = goals
    .filter((g) => g.type === "revenue")
    .reduce((sum, g) => sum + Number(g.targetValue), 0);

  const coverageRatio = totalQuota > 0 ? openPipelineTotal / totalQuota : 0;

  function coverageBadge() {
    if (coverageRatio >= 3) {
      return <Badge className="bg-success-muted text-success hover:bg-success-muted">Healthy (3x+)</Badge>;
    }
    if (coverageRatio >= 1) {
      return <Badge className="bg-warning-muted text-warning hover:bg-warning-muted">At Risk (1-3x)</Badge>;
    }
    return <Badge className="bg-danger-muted text-danger hover:bg-danger-muted">Low Coverage (&lt;1x)</Badge>;
  }

  async function handleSave() {
    if (!name || !targetValue) return;
    setSaving(true);
    try {
      const res = await fetch("/api/goals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          type,
          targetValue: Number(targetValue),
          periodType,
          periodStart: periodStart || undefined,
          periodEnd: periodEnd || undefined,
          ownerId: ownerId || undefined,
        }),
      });
      if (res.ok) {
        setShowForm(false);
        setName("");
        setType("revenue");
        setTargetValue("");
        setPeriodType("quarterly");
        setPeriodStart("");
        setPeriodEnd("");
        setSelectedPreset("");
        setOwnerId("");
        fetchGoals();
      }
    } catch {
      // silent
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">
            Goals & Tracking
          </h1>
          <p className="text-sm text-foreground-secondary">
            Quota setting, progress gauges, and historical attainment — click a
            goal to see the records behind its progress
          </p>
        </div>
        <Button
          onClick={() => setShowForm(!showForm)}
          className="gap-2"
        >
          <Plus className="h-4 w-4" /> Set Goal
        </Button>
      </div>

      {showForm && (
        <Card className="border-accent-muted">
          <CardHeader>
            <CardTitle>New Goal</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-4 gap-4">
              <div>
                <label className="text-sm font-medium text-foreground-secondary">
                  Goal Name
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
                  placeholder="Q2 Revenue Target"
                />
              </div>
              <div>
                <label className="text-sm font-medium text-foreground-secondary">
                  Type
                </label>
                <select
                  value={type}
                  onChange={(e) => setType(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
                >
                  <option value="revenue">Revenue</option>
                  <option value="pipeline">Pipeline</option>
                  <option value="activity">New Deals Created</option>
                  <option value="meetings">New Contacts Created</option>
                </select>
              </div>
              <div>
                <label className="text-sm font-medium text-foreground-secondary">
                  Target Value
                </label>
                <input
                  type="number"
                  value={targetValue}
                  onChange={(e) => setTargetValue(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
                  placeholder="1000000"
                />
              </div>
              <div>
                <label className="text-sm font-medium text-foreground-secondary">
                  Owner
                </label>
                <select
                  value={ownerId}
                  onChange={(e) => setOwnerId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
                >
                  <option value="">Team (all reps)</option>
                  {ownerOptions.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="grid grid-cols-4 gap-4">
              <div>
                <label className="text-sm font-medium text-foreground-secondary">
                  Fiscal Period Preset
                </label>
                <select
                  value={selectedPreset}
                  onChange={(e) => handlePresetChange(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
                >
                  <option value="">Custom dates...</option>
                  {fiscalPresets.map((p) => (
                    <option key={p.key} value={p.key}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-sm font-medium text-foreground-secondary">
                  Period Type
                </label>
                <select
                  value={periodType}
                  onChange={(e) => setPeriodType(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
                >
                  <option value="monthly">Monthly</option>
                  <option value="quarterly">Quarterly</option>
                  <option value="annual">Annual</option>
                </select>
              </div>
              <div>
                <label className="text-sm font-medium text-foreground-secondary">
                  Start
                </label>
                <input
                  type="date"
                  value={periodStart}
                  onChange={(e) => {
                    setPeriodStart(e.target.value);
                    setSelectedPreset("");
                  }}
                  className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="text-sm font-medium text-foreground-secondary">
                  End
                </label>
                <input
                  type="date"
                  value={periodEnd}
                  onChange={(e) => {
                    setPeriodEnd(e.target.value);
                    setSelectedPreset("");
                  }}
                  className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
                />
              </div>
            </div>
            <div className="flex gap-2">
              <Button onClick={handleSave} disabled={saving || !name || !targetValue}>
                {saving ? (
                  <>
                    <RefreshCw className="h-4 w-4 animate-spin mr-1" />
                    Saving...
                  </>
                ) : (
                  "Save Goal"
                )}
              </Button>
              <Button variant="ghost" onClick={() => setShowForm(false)}>
                Cancel
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {loading ? (
        <Card>
          <CardContent className="flex items-center justify-center py-16">
            <div className="animate-pulse text-sm text-foreground-muted">
              Loading goals...
            </div>
          </CardContent>
        </Card>
      ) : loadError ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center gap-3 py-16 text-center">
            <p className="text-sm text-danger max-w-md">We couldn&apos;t load your goals. Retry, and if this keeps happening confirm HubSpot is connected and a sync has completed.</p>
            <Button variant="outline" size="sm" onClick={fetchGoals}>Retry</Button>
          </CardContent>
        </Card>
      ) : goals.length === 0 ? (
        <EmptyState
          title="No goals yet"
          description="Set your first revenue quota or activity goal to start tracking team performance."
        />
      ) : (
        <div className="grid gap-4">
          {goals.map((goal) => {
            const gp = getProgress(goal.id);
            const pct = gp?.percentage ?? 0;
            const currentValue = gp?.currentValue ?? 0;
            const barColor = progressBarColor(pct);
            const cappedWidth = Math.min(pct, 100);

            return (
              <Card key={goal.id}>
                <button
                  type="button"
                  onClick={() => setDrillDown(buildGoalDrillDownEvent(goal))}
                  className="w-full text-left"
                  title="View the records behind this goal"
                >
                <CardContent className="flex items-center justify-between p-5 transition-colors hover:bg-surface-hover rounded-xl">
                  <div className="flex items-center gap-4">
                    <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-accent-light">
                      <Target className="h-5 w-5 text-accent" />
                    </div>
                    <div>
                      <p className="text-sm font-semibold text-foreground">
                        {goal.name}
                      </p>
                      <p className="text-xs text-foreground-secondary">
                        {goal.periodType} &middot;{" "}
                        {goal.periodStart
                          ? new Date(goal.periodStart).toLocaleDateString()
                          : ""}{" "}
                        &ndash;{" "}
                        {goal.periodEnd
                          ? new Date(goal.periodEnd).toLocaleDateString()
                          : ""}
                        {" "}&middot;{" "}
                        {goal.ownerId ? resolveOwner(goal.ownerId) : "Team (all reps)"}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-4">
                    <div className="text-right">
                      <p className="text-sm font-medium text-foreground-secondary">
                        {formatValue(currentValue, goal.type)}{" "}
                        <span className="text-foreground-muted">/</span>{" "}
                        {formatValue(goal.targetValue, goal.type)}
                      </p>
                      <Badge variant="secondary" className="text-[10px]">
                        {goalTypeLabel(goal.type)}
                      </Badge>
                    </div>
                    <div className="w-32">
                      <div className="flex items-center justify-between text-[10px] text-foreground-secondary mb-1">
                        <span>Progress</span>
                        <span>{pct}%</span>
                      </div>
                      <div className="h-2 w-full rounded-full bg-background-tertiary">
                        <div
                          className={`h-2 rounded-full ${barColor} transition-all`}
                          style={{ width: `${cappedWidth}%` }}
                        />
                      </div>
                    </div>
                    <ChevronRight className="h-4 w-4 text-foreground-muted" />
                  </div>
                </CardContent>
                </button>
              </Card>
            );
          })}
        </div>
      )}

      {/* Pipeline Coverage Section — scoped to period */}
      {!loading && goals.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <TrendingUp className="h-5 w-5 text-accent" />
              Pipeline Coverage
              <span className="text-xs font-normal text-foreground-secondary ml-2">
                for {coveragePeriod.label}
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent>
            {pipelineLoading ? (
              <div className="animate-pulse text-sm text-foreground-muted py-4 text-center">
                Calculating coverage...
              </div>
            ) : (
              <div className="grid grid-cols-3 gap-4">
                <Card className="border border-border">
                  <CardContent className="p-4">
                    <div className="flex items-center gap-2 mb-1">
                      <DollarSign className="h-4 w-4 text-foreground-muted" />
                      <p className="text-xs font-medium text-foreground-secondary">
                        Open Pipeline (in period)
                      </p>
                    </div>
                    <p className="text-xl font-bold text-foreground">
                      {currencyFormatter.format(openPipelineTotal)}
                    </p>
                  </CardContent>
                </Card>

                <Card className="border border-border">
                  <CardContent className="p-4">
                    <div className="flex items-center gap-2 mb-1">
                      <Target className="h-4 w-4 text-foreground-muted" />
                      <p className="text-xs font-medium text-foreground-secondary">
                        Total Quota
                      </p>
                    </div>
                    <p className="text-xl font-bold text-foreground">
                      {currencyFormatter.format(totalQuota)}
                    </p>
                  </CardContent>
                </Card>

                <Card className="border border-border">
                  <CardContent className="p-4">
                    <div className="flex items-center gap-2 mb-1">
                      <BarChart3 className="h-4 w-4 text-foreground-muted" />
                      <p className="text-xs font-medium text-foreground-secondary">
                        Coverage Ratio
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <p className="text-xl font-bold text-foreground">
                        {coverageRatio.toFixed(1)}x
                      </p>
                      {coverageBadge()}
                    </div>
                  </CardContent>
                </Card>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <DrillDownPanel event={drillDown} onClose={() => setDrillDown(null)} />
    </div>
  );
}
