"use client";

import { useState, useEffect, useCallback, useRef, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { hasRole } from "@/lib/auth/roles";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Plus,
  Play,
  Clock,
  Database,
  MoreHorizontal,
  ArrowLeft,
  Eye,
  Pencil,
  Trash2,
  Copy,
  Download,
  Loader2,
  BarChart3,
  LayoutDashboard,
  Upload,
  X,
  Info,
  AlertCircle,
  AlertTriangle,
} from "lucide-react";
import { toast } from "sonner";
import { RecipeWizard } from "@/components/recipe-builder/recipe-wizard";
import { apiErrorMessages } from "@/components/recipe-builder/wizard-logic";
import { RecipeChart } from "@/components/recipe-builder/recipe-chart";
import { EmptyState } from "@/components/empty-state";
import { SetupGate } from "@/components/setup-gate";
import { DataTable } from "@/components/charts/data-table";
import { RunHistory } from "@/components/recipes/run-history";
import { resultsAvailability } from "@/lib/recipes/run-history";
import type { RecipeConfig } from "@/types";

interface SavedRecipe {
  id: string;
  name: string;
  description: string;
  schedule: string | null;
  scheduleEnabled: boolean;
  status: "success" | "error" | "running" | "never_run";
  lastRunAt: string | null;
  lastRunError: string | null;
  /** Properties the recipe reads that the org's HubSpot schema no longer has. */
  schemaWarnings: string[];
  config: RecipeConfig | null;
  baseObject: string;
  joinCount: number;
  createdAt: string;
}

function formatLastRun(lastRunAt: string | null): string {
  if (!lastRunAt) return "Never run";
  const d = new Date(lastRunAt);
  return Number.isNaN(d.getTime()) ? "Never run" : d.toLocaleString();
}

/** Honest output-shape summary for the detail card — never "All fields". */
function describeOutputColumns(cfg: RecipeConfig | null): string {
  if (!cfg) return "—";
  if (cfg.sqlMode) return "Raw SQL";
  if ((cfg.aggregations?.length ?? 0) > 0) {
    const n = (cfg.groupBy?.length ?? 0) + cfg.aggregations.length;
    return `${n} output column(s)`;
  }
  const n = (cfg.fields?.length ?? 0) + (cfg.computedFields?.length ?? 0);
  return `${n} field(s)`;
}

interface RunResult {
  recipeId: string;
  resultId: string;
  status: "success" | "error";
  rowCount: number;
  durationMs: number | null;
  executedAt?: string;
  truncated?: boolean;
  data: Record<string, unknown>[];
}

interface Dataset {
  id: string; // recipeResults.id — stable UUID used by dashboard widgets
  recipeId: string;
  recipeName: string;
  lastUpdated: string;
  rowCount: number;
  data: Record<string, unknown>[];
}

function downloadCsv(data: Record<string, unknown>[], filename: string) {
  if (data.length === 0) return;
  const headers = Object.keys(data[0]);
  const csvRows = [
    headers.join(","),
    ...data.map((row) =>
      headers
        .map((h) => {
          const val = row[h];
          const str = val == null ? "" : String(val);
          // Escape quotes and wrap in quotes if needed
          if (str.includes(",") || str.includes('"') || str.includes("\n")) {
            return `"${str.replace(/"/g, '""')}"`;
          }
          return str;
        })
        .join(",")
    ),
  ];
  const blob = new Blob([csvRows.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function RecipesPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  // Mirrors the server's recipe role matrix: viewers read; managers
  // create, edit, run and preview bulk updates; admins also delete, apply and
  // use SQL mode. The role is the server's effective role from GET
  // /api/recipes (which also covers the local dev fallback), and controls stay
  // hidden until it arrives, so they never flash for a viewer.
  const [role, setRole] = useState<string | null>(null);
  const canEditRecipes = hasRole(role, "manager");
  const canDeleteRecipes = hasRole(role, "admin");
  // Deep-link target from the datasets page (?recipe=<id>) — captured on
  // mount, opened once the list loads.
  const pendingRecipeRef = useRef<string | null>(null);
  const openRecipeIdRef = useRef<string | null>(null);
  const [view, setView] = useState<"list" | "create" | "edit" | "detail">("list");
  const [selectedRecipe, setSelectedRecipe] = useState<SavedRecipe | null>(null);
  const [editingRecipe, setEditingRecipe] = useState<SavedRecipe | null>(null);
  const [activeMenu, setActiveMenu] = useState<string | null>(null);
  const [recipes, setRecipes] = useState<SavedRecipe[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [datasetsError, setDatasetsError] = useState<string | null>(null);
  const [runningIds, setRunningIds] = useState<Set<string>>(new Set());
  const [detailRunning, setDetailRunning] = useState(false);
  const [detailResult, setDetailResult] = useState<RunResult | null>(null);
  const [detailTab, setDetailTab] = useState<"table" | "chart">("table");
  const [datasets, setDatasets] = useState<Dataset[]>([]);
  const [datasetLoading, setDatasetLoading] = useState(false);
  const [datasetError, setDatasetError] = useState<string | null>(null);
  const [historyRefresh, setHistoryRefresh] = useState(0);

  // Bulk update state
  const [bulkUpdateOpen, setBulkUpdateOpen] = useState(false);
  const [bulkMapping, setBulkMapping] = useState({ identifierColumn: "", fieldColumn: "", targetField: "", objectType: "deals" });
  const [bulkPreview, setBulkPreview] = useState<{ records: { hubspotId: string; recordName: string; currentValue: string | null; newValue: string }[]; totalRecords: number; snapshotAt: string } | null>(null);
  const [bulkApplying, setBulkApplying] = useState(false);
  const [bulkResult, setBulkResult] = useState<{ updated: number; failed: number; skipped: number; staleSkipped: number; hubspotSync?: { updated: number; failed: number } | null } | null>(null);
  const [bulkSyncToHubSpot, setBulkSyncToHubSpot] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const loadRecipes = useCallback(async () => {
    try {
      setLoading(true);
      setLoadError(null);
      const res = await fetch("/api/recipes");
      if (res.ok) {
        const data = await res.json();
        setRole(typeof data.role === "string" ? data.role : null);
        // Map the DB row fields the API actually returns (lastRunAt /
        // lastRunStatus / lastRunError) — the render previously read
        // recipe.lastRun / recipe.status, which never existed (R-U1).
        setRecipes(
          (data.recipes ?? []).map((r: Record<string, unknown>) => {
            const cfg = (r.config as RecipeConfig | null) ?? null;
            const savedRecipe: SavedRecipe = {
              id: String(r.id),
              name: String(r.name ?? ""),
              description: String(r.description ?? ""),
              schedule: (r.schedule as string | null) ?? null,
              scheduleEnabled: r.scheduleEnabled === true,
              status: (r.lastRunStatus as SavedRecipe["status"] | null) ?? "never_run",
              lastRunAt: (r.lastRunAt as string | null) ?? null,
              lastRunError: (r.lastRunError as string | null) ?? null,
              schemaWarnings: Array.isArray(r.schemaWarnings) ? r.schemaWarnings.map(String) : [],
              config: cfg,
              baseObject: cfg?.sqlMode ? "Raw SQL" : cfg?.baseObject ?? "—",
              joinCount: cfg?.joins?.length ?? 0,
              createdAt: String(r.createdAt ?? ""),
            };
            return savedRecipe;
          })
        );
      } else {
        const d = await res.json().catch(() => ({}));
        setLoadError(apiErrorMessages(d, "Failed to load recipes").join("; "));
      }
    } catch {
      setLoadError("Failed to load recipes");
    } finally {
      setLoading(false);
    }
  }, []);

  // Load existing dataset metadata on mount so "Recent Datasets" section
  // and staleness indicators are visible without requiring a re-run.
  const loadDatasets = useCallback(async () => {
    try {
      setDatasetsError(null);
      const res = await fetch("/api/recipes/datasets");
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        setDatasetsError(
          `Stored datasets could not be loaded: ${apiErrorMessages(d, `HTTP ${res.status}`).join("; ")}`
        );
        return;
      }
      const body = await res.json();
      const incoming: Dataset[] = (body.datasets ?? []).map(
        (d: { id: string; recipeId: string; recipeName: string; rowCount: number; executedAt: string }) => ({
          id: d.id,
          recipeId: d.recipeId,
          recipeName: d.recipeName,
          lastUpdated: d.executedAt,
          rowCount: d.rowCount,
          data: [], // loaded lazily on CSV download
        })
      );
      setDatasets((prev) => {
        // Merge: session-run results (which have data) take precedence over DB metadata
        const sessionIds = new Set(prev.map((d) => d.recipeId));
        const merged = [...prev, ...incoming.filter((d) => !sessionIds.has(d.recipeId))];
        return merged;
      });
    } catch {
      setDatasetsError("Stored datasets could not be loaded. Check your connection and reload.");
    }
  }, []);

  useEffect(() => {
    loadRecipes();
    loadDatasets();
  }, [loadRecipes, loadDatasets]);

  // Capture ?recipe=<id> immediately and clean the URL (same pattern as the
  // dashboards page's ?newWidget deep link).
  useEffect(() => {
    const id = searchParams.get("recipe");
    if (id) {
      pendingRecipeRef.current = id;
      router.replace("/recipes");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Open the deep-linked recipe once the list has loaded; unknown ids fall
  // back to the list silently.
  useEffect(() => {
    const id = pendingRecipeRef.current;
    if (!id || recipes.length === 0) return;
    pendingRecipeRef.current = null;
    const recipe = recipes.find((r) => r.id === id);
    if (recipe) viewRecipeDetail(recipe);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recipes]);

  // The wizard keeps the schedule inside config.schedule (a RecipeSchedule
  // object). Scheduling only fires when the top-level recipes.scheduleEnabled
  // / nextRunAt columns are set, so lift the cron + enabled flag out and post
  // them at the top level for the POST/PUT routes to persist.
  function liftSchedule(config: RecipeConfig) {
    const schedule = config.schedule?.cron?.trim() ? config.schedule.cron : null;
    const scheduleEnabled = schedule !== null && config.schedule?.enabled === true;
    return { schedule, scheduleEnabled };
  }

  async function handleSaveRecipe(config: RecipeConfig, name: string, description: string) {
    try {
      const { schedule, scheduleEnabled } = liftSchedule(config);

      const res = await fetch("/api/recipes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, description, config, schedule, scheduleEnabled }),
      });
      if (res.ok) {
        toast.success("Recipe saved");
        setView("list");
        loadRecipes();
      } else {
        const d = await res.json().catch(() => ({}));
        toast.error(apiErrorMessages(d, "Failed to save recipe").join("; "));
      }
    } catch {
      toast.error("Failed to save recipe");
    }
  }

  function handleEditRecipe(recipe: SavedRecipe) {
    setActiveMenu(null);
    setEditingRecipe(recipe);
    setView("edit");
  }

  async function handleUpdateRecipe(config: RecipeConfig, name: string, description: string) {
    if (!editingRecipe) return;
    try {
      const { schedule, scheduleEnabled } = liftSchedule(config);
      const res = await fetch(`/api/recipes/${editingRecipe.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, description, config, schedule, scheduleEnabled }),
      });
      if (res.ok) {
        toast.success("Recipe updated");
        setEditingRecipe(null);
        setView("list");
        loadRecipes();
      } else {
        const d = await res.json().catch(() => ({}));
        toast.error(apiErrorMessages(d, "Failed to update recipe").join("; "));
      }
    } catch {
      toast.error("Failed to update recipe");
    }
  }

  async function handleDuplicateRecipe(recipe: SavedRecipe) {
    setActiveMenu(null);
    try {
      // Copy is created disarmed even if the source has an active cron
      // otherwise duplicating silently doubles scheduled runs.
      const res = await fetch("/api/recipes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: `${recipe.name} (copy)`,
          description: recipe.description,
          config: recipe.config,
          schedule: recipe.schedule,
          scheduleEnabled: false,
        }),
      });
      if (res.ok) {
        toast.success(`Duplicated as "${recipe.name} (copy)"`);
        loadRecipes();
      } else {
        const d = await res.json().catch(() => ({}));
        toast.error(apiErrorMessages(d, "Failed to duplicate recipe").join("; "));
      }
    } catch {
      toast.error("Failed to duplicate recipe");
    }
  }

  function handleExportRecipe(recipe: SavedRecipe) {
    setActiveMenu(null);
    const payload = JSON.stringify(
      { name: recipe.name, description: recipe.description, config: recipe.config },
      null,
      2
    );
    const blob = new Blob([payload], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${recipe.name.replace(/\s+/g, "_").toLowerCase()}.recipe.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleDeleteRecipe(recipe: SavedRecipe) {
    setActiveMenu(null);
    const confirmed = window.confirm(
      `Delete recipe "${recipe.name}"? Its dataset and run history are removed too, and any dashboard widgets bound to the dataset will stop loading.`
    );
    if (!confirmed) return;
    try {
      const res = await fetch(`/api/recipes/${recipe.id}`, { method: "DELETE" });
      if (res.ok) {
        toast.success("Recipe deleted");
        setDatasets((prev) => prev.filter((d) => d.recipeId !== recipe.id));
        if (view === "detail") setView("list");
        loadRecipes();
      } else {
        const d = await res.json().catch(() => ({}));
        toast.error(apiErrorMessages(d, "Failed to delete recipe").join("; "));
      }
    } catch {
      toast.error("Failed to delete recipe");
    }
  }

  async function handleRunRecipe(recipeId: string, recipeName?: string) {
    setRunningIds((prev) => new Set(prev).add(recipeId));
    try {
      const res = await fetch(`/api/recipes/${recipeId}/run`, { method: "POST" });
      if (res.ok) {
        const result: RunResult = await res.json();
        setActionError(null);
        // announce the fresh dataset both on a same-page window event and
        // a BroadcastChannel so dashboard widgets on another route/tab refetch.
        window.dispatchEvent(new CustomEvent("revops:dataset-refreshed", { detail: { datasetId: result.resultId } }));
        if (typeof BroadcastChannel !== "undefined") {
          const ch = new BroadcastChannel("revops-datasets");
          ch.postMessage({ datasetId: result.resultId });
          ch.close();
        }
        // Update datasets — always update (even 0 rows) so metadata stays fresh
        setDatasets((prev) => {
          const filtered = prev.filter((d) => d.recipeId !== recipeId);
          return [
            {
              id: result.resultId,
              recipeId,
              recipeName: recipeName ?? recipeId,
              lastUpdated: new Date().toISOString(),
              rowCount: result.rowCount,
              data: result.data ?? [],
            },
            ...filtered,
          ];
        });
        await loadRecipes();
        return result;
      } else {
        const d = await res.json().catch(() => ({}));
        const msg = apiErrorMessages(d, "Failed to run recipe").join("; ");
        setActionError(msg);
        toast.error(msg);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Failed to run recipe";
      setActionError(msg);
      toast.error(msg);
    } finally {
      setRunningIds((prev) => {
        const next = new Set(prev);
        next.delete(recipeId);
        return next;
      });
    }
    return null;
  }

  async function handleListRunClick(e: React.MouseEvent, recipe: SavedRecipe) {
    e.stopPropagation();
    await handleRunRecipe(recipe.id, recipe.name);
  }

  async function handleDetailRunClick() {
    if (!selectedRecipe) return;
    setDetailRunning(true);
    const result = await handleRunRecipe(selectedRecipe.id, selectedRecipe.name);
    setHistoryRefresh((n) => n + 1);
    if (result) {
      setDetailResult(result);
      // Update the selectedRecipe status locally
      setSelectedRecipe((prev) =>
        prev
          ? { ...prev, status: "success" as const, lastRunAt: new Date().toISOString(), lastRunError: null }
          : prev
      );
    }
    setDetailRunning(false);
  }

  // Loads the recipe's stored dataset so opening it shows results without a
  // re-run. "No dataset yet" (empty list entry) is distinct from a failed load.
  async function loadExistingDataset(recipe: SavedRecipe) {
    openRecipeIdRef.current = recipe.id;
    setDatasetLoading(true);
    setDatasetError(null);
    try {
      let datasetId = datasets.find((d) => d.recipeId === recipe.id)?.id;
      if (!datasetId) {
        const listRes = await fetch("/api/recipes/datasets");
        if (!listRes.ok) throw new Error("Could not load this recipe's dataset.");
        const list = await listRes.json();
        datasetId = (list.datasets ?? []).find((d: { recipeId: string }) => d.recipeId === recipe.id)?.id;
      }
      if (!datasetId) return;
      const res = await fetch(`/api/recipes/datasets/${datasetId}`);
      if (openRecipeIdRef.current !== recipe.id) return;
      if (res.status === 404) {
        setDatasets((prev) => prev.filter((d) => d.id !== datasetId));
        return;
      }
      if (!res.ok) throw new Error("Could not load this recipe's dataset.");
      const { dataset } = await res.json();
      if (openRecipeIdRef.current !== recipe.id) return;
      setDetailResult((prev) =>
        prev ?? {
          recipeId: recipe.id,
          resultId: dataset.id,
          status: "success",
          rowCount: dataset.rowCount,
          durationMs: null,
          executedAt: dataset.executedAt,
          truncated: dataset.truncated === true,
          data: dataset.data ?? [],
        }
      );
    } catch (e) {
      if (openRecipeIdRef.current === recipe.id) {
        setDatasetError(e instanceof Error ? e.message : "Could not load this recipe's dataset.");
      }
    } finally {
      if (openRecipeIdRef.current === recipe.id) setDatasetLoading(false);
    }
  }

  function viewRecipeDetail(recipe: SavedRecipe) {
    setSelectedRecipe(recipe);
    setDetailResult(null);
    setDetailTab("table");
    setView("detail");
    void loadExistingDataset(recipe);
  }

  // ─── Create view (wizard) ─────────────────────────────────────

  if (view === "create") {
    return (
      <div className="space-y-6">
        <div className="flex items-center gap-3">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setView("list")}
            className="gap-1.5"
            data-testid="recipe-create-back"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to Recipes
          </Button>
          <h1 className="text-2xl font-bold text-foreground">New Recipe</h1>
        </div>
        <RecipeWizard
          onSave={handleSaveRecipe}
          onCancel={() => setView("list")}
          canUseSqlMode={canDeleteRecipes}
        />
      </div>
    );
  }

  // ─── Edit view (wizard pre-populated) ─────────────────────────

  if (view === "edit" && editingRecipe) {
    return (
      <div className="space-y-6">
        <div className="flex items-center gap-3">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setEditingRecipe(null);
              setView("list");
            }}
            className="gap-1.5"
            data-testid="recipe-edit-back"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to Recipes
          </Button>
          <h1 className="text-2xl font-bold text-foreground">
            Edit Recipe: {editingRecipe.name}
          </h1>
        </div>
        <RecipeWizard
          canUseSqlMode={canDeleteRecipes}
          initialConfig={editingRecipe.config}
          initialName={editingRecipe.name}
          initialDescription={editingRecipe.description}
          onSave={handleUpdateRecipe}
          onCancel={() => {
            setEditingRecipe(null);
            setView("list");
          }}
        />
      </div>
    );
  }

  // ─── Detail view ──────────────────────────────────────────────

  if (view === "detail" && selectedRecipe) {
    return (
      <div className="space-y-6">
        {actionError && (
          <div className="flex items-center gap-2 rounded-lg border border-danger/30 bg-danger/10 px-4 py-3" data-testid="recipe-action-error">
            <AlertCircle className="h-4 w-4 text-danger shrink-0" />
            <p className="text-sm text-foreground-secondary">{actionError}</p>
            <button onClick={() => setActionError(null)} className="ml-auto text-foreground-muted hover:text-foreground"><X className="h-4 w-4" /></button>
          </div>
        )}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setView("list")}
              className="gap-1.5"
              data-testid="recipe-detail-back"
            >
              <ArrowLeft className="h-4 w-4" />
              Back
            </Button>
            <div>
              <h1 className="text-2xl font-bold text-foreground" data-testid="recipe-detail-title">
                {selectedRecipe.name}
              </h1>
              <p className="text-sm text-foreground-secondary">
                {selectedRecipe.description}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {canEditRecipes && (
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => handleEditRecipe(selectedRecipe)}
                data-testid="recipe-detail-edit"
              >
                <Pencil className="h-3.5 w-3.5" />
                Edit
              </Button>
            )}
            {canEditRecipes && (
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => handleDuplicateRecipe(selectedRecipe)}
                data-testid="recipe-detail-duplicate"
              >
                <Copy className="h-3.5 w-3.5" />
                Duplicate
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={() => handleExportRecipe(selectedRecipe)}
              data-testid="recipe-detail-export"
            >
              <Download className="h-3.5 w-3.5" />
              Export
            </Button>
            {canDeleteRecipes && (
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5 text-danger hover:text-danger"
                onClick={() => handleDeleteRecipe(selectedRecipe)}
                data-testid="recipe-detail-delete"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete
              </Button>
            )}
            {detailResult && (
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => router.push(`/dashboards?newWidget=1&datasetId=${detailResult.resultId}`)}
                data-testid="recipe-send-to-dashboard"
              >
                <LayoutDashboard className="h-3.5 w-3.5" />
                Send to Dashboard
              </Button>
            )}
            {canEditRecipes && (
              <Button
                size="sm"
                className="gap-1.5"
                disabled={detailRunning}
                onClick={handleDetailRunClick}
                data-testid="recipe-run-now"
              >
                {detailRunning ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                {detailRunning ? "Running..." : "Run Now"}
              </Button>
            )}
          </div>
        </div>

        {selectedRecipe.schemaWarnings.length > 0 && (
          <div className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 px-4 py-3">
            <AlertTriangle className="h-4 w-4 text-warning mt-0.5 shrink-0" />
            <div className="space-y-1">
              <p className="text-sm font-medium text-foreground">
                This recipe has schema warnings to resolve before you rely on its results.
              </p>
              <ul className="list-disc pl-4 text-xs text-foreground-secondary space-y-0.5">
                {selectedRecipe.schemaWarnings.map((w) => <li key={w}>{w}</li>)}
              </ul>
            </div>
          </div>
        )}

        {/* Recipe metadata. "Linked Dashboards" was removed: it was a
            hardcoded 0 with no data source behind it (R-U6). */}
        <div className="grid grid-cols-4 gap-3">
          {[
            { label: "Base Object", value: selectedRecipe.baseObject },
            { label: "Joins", value: `${selectedRecipe.joinCount} object(s)` },
            { label: "Output", value: describeOutputColumns(selectedRecipe.config) },
            {
              label: "Schedule",
              value:
                selectedRecipe.scheduleEnabled && selectedRecipe.schedule
                  ? selectedRecipe.schedule
                  : "On-demand",
            },
          ].map((m) => (
            <Card key={m.label}>
              <CardContent className="p-4">
                <p className="text-xs font-medium text-foreground-secondary">{m.label}</p>
                <p className="mt-1 text-sm font-semibold text-foreground">
                  {m.value}
                </p>
              </CardContent>
            </Card>
          ))}
        </div>

        {detailResult ? (
          <div className="space-y-3">
            {/* Results header — also shown for a successful 0-row run so it is
                distinguishable from never-run (R-U5). */}
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-semibold text-foreground">Results</h2>
                <Badge variant="secondary" data-testid="recipe-result-rows">{detailResult.rowCount} rows</Badge>
                <span className="text-xs text-foreground-muted">
                  {detailResult.durationMs != null
                    ? `${detailResult.durationMs}ms`
                    : detailResult.executedAt
                      ? `from the run at ${new Date(detailResult.executedAt).toLocaleString()}`
                      : ""}
                </span>
                {detailResult.truncated && <Badge variant="warning">truncated</Badge>}
              </div>
              <div className="flex gap-2">
                {canEditRecipes && (
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-1.5"
                  disabled={detailResult.data.length === 0}
                  onClick={() => {
                    setBulkUpdateOpen(true);
                    setBulkPreview(null);
                    setBulkResult(null);
                    const cols = detailResult.data.length > 0 ? Object.keys(detailResult.data[0]) : [];
                    const idCol = cols.find((c) => c.toLowerCase().includes("hubspot_id")) ?? cols[0] ?? "";
                    setBulkMapping({ identifierColumn: idCol, fieldColumn: cols[1] ?? "", targetField: "", objectType: "deals" });
                  }}
                >
                  <Upload className="h-3.5 w-3.5" />
                  Bulk Update
                </Button>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-1.5"
                  disabled={detailResult.data.length === 0}
                  data-testid="recipe-download-csv"
                  onClick={() =>
                    downloadCsv(
                      detailResult.data,
                      `${selectedRecipe.name.replace(/\s+/g, "_").toLowerCase()}.csv`
                    )
                  }
                >
                  <Download className="h-3.5 w-3.5" />
                  Download CSV
                </Button>
              </div>
            </div>

            {detailResult.data.length === 0 ? (
              <div className="rounded-lg border border-border bg-background-secondary px-4 py-6 text-center" data-testid="recipe-result-empty">
                <p className="text-sm font-medium text-foreground">
                  Run complete — 0 rows matched
                </p>
                <p className="mt-1 text-xs text-foreground-secondary">
                  The recipe executed successfully but no records matched its
                  filters and joins. Loosen a filter, or check that the joined
                  objects have synced associations.
                </p>
              </div>
            ) : (
            <>
            {/* Table / Chart tabs */}
            <div className="flex gap-1 border-b border-border">
              <button
                data-testid="recipe-tab-table"
                onClick={() => setDetailTab("table")}
                className={`flex items-center gap-1.5 px-3 py-2 text-sm font-medium border-b-2 transition-colors ${
                  detailTab === "table"
                    ? "border-accent text-foreground"
                    : "border-transparent text-foreground-secondary hover:text-foreground"
                }`}
              >
                <Database className="h-3.5 w-3.5" />
                Table
              </button>
              <button
                data-testid="recipe-tab-chart"
                onClick={() => setDetailTab("chart")}
                className={`flex items-center gap-1.5 px-3 py-2 text-sm font-medium border-b-2 transition-colors ${
                  detailTab === "chart"
                    ? "border-accent text-foreground"
                    : "border-transparent text-foreground-secondary hover:text-foreground"
                }`}
              >
                <BarChart3 className="h-3.5 w-3.5" />
                Chart
              </button>
            </div>

            {detailTab === "table" ? (
              <DataTable data={detailResult.data} height={500} />
            ) : (
              <RecipeChart data={detailResult.data} height={320} />
            )}
            </>
            )}
          </div>
        ) : datasetLoading ? (
          <div className="flex items-center gap-2 text-sm text-foreground-secondary">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading existing results...
          </div>
        ) : datasetError ? (
          <div className="flex items-center justify-between gap-3 rounded-lg border border-danger/30 bg-danger-muted px-4 py-3" data-testid="recipe-dataset-error">
            <p className="text-sm text-danger">{datasetError}</p>
            <Button variant="outline" size="sm" onClick={() => void loadExistingDataset(selectedRecipe)} data-testid="recipe-dataset-retry">
              Retry loading results
            </Button>
          </div>
        ) : (
          <EmptyState
            title="No results yet"
            description="Run this recipe to generate results."
          />
        )}

        <RunHistory recipeId={selectedRecipe.id} refreshKey={historyRefresh} results={resultsAvailability({
            hasDetailResult: !!detailResult,
            datasetInState: datasets.some((d) => d.recipeId === selectedRecipe.id),
            loading: datasetLoading,
            errored: !!datasetError,
          })}
        />

        {/* Bulk Update Modal */}
        {bulkUpdateOpen && detailResult && detailResult.data.length > 0 && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-overlay">
            <div className="w-full max-w-2xl rounded-xl bg-surface shadow-2xl max-h-[80vh] flex flex-col">
              <div className="flex items-center justify-between border-b border-border px-5 py-4">
                <div>
                  <h2 className="text-base font-semibold text-foreground">Bulk Update CRM Records</h2>
                  <p className="text-xs text-foreground-secondary mt-0.5">
                    Map recipe result columns to CRM fields
                  </p>
                </div>
                <button
                  onClick={() => { setBulkUpdateOpen(false); setBulkPreview(null); setBulkResult(null); }}
                  className="rounded-lg p-1.5 text-foreground-muted hover:bg-surface-hover"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              {bulkResult ? (
                <div className="p-5">
                  <div className="rounded-lg border border-success/30 bg-success/10 p-4">
                    <p className="text-sm font-medium text-success">
                      Bulk update complete: {bulkResult.updated} updated, {bulkResult.failed} failed, {bulkResult.skipped} skipped
                    </p>
                    {bulkResult.hubspotSync && (
                      <p className="text-xs text-foreground-secondary mt-1">
                        HubSpot sync: {bulkResult.hubspotSync.updated} synced, {bulkResult.hubspotSync.failed} failed
                      </p>
                    )}
                  </div>
                  {bulkResult.staleSkipped > 0 && (
                    <div className="mt-3 rounded-lg border border-warning/30 bg-warning/10 p-4">
                      <p className="text-sm font-medium text-warning">
                        {bulkResult.staleSkipped} record(s) were skipped because they changed after this preview was generated. Re-run the recipe and preview again to apply those updates safely.
                      </p>
                    </div>
                  )}
                  <div className="mt-4 flex justify-end">
                    <Button size="sm" onClick={() => { setBulkUpdateOpen(false); setBulkResult(null); }}>Close</Button>
                  </div>
                </div>
              ) : bulkPreview ? (
                <>
                  <div className="flex-1 overflow-y-auto px-5 py-3">
                    <p className="text-xs font-medium text-foreground-secondary mb-2">
                      Preview ({bulkPreview.totalRecords} total records, showing {bulkPreview.records.length})
                    </p>
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-border text-left">
                          <th className="pb-2 text-xs font-medium text-foreground-secondary">Record</th>
                          <th className="pb-2 text-xs font-medium text-foreground-secondary">Current</th>
                          <th className="pb-2 text-xs font-medium text-foreground-secondary">New Value</th>
                        </tr>
                      </thead>
                      <tbody>
                        {bulkPreview.records.map((rec, i) => (
                          <tr key={i} className="border-b border-border-subtle">
                            <td className="py-2 text-foreground">{rec.recordName}</td>
                            <td className="py-2 text-foreground-muted">{rec.currentValue || "\u2014"}</td>
                            <td className="py-2 text-accent font-medium">{rec.newValue}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="flex items-center justify-between border-t border-border px-5 py-3">
                    <Button variant="outline" size="sm" onClick={() => setBulkPreview(null)}>Back</Button>
                    {!canDeleteRecipes ? (
                      <p className="text-xs text-foreground-secondary">An admin must apply this update.</p>
                    ) : (
                    <Button
                      size="sm"
                      disabled={bulkApplying}
                      onClick={async () => {
                        setBulkApplying(true);
                        try {
                          const res = await fetch("/api/recipes/bulk-update", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ mode: "apply", data: detailResult.data, mapping: bulkMapping, syncToHubSpot: bulkSyncToHubSpot, snapshotAt: bulkPreview.snapshotAt }),
                          });
                          if (res.ok) {
                            const data = await res.json();
                            setBulkResult({ updated: data.updated, failed: data.failed, skipped: data.skipped, staleSkipped: data.staleSkipped, hubspotSync: data.hubspotSync });
                            setActionError(null);
                          } else {
                            setActionError(`Bulk update failed (${res.status})`);
                          }
                        } catch (e) { setActionError(e instanceof Error ? e.message : "Bulk update failed"); }
                        finally { setBulkApplying(false); }
                      }}
                    >
                      {bulkApplying ? "Applying..." : `Apply to ${bulkPreview.totalRecords} records`}
                    </Button>
                    )}
                  </div>
                </>
              ) : (
                <div className="p-5 space-y-4">
                  {!bulkSyncToHubSpot && (
                    <div className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2">
                      <Info className="h-4 w-4 text-warning mt-0.5 shrink-0" />
                      <p className="text-xs text-foreground-secondary">
                        Changes will be applied to the local database only. Enable &ldquo;Sync to HubSpot&rdquo; below to also update your CRM.
                      </p>
                    </div>
                  )}
                  {(() => {
                    const cols = Object.keys(detailResult.data[0] ?? {});
                    return (
                      <>
                        <div className="grid grid-cols-2 gap-4">
                          <div>
                            <label className="text-sm font-medium text-foreground-secondary">Record ID Column</label>
                            <select
                              value={bulkMapping.identifierColumn}
                              onChange={(e) => setBulkMapping({ ...bulkMapping, identifierColumn: e.target.value })}
                              className="mt-1 w-full rounded-lg border border-border bg-surface text-foreground px-3 py-2 text-sm"
                            >
                              {cols.map((c) => <option key={c} value={c}>{c}</option>)}
                            </select>
                          </div>
                          <div>
                            <label className="text-sm font-medium text-foreground-secondary">Value Column</label>
                            <select
                              value={bulkMapping.fieldColumn}
                              onChange={(e) => setBulkMapping({ ...bulkMapping, fieldColumn: e.target.value })}
                              className="mt-1 w-full rounded-lg border border-border bg-surface text-foreground px-3 py-2 text-sm"
                            >
                              {cols.map((c) => <option key={c} value={c}>{c}</option>)}
                            </select>
                          </div>
                          <div>
                            <label className="text-sm font-medium text-foreground-secondary">Target CRM Field</label>
                            <input
                              type="text"
                              value={bulkMapping.targetField}
                              onChange={(e) => setBulkMapping({ ...bulkMapping, targetField: e.target.value })}
                              placeholder="e.g., dealstage, amount, hs_lead_status"
                              className="mt-1 w-full rounded-lg border border-border bg-surface text-foreground px-3 py-2 text-sm placeholder:text-foreground-muted"
                            />
                          </div>
                          <div>
                            <label className="text-sm font-medium text-foreground-secondary">Object Type</label>
                            <select
                              value={bulkMapping.objectType}
                              onChange={(e) => setBulkMapping({ ...bulkMapping, objectType: e.target.value })}
                              className="mt-1 w-full rounded-lg border border-border bg-surface text-foreground px-3 py-2 text-sm"
                            >
                              <option value="deals">Deals</option>
                              <option value="contacts">Contacts</option>
                              <option value="companies">Companies</option>
                            </select>
                          </div>
                        </div>
                        <div className="flex items-center gap-3">
                          <label className="flex items-center gap-2 text-sm text-foreground-secondary cursor-pointer">
                            <input
                              type="checkbox"
                              checked={bulkSyncToHubSpot}
                              onChange={(e) => setBulkSyncToHubSpot(e.target.checked)}
                              className="rounded border-border"
                            />
                            Sync to HubSpot
                          </label>
                        </div>
                        <div className="flex justify-end">
                          <Button
                            size="sm"
                            disabled={!bulkMapping.identifierColumn || !bulkMapping.fieldColumn || !bulkMapping.targetField}
                            onClick={async () => {
                              try {
                                const res = await fetch("/api/recipes/bulk-update", {
                                  method: "POST",
                                  headers: { "Content-Type": "application/json" },
                                  body: JSON.stringify({ mode: "preview", data: detailResult.data, mapping: bulkMapping }),
                                });
                                if (res.ok) {
                                  const data = await res.json();
                                  setBulkPreview(data);
                                  setActionError(null);
                                } else {
                                  setActionError(`Preview failed (${res.status})`);
                                }
                              } catch (e) { setActionError(e instanceof Error ? e.message : "Preview failed"); }
                            }}
                          >
                            Preview Changes
                          </Button>
                        </div>
                      </>
                    );
                  })()}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  // ─── List view ────────────────────────────────────────────────

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Data Recipes</h1>
          <p className="text-sm text-foreground-secondary">
            Build reusable, scheduled datasets from your CRM data. Attach to
            dashboard widgets for live reporting.
          </p>
        </div>
        {canEditRecipes && (
          <Button onClick={() => setView("create")} className="gap-2" data-testid="recipe-new">
            <Plus className="h-4 w-4" />
            New Recipe
          </Button>
        )}
      </div>

      {/* Recipe list */}
      {loading ? (
        <div className="flex items-center justify-center py-16 text-sm text-foreground-secondary" data-testid="recipes-loading">
          Loading recipes...
        </div>
      ) : loadError ? (
        <div className="flex flex-col items-center justify-center py-16 gap-3 text-center" data-testid="recipes-load-error">
          <p className="text-sm text-danger">{loadError}</p>
          <button onClick={loadRecipes} className="text-sm text-accent hover:underline" data-testid="recipes-retry">
            Retry
          </button>
        </div>
      ) : recipes.length === 0 ? (
        <SetupGate
          icon={Database}
          title="No recipes yet"
          description="A recipe is a saved query over your synced CRM data that produces a reusable dataset for dashboard widgets. Build your first recipe to turn HubSpot records into a report."
          actionLabel={canEditRecipes ? "New Recipe" : undefined}
          onAction={canEditRecipes ? () => setView("create") : undefined}
          secondaryAction={{ label: "View datasets", href: "/datasets" }}
        />
      ) : (
        <div className="space-y-3">
          {recipes.map((recipe) => (
            <Card key={recipe.id} className="hover:shadow-md transition-shadow" data-testid="recipe-row">
              <CardContent className="flex items-center justify-between p-4">
                <button
                  onClick={() => viewRecipeDetail(recipe)}
                  className="flex items-center gap-4 text-left flex-1"
                  data-testid="recipe-open"
                >
                  <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-accent-light">
                    <Database className="h-5 w-5 text-accent" />
                  </div>
                  <div className="flex-1">
                    <div className="flex items-center gap-2">
                      <p className="text-sm font-medium text-foreground" data-testid="recipe-name">
                        {recipe.name}
                      </p>
                    </div>
                    <p className="text-xs text-foreground-secondary">{recipe.description}</p>
                    <div className="mt-1 flex items-center gap-2">
                      <Badge variant="secondary">{recipe.baseObject}</Badge>
                      {recipe.joinCount > 0 && (
                        <Badge variant="secondary">
                          {recipe.joinCount} join(s)
                        </Badge>
                      )}
                      {recipe.schemaWarnings.length > 0 && (
                        <span className="relative group/drift">
                          <Badge variant="warning" className="gap-1">
                            <AlertTriangle className="h-3 w-3" />
                            {recipe.schemaWarnings.length} schema warning{recipe.schemaWarnings.length === 1 ? "" : "s"}
                          </Badge>
                          <span className="absolute left-0 top-full mt-1 z-20 w-80 rounded-lg border border-warning/30 bg-surface p-3 text-xs text-foreground-secondary shadow-lg opacity-0 group-hover/drift:opacity-100 transition-opacity pointer-events-none">
                            {recipe.schemaWarnings.map((w) => <span key={w} className="block mb-1 last:mb-0">{w}</span>)}
                          </span>
                        </span>
                      )}
                      <span className="text-[10px] text-foreground-muted">
                        Created {new Date(recipe.createdAt).toLocaleDateString()}
                      </span>
                    </div>
                  </div>
                </button>
                <div className="flex items-center gap-3 ml-4">
                  <div className="text-right">
                    <div className="flex items-center gap-1.5 text-xs text-foreground-secondary">
                      <Clock className="h-3 w-3" />
                      {formatLastRun(recipe.lastRunAt)}
                    </div>
                    <p className="text-xs text-foreground-muted">
                      {recipe.scheduleEnabled && recipe.schedule
                        ? recipe.schedule
                        : "On-demand"}
                    </p>
                  </div>
                  <div className="relative group">
                    <Badge
                      data-testid="recipe-status"
                      variant={
                        recipe.status === "success"
                          ? "success"
                          : recipe.status === "error"
                          ? "destructive"
                          : "secondary"
                      }
                    >
                      {recipe.status === "never_run" ? "never run" : recipe.status}
                    </Badge>
                    {recipe.status === "error" && recipe.lastRunError && (
                      <div className="absolute right-0 top-full mt-1 z-20 w-72 rounded-lg border border-danger/20 bg-surface p-3 text-xs text-danger shadow-lg opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none">
                        <p className="font-semibold mb-1">Error details:</p>
                        <p className="text-danger/80">{recipe.lastRunError}</p>
                      </div>
                    )}
                  </div>
                  {canEditRecipes && (
                  <Button
                    variant="outline"
                    size="icon"
                    className="h-8 w-8"
                    disabled={runningIds.has(recipe.id)}
                    data-testid="recipe-run"
                    onClick={(e) => handleListRunClick(e, recipe)}
                  >
                    {runningIds.has(recipe.id) ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Play className="h-3.5 w-3.5" />
                    )}
                  </Button>
                  )}
                  <div className="relative">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8"
                      data-testid="recipe-menu"
                      onClick={(e) => {
                        e.stopPropagation();
                        setActiveMenu(
                          activeMenu === recipe.id ? null : recipe.id
                        );
                      }}
                    >
                      <MoreHorizontal className="h-4 w-4" />
                    </Button>
                    {activeMenu === recipe.id && (
                      <div className="absolute right-0 top-9 z-10 w-40 rounded-lg border border-border bg-surface py-1 shadow-lg">
                        <button
                          data-testid="recipe-menu-view"
                          onClick={() => {
                            setActiveMenu(null);
                            viewRecipeDetail(recipe);
                          }}
                          className="flex w-full items-center gap-2 px-3 py-2 text-sm text-foreground-secondary hover:bg-surface-hover"
                        >
                          <Eye className="h-3.5 w-3.5" /> View
                        </button>
                        {canEditRecipes && (
                          <button
                            data-testid="recipe-menu-edit"
                            onClick={() => handleEditRecipe(recipe)}
                            className="flex w-full items-center gap-2 px-3 py-2 text-sm text-foreground-secondary hover:bg-surface-hover"
                          >
                            <Pencil className="h-3.5 w-3.5" /> Edit
                          </button>
                        )}
                        {canEditRecipes && (
                          <button
                            data-testid="recipe-menu-duplicate"
                            onClick={() => handleDuplicateRecipe(recipe)}
                            className="flex w-full items-center gap-2 px-3 py-2 text-sm text-foreground-secondary hover:bg-surface-hover"
                          >
                            <Copy className="h-3.5 w-3.5" /> Duplicate
                          </button>
                        )}
                        <button
                          data-testid="recipe-menu-export"
                          onClick={() => handleExportRecipe(recipe)}
                          className="flex w-full items-center gap-2 px-3 py-2 text-sm text-foreground-secondary hover:bg-surface-hover"
                        >
                          <Download className="h-3.5 w-3.5" /> Export
                        </button>
                        {canDeleteRecipes && (
                          <>
                            <hr className="my-1" />
                            <button
                              data-testid="recipe-menu-delete"
                              onClick={() => handleDeleteRecipe(recipe)}
                              className="flex w-full items-center gap-2 px-3 py-2 text-sm text-danger hover:bg-danger-muted"
                            >
                              <Trash2 className="h-3.5 w-3.5" /> Delete
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {datasetsError && (
        <div role="alert" className="flex items-center gap-2 rounded-lg border border-danger/30 bg-danger/10 px-4 py-3" data-testid="recipes-datasets-error">
          <AlertCircle className="h-4 w-4 text-danger shrink-0" />
          <p className="text-sm text-foreground-secondary">{datasetsError}</p>
        </div>
      )}

      {/* Datasets section */}
      {datasets.length > 0 && (
        <div className="space-y-3">
          <h2 className="text-lg font-semibold text-foreground">Recent Datasets</h2>
          <Card>
            <CardContent className="p-0">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left">
                    <th className="px-4 py-3 font-medium text-foreground-secondary">Dataset</th>
                    <th className="px-4 py-3 font-medium text-foreground-secondary">Last Updated</th>
                    <th className="px-4 py-3 font-medium text-foreground-secondary">Rows</th>
                    <th className="px-4 py-3 font-medium text-foreground-secondary text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {datasets.map((ds) => (
                    <tr key={ds.recipeId} className="border-b border-border-subtle last:border-0" data-testid="recent-dataset-row">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <Database className="h-4 w-4 text-accent" />
                          <span className="font-medium text-foreground">{ds.recipeName}</span>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-foreground-secondary">
                        {new Date(ds.lastUpdated).toLocaleString()}
                      </td>
                      <td className="px-4 py-3">
                        <Badge variant="secondary">{ds.rowCount}</Badge>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <Button
                          variant="outline"
                          size="sm"
                          className="gap-1.5"
                          data-testid="recent-dataset-download"
                          onClick={async () => {
                            const filename = `${ds.recipeName.replace(/\s+/g, "_").toLowerCase()}.csv`;
                            if (ds.data.length > 0) {
                              downloadCsv(ds.data, filename);
                            } else {
                              // Fetch data on demand for datasets loaded from DB (metadata-only)
                              try {
                                const res = await fetch(`/api/recipes/datasets/${ds.id}`);
                                if (res.ok) {
                                  const body = await res.json();
                                  const rows = body.data ?? [];
                                  setDatasets((prev) =>
                                    prev.map((d) =>
                                      d.id === ds.id ? { ...d, data: rows } : d
                                    )
                                  );
                                  downloadCsv(rows, filename);
                                } else {
                                  toast.error("Failed to load dataset for download");
                                }
                              } catch {
                                toast.error("Failed to load dataset for download");
                              }
                            }
                          }}
                        >
                          <Download className="h-3.5 w-3.5" />
                          Download CSV
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}

/** Suspense wrapper required because RecipesPageContent uses useSearchParams(). */
export default function RecipesPage() {
  return (
    <Suspense fallback={null}>
      <RecipesPageContent />
    </Suspense>
  );
}
