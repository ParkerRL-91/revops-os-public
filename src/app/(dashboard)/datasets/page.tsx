"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import Link from "next/link";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable } from "@/components/charts/data-table";
import { SetupGate } from "@/components/setup-gate";
import { fetchJson, FetchJsonError } from "@/lib/fetch-json";
import { useOwnerMap } from "@/hooks/use-owner-map";
import { useStageMap } from "@/hooks/use-stage-map";
import { MetricTooltip } from "@/components/onboarding/metric-tooltip";
import { parseRecipeConfig } from "@/lib/recipes/config-schema";
import { describeCron } from "@/lib/recipes/cron-validation";
import { humanizeEnumValue } from "@/lib/labels/humanize";
import { datasetStalenessMessage } from "@/lib/dashboard/dataset-transforms";
import {
  HardDrive,
  ArrowRight,
  RefreshCw,
  ChevronDown,
  ChevronUp,
  AlertTriangle,
  Clock,
  FileDown,
  Layers,
  Play,
  Upload,
} from "lucide-react";

interface DatasetRow {
  id: string;
  recipeId: string;
  recipeName: string;
  rowCount: number;
  truncated: boolean;
  executedAt: string;
  lastRunStatus: string | null;
  lastRunError: string | null;
  schedule: string | null;
  scheduleEnabled: boolean;
  nextRunAt: string | null;
  widgetCount: number;
  /** Properties the recipe reads that the org's HubSpot schema no longer has. */
  schemaWarnings?: string[];
}

interface PendingRecipe {
  recipeId: string;
  recipeName: string;
  lastRunStatus: string | null;
  lastRunError: string | null;
  lastRunAt: string | null;
  schedule: string | null;
  scheduleEnabled: boolean;
  nextRunAt: string | null;
}

const BROWSER_ZONE = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return "UTC";
  }
})();

function formatNextRun(iso: string): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: BROWSER_ZONE,
  }).format(new Date(iso));
}

function ScheduleCells({
  schedule,
  scheduleEnabled,
  nextRunAt,
}: {
  schedule: string | null;
  scheduleEnabled: boolean;
  nextRunAt: string | null;
}) {
  if (!schedule) {
    return (
      <>
        <span className="text-xs text-foreground-muted">On demand only</span>
        <span className="text-xs text-foreground-muted">—</span>
      </>
    );
  }
  return (
    <>
      <span className="text-xs text-foreground-secondary" title={schedule}>
        {describeCron(schedule)}
        {!scheduleEnabled && " (paused)"}
      </span>
      <span className="text-xs text-foreground-secondary" title={`Shown in ${BROWSER_ZONE}`}>
        {scheduleEnabled && nextRunAt ? formatNextRun(nextRunAt) : "—"}
      </span>
    </>
  );
}

interface DatasetDetail {
  id: string;
  recipeId: string;
  recipeName: string;
  data: Record<string, unknown>[];
  rowCount: number;
  truncated: boolean;
  executedAt: string;
  lastRunStatus: string | null;
  lastRunError: string | null;
  schemaWarnings?: string[];
}

function formatRelativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const seconds = Math.floor(diff / 1000);
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(iso).toLocaleDateString();
}

function StatusBadge({ status }: { status: string | null }) {
  if (status === "success") {
    return (
      <Badge data-testid="dataset-status" className="bg-success-muted text-success border-0 text-[11px]">
        success
      </Badge>
    );
  }
  if (status === "error") {
    return (
      <Badge data-testid="dataset-status" className="bg-danger-muted text-danger border-0 text-[11px]">
        error
      </Badge>
    );
  }
  return (
    <Badge variant="secondary" className="text-[11px]" data-testid="dataset-status">
      {status ?? "unknown"}
    </Badge>
  );
}

function DatasetDetailRow({ datasetId }: { datasetId: string }) {
  const [detail, setDetail] = useState<DatasetDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ code?: string; message: string } | null>(
    null
  );
  const [retryKey, setRetryKey] = useState(0);
  const { resolveOwner } = useOwnerMap();
  const { resolveStage } = useStageMap();
  // the grid hands back its CSV exporter once ready.
  const exportCsvRef = useRef<((fileName?: string) => void) | null>(null);

  useEffect(() => {
    let cancelled = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true);
    setError(null);
    fetchJson<{ dataset: DatasetDetail }>(`/api/recipes/datasets/${datasetId}`)
      .then((d) => {
        if (!cancelled) setDetail(d.dataset);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        if (e instanceof FetchJsonError) {
          setError({ code: e.code, message: e.message });
        } else {
          setError({ message: "Could not reach the server. Check your connection and try again." });
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [datasetId, retryKey]);

  const rows = Array.isArray(detail?.data) ? detail.data : [];

  // resolve owner/stage IDs and humanize CONSTANT_CASE enums for display,
  // mirroring the dashboard widget's data_table resolver so the datasets detail
  // table reads the same as the rendered widgets. This is display-only.
  const resolvedRows = rows.map((row) => {
    const resolved: Record<string, unknown> = { ...row };
    for (const [key, val] of Object.entries(resolved)) {
      if (val == null || val === "") continue;
      const s = String(val);
      if (key.includes("owner") || key === "hubspot_owner_id") {
        resolved[key] = resolveOwner(s);
      } else if (key.includes("dealstage") || key.includes("pipeline_stage")) {
        resolved[key] = resolveStage(s);
      } else {
        const humanized = humanizeEnumValue(s);
        if (humanized !== s) resolved[key] = humanized;
      }
    }
    return resolved;
  });

  const stalenessMessage = detail
    ? datasetStalenessMessage({
        lastRunStatus: detail.lastRunStatus,
        lastRunError: detail.lastRunError,
        executedAt: detail.executedAt,
      })
    : null;

  return (
    <div className="border-t border-border bg-background-secondary px-4 py-4" data-testid="dataset-detail">
      {loading ? (
        <div className="flex items-center gap-2 text-sm text-foreground-muted py-4 justify-center" data-testid="dataset-detail-loading">
          <RefreshCw className="h-4 w-4 animate-spin" />
          Loading dataset...
        </div>
      ) : error ? (
        <div className="flex flex-col items-center gap-2 py-4 text-center" data-testid="dataset-detail-error">
          <AlertTriangle className="h-5 w-5 text-danger" />
          <p className="text-sm text-foreground">
            {error.code === "dataset_deleted"
              ? "This dataset no longer exists — its recipe may have been deleted or has not been run."
              : `Failed to load this dataset: ${error.message}`}
          </p>
          {error.code !== "dataset_deleted" && (
            <Button
              variant="outline"
              size="sm"
              data-testid="dataset-detail-retry"
              onClick={() => setRetryKey((k) => k + 1)}
            >
              Retry
            </Button>
          )}
        </div>
      ) : (
        <>
          {stalenessMessage && (
            <div className="flex items-center gap-2 rounded-md border border-danger/40 bg-danger-muted px-3 py-2 mb-3 text-xs text-foreground" data-testid="dataset-staleness">
              <Clock className="h-3.5 w-3.5 text-danger shrink-0" />
              <span>{stalenessMessage}</span>
            </div>
          )}
          {(detail?.schemaWarnings ?? []).length > 0 && (
            <div className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning-muted px-3 py-2 mb-3 text-xs text-foreground" data-testid="dataset-schema-warning">
              <AlertTriangle className="h-3.5 w-3.5 text-warning shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                {(detail?.schemaWarnings ?? []).map((w) => <p key={w}>{w}</p>)}
              </div>
            </div>
          )}
          {detail?.truncated && (
            <div className="flex items-center gap-2 rounded-md border border-warning/40 bg-warning-muted px-3 py-2 mb-3 text-xs text-foreground" data-testid="dataset-truncated">
              <AlertTriangle className="h-3.5 w-3.5 text-warning shrink-0" />
              <span>
                Showing the first {detail.rowCount.toLocaleString()} rows — the
                recipe hit its row limit; results beyond it are not included.
                Add filters or raise the recipe&apos;s row limit to capture the
                full result set.
              </span>
            </div>
          )}
          {rows.length === 0 ? (
            <p className="text-sm text-foreground-muted text-center py-4" data-testid="dataset-detail-empty">
              No rows in this dataset — the recipe ran successfully but returned
              nothing. Check its filters if you expected data.
            </p>
          ) : (
            <>
              <div className="flex justify-end mb-2">
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-1.5 h-7 text-xs"
                  data-testid="dataset-export-csv"
                  onClick={() =>
                    exportCsvRef.current?.(
                      `${detail?.recipeName ?? "dataset"}.csv`
                    )
                  }
                >
                  <FileDown className="h-3.5 w-3.5" />
                  Export CSV
                </Button>
              </div>
              <DataTable
                data={resolvedRows}
                height={320}
                loading={false}
                onExportReady={(fn) => {
                  exportCsvRef.current = fn;
                }}
              />
            </>
          )}
        </>
      )}
    </div>
  );
}

export default function DatasetsPage() {
  const [datasets, setDatasets] = useState<DatasetRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingRecipe[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [runningIds, setRunningIds] = useState<Set<string>>(new Set());
  const [runErrors, setRunErrors] = useState<Record<string, string>>({});

  const fetchDatasets = useCallback((quiet = false) => {
    if (!quiet) setLoading(true);
    setListError(null);
    return fetchJson<{ datasets: DatasetRow[]; pendingRecipes?: PendingRecipe[] }>("/api/recipes/datasets")
      .then((d) => {
        setDatasets(d.datasets || []);
        setPending(d.pendingRecipes || []);
      })
      .catch((e: unknown) => {
        setDatasets([]);
        setPending([]);
        setListError(
          e instanceof FetchJsonError
            ? `Failed to load datasets: ${e.message}`
            : "Could not reach the server. Check your connection and try again."
        );
      })
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    fetchDatasets();
  }, [fetchDatasets]);

  async function rerun(recipeId: string) {
    setRunningIds((prev) => new Set(prev).add(recipeId));
    setRunErrors((prev) => {
      const next = { ...prev };
      delete next[recipeId];
      return next;
    });
    try {
      const res = await fetch(`/api/recipes/${recipeId}/run`, { method: "POST" });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        const message =
          res.status === 409
            ? "Already running. Wait for the current run to finish, then refresh."
            : (body as { error?: string } | null)?.error ?? `Run failed (HTTP ${res.status}).`;
        setRunErrors((prev) => ({ ...prev, [recipeId]: message }));
      }
    } catch {
      setRunErrors((prev) => ({
        ...prev,
        [recipeId]: "Could not reach the server. Check your connection and try again.",
      }));
    } finally {
      setRunningIds((prev) => {
        const next = new Set(prev);
        next.delete(recipeId);
        return next;
      });
      await fetchDatasets(true);
    }
  }

  function toggleExpand(id: string) {
    setExpandedId((prev) => (prev === id ? null : id));
  }

  return (
    <div className="space-y-6">
      {/* Page header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Datasets</h1>
          <p className="text-sm text-foreground-secondary mt-0.5">
            Saved outputs from recipe runs. Re-running a recipe overwrites its dataset.
          </p>
        </div>
        <Link href="/recipes">
          <Button variant="outline" size="sm" className="gap-1.5" data-testid="datasets-go-to-recipes">
            Go to Recipes
            <ArrowRight className="h-3.5 w-3.5" />
          </Button>
        </Link>
      </div>

      {/* Content */}
      {loading ? (
        <Card>
          <CardContent className="flex items-center justify-center py-16" data-testid="datasets-loading">
            <div className="flex items-center gap-2 text-sm text-foreground-muted">
              <RefreshCw className="h-4 w-4 animate-spin" />
              Loading datasets...
            </div>
          </CardContent>
        </Card>
      ) : listError ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center gap-3 py-16 text-center" data-testid="datasets-error">
            <AlertTriangle className="h-6 w-6 text-danger" />
            <p className="text-sm text-foreground">{listError}</p>
            <Button variant="outline" size="sm" onClick={() => fetchDatasets()} data-testid="datasets-retry">
              Retry
            </Button>
          </CardContent>
        </Card>
      ) : datasets.length === 0 && pending.length === 0 ? (
        <Card>
          <CardContent>
            <SetupGate
              icon={HardDrive}
              title="No datasets yet"
              description="A dataset is produced by running a recipe, and each dataset feeds dashboard widgets for live reporting. Create and run a recipe to generate your first dataset."
              actionLabel="Go to Recipes"
              actionHref="/recipes"
            />
          </CardContent>
        </Card>
      ) : (
        <>
        {datasets.length > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">All Datasets</CardTitle>
            <CardDescription className="text-xs" data-testid="datasets-count">
              {datasets.length} dataset{datasets.length !== 1 ? "s" : ""} — one per recipe
            </CardDescription>
          </CardHeader>
          <CardContent className="p-0 overflow-x-auto">
            <div className="border-t border-border min-w-[1180px]">
              {/* Table header */}
              <div className="grid grid-cols-[1fr_110px_100px_100px_80px_170px_150px_210px] gap-4 px-4 py-2.5 text-[11px] font-semibold text-foreground-muted uppercase tracking-wide bg-background-secondary">
                <span>Recipe Name</span>
                <span>Rows</span>
                <span>Used By</span>
                <span>Last Run</span>
                <span>Status</span>
                <span>
                  <MetricTooltip helpId="recipe_scheduling">Schedule</MetricTooltip>
                </span>
                <span title={`Shown in ${BROWSER_ZONE}`}>Next Run</span>
                <span></span>
              </div>

              {datasets.map((ds) => (
                <div key={ds.id} className="border-t border-border-subtle" data-testid="dataset-row">
                  {/* Row */}
                  <div className="grid grid-cols-[1fr_110px_100px_100px_80px_170px_150px_210px] gap-4 px-4 py-3 items-center hover:bg-surface-hover transition-colors">
                    {/* deep-link straight to this dataset's recipe
                        (?recipe=<id> handling added in). */}
                    <span className="flex items-center gap-1.5 min-w-0">
                      <Link
                        href={`/recipes?recipe=${ds.recipeId}`}
                        title="Open in Recipes"
                        data-testid="dataset-name"
                        className="text-sm font-medium text-foreground truncate hover:text-accent hover:underline"
                      >
                        {ds.recipeName}
                      </Link>
                      {(ds.schemaWarnings ?? []).length > 0 && (
                        <span
                          title={(ds.schemaWarnings ?? []).join("\n")}
                          aria-label={`${(ds.schemaWarnings ?? []).length} schema warning(s)`}
                          className="inline-flex shrink-0"
                        >
                          <AlertTriangle className="h-3.5 w-3.5 text-warning" />
                        </span>
                      )}
                    </span>
                    <span className="flex items-center gap-1.5 text-sm text-foreground-secondary tabular-nums" data-testid="dataset-rows">
                      {ds.rowCount === 0 ? (
                        <span className="text-xs text-foreground-muted">
                          0 rows — ran successfully
                        </span>
                      ) : (
                        <>
                          {ds.rowCount.toLocaleString()}
                          {ds.truncated && (
                            <span
                              title="This dataset hit the recipe's row limit — rows beyond it are not included."
                              className="inline-flex"
                            >
                              <AlertTriangle className="h-3.5 w-3.5 text-warning" />
                            </span>
                          )}
                        </>
                      )}
                    </span>
                    <span
                      className="flex items-center gap-1.5 text-sm text-foreground-secondary tabular-nums"
                      data-testid="dataset-used-by"
                      title={
                        ds.widgetCount === 0
                          ? "No dashboard widgets use this dataset yet."
                          : `Used by ${ds.widgetCount} dashboard widget${ds.widgetCount !== 1 ? "s" : ""}.`
                      }
                    >
                      {ds.widgetCount > 0 ? (
                        <>
                          <Layers className="h-3.5 w-3.5 text-foreground-muted" />
                          {ds.widgetCount} widget{ds.widgetCount !== 1 ? "s" : ""}
                        </>
                      ) : (
                        <span className="text-xs text-foreground-muted">—</span>
                      )}
                    </span>
                    <span
                      className="text-sm text-foreground-secondary"
                      title={new Date(ds.executedAt).toLocaleString()}
                    >
                      {formatRelativeTime(ds.executedAt)}
                    </span>
                    <StatusBadge status={ds.lastRunStatus} />
                    <ScheduleCells
                      schedule={ds.schedule}
                      scheduleEnabled={ds.scheduleEnabled}
                      nextRunAt={ds.nextRunAt}
                    />
                    <div className="flex items-center gap-1 justify-end">
                      <Button
                        variant="outline"
                        size="sm"
                        className="gap-1 text-xs h-7"
                        disabled={runningIds.has(ds.recipeId)}
                        data-testid="dataset-rerun"
                        onClick={() => rerun(ds.recipeId)}
                      >
                        {runningIds.has(ds.recipeId) ? (
                          <>
                            <RefreshCw className="h-3 w-3 animate-spin" /> Running…
                          </>
                        ) : (
                          <>
                            <Play className="h-3 w-3" /> Re-run
                          </>
                        )}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="gap-1 text-xs h-7"
                        onClick={() => toggleExpand(ds.id)}
                        data-testid="dataset-toggle"
                      >
                        {expandedId === ds.id ? (
                          <>
                            Hide <ChevronUp className="h-3 w-3" />
                          </>
                        ) : (
                          <>
                            View <ChevronDown className="h-3 w-3" />
                          </>
                        )}
                      </Button>
                    </div>
                  </div>
                  {runErrors[ds.recipeId] && (
                    <p role="alert" className="px-4 pb-2 text-xs text-danger" data-testid="dataset-run-error">
                      {runErrors[ds.recipeId]}
                    </p>
                  )}

                  {/* Expanded data table */}
                  {expandedId === ds.id && (
                    <DatasetDetailRow datasetId={ds.id} />
                  )}
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
        )}

        {pending.length > 0 && (
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Recipes with no dataset yet</CardTitle>
              <CardDescription className="text-xs">
                These recipes have never completed a successful run, so no dataset exists for dashboards to read.
              </CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              {pending.map((r) => (
                <div key={r.recipeId} className="border-t border-border-subtle px-4 py-3 space-y-1.5" data-testid="pending-recipe-row">
                  <div className="flex items-center gap-3">
                    <Link
                      href={`/recipes?recipe=${r.recipeId}`}
                      className="text-sm font-medium text-foreground hover:text-accent hover:underline truncate"
                    >
                      {r.recipeName}
                    </Link>
                    <StatusBadge status={r.lastRunStatus ?? "never run"} />
                    <span className="text-xs text-foreground-muted">
                      {r.schedule
                        ? `${describeCron(r.schedule)}${r.scheduleEnabled ? "" : " (paused)"}`
                        : "On demand only"}
                      {r.scheduleEnabled && r.nextRunAt ? `, next run ${formatNextRun(r.nextRunAt)}` : ""}
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      className="ml-auto gap-1 text-xs h-7"
                      disabled={runningIds.has(r.recipeId)}
                      data-testid="pending-run"
                      onClick={() => rerun(r.recipeId)}
                    >
                      {runningIds.has(r.recipeId) ? (
                        <>
                          <RefreshCw className="h-3 w-3 animate-spin" /> Running…
                        </>
                      ) : (
                        <>
                          <Play className="h-3 w-3" /> Run now
                        </>
                      )}
                    </Button>
                  </div>
                  {r.lastRunError && (
                    <p className="text-xs text-danger break-words" data-testid="pending-last-failure">Last failure: {r.lastRunError}</p>
                  )}
                  {runErrors[r.recipeId] && (
                    <p role="alert" className="text-xs text-danger" data-testid="pending-run-error">
                      {runErrors[r.recipeId]}
                    </p>
                  )}
                </div>
              ))}
            </CardContent>
          </Card>
        )}
        </>
      )}

      {!loading && !listError && <ConfigImport onImported={() => fetchDatasets(true)} />}
    </div>
  );
}

function ConfigImport({ onImported }: { onImported: () => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function importConfig() {
    setNotice(null);
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch (e) {
      setErrors([`The text is not valid JSON: ${e instanceof Error ? e.message : "parse error"}`]);
      return;
    }
    const parsed = parseRecipeConfig(json);
    if (!parsed.ok) {
      setErrors(parsed.errors);
      return;
    }
    if (!name.trim()) {
      setErrors(["Enter a name for the imported recipe."]);
      return;
    }
    setErrors([]);
    setSaving(true);
    try {
      const sched = parsed.config.schedule;
      const res = await fetch("/api/recipes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          config: parsed.config,
          schedule: sched?.cron || null,
          scheduleEnabled: !!sched?.cron && sched.enabled === true,
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        const list = (body as { errors?: string[] } | null)?.errors;
        setErrors(list?.length ? list : [(body as { error?: string } | null)?.error ?? `Import failed (HTTP ${res.status}).`]);
        return;
      }
      setNotice(`Imported "${name.trim()}". Run it to produce its first dataset.`);
      setText("");
      setName("");
      onImported();
    } catch {
      setErrors(["Could not reach the server. Check your connection and try again."]);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between">
          <div>
            <CardTitle className="text-base">Import a recipe config</CardTitle>
            <CardDescription className="text-xs">
              Paste a recipe configuration as JSON. It is validated before a recipe is created.
            </CardDescription>
          </div>
          <Button variant="outline" size="sm" className="gap-1.5" onClick={() => setOpen((o) => !o)} data-testid="import-toggle">
            <Upload className="h-3.5 w-3.5" />
            {open ? "Close import" : "Import recipe config"}
          </Button>
        </div>
      </CardHeader>
      {open && (
        <CardContent className="space-y-3">
          <input
            aria-label="Imported recipe name"
            data-testid="import-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Recipe name"
            className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
          />
          <textarea
            aria-label="Recipe config JSON"
            data-testid="import-json"
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={8}
            placeholder='{"baseObject": "deals", "fields": [...]}'
            className="w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs"
          />
          {errors.length > 0 && (
            <ul role="alert" className="list-disc pl-5 text-xs text-danger space-y-0.5" data-testid="import-errors">
              {errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          )}
          {notice && <p className="text-xs text-success" data-testid="import-notice">{notice}</p>}
          <Button size="sm" disabled={saving || !text.trim()} onClick={importConfig} data-testid="import-submit">
            {saving ? "Importing…" : "Validate and import"}
          </Button>
        </CardContent>
      )}
    </Card>
  );
}
