"use client";

/**
 * Metrics settings tab
 *
 * Custom metric definitions (the `metric_definitions` table, see
 * src/lib/metrics/registry.ts) are a separate object store from the
 * `orgConfig` config registry — not a CONFIG_REGISTRY section — so this tab
 * reads/writes through their existing dedicated, validated, audited routes
 * (GET/POST /api/metrics, PUT/DELETE /api/metrics/:key), the same pattern
 * data-quality-tab.tsx uses for its own pre-existing route. Object-type and
 * aggregation-field pickers are seeded from the org's real CRM schema
 * (GET /api/schema) rather than free text, so a metric can only reference a
 * property that actually exists.
 */

import { useEffect, useState, useCallback } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { fetchJson } from "@/lib/fetch-json";
import { ErrorState } from "@/components/error-state";
import { Input } from "@/components/ui/input";
import { Check, AlertCircle, BarChart3, Plus, Archive } from "lucide-react";
import type { AggFunction } from "@/types";

interface MetricListItem {
  key: string;
  name: string;
  description: string;
  format: "number" | "currency" | "percent";
  objectType: string;
  definition: { aggregation: { field: string; function: AggFunction } };
  status: "active" | "archived";
  builtin: boolean;
}

interface SchemaProperty {
  name: string;
  label: string;
  type: string;
}

const AGG_FUNCTIONS: AggFunction[] = ["SUM", "COUNT", "COUNT_DISTINCT", "AVG", "MIN", "MAX", "MEDIAN", "STDDEV", "PERCENTILE_90"];
const FORMATS: MetricListItem["format"][] = ["number", "currency", "percent"];

function emptyDraft() {
  return {
    key: "",
    name: "",
    description: "",
    format: "number" as MetricListItem["format"],
    objectType: "deals",
    field: "amount",
    aggFunction: "SUM" as AggFunction,
  };
}

export function MetricsTab() {
  const [metrics, setMetrics] = useState<MetricListItem[]>([]);
  const [objectTypes, setObjectTypes] = useState<string[]>(["deals"]);
  const [propertiesByType, setPropertiesByType] = useState<Record<string, SchemaProperty[]>>({});
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState(emptyDraft());
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setLoadError(null);
    Promise.all([
      fetchJson<{ metrics?: MetricListItem[] }>("/api/metrics"),
      fetchJson<{ objectTypes?: string[]; properties?: Record<string, SchemaProperty[]> }>("/api/schema").catch(() => null), // Object-type and field dropdown enrichment only
    ])
      .then(([metricsData, crmSchema]) => {
        setMetrics(metricsData.metrics ?? []);
        if (crmSchema?.objectTypes) {
          setObjectTypes(crmSchema.objectTypes);
          setPropertiesByType(crmSchema.properties ?? {});
        }
      })
      .catch((e: Error) => setLoadError(e.message || "Failed to load metrics"))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function handleCreate() {
    if (!draft.key.trim() || !draft.name.trim()) {
      setError("Key and name are required.");
      return;
    }
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      const res = await fetch("/api/metrics", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          key: draft.key,
          name: draft.name,
          description: draft.description,
          format: draft.format,
          definition: {
            objectType: draft.objectType,
            aggregation: { field: draft.field, function: draft.aggFunction },
          },
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        setError(body.error ?? "Failed to save metric");
        return;
      }
      setDraft(emptyDraft());
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
      load();
    } catch {
      setError("Network error — metric was not saved.");
    } finally {
      setSaving(false);
    }
  }

  async function handleArchive(key: string) {
    setError(null);
    try {
      const res = await fetch(`/api/metrics/${key}`, { method: "DELETE" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setError(body.error ?? "Failed to archive metric");
        return;
      }
      load();
    } catch {
      setError("Network error — metric was not archived.");
    }
  }

  const fieldsForObjectType = propertiesByType[draft.objectType] ?? [];

  if (loadError) {
    return <ErrorState title="Metrics could not be loaded" message={loadError} onRetry={load} />;
  }

  if (loading) {
    return (
      <Card>
        <CardContent className="py-8 text-sm text-foreground-secondary">Loading...</CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <BarChart3 className="h-4 w-4" />
            Metrics
          </CardTitle>
          <CardDescription>
            Built-in and org-defined KPI definitions. Archive instead of delete to preserve historical
            references from dashboards and pipeline cards.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {metrics.length === 0 ? (
            <p className="text-sm text-foreground-secondary">No metrics defined yet.</p>
          ) : (
            <div className="space-y-1">
              <div className="grid grid-cols-[1fr_1fr_140px_100px_80px] gap-3 px-3 py-1.5 text-xs font-medium text-foreground-secondary uppercase tracking-wide border-b border-border">
                <span>Name</span>
                <span>Aggregation</span>
                <span>Format</span>
                <span>Type</span>
                <span></span>
              </div>
              {metrics.map((m) => (
                <div key={m.key} className="grid grid-cols-[1fr_1fr_140px_100px_80px] gap-3 px-3 py-2 items-center rounded-md hover:bg-muted/50">
                  <span className="text-sm text-foreground">
                    {m.name}
                    <span className="text-xs text-foreground-secondary ml-1.5 font-mono">{m.key}</span>
                  </span>
                  <span className="text-sm text-foreground-secondary font-mono">
                    {m.definition.aggregation.function}({m.definition.aggregation.field})
                  </span>
                  <span className="text-sm text-foreground-secondary">{m.format}</span>
                  <span className="text-sm text-foreground-secondary">{m.builtin ? "Built-in" : "Custom"}</span>
                  {!m.builtin && m.status === "active" && (
                    <button
                      type="button"
                      onClick={() => handleArchive(m.key)}
                      aria-label={`Archive ${m.name}`}
                      className="text-foreground-muted hover:text-danger p-1 justify-self-end"
                    >
                      <Archive className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>New Custom Metric</CardTitle>
          <CardDescription>
            Pick an object type and field from your connected CRM schema, plus an aggregation method.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground-secondary">Key</label>
              <Input
                value={draft.key}
                onChange={(e) => setDraft({ ...draft, key: e.target.value })}
                placeholder="my_custom_metric"
                className="h-8 font-mono text-xs"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground-secondary">Name</label>
              <Input
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                placeholder="My Custom Metric"
                className="h-8"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-xs font-medium text-foreground-secondary">Description</label>
            <Input
              value={draft.description}
              onChange={(e) => setDraft({ ...draft, description: e.target.value })}
              placeholder="Optional"
              className="h-8"
            />
          </div>

          <div className="grid grid-cols-4 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground-secondary">Object type</label>
              <select
                value={draft.objectType}
                onChange={(e) => setDraft({ ...draft, objectType: e.target.value, field: propertiesByType[e.target.value]?.[0]?.name ?? "" })}
                className="h-8 w-full rounded-md border border-border bg-surface px-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              >
                {objectTypes.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground-secondary">Field</label>
              {fieldsForObjectType.length > 0 ? (
                <select
                  value={draft.field}
                  onChange={(e) => setDraft({ ...draft, field: e.target.value })}
                  className="h-8 w-full rounded-md border border-border bg-surface px-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  {fieldsForObjectType.map((p) => (
                    <option key={p.name} value={p.name}>
                      {p.label}
                    </option>
                  ))}
                </select>
              ) : (
                <Input value={draft.field} onChange={(e) => setDraft({ ...draft, field: e.target.value })} className="h-8" />
              )}
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground-secondary">Aggregation</label>
              <select
                value={draft.aggFunction}
                onChange={(e) => setDraft({ ...draft, aggFunction: e.target.value as AggFunction })}
                className="h-8 w-full rounded-md border border-border bg-surface px-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              >
                {AGG_FUNCTIONS.map((fn) => (
                  <option key={fn} value={fn}>
                    {fn}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground-secondary">Format</label>
              <select
                value={draft.format}
                onChange={(e) => setDraft({ ...draft, format: e.target.value as MetricListItem["format"] })}
                className="h-8 w-full rounded-md border border-border bg-surface px-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              >
                {FORMATS.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex items-center gap-3 pt-2">
            <Button onClick={handleCreate} disabled={saving}>
              <Plus className="h-3.5 w-3.5 mr-1.5" />
              {saving ? "Saving..." : "Add Metric"}
            </Button>
            {saved && (
              <span className="text-sm text-green-600 dark:text-green-400 flex items-center gap-1">
                <Check className="h-3.5 w-3.5" />
                Metric saved
              </span>
            )}
            {error && (
              <span className="text-sm text-danger flex items-center gap-1.5">
                <AlertCircle className="h-3.5 w-3.5" />
                {error}
              </span>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
