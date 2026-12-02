"use client";

import { useEffect, useState, useCallback } from "react";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Check, ChevronDown, Target, AlertCircle } from "lucide-react";
import type { QuotaCadence } from "@/lib/fiscal";
import { fetchJson } from "@/lib/fetch-json";
import { ErrorState } from "@/components/error-state";

const CADENCE_OPTIONS: { value: QuotaCadence; label: string }[] = [
  { value: "yearly", label: "Yearly" },
  { value: "quarterly", label: "Quarterly" },
  { value: "monthly", label: "Monthly" },
];

const MONTH_ABBR = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

interface Owner {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
}

interface RepQuota {
  ownerId: string;
  quota: string; // string for input binding, parsed to number on save
  rampMonths: string;
  rampCurrentMonth: string;
  repStartDate: string; // ISO date, "" = unset
}

interface SavedQuota {
  id: string;
  ownerId: string;
  totalQuota: number;
  period: string;
  rampMonths: number | null;
  rampCurrentMonth: number | null;
  repStartDate: string | null;
  version: number;
  adjustedAt: string | null;
  adjustmentReason: string | null;
}

/** Generates period strings based on the selected cadence */
function generatePeriods(cadence: QuotaCadence): string[] {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth(); // 0-indexed

  if (cadence === "yearly") {
    // Past 3 + current + next 1 = 5 periods
    const periods: string[] = [];
    for (let y = year - 3; y <= year + 1; y++) {
      periods.push(String(y));
    }
    return periods;
  }

  if (cadence === "monthly") {
    // Past 6 + current + next 2 = 9 periods
    const periods: string[] = [];
    for (let offset = -6; offset <= 2; offset++) {
      const d = new Date(year, month + offset, 1);
      periods.push(`${MONTH_ABBR[d.getMonth()]}-${d.getFullYear()}`);
    }
    return periods;
  }

  // Quarterly (default — existing behavior)
  const quarter = Math.ceil((month + 1) / 3);
  const periods: string[] = [];
  let q = quarter;
  let y = year;
  for (let i = 0; i < 4; i++) {
    q--;
    if (q < 1) { q = 4; y--; }
    periods.unshift(`Q${q}-${y}`);
  }
  q = quarter;
  y = year;
  for (let i = 0; i < 3; i++) {
    periods.push(`Q${q}-${y}`);
    q++;
    if (q > 4) { q = 1; y++; }
  }
  return periods;
}

function currentPeriod(cadence: QuotaCadence): string {
  const now = new Date();
  if (cadence === "yearly") return String(now.getFullYear());
  if (cadence === "monthly") return `${MONTH_ABBR[now.getMonth()]}-${now.getFullYear()}`;
  const quarter = Math.ceil((now.getMonth() + 1) / 3);
  return `Q${quarter}-${now.getFullYear()}`;
}

function cadenceLabel(cadence: QuotaCadence): string {
  if (cadence === "yearly") return "year";
  if (cadence === "monthly") return "month";
  return "quarter";
}

function ownerName(owner: Owner): string {
  const name = `${owner.firstName} ${owner.lastName}`.trim();
  return name || owner.email || owner.id;
}

function formatCurrency(val: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(val);
}

export function QuotaManagementTab() {
  const [cadence, setCadence] = useState<QuotaCadence>("quarterly");
  const [cadenceLoaded, setCadenceLoaded] = useState(false);
  const [periods, setPeriods] = useState<string[]>(() => generatePeriods("quarterly"));
  const [selectedPeriod, setSelectedPeriod] = useState(() => currentPeriod("quarterly"));
  const [owners, setOwners] = useState<Owner[]>([]);
  const [teamQuota, setTeamQuota] = useState("");
  const [adjustmentReason, setAdjustmentReason] = useState("");
  const [repQuotas, setRepQuotas] = useState<Record<string, RepQuota>>({});
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [cadenceError, setCadenceError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [ownersError, setOwnersError] = useState<string | null>(null);

  const loadCadence = useCallback(() => {
    setCadenceError(null);
    fetchJson<{ quotaCadence?: QuotaCadence }>("/api/settings/org")
      .then((settings) => {
        const c: QuotaCadence = settings.quotaCadence ?? "quarterly";
        setCadence(c);
        setPeriods(generatePeriods(c));
        setSelectedPeriod(currentPeriod(c));
        setCadenceLoaded(true);
      })
      .catch((e) => setCadenceError(e instanceof Error ? e.message : "Request failed"));
  }, []);

  useEffect(() => {
    loadCadence();
  }, [loadCadence]);

  // When cadence changes (after initial load), regenerate periods and persist
  const handleCadenceChange = useCallback(async (newCadence: QuotaCadence) => {
    setCadence(newCadence);
    const newPeriods = generatePeriods(newCadence);
    setPeriods(newPeriods);
    setSelectedPeriod(currentPeriod(newCadence));

    // Persist to org settings
    try {
      await fetchJson("/api/settings/org", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ quotaCadence: newCadence }),
      });
    } catch {
      setSaveError("The cadence change was not saved and will revert on reload. Select it again to retry.");
    }
  }, []);

  const loadOwners = useCallback(() => {
    setOwnersError(null);
    fetchJson<{ owners?: Owner[] }>("/api/crm/owners")
      .then((d) => setOwners(d.owners ?? []))
      .catch((e) => setOwnersError(e instanceof Error ? e.message : "Request failed"));
  }, []);

  useEffect(() => {
    loadOwners();
  }, [loadOwners]);

  // Load quotas for selected period
  const loadQuotas = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await fetchJson<{
        team?: { totalQuota: number } | null;
        reps?: Array<{
          ownerId: string;
          totalQuota: number;
          rampMonths?: number | null;
          rampCurrentMonth?: number | null;
          repStartDate?: string | null;
        }>;
      }>(`/api/quotas?period=${selectedPeriod}`);

      if (data.team) {
        setTeamQuota(String(data.team.totalQuota));
      } else {
        setTeamQuota("");
      }

      const repMap: Record<string, RepQuota> = {};
      for (const rep of data.reps ?? []) {
        repMap[rep.ownerId] = {
          ownerId: rep.ownerId,
          quota: String(rep.totalQuota),
          rampMonths: rep.rampMonths ? String(rep.rampMonths) : "",
          rampCurrentMonth: rep.rampCurrentMonth ? String(rep.rampCurrentMonth) : "",
          repStartDate: rep.repStartDate ?? "",
        };
      }
      setRepQuotas(repMap);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Request failed");
    } finally {
      setLoading(false);
    }
  }, [selectedPeriod]);

  useEffect(() => {
    loadQuotas();
  }, [loadQuotas]);

  function handleRepQuotaChange(ownerId: string, field: keyof RepQuota, value: string) {
    setRepQuotas((prev) => {
      const existing: RepQuota = prev[ownerId] ?? {
        ownerId,
        quota: "",
        rampMonths: "",
        rampCurrentMonth: "",
        repStartDate: "",
      };
      return {
        ...prev,
        [ownerId]: { ...existing, [field]: value },
      };
    });
  }

  // Compute rep total to show against team quota
  const repTotal = Object.values(repQuotas).reduce((sum, r) => {
    const v = parseFloat(r.quota.replace(/[^0-9.]/g, ""));
    return sum + (isNaN(v) ? 0 : v);
  }, 0);
  const teamTotal = parseFloat(teamQuota.replace(/[^0-9.]/g, ""));
  const repSumMatchesTeam =
    owners.length > 0 &&
    !isNaN(teamTotal) &&
    teamTotal > 0 &&
    Math.abs(repTotal - teamTotal) < 1;

  async function handleSave() {
    setSaving(true);
    setSaved(false);
    setSaveError(null);

    // Validate team quota — guard against shorthand (e.g. "2.4M" → $2.40)
    const parsedTeamQuota = parseFloat(teamQuota.replace(/[^0-9.]/g, ""));
    if (isNaN(parsedTeamQuota) || parsedTeamQuota <= 0) {
      setSaveError("Team quota must be a positive number (e.g. 2400000, not 2.4M).");
      setSaving(false);
      return;
    }
    if (parsedTeamQuota < 1000) {
      setSaveError(`Quota of ${formatCurrency(parsedTeamQuota)} looks too small — did you mean a larger amount? Use the full number (e.g. 2400000).`);
      setSaving(false);
      return;
    }

    try {
      const reps = Object.values(repQuotas)
        .filter((r) => r.quota && !isNaN(parseFloat(r.quota.replace(/[^0-9.]/g, ""))))
        .map((r) => ({
          ownerId: r.ownerId,
          quota: parseFloat(r.quota.replace(/[^0-9.]/g, "")),
          rampMonths: r.rampMonths ? parseInt(r.rampMonths) : undefined,
          rampCurrentMonth: r.rampCurrentMonth ? parseInt(r.rampCurrentMonth) : undefined,
          repStartDate: r.repStartDate || undefined,
        }));

      const res = await fetch("/api/quotas", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          period: selectedPeriod,
          teamQuota: parsedTeamQuota,
          adjustmentReason: adjustmentReason || undefined,
          reps,
        }),
      });

      if (res.ok) {
        setSaved(true);
        setAdjustmentReason("");
        setTimeout(() => setSaved(false), 2500);
        await loadQuotas();
      } else {
        const errData = await res.json().catch(() => ({}));
        setSaveError(errData.error ?? `Save failed (HTTP ${res.status}). Your quota was not saved — please try again.`);
      }
    } catch {
      setSaveError("Network error — quota was not saved. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  const blockingError = cadenceError ?? loadError;

  return (
    <div className="space-y-6">
      {/* Period Selector */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Target className="h-4 w-4" />
            Quota Management
          </CardTitle>
          <CardDescription>
            Enter team and per-rep quotas by {cadenceLabel(cadence)}. Quota data is used in
            pipeline coverage ratio, attainment calculations, and forecast
            remaining.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Cadence selector */}
          <div className="flex items-center gap-3">
            <label className="text-sm font-medium text-foreground min-w-[60px]">
              Cadence
            </label>
            <div className="inline-flex rounded-lg border border-border p-0.5 bg-muted/40">
              {CADENCE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  onClick={() => handleCadenceChange(opt.value)}
                  className={`px-3 py-1 text-sm font-medium rounded-md transition-colors ${
                    cadence === opt.value
                      ? "bg-background text-foreground shadow-sm"
                      : "text-foreground-secondary hover:text-foreground"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Period selector */}
          <div className="flex items-center gap-3">
            <label className="text-sm font-medium text-foreground min-w-[60px]">
              Period
            </label>
            <div className="relative">
              <select
                value={selectedPeriod}
                onChange={(e) => setSelectedPeriod(e.target.value)}
                className="appearance-none pl-3 pr-8 py-1.5 text-sm border border-border rounded-md bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              >
                {periods.map((p) => (
                  <option key={p} value={p}>
                    {p}
                    {p === currentPeriod(cadence) ? " (current)" : ""}
                  </option>
                ))}
              </select>
              <ChevronDown className="absolute right-2 top-2 h-3.5 w-3.5 pointer-events-none text-foreground-secondary" />
            </div>
          </div>
        </CardContent>
      </Card>

      {blockingError ? (
        <ErrorState
          title="Quotas could not be loaded"
          message={blockingError}
          onRetry={cadenceError ? loadCadence : loadQuotas}
        />
      ) : (
        <>
      {/* Team Quota */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Team Quota</CardTitle>
          <CardDescription>
            Total revenue quota for the team in {selectedPeriod}. This is the
            denominator for pipeline coverage ratio (pipeline &divide; quota).
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center gap-4">
            <label className="text-sm font-medium text-foreground w-32">
              Team total
            </label>
            <div className="relative">
              <span className="absolute left-3 top-1.5 text-sm text-foreground-secondary">$</span>
              <input
                type="text"
                value={teamQuota}
                onChange={(e) => setTeamQuota(e.target.value)}
                placeholder="2,400,000"
                className="pl-6 pr-3 py-1.5 text-sm border border-border rounded-md bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-ring w-40"
              />
            </div>
            {!isNaN(teamTotal) && teamTotal > 0 && (
              <span className="text-sm text-foreground-secondary">
                = {formatCurrency(teamTotal)}
              </span>
            )}
          </div>

          {/* Adjustment reason (shown when editing existing quota) */}
          <div className="flex items-start gap-4">
            <label className="text-sm font-medium text-foreground w-32 pt-1.5">
              Adjustment note
            </label>
            <input
              type="text"
              value={adjustmentReason}
              onChange={(e) => setAdjustmentReason(e.target.value)}
              placeholder="e.g. Territory rebalance after rep departure"
              className="px-3 py-1.5 text-sm border border-border rounded-md bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-ring w-80"
            />
          </div>

          <p className="text-xs text-foreground-secondary">
            Changes are version-controlled. Adjust the note if you&apos;re
            modifying a quota mid-quarter.
          </p>
        </CardContent>
      </Card>

      {/* Per-Rep Quotas */}
      {ownersError && (
        <ErrorState compact title="Reps could not be loaded" message={ownersError} onRetry={loadOwners} />
      )}
      {owners.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Per-Rep Quotas (optional)</CardTitle>
            <CardDescription>
              Leave blank to distribute evenly. When entered, per-rep attainment
              is shown on the Team page alongside each rep&apos;s closed
              revenue. Start Date only affects attainment when a declarative
              ramp schedule is configured for this org — otherwise ramp uses
              Ramp Total / Ramp Month as before.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {loading ? (
              <div className="text-sm text-foreground-secondary py-4">Loading...</div>
            ) : (
              <div className="space-y-1">
                {/* Header */}
                <div className="grid grid-cols-[1fr_140px_90px_90px_130px] gap-3 px-3 py-1.5 text-xs font-medium text-foreground-secondary uppercase tracking-wide border-b border-border">
                  <span>Rep</span>
                  <span>Quota</span>
                  <span>Ramp Total</span>
                  <span>Ramp Month</span>
                  <span>Start Date</span>
                </div>

                {owners.map((owner) => {
                  const rep = repQuotas[owner.id];
                  return (
                    <div
                      key={owner.id}
                      className="grid grid-cols-[1fr_140px_90px_90px_130px] gap-3 px-3 py-2 items-center rounded-md hover:bg-muted/50"
                    >
                      <span className="text-sm text-foreground">
                        {ownerName(owner)}
                        {owner.email && (
                          <span className="text-xs text-foreground-secondary ml-1.5">
                            {owner.email}
                          </span>
                        )}
                      </span>

                      <div className="relative">
                        <span className="absolute left-2.5 top-1.5 text-xs text-foreground-secondary">$</span>
                        <input
                          type="text"
                          value={rep?.quota ?? ""}
                          onChange={(e) =>
                            handleRepQuotaChange(owner.id, "quota", e.target.value)
                          }
                          placeholder="350,000"
                          className="pl-5 pr-2 py-1 text-sm border border-border rounded bg-background text-foreground focus:outline-none focus:ring-1 focus:ring-ring w-full"
                        />
                      </div>

                      <input
                        type="number"
                        value={rep?.rampMonths ?? ""}
                        onChange={(e) =>
                          handleRepQuotaChange(owner.id, "rampMonths", e.target.value)
                        }
                        placeholder="6"
                        min={1}
                        max={24}
                        className="px-2 py-1 text-sm border border-border rounded bg-background text-foreground focus:outline-none focus:ring-1 focus:ring-ring w-full"
                      />

                      <input
                        type="number"
                        value={rep?.rampCurrentMonth ?? ""}
                        onChange={(e) =>
                          handleRepQuotaChange(owner.id, "rampCurrentMonth", e.target.value)
                        }
                        placeholder="3"
                        min={1}
                        max={24}
                        className="px-2 py-1 text-sm border border-border rounded bg-background text-foreground focus:outline-none focus:ring-1 focus:ring-ring w-full"
                      />

                      <input
                        type="date"
                        value={rep?.repStartDate ?? ""}
                        onChange={(e) =>
                          handleRepQuotaChange(owner.id, "repStartDate", e.target.value)
                        }
                        title="Rep start date — used only when a declarative ramp schedule is configured for this org"
                        className="px-2 py-1 text-sm border border-border rounded bg-background text-foreground focus:outline-none focus:ring-1 focus:ring-ring w-full"
                      />
                    </div>
                  );
                })}

                {/* Rep sum validation */}
                {Object.values(repQuotas).some((r) => r.quota) && (
                  <div
                    className={`mt-3 px-3 py-2 rounded text-sm flex items-center gap-2 ${
                      repSumMatchesTeam
                        ? "bg-green-50 text-green-700 dark:bg-green-950 dark:text-green-300"
                        : "bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-300"
                    }`}
                  >
                    {repSumMatchesTeam ? (
                      <>
                        <Check className="h-3.5 w-3.5" />
                        Rep quotas sum to {formatCurrency(repTotal)} — matches team total
                      </>
                    ) : (
                      <>
                        Rep quotas sum to {formatCurrency(repTotal)}
                        {!isNaN(teamTotal) && teamTotal > 0 && (
                          <> ({formatCurrency(Math.abs(repTotal - teamTotal))} {repTotal > teamTotal ? "over" : "under"} team total)</>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Save */}
      <div className="flex items-center gap-3">
        <Button
          onClick={handleSave}
          disabled={saving || !teamQuota}
        >
          {saving
            ? "Saving..."
            : saved
            ? "Saved"
            : `Save ${selectedPeriod} Quota`}
        </Button>
        {saved && (
          <span className="text-sm text-green-600 dark:text-green-400 flex items-center gap-1">
            <Check className="h-3.5 w-3.5" />
            Quota saved — coverage ratio and attainment will update automatically
          </span>
        )}
        {saveError && (
          <span className="text-sm text-red-600 dark:text-red-400 flex items-start gap-1.5 max-w-lg">
            <AlertCircle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
            {saveError}
          </span>
        )}
      </div>
        </>
      )}
    </div>
  );
}
