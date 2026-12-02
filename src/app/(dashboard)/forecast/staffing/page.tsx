"use client";

import { useState, useEffect, useCallback, useMemo, Fragment } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Save, Check, UserPlus, Users } from "lucide-react";
import { useScenarioStore } from "@/lib/forecast/scenario-store";
import { SetupGate } from "@/components/setup-gate";

interface StaffingPlan {
  roleKey: string;
  segmentKey: string;
  headcountByMonth: Record<string, number>;
}

interface Role { key: string; displayName: string; roleType: string; }
interface Segment { key: string; displayName: string; color?: string; }
interface PerfTarget {
  roleKey: string;
  segmentKey: string;
  dealsPerMonth: number;
  customersManaged: number | null;
}

function generateMonthColumns(startYear: number, months: number): string[] {
  const cols: string[] = [];
  for (let i = 0; i < months; i++) {
    const year = startYear + Math.floor(i / 12);
    const month = (i % 12) + 1;
    cols.push(`${year}-${String(month).padStart(2, "0")}`);
  }
  return cols;
}

function formatMonth(month: string): string {
  const [y, m] = month.split("-");
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${names[parseInt(m) - 1]} ${y.slice(2)}`;
}

function computeRunningTotal(
  hiringEvents: Record<string, number>,
  upToMonth: string,
  allMonths: string[]
): number {
  let total = 0;
  for (const m of allMonths) {
    total += hiringEvents[m] ?? 0;
    if (m === upToMonth) break;
  }
  return Math.max(0, total);
}

export default function StaffingPage() {
  const { activeScenarioId } = useScenarioStore();
  const [allStaffing, setAllStaffing] = useState<StaffingPlan[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [segments, setSegments] = useState<Segment[]>([]);
  const [perfTargets, setPerfTargets] = useState<PerfTarget[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [dirty, setDirty] = useState(false);

  const scenarioId = activeScenarioId;
  const monthColumns = generateMonthColumns(new Date().getFullYear(), 24);

  // Determine which segment rows to render per role card
  const editableSegments = useMemo(() => {
    if (segments.length === 0) return [{ key: "_all", displayName: "All Markets", color: undefined }];
    return segments.map((s) => ({ key: s.key, displayName: s.displayName, color: s.color }));
  }, [segments]);

  const loadData = useCallback(async () => {
    if (!scenarioId) return;
    setLoading(true);
    try {
      const [staffRes, roleRes, segRes, perfRes] = await Promise.all([
        fetch(`/api/forecast/scenarios/${scenarioId}/staffing`).then((r) => r.json()),
        fetch("/api/forecast/roles").then((r) => r.json()),
        fetch("/api/forecast/segments").then((r) => r.json()),
        fetch(`/api/forecast/scenarios/${scenarioId}/performance-targets`).then((r) => r.json()),
      ]);

      const rawPlans: StaffingPlan[] = staffRes.staffing || [];
      setAllStaffing(rawPlans);
      setRoles(roleRes.roles || []);
      setSegments(segRes.segments || []);
      setPerfTargets(perfRes.targets || []);
    } catch (e) {
      console.error("Failed to load staffing:", e);
    } finally {
      setLoading(false);
    }
  }, [scenarioId]);

  useEffect(() => { loadData(); }, [loadData]);

  const getDelta = (roleKey: string, segmentKey: string, month: string): number => {
    const plan = allStaffing.find((s) => s.roleKey === roleKey && s.segmentKey === segmentKey);
    return plan?.headcountByMonth[month] ?? 0;
  };

  const setDelta = (roleKey: string, segmentKey: string, month: string, value: number) => {
    setAllStaffing((prev) => {
      const idx = prev.findIndex(
        (s) => s.roleKey === roleKey && s.segmentKey === segmentKey
      );
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = {
          ...next[idx],
          headcountByMonth: { ...next[idx].headcountByMonth, [month]: value },
        };
        return next;
      }
      return [
        ...prev,
        { roleKey, segmentKey, headcountByMonth: { [month]: value } },
      ];
    });
    setDirty(true);
    setSaved(false);
  };

  const addHire = (roleKey: string, segmentKey: string) => {
    const plan = allStaffing.find((s) => s.roleKey === roleKey && s.segmentKey === segmentKey);
    const hc = plan?.headcountByMonth ?? {};
    const targetMonth = monthColumns.find((m) => !hc[m]) ?? monthColumns[0];
    setDelta(roleKey, segmentKey, targetMonth, (hc[targetMonth] ?? 0) + 1);
  };

  const save = async () => {
    if (!scenarioId) return;
    setSaving(true);
    try {
      // Strip zero deltas before saving
      const toSave = allStaffing
        .map((plan) => ({
          ...plan,
          headcountByMonth: Object.fromEntries(
            Object.entries(plan.headcountByMonth).filter(([, v]) => v !== 0)
          ),
        }))
        .filter((plan) => Object.keys(plan.headcountByMonth).length > 0);

      await fetch(`/api/forecast/scenarios/${scenarioId}/staffing`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ staffing: toSave }),
      });
      setSaved(true);
      setDirty(false);
    } catch (e) {
      console.error("Failed to save:", e);
    } finally {
      setSaving(false);
    }
  };

  if (!scenarioId) {
    return (
      <div className="flex flex-col items-center justify-center py-20">
        <p className="text-sm text-foreground-secondary">No scenario selected.</p>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <div className="animate-pulse text-sm text-foreground-muted">Loading staffing plans...</div>
      </div>
    );
  }

  if (roles.length === 0) {
    return (
      <Card>
        <CardContent className="py-4">
          <SetupGate
            icon={Users}
            title="The staffing planner needs at least one role and market segment before you can plan hires."
            description="Hiring plans are laid out per role and per market segment, and each role's capacity uses the deals-per-month and customers-managed targets defined for it. Add your roles and market segments on the Assumptions tab, then return here to plan hires by month."
            actionLabel="Set up roles and market segments"
            actionHref="/forecast/assumptions?mode=scenarios"
          />
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Staffing Planner</h1>
          <p className="text-sm text-foreground-secondary">
            Plan hires and terminations by role per market to drive forecasted revenue
          </p>
        </div>
        <div className="flex items-center gap-2">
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

      {/* Summary: total headcount across all roles and segments */}
      <div className="flex items-center gap-4 text-sm text-foreground-secondary">
        <span>
          {(() => {
            const lastMonth = monthColumns[monthColumns.length - 1];
            let total = 0;
            for (const plan of allStaffing) {
              total += computeRunningTotal(plan.headcountByMonth, lastMonth, monthColumns);
            }
            return `${total} total headcount by ${formatMonth(lastMonth)}`;
          })()}
        </span>
      </div>

      {roles.map((role) => (
        <Card key={role.key}>
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="text-base">{role.displayName}</CardTitle>
                <CardDescription>
                  Enter hires (+) and terminations (-) by month. Capacity below uses the{" "}
                  {role.roleType === "seller" ? "deals/mo" : "customers-managed"} target set on the
                  Assumptions tab.
                </CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b bg-background-secondary">
                    <th className="px-2 py-1.5 text-left font-medium text-foreground-secondary sticky left-0 bg-background-secondary min-w-[140px]">
                      Market
                    </th>
                    {monthColumns.map((month) => (
                      <th key={month} className="px-1 py-1.5 text-center font-medium text-foreground-muted min-w-[50px]">
                        {formatMonth(month)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {editableSegments.map((seg, segIdx) => {
                    const plan = allStaffing.find(
                      (s) => s.roleKey === role.key && s.segmentKey === seg.key
                    );
                    const hc = plan?.headcountByMonth ?? {};

                    return (
                      <Fragment key={seg.key}>
                        {/* Delta input row */}
                        <tr className={`border-b ${segIdx > 0 ? "border-t border-border/50" : ""}`}>
                          <td className="px-2 py-1 font-medium sticky left-0 bg-surface text-foreground-secondary">
                            <div className="flex items-center justify-between gap-1">
                              <span className="flex items-center gap-1.5">
                                {seg.color && (
                                  <span
                                    className="inline-block h-2 w-2 rounded-full flex-shrink-0"
                                    style={{ backgroundColor: seg.color }}
                                  />
                                )}
                                <span className="truncate">{seg.displayName}</span>
                              </span>
                              <button
                                onClick={() => addHire(role.key, seg.key)}
                                className="text-foreground-muted hover:text-accent transition-colors flex-shrink-0"
                                title={`Add hire for ${seg.displayName}`}
                              >
                                <UserPlus className="h-3 w-3" />
                              </button>
                            </div>
                          </td>
                          {monthColumns.map((month) => {
                            const val = getDelta(role.key, seg.key, month);
                            return (
                              <td key={month} className="px-0.5 py-0.5 text-center">
                                <input
                                  type="number"
                                  value={val === 0 ? "" : val}
                                  onChange={(e) => {
                                    const parsed = parseInt(e.target.value);
                                    setDelta(role.key, seg.key, month, isNaN(parsed) ? 0 : parsed);
                                  }}
                                  className={`w-10 text-center rounded border px-1 py-0.5 text-xs ${
                                    val > 0
                                      ? "border-accent-muted bg-accent-light text-accent font-medium"
                                      : val < 0
                                      ? "border-destructive/40 bg-destructive/10 text-destructive font-medium"
                                      : "border-border bg-transparent text-foreground-muted"
                                  } focus:border-accent focus:ring-1 focus:ring-ring`}
                                />
                              </td>
                            );
                          })}
                        </tr>
                        {/* Running Total row */}
                        <tr className="bg-background-secondary">
                          <td className="px-2 py-1 sticky left-0 bg-background-secondary text-foreground-muted text-[10px] pl-6">
                            Running Total
                          </td>
                          {monthColumns.map((month) => {
                            const total = computeRunningTotal(hc, month, monthColumns);
                            return (
                              <td key={month} className="px-1 py-0.5 text-center text-foreground-muted">
                                {total > 0 ? total : "\u2014"}
                              </td>
                            );
                          })}
                        </tr>
                        {/* Capacity row \u2014 headcount \u00d7 performance target from the Assumptions tab */}
                        <tr className="border-b border-border/50">
                          <td className="px-2 py-1 sticky left-0 bg-surface text-accent text-[10px] pl-6">
                            {role.roleType === "seller" ? "Deal Capacity" : "Customer Capacity"}
                          </td>
                          {monthColumns.map((month) => {
                            const headcount = computeRunningTotal(hc, month, monthColumns);
                            const target = perfTargets.find(
                              (t) => t.roleKey === role.key && t.segmentKey === seg.key
                            );
                            const rate =
                              role.roleType === "seller"
                                ? target?.dealsPerMonth ?? 0
                                : target?.customersManaged ?? 0;
                            const capacity = headcount * rate;
                            return (
                              <td key={month} className="px-1 py-0.5 text-center text-accent">
                                {capacity > 0 ? capacity.toFixed(1) : "\u2014"}
                              </td>
                            );
                          })}
                        </tr>
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

