"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Plus,
  ArrowLeft,
  Database,
  BarChart3,
  Check,
  Play,
  RefreshCw,
  FileText,
  Download,
  Clock,
  AlertCircle,
  History,
  Eye,
  Sparkles,
  Pencil,
} from "lucide-react";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { fetchJson } from "@/lib/fetch-json";
import { DataTable } from "@/components/charts/data-table";
import { BarChart } from "@/components/charts/bar-chart";
import { buildChartSeries } from "@/lib/reports/chart-data";
import { PRE_BUILT_REPORTS } from "@/lib/reports/pre-built";
import {
  columnHeader,
  describeFilters,
  formatReportValue,
  inferColumns,
} from "@/lib/reports/format";
import { DEFAULT_ORG_SETTINGS } from "@/lib/fiscal";
import { exportToPdf, exportToPng } from "@/lib/export";
import type { ReportColumn } from "@/lib/reports/format";
import { useCellFormatter } from "@/components/guided-metrics/result-view";
import { toast } from "sonner";

interface Report {
  id: string;
  name: string;
  description: string | null;
  sourceType: string;
  preBuiltKey: string | null;
  recipeId: string | null;
  displayMode: string;
  lastRunAt: string | null;
  lastRunRowCount: number | null;
  createdAt: string;
  scheduleEnabled: boolean;
  scheduleCron: string | null;
  scheduleRecipients: string[] | null;
  lastScheduleRunAt: string | null;
  lastScheduleStatus: string | null;
  lastScheduleError: string | null;
  /** Guided metric reports keep their template, answers and column formats here. */
  chartConfig?: {
    guided?: {
      templateId: string;
      columns: ReportColumn[];
      definition?: string[];
    };
  } | null;
}

interface Recipe {
  id: string;
  name: string;
}

interface ReportSnapshot {
  id: string;
  executedAt: string;
  rowCount: number;
  durationMs: number | null;
}

export function parseRecipientEmails(raw: string): string[] {
  return raw
    .split(",")
    .map((email) => email.trim())
    .filter((email) => email.length > 0);
}

const PRE_BUILT_OPTIONS = [
  { key: "pipeline_by_stage", label: "Pipeline by Stage" },
  { key: "win_loss_analysis", label: "Win/Loss Analysis" },
  { key: "deal_velocity", label: "Deal Velocity" },
  { key: "revenue_waterfall", label: "Revenue Waterfall" },
  { key: "closed_deals_by_month", label: "Closed Deals by Month" },
  { key: "rep_activity_summary", label: "Rep Activity Summary" },
];

const NO_PIPELINES: never[] = [];

export default function ReportsPage() {
  const [view, setView] = useState<"list" | "create" | "run">("list");
  const [reports, setReports] = useState<Report[]>([]);
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [loadingReports, setLoadingReports] = useState(true);
  const [reportsError, setReportsError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Form state
  const [formName, setFormName] = useState("");
  const [formDescription, setFormDescription] = useState("");
  const [sourceType, setSourceType] = useState<"recipe" | "pre_built">(
    "pre_built"
  );
  const [selectedRecipeId, setSelectedRecipeId] = useState("");
  const [selectedPreBuiltKey, setSelectedPreBuiltKey] = useState(
    "pipeline_by_stage"
  );
  const [displayMode, setDisplayMode] = useState("table");
  const [scheduleCron, setScheduleCron] = useState("");
  const [scheduleRecipients, setScheduleRecipients] = useState("");

  // Run state
  const [activeReport, setActiveReport] = useState<Report | null>(null);
  const [runData, setRunData] = useState<Record<string, unknown>[]>([]);
  const [runLoading, setRunLoading] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const [homeCurrency, setHomeCurrency] = useState(DEFAULT_ORG_SETTINGS.defaultCurrency);
  // Guided metric reports format owner, stage and pipeline IDs as names.
  const formatGuidedCell = useCellFormatter(homeCurrency, NO_PIPELINES);

  // History state
  const [showHistory, setShowHistory] = useState(false);
  const [snapshots, setSnapshots] = useState<ReportSnapshot[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [viewingSnapshotId, setViewingSnapshotId] = useState<string | null>(
    null
  );

  const fetchReports = useCallback(() => {
    setLoadingReports(true);
    setReportsError(null);
    fetchJson<{ reports?: Report[] }>("/api/reports")
      .then((d) => setReports(d.reports || []))
      .catch((e: unknown) => {
        setReports([]);
        setReportsError(e instanceof Error ? e.message : "Failed to load reports");
      })
      .finally(() => setLoadingReports(false));
  }, []);

  // Deep link from Guided metrics: /reports?reportId=... runs that report.
  const deepLinkHandled = useRef(false);
  useEffect(() => {
    if (deepLinkHandled.current || loadingReports || typeof window === "undefined") return;
    const id = new URLSearchParams(window.location.search).get("reportId");
    if (!id) return;
    deepLinkHandled.current = true;
    const target = reports.find((r) => r.id === id);
    if (target) runReport(target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadingReports, reports]);

  useEffect(() => {
    fetchReports();
    fetch("/api/recipes")
      .then((r) => r.json())
      .then((d) => setRecipes(d.recipes || []))
      .catch(() => setRecipes([]));
    fetch("/api/settings/org")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.defaultCurrency) setHomeCurrency(d.defaultCurrency);
      })
      .catch(() => {});
  }, [fetchReports]);

  function resetForm() {
    setFormName("");
    setFormDescription("");
    setSourceType("pre_built");
    setSelectedRecipeId("");
    setSelectedPreBuiltKey("pipeline_by_stage");
    setDisplayMode("table");
    setScheduleCron("");
    setScheduleRecipients("");
  }

  async function handleSave(runAfter = false) {
    if (!formName) return;
    setSaving(true);
    try {
      const body: Record<string, unknown> = {
        name: formName,
        description: formDescription || null,
        sourceType,
        displayMode,
      };
      if (sourceType === "recipe") {
        body.recipeId = selectedRecipeId;
      } else {
        body.preBuiltKey = selectedPreBuiltKey;
      }
      if (scheduleCron) {
        body.scheduleEnabled = true;
        body.scheduleCron = scheduleCron;
        body.scheduleRecipients = parseRecipientEmails(scheduleRecipients);
      }

      const res = await fetch("/api/reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        let errBody: { error?: string; message?: string } = {};
        try {
          errBody = await res.json();
        } catch {
          // non-JSON error body; fall back to the status message
        }
        toast.error(errBody.message ?? errBody.error ?? `Failed to save report (${res.status})`);
        return;
      }
      const data = await res.json();
      resetForm();
      fetchReports();
      if (runAfter && data.report?.id) {
        runReport(data.report);
      } else {
        setView("list");
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to save report");
    } finally {
      setSaving(false);
    }
  }

  async function runReport(report: Report) {
    setActiveReport(report);
    setView("run");
    setRunLoading(true);
    setRunError(null);
    setRunData([]);
    setShowHistory(false);
    setViewingSnapshotId(null);
    try {
      const res = await fetch(`/api/reports/${report.id}/run`, {
        method: "POST",
      });
      const data = await res.json();
      if (data.error) {
        setRunError(data.error);
      } else {
        setRunData(data.data || []);
        fetchReports(); // refresh last run info
      }
    } catch (e) {
      setRunError(e instanceof Error ? e.message : "Failed to run report");
    } finally {
      setRunLoading(false);
    }
  }

  async function toggleHistory() {
    if (!activeReport) return;
    if (showHistory) {
      setShowHistory(false);
      return;
    }
    setShowHistory(true);
    setHistoryLoading(true);
    try {
      const res = await fetch(`/api/reports/${activeReport.id}/snapshots`);
      const data = await res.json();
      setSnapshots(data.snapshots || []);
    } catch {
      setSnapshots([]);
    } finally {
      setHistoryLoading(false);
    }
  }

  async function viewSnapshot(snapshotId: string) {
    if (!activeReport) return;
    setRunLoading(true);
    setRunError(null);
    try {
      const res = await fetch(
        `/api/reports/${activeReport.id}/snapshots/${snapshotId}`
      );
      const data = await res.json();
      if (data.error) {
        setRunError(data.error);
      } else {
        setRunData(data.snapshot?.data || []);
        setViewingSnapshotId(snapshotId);
      }
    } catch (e) {
      setRunError(e instanceof Error ? e.message : "Failed to load snapshot");
    } finally {
      setRunLoading(false);
    }
  }

  async function returnToLatest() {
    if (!activeReport) return;
    setViewingSnapshotId(null);
    await runReport(activeReport);
  }

  function exportCSV() {
    if (runData.length === 0) return;
    const headers = Object.keys(runData[0]);
    const csvLines = [
      headers.join(","),
      ...runData.map((row) =>
        headers
          .map((h) => {
            const v = row[h];
            const s = v === null || v === undefined ? "" : String(v);
            return s.includes(",") ? `"${s}"` : s;
          })
          .join(",")
      ),
    ];
    const blob = new Blob([csvLines.join("\n")], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${activeReport?.name || "report"}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function exportPDF() {
    if (runData.length === 0 || !activeReport) return;
    try {
      await exportToPdf(runData, activeReport.name, activeReport.name, {
        description: activeReport.description ?? undefined,
      });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to export PDF");
    }
  }

  async function exportPNG() {
    if (!resultsRef.current || !activeReport) return;
    try {
      await exportToPng(resultsRef.current, activeReport.name);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to export PNG");
    }
  }

  // ─── Run view ─────────────────────────────────────────────────

  if (view === "run" && activeReport) {
    const chartData = buildChartSeries(runData, 20);
    const preBuilt = activeReport.preBuiltKey ? PRE_BUILT_REPORTS[activeReport.preBuiltKey] : undefined;
    const guided = activeReport.sourceType === "guided_metric" ? activeReport.chartConfig?.guided : undefined;
    const reportColumns = preBuilt?.columns ?? guided?.columns ?? inferColumns(runData);
    const tableColumns = reportColumns.map((col) => ({
      field: col.key,
      headerName: columnHeader(col, homeCurrency),
      // Guided reports resolve owner, stage and pipeline IDs to names.
      valueFormatter: (p: { value: unknown }) =>
        guided ? formatGuidedCell(p.value, col.format as never) : formatReportValue(p.value, col.format, homeCurrency),
    }));
    const numericKeys = reportColumns
      .filter((c) => ["currency", "count", "days", "percent", "number", "multiple"].includes(c.format))
      .map((c) => c.key);
    // Numeric strings become numbers so the grid sorts them numerically.
    const tableRows = runData.map((row) => {
      const out = { ...row };
      for (const k of numericKeys) {
        const v = out[k];
        if (typeof v === "string" && v !== "" && !Number.isNaN(Number(v))) out[k] = Number(v);
      }
      return out;
    });
    const activeFilters = describeFilters(preBuilt?.config.filters);

    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setView("list")}
              className="gap-1.5"
              data-testid="report-back"
            >
              <ArrowLeft className="h-4 w-4" /> Back
            </Button>
            <div>
              <h1 className="text-2xl font-bold text-foreground" data-testid="report-title">
                {activeReport.name}
              </h1>
              {activeReport.description && (
                <p className="text-sm text-foreground-secondary">
                  {activeReport.description}
                </p>
              )}
              {guided?.definition && guided.definition.length > 0 && (
                <p className="text-xs text-foreground-muted" data-testid="report-guided-definition">
                  {guided.definition.join(" ")}
                </p>
              )}
            </div>
          </div>
          <div className="flex gap-2">
            {guided && (
              <Link href={`/reports/guided?reportId=${activeReport.id}`}>
                <Button variant="outline" size="sm" className="gap-1.5" data-testid="report-edit-guided">
                  <Pencil className="h-3.5 w-3.5" />
                  Edit answers
                </Button>
              </Link>
            )}
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={() => runReport(activeReport)}
              disabled={runLoading}
              data-testid="report-rerun"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${runLoading ? "animate-spin" : ""}`}
              />
              Re-run
            </Button>
            <Button
              variant={showHistory ? "default" : "outline"}
              size="sm"
              className="gap-1.5"
              onClick={toggleHistory}
              data-testid="report-history"
            >
              <History className="h-3.5 w-3.5" />
              History
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={exportCSV}
              disabled={runData.length === 0}
              data-testid="report-export-csv"
            >
              <Download className="h-3.5 w-3.5" />
              CSV
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={exportPDF}
              disabled={runData.length === 0}
              data-testid="report-export-pdf"
            >
              <Download className="h-3.5 w-3.5" />
              PDF
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={exportPNG}
              disabled={runData.length === 0}
              data-testid="report-export-png"
            >
              <Download className="h-3.5 w-3.5" />
              PNG
            </Button>
          </div>
        </div>

        {showHistory && (
          <Card data-testid="report-history-panel">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">Run History</CardTitle>
              <CardDescription>
                Past runs of this report, most recent first. Viewing a past
                run shows the rows stored at that time — it does not re-query
                live data.
              </CardDescription>
            </CardHeader>
            <CardContent className="pt-0">
              {historyLoading ? (
                <div className="py-4 text-sm text-foreground-muted">
                  Loading history...
                </div>
              ) : snapshots.length === 0 ? (
                <div className="py-4 text-sm text-foreground-muted">
                  No past runs yet.
                </div>
              ) : (
                <div className="divide-y divide-border">
                  {snapshots.map((snap) => (
                    <div
                      key={snap.id}
                      className="flex items-center justify-between py-2 text-sm"
                      data-testid="history-row"
                    >
                      <div className="flex items-center gap-3">
                        <span className="text-foreground">
                          {new Date(snap.executedAt).toLocaleString()}
                        </span>
                        <span className="text-[10px] text-foreground-muted">
                          {snap.rowCount} rows
                          {snap.durationMs !== null &&
                            ` · ${snap.durationMs}ms`}
                        </span>
                        {viewingSnapshotId === snap.id && (
                          <Badge variant="outline" className="text-[10px]">
                            Viewing
                          </Badge>
                        )}
                      </div>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="gap-1.5"
                        onClick={() => viewSnapshot(snap.id)}
                        disabled={runLoading}
                        data-testid="history-view"
                      >
                        <Eye className="h-3.5 w-3.5" />
                        View
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {viewingSnapshotId && (
          <Card className="border-accent-muted bg-accent-light/40" data-testid="snapshot-banner">
            <CardContent className="flex items-center justify-between py-3 text-sm">
              <span className="text-foreground-secondary">
                Viewing a past run from history — not the latest data.
              </span>
              <Button size="sm" variant="outline" onClick={returnToLatest} data-testid="snapshot-back-to-latest">
                Back to latest
              </Button>
            </CardContent>
          </Card>
        )}

        {runError && (
          <Card className="border-danger bg-danger-muted/50">
            <CardContent className="py-4 text-sm text-danger" data-testid="report-run-error">
              {runError}
            </CardContent>
          </Card>
        )}

        {runLoading ? (
          <Card>
            <CardContent className="flex items-center justify-center py-16" data-testid="report-run-loading">
              <div className="flex items-center gap-2 text-sm text-foreground-muted">
                <RefreshCw className="h-4 w-4 animate-spin" />
                Running report...
              </div>
            </CardContent>
          </Card>
        ) : runData.length === 0 && !runError ? (
          <EmptyState
            title="No results"
            description={
              activeFilters.length > 0
                ? `No records matched this report's filters: ${activeFilters.join("; ")}. Check that HubSpot data has synced and that records meet these conditions.`
                : "This report returned no data. Check that HubSpot data has synced and that the report's filters match existing records."
            }
          />
        ) : (
          <div ref={resultsRef} className="space-y-6" data-testid="report-results">
            {(activeReport.displayMode === "chart" ||
              activeReport.displayMode === "both") &&
              chartData.length > 0 && (
                <Card>
                  <CardContent className="pt-6" data-testid="report-chart">
                    <BarChart data={chartData} height={300} />
                  </CardContent>
                </Card>
              )}

            {activeReport.displayMode === "chart" &&
              chartData.length === 0 &&
              runData.length > 0 && (
                <EmptyState
                  title="This report can't be charted automatically"
                  description="None of this report's columns resolve to a chartable label/value pair. Switch the report's display mode to Table to see the results."
                />
              )}

            {(activeReport.displayMode === "table" ||
              activeReport.displayMode === "both") &&
              runData.length > 0 && (
                <Card>
                  <CardContent className="pt-6" data-testid="report-table">
                    <DataTable data={tableRows} columns={tableColumns} height={500} />
                  </CardContent>
                </Card>
              )}
          </div>
        )}
      </div>
    );
  }

  // ─── Create new report form ─────────────────────────────────

  if (view === "create") {
    return (
      <div className="space-y-6">
        <div className="flex items-center gap-3">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setView("list")}
            className="gap-1.5"
            data-testid="report-form-back"
          >
            <ArrowLeft className="h-4 w-4" /> Back
          </Button>
          <h1 className="text-2xl font-bold text-foreground">Create New Report</h1>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Report Configuration</CardTitle>
            <CardDescription>
              Choose a data source and configure how the report is displayed and
              scheduled.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            <div className="grid grid-cols-2 gap-6">
              <div>
                <label className="text-sm font-medium text-foreground-secondary">
                  Report Name
                </label>
                <input
                  type="text"
                  value={formName}
                  data-testid="report-form-name"
                  onChange={(e) => setFormName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
                  placeholder="e.g., Weekly Pipeline Summary"
                />
              </div>
              <div>
                <label className="text-sm font-medium text-foreground-secondary">
                  Description
                </label>
                <input
                  type="text"
                  value={formDescription}
                  data-testid="report-form-description"
                  onChange={(e) => setFormDescription(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
                  placeholder="What this report shows..."
                />
              </div>
            </div>

            <div>
              <label className="text-sm font-medium text-foreground-secondary">
                Data Source
              </label>
              <Link
                href="/reports/guided"
                className="mt-2 flex items-center justify-between rounded-lg border-2 border-dashed border-accent-muted p-4 hover:bg-accent-light/40"
                data-testid="report-source-guided"
              >
                <span>
                  <span className="flex items-center gap-2 text-sm font-semibold text-foreground">
                    <Sparkles className="h-4 w-4 text-accent" /> Guided metrics
                  </span>
                  <span className="mt-1 block text-xs text-foreground-secondary">
                    Not sure where to start? Answer a few plain-English questions and we will pick the metric and set it up.
                  </span>
                </span>
                <span className="text-xs font-medium text-accent">Start</span>
              </Link>
              <div className="mt-2 grid grid-cols-2 gap-3">
                <div
                  className={`rounded-lg border-2 p-4 cursor-pointer ${
                    sourceType === "recipe"
                      ? "border-accent-muted bg-accent-light"
                      : "border-border"
                  }`}
                  onClick={() => setSourceType("recipe")}
                  data-testid="report-source-recipe"
                >
                  <div className="flex items-center gap-2 mb-2">
                    <Database className="h-4 w-4 text-accent" />
                    <span className="text-sm font-semibold text-foreground">
                      From Recipe
                    </span>
                  </div>
                  <select
                    value={selectedRecipeId}
                    data-testid="report-form-recipe"
                    onChange={(e) => {
                      setSelectedRecipeId(e.target.value);
                      setSourceType("recipe");
                    }}
                    className="w-full rounded-lg border border-border px-3 py-2 text-sm"
                  >
                    <option value="">
                      {recipes.length === 0
                        ? "No recipes available"
                        : "Select a recipe"}
                    </option>
                    {recipes.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div
                  className={`rounded-lg border-2 p-4 cursor-pointer ${
                    sourceType === "pre_built"
                      ? "border-accent-muted bg-accent-light"
                      : "border-border"
                  }`}
                  onClick={() => setSourceType("pre_built")}
                  data-testid="report-source-prebuilt"
                >
                  <div className="flex items-center gap-2 mb-2">
                    <BarChart3 className="h-4 w-4 text-foreground-secondary" />
                    <span className="text-sm font-semibold text-foreground">
                      Pre-built Report
                    </span>
                  </div>
                  <select
                    value={selectedPreBuiltKey}
                    data-testid="report-form-prebuilt"
                    onChange={(e) => {
                      setSelectedPreBuiltKey(e.target.value);
                      setSourceType("pre_built");
                    }}
                    className="w-full rounded-lg border border-border px-3 py-2 text-sm"
                  >
                    {PRE_BUILT_OPTIONS.map((o) => (
                      <option key={o.key} value={o.key}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-6">
              <div>
                <label className="text-sm font-medium text-foreground-secondary">
                  Display Mode
                </label>
                <select
                  value={displayMode}
                  data-testid="report-form-display-mode"
                  onChange={(e) => setDisplayMode(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
                >
                  <option value="table">Table Only</option>
                  <option value="chart">Chart Only</option>
                  <option value="both">Table + Chart</option>
                </select>
              </div>
              <div>
                <label className="text-sm font-medium text-foreground-secondary">
                  Schedule
                </label>
                <select
                  value={scheduleCron}
                  data-testid="report-form-schedule"
                  onChange={(e) => setScheduleCron(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
                >
                  <option value="">No schedule (on-demand)</option>
                  <option value="0 8 * * *">Daily at 8am (UTC)</option>
                  <option value="0 8 * * 1">Weekly (Monday 8am UTC)</option>
                  <option value="0 8 1 * *">Monthly (1st at 8am UTC)</option>
                </select>
              </div>
              <div>
                <label className="text-sm font-medium text-foreground-secondary">
                  Email Recipients
                </label>
                <input
                  type="text"
                  value={scheduleRecipients}
                  data-testid="report-form-recipients"
                  onChange={(e) => setScheduleRecipients(e.target.value)}
                  disabled={!scheduleCron}
                  className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm disabled:opacity-50"
                  placeholder="email1@co.com, email2@co.com"
                />
              </div>
            </div>

            <div className="flex items-center gap-3 pt-2">
              <Button
                className="gap-1.5"
                onClick={() => handleSave(false)}
                disabled={saving || !formName}
                data-testid="report-save"
              >
                {saving ? (
                  <RefreshCw className="h-4 w-4 animate-spin" />
                ) : (
                  <Check className="h-4 w-4" />
                )}
                Save Report
              </Button>
              <Button
                variant="outline"
                className="gap-1.5"
                onClick={() => handleSave(true)}
                disabled={saving || !formName}
                data-testid="report-save-run"
              >
                Save & Run Now
              </Button>
              <Button variant="ghost" onClick={() => setView("list")} data-testid="report-form-cancel">
                Cancel
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  // ─── List view ────────────────────────────────────────────────

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Reports</h1>
          <p className="text-sm text-foreground-secondary">
            Saved reports from recipes and pre-built analytics. Run on-demand or
            on a schedule. Export as PDF, CSV, or PNG.
          </p>
        </div>
        <div className="flex gap-2">
          <Link href="/reports/guided">
            <Button variant="outline" className="gap-2" data-testid="report-guided">
              <Sparkles className="h-4 w-4" />
              Guided metrics
            </Button>
          </Link>
          <Button onClick={() => setView("create")} className="gap-2" data-testid="report-create">
            <Plus className="h-4 w-4" />
            Create New Report
          </Button>
        </div>
      </div>

      {loadingReports ? (
        <Card>
          <CardContent className="flex items-center justify-center py-16" data-testid="reports-loading">
            <div className="animate-pulse text-sm text-foreground-muted">
              Loading reports...
            </div>
          </CardContent>
        </Card>
      ) : reportsError ? (
        <ErrorState title="Could not load saved reports" message={reportsError} onRetry={fetchReports} />
      ) : reports.length === 0 ? (
        <EmptyState
          title="No reports yet"
          description="Not sure where to start? Guided metrics asks what you want to understand, checks your data, and sets up the report with you. You can also save a report from a recipe or pre-built analytics."
          actionLabel="Set up a report with Guided metrics"
          actionHref="/reports/guided"
        />
      ) : (
        <div className="grid gap-3" data-testid="reports-list">
          {reports.map((report) => (
            <Card key={report.id} data-testid="report-row">
              <CardContent className="flex items-center justify-between p-4">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-accent-light">
                    <FileText className="h-5 w-5 text-accent" />
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-foreground" data-testid="report-name">
                      {report.name}
                    </p>
                    <div className="flex items-center gap-2 mt-0.5">
                      <Badge variant="secondary" className="text-[10px]">
                        {report.sourceType === "recipe"
                          ? "Recipe"
                          : report.sourceType === "guided_metric"
                            ? "Guided metric"
                            : "Pre-built"}
                      </Badge>
                      <Badge variant="outline" className="text-[10px]">
                        {report.displayMode}
                      </Badge>
                      {report.lastRunAt && (
                        <span className="text-[10px] text-foreground-muted">
                          Last run:{" "}
                          {new Date(report.lastRunAt).toLocaleDateString()}
                          {report.lastRunRowCount !== null &&
                            ` (${report.lastRunRowCount} rows)`}
                        </span>
                      )}
                      {report.scheduleEnabled && (
                        <Badge
                          variant="outline"
                          className="gap-1 text-[10px]"
                          title={`Schedule: ${report.scheduleCron ?? "—"} · Recipients: ${
                            report.scheduleRecipients?.length
                              ? report.scheduleRecipients.join(", ")
                              : "none configured — delivery will be skipped"
                          }`}
                        >
                          <Clock className="h-3 w-3" />
                          Scheduled
                        </Badge>
                      )}
                      {report.scheduleEnabled &&
                        !report.scheduleRecipients?.length && (
                          <Badge
                            variant="outline"
                            className="gap-1 border-warning text-[10px] text-warning"
                            title="This schedule has no email recipients, so every delivery run is skipped. Edit the report to add recipients."
                          >
                            <AlertCircle className="h-3 w-3" />
                            No recipients
                          </Badge>
                        )}
                      {report.scheduleEnabled && report.lastScheduleStatus && (
                        <span
                          className={`text-[10px] ${
                            report.lastScheduleStatus === "failed" ||
                            report.lastScheduleStatus === "error"
                              ? "text-destructive"
                              : "text-foreground-muted"
                          }`}
                          title={report.lastScheduleError ?? undefined}
                        >
                          Last delivery:{" "}
                          {report.lastScheduleStatus}
                          {report.lastScheduleRunAt &&
                            ` (${new Date(report.lastScheduleRunAt).toLocaleDateString()})`}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    className="gap-1.5"
                    onClick={() => runReport(report)}
                    data-testid="report-run"
                  >
                    <Play className="h-3.5 w-3.5" />
                    Run
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
