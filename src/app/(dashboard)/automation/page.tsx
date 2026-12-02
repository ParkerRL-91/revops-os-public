"use client";

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Zap,
  RefreshCw,
  Clock,
  AlertCircle,
  CheckCircle2,
  Pause,
  ShieldCheck,
  Database,
  Bell,
  RotateCcw,
  X,
  Send,
  TrendingUp,
} from "lucide-react";
import { recipeTickBox, type RecipeTickPayload } from "@/lib/cron/tick-status";

type JobType = "data_quality" | "recipe" | "dashboard_delivery" | "report_delivery" | "forecast_snapshot";

interface AutomationJob {
  id: string;
  type: JobType;
  name: string;
  schedule: string;
  scheduleEnabled: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastRunError: string | null;
  status: "healthy" | "paused" | "overdue" | "error";
}

interface SyncStatus {
  lastSync: string | null;
  totalObjects: number;
  errored: number;
  status: "healthy" | "error";
}

interface AlertSummary {
  total: number;
  sent: number;
  skipped: number;
  failed: number;
  byChannel: Record<string, number>;
  bySeverity: Record<string, number>;
}

interface AutomationStatus extends Partial<RecipeTickPayload> {
  jobs: AutomationJob[];
  deliveryJobs?: AutomationJob[];
  sync: SyncStatus | null;
  alerts: AlertSummary;
  heartbeats?: Record<string, string>;
  schedulerStale?: boolean;
}

const statusBadge: Record<string, { variant: "default" | "secondary" | "destructive" | "warning"; label: string }> = {
  healthy: { variant: "default", label: "Healthy" },
  paused: { variant: "secondary", label: "Paused" },
  overdue: { variant: "warning", label: "Overdue" },
  error: { variant: "destructive", label: "Error" },
};

const jobTypeIcon: Record<string, React.ReactNode> = {
  data_quality: <ShieldCheck className="h-4 w-4 text-accent" />,
  recipe: <Database className="h-4 w-4 text-accent" />,
  dashboard_delivery: <Send className="h-4 w-4 text-accent" />,
  report_delivery: <Send className="h-4 w-4 text-accent" />,
  forecast_snapshot: <TrendingUp className="h-4 w-4 text-accent" />,
};

const jobTypeLabel: Record<string, string> = {
  data_quality: "Check",
  recipe: "Recipe",
  dashboard_delivery: "Dashboard",
  report_delivery: "Report",
  forecast_snapshot: "Forecast",
};

export default function AutomationPage() {
  const [data, setData] = useState<AutomationStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [typeFilter, setTypeFilter] = useState<"all" | "data_quality" | "recipe">("all");
  const [statusFilter, setStatusFilter] = useState<"all" | "healthy" | "error" | "overdue" | "paused">("all");
  const [selectedJob, setSelectedJob] = useState<AutomationJob | null>(null);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [retryError, setRetryError] = useState<string | null>(null);

  const fetchData = useCallback(() => {
    setLoading(true);
    setFetchError(null);
    fetch("/api/automation/status")
      .then((r) => { if (!r.ok) throw new Error(`Failed to load (${r.status})`); return r.json(); })
      .then((d) => setData(d))
      .catch((e) => setFetchError(e instanceof Error ? e.message : "Failed to load automation status"))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { fetchData(); }, [fetchData]);

  const allJobs = [...(data?.jobs ?? []), ...(data?.deliveryJobs ?? [])];
  const filteredJobs = allJobs
    .filter((j) => typeFilter === "all" || j.type === typeFilter)
    .filter((j) => statusFilter === "all" || j.status === statusFilter);

  async function handleRetry(job: AutomationJob) {
    setRetrying(job.id);
    setRetryError(null);
    try {
      const res = job.type === "data_quality"
        ? await fetch("/api/data-quality/run", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ checkId: job.id }),
          })
        : await fetch(`/api/recipes/${job.id}/run`, { method: "POST" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `Retry failed (${res.status})`);
      }
      // Refresh data after retry and update selected job
      fetchData();
      setSelectedJob(null);
    } catch (e) {
      setRetryError(e instanceof Error ? e.message : "Retry failed");
    } finally {
      setRetrying(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Automation</h1>
          <p className="text-sm text-foreground-secondary">
            Scheduled jobs, sync status, and alert summary
          </p>
        </div>
        <Button variant="outline" className="gap-2" onClick={fetchData}>
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      </div>

      {/* Error banners */}
      {fetchError && (
        <div className="flex items-center gap-2 rounded-lg border border-danger/30 bg-danger/10 px-4 py-3">
          <AlertCircle className="h-4 w-4 text-danger shrink-0" />
          <p className="text-sm text-foreground-secondary">{fetchError}</p>
          <Button variant="outline" size="sm" className="ml-auto" onClick={fetchData}>Retry</Button>
        </div>
      )}
      {retryError && (
        <div className="flex items-center gap-2 rounded-lg border border-danger/30 bg-danger/10 px-4 py-3">
          <AlertCircle className="h-4 w-4 text-danger shrink-0" />
          <p className="text-sm text-foreground-secondary">{retryError}</p>
          <button onClick={() => setRetryError(null)} className="ml-auto text-foreground-muted hover:text-foreground"><X className="h-4 w-4" /></button>
        </div>
      )}
      {!loading && data?.schedulerStale && (
        <div className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 px-4 py-3">
          <AlertCircle className="h-4 w-4 text-warning shrink-0 mt-0.5" />
          <p className="text-sm text-foreground-secondary">
            No scheduled job has reported in over 30 minutes, which means the external cron scheduler that drives these jobs appears not to be running. Configure a scheduler to call the cron endpoints on their cadences as described in the{" "}
            <a
              href="https://github.com/your-org/revops-os#scheduled-jobs"
              target="_blank"
              rel="noreferrer"
              className="font-medium text-accent hover:underline"
            >
              README under Scheduled Jobs
            </a>
            .
          </p>
        </div>
      )}

      {!loading && data && (() => {
        const { tone, lines } = recipeTickBox(data, (iso) => new Date(iso).toLocaleString());
        const needsAttention = tone === "warning";
        return (
          <div
            data-testid="recipe-tick-status"
            className={`flex items-start gap-2 rounded-lg border px-4 py-3 ${
              needsAttention ? "border-warning/30 bg-warning/10" : "border-border bg-surface"
            }`}
          >
            {needsAttention ? (
              <AlertCircle className="h-4 w-4 text-warning shrink-0 mt-0.5" />
            ) : (
              <Clock className="h-4 w-4 text-foreground-muted shrink-0 mt-0.5" />
            )}
            <div className="space-y-0.5">
              {lines.map((line) => (
                <p key={line} className="text-sm text-foreground-secondary">{line}</p>
              ))}
            </div>
          </div>
        );
      })()}

      {/* Summary Cards */}
      <div className="grid grid-cols-4 gap-4">
        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-2 mb-1">
              <Zap className="h-4 w-4 text-foreground-secondary" />
              <p className="text-xs font-medium text-foreground-secondary">Scheduled Jobs</p>
            </div>
            <p className="text-2xl font-bold text-foreground">{allJobs.length}</p>
            <p className="text-xs text-foreground-muted mt-0.5">
              {allJobs.filter((j) => j.scheduleEnabled).length} active
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-2 mb-1">
              <RefreshCw className="h-4 w-4 text-foreground-secondary" />
              <p className="text-xs font-medium text-foreground-secondary">Sync Status</p>
            </div>
            <p className="text-2xl font-bold text-foreground">
              {data?.sync ? (data.sync.status === "healthy" ? "OK" : "Error") : "\u2014"}
            </p>
            <p className="text-xs text-foreground-muted mt-0.5">
              {data?.sync?.lastSync
                ? `Last: ${new Date(data.sync.lastSync).toLocaleString()}`
                : "No sync yet"}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-2 mb-1">
              <Bell className="h-4 w-4 text-foreground-secondary" />
              <p className="text-xs font-medium text-foreground-secondary">Alerts (7d)</p>
            </div>
            <p className="text-2xl font-bold text-foreground">{data?.alerts.sent ?? 0}</p>
            <p className="text-xs text-foreground-muted mt-0.5">
              sent
              {data?.alerts.skipped ? ` · ${data.alerts.skipped} skipped` : ""}
              {data?.alerts.failed ? ` · ${data.alerts.failed} failed` : ""}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-2 mb-1">
              <AlertCircle className="h-4 w-4 text-foreground-secondary" />
              <p className="text-xs font-medium text-foreground-secondary">Issues</p>
            </div>
            <p className="text-2xl font-bold text-foreground">
              {allJobs.filter((j) => j.status === "overdue" || j.status === "error").length +
                (data?.sync?.errored ?? 0)}
            </p>
            <p className="text-xs text-foreground-muted mt-0.5">
              Jobs overdue or errored
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Job List */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle>Scheduled Jobs</CardTitle>
              <CardDescription>All automated data quality checks and recipes</CardDescription>
            </div>
            <div className="flex gap-3">
              {/* Status filter */}
              <div className="flex gap-1">
                {(["all", "healthy", "error", "overdue", "paused"] as const).map((f) => (
                  <Button
                    key={f}
                    variant={statusFilter === f ? "default" : "outline"}
                    size="sm"
                    className="text-xs"
                    onClick={() => setStatusFilter(f)}
                  >
                    {f === "all" ? "All Status" : f.charAt(0).toUpperCase() + f.slice(1)}
                  </Button>
                ))}
              </div>
              {/* Type filter */}
              <div className="flex gap-1">
                {(["all", "data_quality", "recipe"] as const).map((f) => (
                  <Button
                    key={f}
                    variant={typeFilter === f ? "default" : "outline"}
                    size="sm"
                    className="text-xs"
                    onClick={() => setTypeFilter(f)}
                  >
                    {f === "all" ? "All" : f === "data_quality" ? "Checks" : "Recipes"}
                  </Button>
                ))}
              </div>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex items-center justify-center py-12 text-foreground-muted">
              <RefreshCw className="h-5 w-5 animate-spin mr-2" />
              <span className="text-sm">Loading...</span>
            </div>
          ) : filteredJobs.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-center text-foreground-muted">
              <Clock className="h-10 w-10 mb-3" />
              <p className="text-sm font-medium text-foreground-secondary">You have no scheduled jobs yet</p>
              <p className="text-xs mt-1 max-w-md">
                Jobs appear here once you set a schedule on a data-quality check or a recipe. Scheduled jobs are executed by an external cron that calls the app on an interval, as documented in the README under Scheduled Jobs.
              </p>
              <div className="mt-4 flex items-center gap-4">
                <Link href="/data-quality" className="text-xs font-medium text-accent hover:underline">
                  Schedule a data-quality check
                </Link>
                <Link href="/recipes" className="text-xs font-medium text-accent hover:underline">
                  Schedule a recipe
                </Link>
              </div>
            </div>
          ) : (
            <table className="w-full">
              <thead>
                <tr className="border-b border-border text-left">
                  <th className="pb-3 text-xs font-medium text-foreground-secondary">Job</th>
                  <th className="pb-3 text-xs font-medium text-foreground-secondary">Type</th>
                  <th className="pb-3 text-xs font-medium text-foreground-secondary">Schedule</th>
                  <th className="pb-3 text-xs font-medium text-foreground-secondary">Last Run</th>
                  <th className="pb-3 text-xs font-medium text-foreground-secondary">Next Run</th>
                  <th className="pb-3 text-xs font-medium text-foreground-secondary">Status</th>
                  <th className="pb-3 text-xs font-medium text-foreground-secondary">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredJobs.map((job) => {
                  const badge = statusBadge[job.status] ?? statusBadge.healthy;
                  return (
                    <tr
                      key={job.id}
                      className="border-b border-border-subtle cursor-pointer hover:bg-background-secondary/50 transition-colors"
                      onClick={() => setSelectedJob(job)}
                    >
                      <td className="py-3">
                        <div className="flex items-center gap-2">
                          {jobTypeIcon[job.type]}
                          <span className="text-sm font-medium text-foreground">{job.name}</span>
                        </div>
                      </td>
                      <td className="py-3">
                        <Badge variant="secondary" className="text-[10px]">
                          {jobTypeLabel[job.type] ?? job.type}
                        </Badge>
                      </td>
                      <td className="py-3 text-sm text-foreground-secondary">
                        {job.schedule}
                      </td>
                      <td className="py-3 text-sm text-foreground-secondary">
                        {job.lastRunAt ? new Date(job.lastRunAt).toLocaleString() : "Never"}
                      </td>
                      <td className="py-3 text-sm text-foreground-secondary">
                        {job.nextRunAt ? new Date(job.nextRunAt).toLocaleString() : "\u2014"}
                      </td>
                      <td className="py-3">
                        <Badge variant={badge.variant}>
                          {job.status === "healthy" && <CheckCircle2 className="h-3 w-3 mr-1" />}
                          {job.status === "paused" && <Pause className="h-3 w-3 mr-1" />}
                          {job.status === "error" && <AlertCircle className="h-3 w-3 mr-1" />}
                          {badge.label}
                        </Badge>
                      </td>
                      <td className="py-3">
                        {(job.status === "error" || job.status === "overdue") &&
                          (job.type === "data_quality" || job.type === "recipe") && (
                          <Button
                            variant="outline"
                            size="sm"
                            className="text-xs gap-1"
                            disabled={retrying === job.id}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleRetry(job);
                            }}
                          >
                            <RotateCcw className={`h-3 w-3 ${retrying === job.id ? "animate-spin" : ""}`} />
                            Retry
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      {/* Job Detail Panel */}
      {selectedJob && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div className="absolute inset-0 bg-black/40" onClick={() => setSelectedJob(null)} />
          <div className="relative w-full max-w-md bg-surface border-l border-border shadow-xl flex flex-col animate-in slide-in-from-right duration-200">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <div>
                <h2 className="text-base font-semibold text-foreground">{selectedJob.name}</h2>
                <p className="text-sm text-foreground-secondary">
                  {jobTypeLabel[selectedJob.type] ?? selectedJob.type}
                </p>
              </div>
              <Button variant="ghost" size="sm" onClick={() => setSelectedJob(null)}>
                <X className="h-4 w-4" />
              </Button>
            </div>
            <div className="flex-1 overflow-auto px-5 py-4 space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <p className="text-xs text-foreground-muted mb-1">Status</p>
                  <Badge variant={statusBadge[selectedJob.status]?.variant ?? "default"}>
                    {statusBadge[selectedJob.status]?.label ?? selectedJob.status}
                  </Badge>
                </div>
                <div>
                  <p className="text-xs text-foreground-muted mb-1">Schedule</p>
                  <p className="text-sm text-foreground">{selectedJob.schedule || "None"}</p>
                </div>
                <div>
                  <p className="text-xs text-foreground-muted mb-1">Last Run</p>
                  <p className="text-sm text-foreground">
                    {selectedJob.lastRunAt ? new Date(selectedJob.lastRunAt).toLocaleString() : "Never"}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-foreground-muted mb-1">Next Run</p>
                  <p className="text-sm text-foreground">
                    {selectedJob.nextRunAt ? new Date(selectedJob.nextRunAt).toLocaleString() : "\u2014"}
                  </p>
                </div>
              </div>

              {selectedJob.lastRunError && (
                <div className="rounded-lg border border-danger/30 bg-danger/10 p-3">
                  <p className="text-xs font-medium text-danger mb-1">Last Error</p>
                  <p className="text-xs text-foreground-secondary">{selectedJob.lastRunError}</p>
                </div>
              )}

              {(selectedJob.status === "error" || selectedJob.status === "overdue") &&
                (selectedJob.type === "data_quality" || selectedJob.type === "recipe") && (
                <Button
                  className="w-full gap-2"
                  disabled={retrying === selectedJob.id}
                  onClick={() => handleRetry(selectedJob)}
                >
                  <RotateCcw className={`h-4 w-4 ${retrying === selectedJob.id ? "animate-spin" : ""}`} />
                  {retrying === selectedJob.id ? "Retrying..." : "Retry Now"}
                </Button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
