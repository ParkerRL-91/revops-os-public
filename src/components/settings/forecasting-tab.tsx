"use client";

/**
 * Forecasting settings tab
 *
 * Bespoke tab for `orgConfig.forecast` (see src/lib/config/registry.ts
 * forecastSchema). Covers the two sub-surfaces the generic
 * <ConfigSectionPanel> can't render generically: a stage -> probability
 * mapping picker seeded from the org's detected pipelines/stages
 * (GET /api/setup/pipeline-detect, same schemaSnapshot-backed source the
 * stage-classification suggestion already uses), and a custom-metrics
 * formula editor with live DSL validation
 * (src/components/settings/formula-editor.tsx). Contracted NRR is a single
 * number field, included here for one focused save rather than splitting
 * across two surfaces. Every write goes through the generic
 * PUT /api/settings/section/forecast route (src/lib/config/write-section.ts)
 * — no bespoke write path.
 */

import { useEffect, useState, useCallback } from "react";
import { fetchJson } from "@/lib/fetch-json";
import { ErrorState } from "@/components/error-state";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Check, AlertCircle, TrendingUp, Plus, Trash2 } from "lucide-react";
import { FormulaEditor, isFormulaValid } from "@/components/settings/formula-editor";
import type { ForecastConfig, CustomMetric, StageMappingEntry } from "@/lib/config/registry";
import type { FormulaContext } from "@/lib/formula";

interface PipelineStage {
  id: string;
  label: string;
  suggestedOutcome: "won" | "lost" | "open";
}

interface DetectedPipeline {
  id: string;
  label: string;
  stages: PipelineStage[];
}

// A representative sample row for live formula preview — the same field
// names evaluateCustomMetrics exposes (MonthlyOutput's numeric fields plus
// resolved drivers), sample-valued so a formula referencing any of them
// evaluates to something meaningful rather than erroring on an undefined
// identifier.
const SAMPLE_FORMULA_CONTEXT: FormulaContext = {
  revenueTotal: 420000,
  revenueSoftware: 350000,
  revenueServices: 70000,
  arrTotal: 5040000,
  arrContracted: 4200000,
  arrForecasted: 840000,
  bookingsTotal: 500000,
  pipelineTotal: 1200000,
  cashTotal: 410000,
  totalCustomers: 128,
  newCustomers: 6,
  dealCount: 42,
};

export function ForecastingTab() {
  const [config, setConfig] = useState<ForecastConfig | null>(null);
  const [pipelines, setPipelines] = useState<DetectedPipeline[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setLoadError(null);
    Promise.all([
      fetchJson<ForecastConfig>("/api/settings/section/forecast"),
      fetchJson<{ pipelines?: DetectedPipeline[] }>("/api/setup/pipeline-detect").catch(() => ({ pipelines: [] as DetectedPipeline[] })), // Pipeline-name enrichment only
    ])
      .then(([forecastConfig, pipelineData]) => {
        setConfig(forecastConfig);
        setPipelines(pipelineData.pipelines ?? []);
      })
      .catch((e: Error) => setLoadError(e.message || "Failed to load forecast settings"))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function handleSave() {
    if (!config) return;
    if (config.customMetrics.some((m) => !m.archived && !isFormulaValid(m.formula, SAMPLE_FORMULA_CONTEXT))) {
      setError("One or more active custom metric formulas are invalid — fix or archive them before saving.");
      return;
    }

    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      const res = await fetch("/api/settings/section/forecast", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(config),
      });
      const body = await res.json();
      if (!res.ok) {
        setError(body.error ?? "Save failed");
        return;
      }
      setConfig(body);
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    } catch {
      setError("Network error — settings were not saved.");
    } finally {
      setSaving(false);
    }
  }

  function updateStageMapping(stageId: string, patch: Partial<StageMappingEntry>) {
    if (!config) return;
    const existing = config.stageMappings[stageId] ?? {};
    setConfig({
      ...config,
      stageMappings: { ...config.stageMappings, [stageId]: { ...existing, ...patch } },
    });
  }

  function addCustomMetric() {
    if (!config) return;
    const metric: CustomMetric = { key: `metric_${config.customMetrics.length + 1}`, label: "New Metric", formula: "", archived: false };
    setConfig({ ...config, customMetrics: [...config.customMetrics, metric] });
  }

  function updateCustomMetric(index: number, patch: Partial<CustomMetric>) {
    if (!config) return;
    const customMetrics = config.customMetrics.map((m, i) => (i === index ? { ...m, ...patch } : m));
    setConfig({ ...config, customMetrics });
  }

  function removeCustomMetric(index: number) {
    if (!config) return;
    setConfig({ ...config, customMetrics: config.customMetrics.filter((_, i) => i !== index) });
  }

  if (loadError) {
    return <ErrorState title="Forecast settings could not be loaded" message={loadError} onRetry={load} />;
  }

  if (loading || !config) {
    return (
      <Card>
        <CardContent className="py-8 text-sm text-foreground-secondary">Loading...</CardContent>
      </Card>
    );
  }

  const allStages = pipelines.flatMap((p) => p.stages.map((s) => ({ ...s, pipelineLabel: p.label })));

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <TrendingUp className="h-4 w-4" />
            Contracted NRR
          </CardTitle>
          <CardDescription>
            Org-level default net revenue retention multiplier applied to contracted renewals (1.0 = 100%).
            Unset falls back to the legacy global setting, then 1.0.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Input
            type="number"
            step="0.01"
            min={0}
            max={5}
            value={config.contractedNrr ?? ""}
            placeholder="unset"
            onChange={(e) => {
              const raw = e.target.value;
              setConfig({ ...config, contractedNrr: raw === "" ? null : parseFloat(raw) });
            }}
            className="w-40"
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Stage Mappings</CardTitle>
          <CardDescription>
            Per-stage probability and forecast category, seeded from your detected pipelines. Only used when a
            deal has no explicit probability of its own.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {allStages.length === 0 ? (
            <p className="text-sm text-foreground-secondary">No pipelines detected yet.</p>
          ) : (
            <div className="space-y-1">
              <div className="grid grid-cols-[1fr_140px_160px] gap-3 px-3 py-1.5 text-xs font-medium text-foreground-secondary uppercase tracking-wide border-b border-border">
                <span>Stage</span>
                <span>Probability</span>
                <span>Category</span>
              </div>
              {allStages.map((stage) => {
                const mapping = config.stageMappings[stage.id];
                return (
                  <div key={`${stage.pipelineLabel}-${stage.id}`} className="grid grid-cols-[1fr_140px_160px] gap-3 px-3 py-2 items-center rounded-md hover:bg-muted/50">
                    <span className="text-sm text-foreground">
                      {stage.label}
                      <span className="text-xs text-foreground-secondary ml-1.5">{stage.pipelineLabel}</span>
                    </span>
                    <Input
                      type="number"
                      min={0}
                      max={1}
                      step="0.05"
                      value={mapping?.probability ?? ""}
                      placeholder="default"
                      onChange={(e) => {
                        const raw = e.target.value;
                        updateStageMapping(stage.id, { probability: raw === "" ? undefined : parseFloat(raw) });
                      }}
                      className="h-8"
                    />
                    <Input
                      value={mapping?.category ?? ""}
                      placeholder="e.g. COMMIT"
                      onChange={(e) => updateStageMapping(stage.id, { category: e.target.value || undefined })}
                      className="h-8"
                    />
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Custom Metrics</CardTitle>
          <CardDescription>
            Formulas evaluated against each forecast output row via the safe formula DSL, appended to the
            scenario response. Empty means no custom metrics.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {config.customMetrics.map((metric, i) => (
            <div key={i} className="space-y-2 rounded-lg border border-border-subtle p-3">
              <div className="flex items-center gap-2">
                <Input
                  value={metric.key}
                  onChange={(e) => updateCustomMetric(i, { key: e.target.value })}
                  placeholder="key"
                  className="h-8 w-40 font-mono text-xs"
                />
                <Input
                  value={metric.label}
                  onChange={(e) => updateCustomMetric(i, { label: e.target.value })}
                  placeholder="Display label"
                  className="h-8 flex-1"
                />
                <label className="flex items-center gap-1.5 text-xs text-foreground-secondary whitespace-nowrap">
                  <input
                    type="checkbox"
                    checked={metric.archived}
                    onChange={(e) => updateCustomMetric(i, { archived: e.target.checked })}
                  />
                  Archived
                </label>
                <button
                  type="button"
                  onClick={() => removeCustomMetric(i)}
                  aria-label="Remove metric"
                  className="text-foreground-muted hover:text-danger p-1"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              <FormulaEditor
                value={metric.formula}
                onChange={(formula) => updateCustomMetric(i, { formula })}
                sampleContext={SAMPLE_FORMULA_CONTEXT}
                placeholder="e.g. revenueTotal / arrTotal"
              />
            </div>
          ))}
          <Button type="button" variant="outline" size="sm" onClick={addCustomMetric}>
            <Plus className="h-3.5 w-3.5 mr-1.5" />
            Add custom metric
          </Button>
        </CardContent>
      </Card>

      <div className="flex items-center gap-3">
        <Button onClick={handleSave} disabled={saving}>
          {saving ? "Saving..." : saved ? "Saved" : "Save"}
        </Button>
        {saved && (
          <span className="text-sm text-green-600 dark:text-green-400 flex items-center gap-1">
            <Check className="h-3.5 w-3.5" />
            Forecast settings saved
          </span>
        )}
        {error && (
          <span className="text-sm text-danger flex items-center gap-1.5">
            <AlertCircle className="h-3.5 w-3.5" />
            {error}
          </span>
        )}
      </div>
    </div>
  );
}
