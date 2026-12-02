"use client";

import { useState, useEffect, useCallback } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { useScenarioStore } from "@/lib/forecast/scenario-store";
import { fetchJson } from "@/lib/fetch-json";
import {
  SCENARIO_SETUP_STEPS,
  mergeTargets,
  nameProblems,
  targetsForNewMarket,
  targetsForNewRole,
  uniqueKey,
} from "@/lib/forecast/scenario-setup";
import type { PerformanceTarget, ScenarioSetupState } from "@/lib/forecast/scenario-setup";
import {
  X,
  ArrowRight,
  ArrowLeft,
  Check,
  FlaskConical,
  RefreshCw,
  BarChart3,
  Sparkles,
  Plus,
} from "lucide-react";

// Steps are driven off the shared backbone; index N ↔ SCENARIO_SETUP_STEPS[N].
const STEP_CREATE = 0;
const STEP_ASSUMPTIONS = 1;
const STEP_STAFFING = 2;
const STEP_COMPUTE = 3;
const STEP_DONE = 4;

// Staffing is stored as hiring deltas by month; the running total at the first
// month of the planning window IS the "current headcount". Matches the Staffing
// tab's window start (generateMonthColumns(currentYear, 24)).
function firstPlanningMonth(): string {
  return `${new Date().getFullYear()}-01`;
}

interface AssumptionRow {
  segmentKey: string;
  winRate: number;
  avgDealSize: number;
  avgARR: number;
  avgServiceRevenue: number;
  timeToClose: number;
  timeToCloseAdjusted: number;
  nrr: number;
}
// Full records, because the bulk segment and role routes replace every row: a rename must send back
// each field it does not change (a role's ramp schedule and monthly cost, a market's color and order).
interface Segment { key: string; displayName: string; color?: string; sortOrder?: number; [field: string]: unknown }
interface Role { key: string; displayName: string; roleType: string; sortOrder?: number; [field: string]: unknown }
// Rows added in the guide carry a temporary key until saved; the saved key never changes afterwards.
const NEW_PREFIX = "__new_";
const isNew = (key: string) => key.startsWith(NEW_PREFIX);
interface NewRole { key: string; name: string; roleType: "seller" | "support"; dealsPerMonth: number }

// The values the assumptions route stores when a field is not sent.
const DEFAULT_ASSUMPTION = { winRate: 0.3, avgDealSize: 90000, avgARR: 75000, avgServiceRevenue: 15000, timeToClose: 12, timeToCloseAdjusted: 14, nrr: 1 };

async function send<T = unknown>(url: string, method: string, body: unknown): Promise<T> {
  const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
  if (!res.ok) throw new Error(data?.error || `The save failed (HTTP ${res.status}).`);
  return data as T;
}
interface StaffingPlan { roleKey: string; segmentKey: string; headcountByMonth: Record<string, number> }
interface TotalOutput { periodMonth: string; segmentKey: string; revenueTotal?: number }

function formatCurrency(n: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);
}

export function ScenarioSetupWizard() {
  const router = useRouter();
  const {
    scenarios,
    activeScenarioId,
    setupWizardOpen,
    setupWizardCreateNew,
    createScenario,
    fetchScenarios,
    closeSetupWizard,
  } = useScenarioStore();

  const [stepIndex, setStepIndex] = useState(STEP_CREATE);
  const [workingId, setWorkingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadTick, setLoadTick] = useState(0);

  // Create step
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");

  // Assumptions step
  const [segments, setSegments] = useState<Segment[]>([]);
  const [assumptions, setAssumptions] = useState<AssumptionRow[]>([]);
  // Market names as edited in the guide, by key (temporary keys for markets added here).
  const [marketNames, setMarketNames] = useState<Record<string, string>>({});
  const [newCount, setNewCount] = useState(0);

  // Staffing step
  const [roles, setRoles] = useState<Role[]>([]);
  const [roleNames, setRoleNames] = useState<Record<string, string>>({});
  const [newRoles, setNewRoles] = useState<NewRole[]>([]);
  const [existingStaffing, setExistingStaffing] = useState<StaffingPlan[]>([]);
  const [headcount, setHeadcount] = useState<Record<string, Record<string, number>>>({});

  // Compute step
  const [revenue12mo, setRevenue12mo] = useState<number | null>(null);

  const activeScenario = scenarios.find((s) => s.id === (workingId ?? activeScenarioId));
  const activeScenarioCount = scenarios.filter((s) => s.status !== "archived").length;

  // Initialize the wizard whenever it opens: resume the active scenario at its
  // first incomplete step, or start on Create for a brand-new scenario.
  useEffect(() => {
    if (!setupWizardOpen) return;
    setError(null);
    setLoadError(null);
    setName("");
    setDescription("");
    if (setupWizardCreateNew || !activeScenarioId) {
      setWorkingId(null);
      setStepIndex(STEP_CREATE);
      return;
    }
    setWorkingId(activeScenarioId);
    fetchJson<{ setup: ScenarioSetupState }>(`/api/forecast/scenarios/${activeScenarioId}/setup`)
      .then((d) => {
        const n = d.setup.currentStepKey ? d.setup.currentStepNumber - 1 : STEP_DONE;
        setStepIndex(Math.min(Math.max(n, STEP_CREATE), STEP_DONE));
      })
      .catch(() => {
        setStepIndex(STEP_ASSUMPTIONS);
        setLoadError("Could not load this scenario's setup progress, so the wizard opened at Assumptions.");
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setupWizardOpen, loadTick]);

  // Close on Escape.
  useEffect(() => {
    if (!setupWizardOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeSetupWizard();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setupWizardOpen, closeSetupWizard]);

  const loadAssumptions = useCallback(async (id: string) => {
    const [aRes, sRes] = await Promise.all([
      fetchJson<{ assumptions: AssumptionRow[] }>(`/api/forecast/scenarios/${id}/assumptions`),
      fetchJson<{ segments: Segment[] }>(`/api/forecast/segments`),
    ]);
    setAssumptions(aRes.assumptions || []);
    setSegments(sRes.segments || []);
    setMarketNames(Object.fromEntries((sRes.segments || []).map((seg) => [seg.key, seg.displayName])));
  }, []);

  const loadStaffing = useCallback(async (id: string) => {
    const first = firstPlanningMonth();
    const [stRes, rRes, sRes] = await Promise.all([
      fetchJson<{ staffing: StaffingPlan[] }>(`/api/forecast/scenarios/${id}/staffing`),
      fetchJson<{ roles: Role[] }>(`/api/forecast/roles`),
      fetchJson<{ segments: Segment[] }>(`/api/forecast/segments`),
    ]);
    const plans = stRes.staffing || [];
    const segs = sRes.segments || [];
    setExistingStaffing(plans);
    setRoles(rRes.roles || []);
    setRoleNames(Object.fromEntries((rRes.roles || []).map((role) => [role.key, role.displayName])));
    setNewRoles([]);
    setSegments(segs);
    const grid: Record<string, Record<string, number>> = {};
    for (const role of rRes.roles || []) {
      grid[role.key] = {};
      for (const seg of segs) {
        const plan = plans.find((p) => p.roleKey === role.key && p.segmentKey === seg.key);
        grid[role.key][seg.key] = plan?.headcountByMonth?.[first] ?? 0;
      }
    }
    setHeadcount(grid);
  }, []);

  // Load per-step data on entry.
  useEffect(() => {
    const id = workingId;
    if (!setupWizardOpen || !id) return;
    setError(null);
    if (stepIndex === STEP_ASSUMPTIONS) loadAssumptions(id).catch(() => setLoadError("Failed to load assumptions."));
    if (stepIndex === STEP_STAFFING) loadStaffing(id).catch(() => setLoadError("Failed to load staffing."));
  }, [stepIndex, workingId, setupWizardOpen, loadAssumptions, loadStaffing, loadTick]);

  if (!setupWizardOpen) return null;

  const notifyConfigChanged = () => window.dispatchEvent(new Event("scenario-config-changed"));

  const handleCreate = async () => {
    const trimmed = name.trim();
    if (!trimmed) { setError("Give the scenario a name to continue."); return; }
    setBusy(true);
    setError(null);
    const created = await createScenario(trimmed, description.trim() || undefined);
    setBusy(false);
    if (!created) { setError("Could not create the scenario. Please try again."); return; }
    setWorkingId(created.id);
    setStepIndex(STEP_ASSUMPTIONS);
  };

  const handleSaveAssumptions = async () => {
    if (!workingId) return;
    const names = assumptions.map((a) => marketNames[a.segmentKey] ?? segments.find((x) => x.key === a.segmentKey)?.displayName ?? a.segmentKey);
    const problems = nameProblems(names, "market");
    if (problems.length) { setError(problems.join(" ")); return; }
    setBusy(true);
    setError(null);
    try {
      const nameOf = (key: string) => (marketNames[key] ?? "").trim();
      // Renames first: the bulk route replaces every market, so send each one's full record with its key unchanged.
      if (segments.some((seg) => nameOf(seg.key) && nameOf(seg.key) !== seg.displayName)) {
        const saved = await send<{ segments: Segment[] }>("/api/forecast/segments", "PUT", {
          segments: segments.map((seg) => ({ ...seg, displayName: nameOf(seg.key) || seg.displayName })),
        });
        setSegments(saved.segments);
      }
      // Then create each market added here, swapping its temporary key for the saved one as soon as it exists,
      // so a retry after a later failure never creates it twice.
      let rows = assumptions;
      const taken = new Set(segments.map((seg) => seg.key));
      const created: string[] = [];
      for (const row of assumptions.filter((a) => isNew(a.segmentKey))) {
        const key = uniqueKey(nameOf(row.segmentKey), taken, "market");
        taken.add(key);
        await send("/api/forecast/segments", "POST", { key, displayName: nameOf(row.segmentKey) });
        created.push(key);
        rows = rows.map((a) => (a.segmentKey === row.segmentKey ? { ...a, segmentKey: key } : a));
        setAssumptions(rows);
        setMarketNames((prev) => ({ ...prev, [key]: prev[row.segmentKey] }));
      }
      await send(`/api/forecast/scenarios/${workingId}/assumptions`, "PUT", { assumptions: rows });
      if (created.length) {
        // A new market forecasts only with targets: each role closes there what it closes in the first existing market.
        const [{ targets }, { roles: orgRoles }] = await Promise.all([
          fetchJson<{ targets: PerformanceTarget[] }>(`/api/forecast/scenarios/${workingId}/performance-targets`),
          fetchJson<{ roles: Role[] }>(`/api/forecast/roles`),
        ]);
        const source = segments[0]?.key ?? null;
        const added = created.flatMap((key) => targetsForNewMarket(targets, orgRoles.map((r) => r.key), key, source));
        await send(`/api/forecast/scenarios/${workingId}/performance-targets`, "PUT", { targets: mergeTargets(targets, added) });
        const fresh = await fetchJson<{ segments: Segment[] }>(`/api/forecast/segments`);
        setSegments(fresh.segments || []);
      }
      notifyConfigChanged();
      setStepIndex(STEP_STAFFING);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save assumptions.");
    } finally {
      setBusy(false);
    }
  };

  const addMarket = () => {
    const key = `${NEW_PREFIX}${newCount}`;
    setNewCount((n) => n + 1);
    setAssumptions((prev) => [...prev, { segmentKey: key, ...DEFAULT_ASSUMPTION }]);
    setMarketNames((prev) => ({ ...prev, [key]: "" }));
  };

  const handleSaveStaffing = async () => {
    if (!workingId) return;
    const nameOf = (key: string) => (roleNames[key] ?? "").trim();
    const problems = nameProblems([...roles.map((r) => roleNames[r.key] ?? r.displayName), ...newRoles.map((r) => r.name)], "role");
    if (problems.length) { setError(problems.join(" ")); return; }
    setBusy(true);
    setError(null);
    try {
      // Renames: the bulk route replaces every role, so each keeps its key, type, ramp schedule and cost.
      if (roles.some((r) => nameOf(r.key) && nameOf(r.key) !== r.displayName)) {
        const saved = await send<{ roles: Role[] }>("/api/forecast/roles", "PUT", {
          roles: roles.map((r) => ({ ...r, displayName: nameOf(r.key) || r.displayName })),
        });
        setRoles(saved.roles);
      }
      // New roles get their saved key at once, so a retry after a later failure never creates them twice.
      let pending = newRoles;
      let grid = headcount;
      const taken = new Set(roles.map((r) => r.key));
      const createdTargets: PerformanceTarget[] = [];
      const createdRoles: Role[] = [];
      // The roles route sorts a new role first unless told otherwise; added roles belong after the existing ones.
      let sortOrder = Math.max(-1, ...roles.map((r) => r.sortOrder ?? 0));
      for (const role of newRoles) {
        const key = uniqueKey(role.name, taken, "role");
        taken.add(key);
        sortOrder += 1;
        const { role: saved } = await send<{ role: Role }>("/api/forecast/roles", "POST", { key, displayName: role.name.trim(), roleType: role.roleType, sortOrder });
        createdRoles.push(saved);
        createdTargets.push(...targetsForNewRole(segments.map((seg) => seg.key), saved.key, role.roleType === "seller" ? role.dealsPerMonth : 0));
        grid = { ...grid, [saved.key]: grid[role.key] ?? {} };
        pending = pending.filter((r) => r.key !== role.key);
        setNewRoles(pending);
        setRoles((prev) => [...prev, saved]);
        setRoleNames((prev) => ({ ...prev, [saved.key]: saved.displayName }));
        setHeadcount(grid);
      }
      if (createdTargets.length) {
        const { targets } = await fetchJson<{ targets: PerformanceTarget[] }>(`/api/forecast/scenarios/${workingId}/performance-targets`);
        await send(`/api/forecast/scenarios/${workingId}/performance-targets`, "PUT", { targets: mergeTargets(targets, createdTargets) });
      }
      const first = firstPlanningMonth();
      const payload: StaffingPlan[] = [];
      for (const role of [...roles, ...createdRoles]) {
        for (const seg of segments) {
          const entered = grid[role.key]?.[seg.key] ?? 0;
          const existing = existingStaffing.find((p) => p.roleKey === role.key && p.segmentKey === seg.key);
          const months: Record<string, number> = { ...(existing?.headcountByMonth ?? {}) };
          if (entered > 0) months[first] = entered;
          else delete months[first];
          const cleaned = Object.fromEntries(Object.entries(months).filter(([, v]) => v !== 0));
          if (Object.keys(cleaned).length > 0) {
            payload.push({ roleKey: role.key, segmentKey: seg.key, headcountByMonth: cleaned });
          }
        }
      }
      await send(`/api/forecast/scenarios/${workingId}/staffing`, "PUT", { staffing: payload });
      notifyConfigChanged();
      setStepIndex(STEP_COMPUTE);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save staffing plan.");
    } finally {
      setBusy(false);
    }
  };

  const addRole = () => {
    const key = `${NEW_PREFIX}${newCount}`;
    setNewCount((n) => n + 1);
    setNewRoles((prev) => [...prev, { key, name: "", roleType: "seller", dealsPerMonth: 1 }]);
  };
  const patchNewRole = (key: string, change: Partial<NewRole>) =>
    setNewRoles((prev) => prev.map((r) => (r.key === key ? { ...r, ...change } : r)));

  const handleCompute = async () => {
    if (!workingId) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/forecast/scenarios/${workingId}/compute`, { method: "POST" });
      if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.error || `Compute failed (${res.status})`); }
      window.dispatchEvent(new Event("forecast-recomputed"));
      await fetchScenarios();
      try {
        const data = await fetchJson<{ outputs: TotalOutput[] }>(`/api/forecast/scenarios/${workingId}?segment=_total`);
        const year = String(new Date().getFullYear());
        const total = (data.outputs || [])
          .filter((o) => o.segmentKey === "_total" && o.periodMonth.startsWith(year))
          .reduce((s, o) => s + (o.revenueTotal || 0), 0);
        setRevenue12mo(total);
      } catch { setRevenue12mo(null); }
      setStepIndex(STEP_DONE);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Forecast computation failed.");
    } finally {
      setBusy(false);
    }
  };

  const goTo = (href: string) => {
    closeSetupWizard();
    router.push(href);
  };

  const meta = SCENARIO_SETUP_STEPS[stepIndex];

  const setHeadcountCell = (roleKey: string, segKey: string, value: number) => {
    setHeadcount((prev) => ({
      ...prev,
      [roleKey]: { ...(prev[roleKey] ?? {}), [segKey]: Number.isFinite(value) && value >= 0 ? value : 0 },
    }));
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={closeSetupWizard}
      role="dialog"
      aria-modal="true"
    >
      <div
        className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border bg-surface-elevated shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-border px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent/10">
              <FlaskConical className="h-5 w-5 text-accent" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-foreground">Guided scenario setup</h2>
              <p className="text-xs text-foreground-secondary">
                Step {stepIndex + 1} of {SCENARIO_SETUP_STEPS.length} · {meta.label}
              </p>
            </div>
          </div>
          <button onClick={closeSetupWizard} className="text-foreground-muted hover:text-foreground" aria-label="Close">
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Progress dots */}
        <div className="flex items-center gap-1.5 px-6 pt-4">
          {SCENARIO_SETUP_STEPS.map((s, i) => (
            <div
              key={s.key}
              className={`h-1.5 flex-1 rounded-full transition-colors ${
                i < stepIndex ? "bg-accent" : i === stepIndex ? "bg-accent/60" : "bg-border"
              }`}
            />
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5">
          <p className="mb-4 text-sm text-foreground-secondary">{meta.hint}</p>

          {error && (
            <div className="mb-4 rounded-lg border border-danger bg-danger-muted/20 px-3 py-2 text-sm text-danger">
              {error}
            </div>
          )}
          {loadError && (
            <div role="alert" className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-danger bg-danger-muted/20 px-3 py-2 text-sm text-danger">
              <span>{loadError}</span>
              <button type="button" className="shrink-0 underline" onClick={() => { setLoadError(null); setLoadTick((t) => t + 1); }}>
                Retry
              </button>
            </div>
          )}

          {stepIndex === STEP_CREATE && (
            <div className="space-y-4">
              {workingId && activeScenario ? (
                <div className="rounded-lg border border-border bg-surface px-4 py-3 text-sm">
                  <p className="font-medium text-foreground">This scenario already exists: {activeScenario.name}</p>
                  <p className="mt-1 text-foreground-secondary">Continue to set its assumptions and staffing plan.</p>
                </div>
              ) : (
                <>
                  <div className="space-y-1.5">
                    <label className="text-sm font-medium text-foreground">Scenario name</label>
                    <input
                      autoFocus
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="e.g. 2026 Board Plan"
                      className="w-full rounded-lg border border-border bg-transparent px-3 py-2 text-sm text-foreground focus:border-accent focus:ring-1 focus:ring-ring"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-sm font-medium text-foreground">Description <span className="font-normal text-foreground-muted">(optional)</span></label>
                    <input
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      placeholder="What does this scenario model?"
                      className="w-full rounded-lg border border-border bg-transparent px-3 py-2 text-sm text-foreground focus:border-accent focus:ring-1 focus:ring-ring"
                    />
                  </div>
                </>
              )}
            </div>
          )}

          {stepIndex === STEP_ASSUMPTIONS && (
            <div className="space-y-3">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b bg-background-secondary text-left">
                      <th className="px-3 py-2 font-medium text-foreground-secondary">Market</th>
                      <th className="px-3 py-2 text-right font-medium text-foreground-secondary">Win rate %</th>
                      <th className="px-3 py-2 text-right font-medium text-foreground-secondary">Avg deal size</th>
                      <th className="px-3 py-2 text-right font-medium text-foreground-secondary">NRR %</th>
                    </tr>
                  </thead>
                  <tbody>
                    {assumptions.map((a) => {
                      const seg = segments.find((s) => s.key === a.segmentKey);
                      return (
                        <tr key={a.segmentKey} className="border-b last:border-0">
                          <td className="px-3 py-1">
                            <input
                              aria-label="Market name"
                              data-testid="wizard-market-name"
                              value={marketNames[a.segmentKey] ?? seg?.displayName ?? a.segmentKey}
                              placeholder="Market name, for example EMEA"
                              onChange={(e) => setMarketNames((prev) => ({ ...prev, [a.segmentKey]: e.target.value }))}
                              className="w-36 rounded border border-border bg-transparent px-2 py-1 text-sm font-medium text-foreground focus:border-accent focus:ring-1 focus:ring-ring"
                            />
                          </td>
                          <td className="px-3 py-1 text-right">
                            <input
                              type="number" min={0} max={100} step={5}
                              value={Math.round(a.winRate * 100)}
                              onChange={(e) => setAssumptions((prev) => prev.map((x) => x.segmentKey === a.segmentKey ? { ...x, winRate: Number(e.target.value) / 100 } : x))}
                              className="w-20 rounded border border-border bg-transparent px-2 py-1 text-right text-sm focus:border-accent focus:ring-1 focus:ring-ring"
                            />
                          </td>
                          <td className="px-3 py-1 text-right">
                            <input
                              type="number" min={0} step={1000}
                              value={a.avgDealSize}
                              onChange={(e) => setAssumptions((prev) => prev.map((x) => x.segmentKey === a.segmentKey ? { ...x, avgDealSize: Number(e.target.value) } : x))}
                              className="w-28 rounded border border-border bg-transparent px-2 py-1 text-right text-sm focus:border-accent focus:ring-1 focus:ring-ring"
                            />
                          </td>
                          <td className="px-3 py-1 text-right">
                            <input
                              type="number" min={0} max={200} step={5}
                              value={Math.round(a.nrr * 100)}
                              onChange={(e) => setAssumptions((prev) => prev.map((x) => x.segmentKey === a.segmentKey ? { ...x, nrr: Number(e.target.value) / 100 } : x))}
                              className="w-20 rounded border border-border bg-transparent px-2 py-1 text-right text-sm focus:border-accent focus:ring-1 focus:ring-ring"
                            />
                          </td>
                        </tr>
                      );
                    })}
                    {assumptions.length === 0 && (
                      <tr><td colSpan={4} className="px-3 py-6 text-center text-sm text-foreground-muted">Loading assumptions…</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
              <button
                type="button"
                onClick={addMarket}
                disabled={assumptions.length === 0}
                data-testid="wizard-add-market"
                className="inline-flex items-center gap-1 rounded-md border border-dashed border-border px-3 py-1.5 text-xs font-medium text-foreground-secondary hover:border-accent hover:text-accent disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" /> Add a market
              </button>
              <p className="text-xs text-foreground-muted">
                Markets are shared by every scenario, so renaming one renames it everywhere in Forecast. A market you
                add here starts with default assumptions, and each role closes the same deals per month there as in{" "}
                {segments[0]?.displayName ?? "your first market"}. Fine-tune service revenue, close times and per-role
                targets on the Assumptions tab.
              </p>
            </div>
          )}

          {stepIndex === STEP_STAFFING && (
            <div className="space-y-3">
              <div className="rounded-lg border border-accent-muted bg-accent-light/30 px-3 py-2 text-xs text-foreground-secondary">
                Enter how many of each role you have today. Headcount times each role&apos;s deals-per-month
                target is what produces the forecasted-revenue layer — without it, your assumptions do not move the forecast.
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b bg-background-secondary text-left">
                      <th className="px-3 py-2 font-medium text-foreground-secondary">Role</th>
                      {segments.map((s) => (
                        <th key={s.key} className="px-3 py-2 text-right font-medium text-foreground-secondary">{s.displayName}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {roles.map((role) => (
                      <tr key={role.key} className="border-b last:border-0">
                        <td className="px-3 py-1">
                          <input
                            aria-label="Role name"
                            data-testid="wizard-role-name"
                            value={roleNames[role.key] ?? role.displayName}
                            onChange={(e) => setRoleNames((prev) => ({ ...prev, [role.key]: e.target.value }))}
                            className="w-40 rounded border border-border bg-transparent px-2 py-1 text-sm font-medium text-foreground focus:border-accent focus:ring-1 focus:ring-ring"
                          />
                          <span className="ml-1 text-[10px] font-normal text-foreground-muted">
                            {role.roleType === "seller" ? "(seller)" : "(support)"}
                          </span>
                        </td>
                        {segments.map((seg) => (
                          <td key={seg.key} className="px-3 py-1 text-right">
                            <input
                              type="number" min={0} step={1}
                              value={headcount[role.key]?.[seg.key] ?? 0}
                              onChange={(e) => setHeadcountCell(role.key, seg.key, parseInt(e.target.value, 10))}
                              className="w-20 rounded border border-border bg-transparent px-2 py-1 text-right text-sm focus:border-accent focus:ring-1 focus:ring-ring"
                            />
                          </td>
                        ))}
                      </tr>
                    ))}
                    {newRoles.map((role) => (
                      <tr key={role.key} className="border-b bg-accent-light/20 last:border-0" data-testid="wizard-new-role">
                        <td className="space-y-1 px-3 py-2">
                          <input
                            aria-label="New role name"
                            data-testid="wizard-new-role-name"
                            value={role.name}
                            placeholder="Role name, for example Solutions Engineer"
                            onChange={(e) => patchNewRole(role.key, { name: e.target.value })}
                            className="w-48 rounded border border-border bg-transparent px-2 py-1 text-sm font-medium text-foreground focus:border-accent focus:ring-1 focus:ring-ring"
                          />
                          <div className="flex flex-wrap items-center gap-2 text-xs text-foreground-secondary">
                            <select
                              aria-label="Role type"
                              data-testid="wizard-new-role-type"
                              value={role.roleType}
                              onChange={(e) => patchNewRole(role.key, { roleType: e.target.value as NewRole["roleType"] })}
                              className="rounded border border-border bg-transparent px-1 py-0.5"
                            >
                              <option value="seller">Seller: closes deals</option>
                              <option value="support">Support: closes no deals</option>
                            </select>
                            {role.roleType === "seller" && (
                              <label className="flex items-center gap-1">
                                Deals per month per person
                                <input
                                  type="number" min={0} step={0.5}
                                  data-testid="wizard-new-role-deals"
                                  value={role.dealsPerMonth}
                                  onChange={(e) => patchNewRole(role.key, { dealsPerMonth: Math.max(0, Number(e.target.value) || 0) })}
                                  className="w-16 rounded border border-border bg-transparent px-1 py-0.5 text-right"
                                />
                              </label>
                            )}
                            <button type="button" className="text-danger underline" onClick={() => setNewRoles((prev) => prev.filter((r) => r.key !== role.key))}>
                              Remove
                            </button>
                          </div>
                        </td>
                        {segments.map((seg) => (
                          <td key={seg.key} className="px-3 py-1 text-right align-top">
                            <input
                              type="number" min={0} step={1}
                              value={headcount[role.key]?.[seg.key] ?? 0}
                              onChange={(e) => setHeadcountCell(role.key, seg.key, parseInt(e.target.value, 10))}
                              className="w-20 rounded border border-border bg-transparent px-2 py-1 text-right text-sm focus:border-accent focus:ring-1 focus:ring-ring"
                            />
                          </td>
                        ))}
                      </tr>
                    ))}
                    {roles.length === 0 && (
                      <tr><td className="px-3 py-6 text-center text-sm text-foreground-muted">Loading roles…</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
              <button
                type="button"
                onClick={addRole}
                disabled={roles.length === 0}
                data-testid="wizard-add-role"
                className="inline-flex items-center gap-1 rounded-md border border-dashed border-border px-3 py-1.5 text-xs font-medium text-foreground-secondary hover:border-accent hover:text-accent disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" /> Add a role
              </button>
              <p className="text-xs text-foreground-muted">
                Roles are shared by every scenario, so renaming one renames it everywhere in Forecast. A seller role
                you add closes the deals per month you enter in every market of this scenario. This sets your starting
                team; plan hires and terminations month by month on the Staffing tab.
              </p>
            </div>
          )}

          {stepIndex === STEP_COMPUTE && (
            <div className="flex flex-col items-center gap-4 py-6 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-accent/10">
                <RefreshCw className={`h-6 w-6 text-accent ${busy ? "animate-spin" : ""}`} />
              </div>
              <p className="max-w-sm text-sm text-foreground-secondary">
                Run the model to turn your assumptions and staffing plan into monthly revenue, ARR, and cash projections.
              </p>
              <Button onClick={handleCompute} disabled={busy} className="gap-2">
                <RefreshCw className={`h-4 w-4 ${busy ? "animate-spin" : ""}`} />
                {busy ? "Computing…" : "Run the forecast"}
              </Button>
            </div>
          )}

          {stepIndex === STEP_DONE && (
            <div className="flex flex-col items-center gap-4 py-6 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-success/10">
                <Sparkles className="h-6 w-6 text-success" />
              </div>
              <div>
                <p className="text-base font-semibold text-foreground">Your scenario is ready.</p>
                {revenue12mo !== null && revenue12mo > 0 && (
                  <p className="mt-1 text-sm text-foreground-secondary">
                    This scenario projects {formatCurrency(revenue12mo)} in total revenue across {new Date().getFullYear()}.
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button onClick={() => goTo("/forecast?mode=scenarios")} className="gap-2">
                  <BarChart3 className="h-4 w-4" /> View forecast summary
                </Button>
                {activeScenarioCount >= 2 && (
                  <Button variant="outline" onClick={() => goTo("/forecast/compare?mode=scenarios")} className="gap-2">
                    Compare against baseline
                  </Button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer nav */}
        <div className="flex items-center justify-between border-t border-border px-6 py-3">
          <div>
            {stepIndex > STEP_CREATE && stepIndex < STEP_DONE && (
              <Button variant="ghost" size="sm" onClick={() => setStepIndex((i) => Math.max(STEP_CREATE, i - 1))} disabled={busy} className="gap-1.5">
                <ArrowLeft className="h-4 w-4" /> Back
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            {stepIndex === STEP_CREATE && (
              workingId && activeScenario ? (
                <Button size="sm" onClick={() => setStepIndex(STEP_ASSUMPTIONS)} className="gap-1.5">
                  Continue <ArrowRight className="h-4 w-4" />
                </Button>
              ) : (
                <Button size="sm" onClick={handleCreate} disabled={busy} className="gap-1.5">
                  {busy ? "Creating…" : "Create scenario"} <ArrowRight className="h-4 w-4" />
                </Button>
              )
            )}
            {stepIndex === STEP_ASSUMPTIONS && (
              <>
                <Button variant="ghost" size="sm" onClick={() => setStepIndex(STEP_STAFFING)} disabled={busy}>
                  Skip
                </Button>
                <Button size="sm" onClick={handleSaveAssumptions} disabled={busy} className="gap-1.5">
                  {busy ? "Saving…" : "Save & continue"} <ArrowRight className="h-4 w-4" />
                </Button>
              </>
            )}
            {stepIndex === STEP_STAFFING && (
              <Button size="sm" onClick={handleSaveStaffing} disabled={busy} className="gap-1.5">
                {busy ? "Saving…" : "Save & continue"} <ArrowRight className="h-4 w-4" />
              </Button>
            )}
            {stepIndex === STEP_DONE && (
              <Button size="sm" variant="outline" onClick={closeSetupWizard} className="gap-1.5">
                <Check className="h-4 w-4" /> Finish
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
