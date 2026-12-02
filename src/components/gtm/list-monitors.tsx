"use client";

import { useCallback, useEffect, useState } from "react";
import { Radar } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CreditEstimate } from "@/components/gtm/credit-estimate";
import { FetchJsonError, fetchJson } from "@/lib/fetch-json";
import { formatCount } from "@/lib/format";
import type { CreditEstimate as Estimate } from "@/lib/gtm/providers/types";

interface Monitor {
  id: string;
  name: string;
  kind: "new_people" | "job_changes";
  titles: string[];
  cadence: string;
  enabled: boolean;
  status: string;
  statusReason: string | null;
  lastCheckAt: string | null;
  nextCheckAt: string | null;
  budget: { monthlyBudget: number; used: number; exhausted: boolean; resetsAt: string } | null;
  lastCheck: { status: string; membersChecked: number; signals: number; credits: number; baseline: boolean; error: string | null; finishedAt: string | null } | null;
}

const STATUS: Record<string, { text: string; style: string }> = {
  idle: { text: "Watching", style: "border-success/30 bg-success/10 text-success" },
  running: { text: "Checking", style: "border-accent/30 bg-accent/10 text-accent" },
  paused_budget: { text: "Paused: budget", style: "border-warning/30 bg-warning/10 text-warning" },
  waiting_source: { text: "Waiting for Apollo", style: "border-warning/30 bg-warning/10 text-warning" },
  failed: { text: "Last check failed", style: "border-danger/30 bg-danger/10 text-danger" },
};
const SELECT = "mt-1 block h-9 rounded-md border border-border bg-surface px-2 text-sm text-foreground";
const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "—");
const NOT_CHECKED = "Not checked yet; the first check records a baseline and raises no signals.";

/** The monitors on one list, with a create form that shows the cost first. */
export function ListMonitors({ listId, isPeople, onNames }: { listId: string; isPeople: boolean; onNames: (names: string[]) => void }) {
  const [monitors, setMonitors] = useState<Monitor[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const refresh = useCallback(() => setReload((k) => k + 1), []);

  useEffect(() => {
    let cancelled = false;
    fetchJson<{ monitors: Monitor[] }>(`/api/gtm/monitors?listId=${encodeURIComponent(listId)}`)
      .then((b) => {
        if (cancelled) return;
        setMonitors(b.monitors);
        setError(null);
        onNames(b.monitors.map((m) => m.name));
      })
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : "Failed to load monitors"));
    return () => {
      cancelled = true;
    };
  }, [listId, reload, onNames]);

  async function toggle(m: Monitor) {
    try {
      await fetchJson(`/api/gtm/monitors/${m.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: !m.enabled }) });
      refresh();
    } catch (e) {
      setError(e instanceof FetchJsonError ? e.message : "Could not reach the server.");
    }
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <Radar className="h-4 w-4 text-success" />
          Monitors
        </CardTitle>
        <p className="text-xs text-foreground-secondary">
          {isPeople
            ? "A job-change monitor re-checks each person's employer and title in Apollo. It costs about 1 credit per person per check and stops at its monthly budget."
            : "An account list can be watched for new people with chosen job titles. Apollo people search is free and costs no credits."}
        </p>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {error && <p role="alert" className="text-xs text-danger">{error}</p>}
        {monitors === null && !error ? (
          <p className="text-xs text-foreground-secondary">Loading monitors…</p>
        ) : monitors && monitors.length > 0 ? (
          <ul className="divide-y divide-border rounded-md border border-border">
            {monitors.map((m) => {
              const st = STATUS[m.status] ?? STATUS.idle;
              return (
                <li key={m.id} className="space-y-1 px-3 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-foreground">
                      {m.name}{" "}
                      <span className="text-xs font-normal text-foreground-secondary">
                        · {m.kind === "job_changes" ? "paid" : "free"} · {m.cadence}
                      </span>
                    </span>
                    <span className="flex items-center gap-2">
                      <Badge variant="outline" className={m.enabled ? st.style : "border-border text-foreground-secondary"}>{m.enabled ? st.text : "Off"}</Badge>
                      <Button size="sm" variant="outline" onClick={() => toggle(m)}>{m.enabled ? "Turn off" : "Turn on"}</Button>
                    </span>
                  </div>
                  {m.statusReason && <p className="text-xs text-foreground-secondary">{m.statusReason}</p>}
                  {m.titles.length > 0 && <p className="text-xs text-foreground-secondary">Watching for: {m.titles.join(", ")}</p>}
                  <p className="text-xs text-foreground-secondary">
                    {m.lastCheck
                      ? `Last check ${m.lastCheck.status === "completed" ? "finished" : m.lastCheck.status.replace("_", " ")} ${day(m.lastCheck.finishedAt)}: ${formatCount(m.lastCheck.membersChecked)} checked, ${formatCount(m.lastCheck.signals)} signals, ${formatCount(m.lastCheck.credits)} credits${m.lastCheck.baseline ? " (baseline: first check records the starting point)" : ""}.`
                      : NOT_CHECKED}
                    {m.nextCheckAt && ` Next check ${day(m.nextCheckAt)}.`}
                  </p>
                  {m.budget && (
                    <p className="text-xs text-foreground-secondary">
                      Budget: {formatCount(m.budget.used)} of {formatCount(m.budget.monthlyBudget)} credits this month
                      {m.budget.exhausted ? `, paused until ${day(m.budget.resetsAt)}` : ""}.
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-xs text-foreground-secondary">No monitors on this list yet.</p>
        )}
        <CreateMonitor listId={listId} isPeople={isPeople} onCreated={refresh} />
      </CardContent>
    </Card>
  );
}

function CreateMonitor({ listId, isPeople, onCreated }: { listId: string; isPeople: boolean; onCreated: () => void }) {
  const kind = isPeople ? "job_changes" : "new_people";
  const [titles, setTitles] = useState("");
  const [cadence, setCadence] = useState(isPeople ? "monthly" : "weekly");
  const [budget, setBudget] = useState("");
  const [estimate, setEstimate] = useState<{ members: number; perCheck: Estimate; perMonthMax: number } | null>(null);
  const [estimateError, setEstimateError] = useState<string | null>(null);
  const [estimateTick, setEstimateTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (!isPeople) return;
    setEstimateError(null);
    fetchJson<{ members: number; perCheck: Estimate; perMonthMax: number }>(`/api/gtm/monitors/estimate?listId=${encodeURIComponent(listId)}&kind=${kind}&cadence=${cadence}`)
      .then(setEstimate)
      .catch((e: unknown) => {
        setEstimate(null);
        setEstimateError(e instanceof Error ? e.message : "Failed to price the monitor");
      });
  }, [listId, kind, cadence, isPeople, estimateTick]);

  async function create() {
    setBusy(true);
    setMessage(null);
    try {
      await fetchJson("/api/gtm/monitors", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          listId,
          kind,
          cadence,
          titles: titles.split(/[,\n]/).map((t) => t.trim()).filter(Boolean),
          monthlyBudget: isPeople ? budget : undefined,
        }),
      });
      setMessage({ ok: true, text: "Monitor created. Its first check runs within the hour and records a baseline." });
      setTitles("");
      onCreated();
    } catch (e) {
      setMessage({ ok: false, text: e instanceof FetchJsonError ? e.message : "Could not reach the server. Nothing was created." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2 border-t border-border pt-3">
      <p className="font-medium text-foreground">{isPeople ? "Watch these people for job changes" : "Watch these accounts"}</p>
      <div className="flex flex-wrap items-end gap-3">
        {!isPeople && (
          <div>
            <Label htmlFor="mon-titles">Job titles to watch for</Label>
            <Input id="mon-titles" value={titles} onChange={(e) => setTitles(e.target.value)} placeholder="VP Sales, Head of Revenue Operations" className="mt-1 w-80" />
          </div>
        )}
        <div>
          <Label htmlFor="mon-cadence">How often</Label>
          <select id="mon-cadence" className={SELECT} value={cadence} onChange={(e) => setCadence(e.target.value)}>
            <option value="weekly">Weekly</option>
            <option value="monthly">Monthly</option>
          </select>
        </div>
        {isPeople && (
          <div>
            <Label htmlFor="mon-budget">Monthly credit budget</Label>
            <Input id="mon-budget" inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value)} placeholder="e.g. 200" className="mt-1 w-32" />
          </div>
        )}
        <Button
          size="sm"
          onClick={create}
          disabled={busy || (isPeople ? budget.trim() === "" : titles.trim() === "")}
        >
          {busy ? "Creating…" : "Create monitor"}
        </Button>
      </div>
      {isPeople && estimateError && (
        <p role="alert" className="text-xs text-danger">
          The credit estimate could not be loaded: {estimateError}.{" "}
          <button type="button" className="underline" onClick={() => setEstimateTick((t) => t + 1)}>Retry</button>
        </p>
      )}
      {isPeople && estimate && (
        <div className="text-xs">
          <p className="text-foreground-secondary">Each check covers {formatCount(estimate.members)} people.</p>
          <CreditEstimate estimate={estimate.perCheck} />
          <p className="text-foreground">
            At this cadence: up to <span className="font-semibold">{formatCount(estimate.perMonthMax)} credits a month</span>. The budget stops it before going over.
          </p>
        </div>
      )}
      {message && <p role={message.ok ? "status" : "alert"} className={`text-xs ${message.ok ? "text-success" : "text-danger"}`}>{message.text}</p>}
    </div>
  );
}
