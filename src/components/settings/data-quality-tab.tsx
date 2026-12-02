"use client";

import { useState, useEffect, useCallback } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { fetchJson } from "@/lib/fetch-json";
import { ErrorState } from "@/components/error-state";
import { ShieldCheck, Save, Loader2 } from "lucide-react";

// ─── Types ──────────────────────────────────────────────────────

interface DqSettings {
  categories: {
    completeness: CategoryConfig;
    format: CategoryConfig;
    consistency: CategoryConfig;
    timeliness: CategoryConfig;
    uniqueness: CategoryConfig;
  };
  alertChannels: {
    email: boolean;
    slack: boolean;
    in_app: boolean;
  };
  alertThreshold: number; // score below which alerts fire (0-100)
}

interface CategoryConfig {
  enabled: boolean;
  severity: "error" | "warning" | "info";
  weight: number; // 0-100, should sum to 100 across all categories
}

const DEFAULT_SETTINGS: DqSettings = {
  categories: {
    completeness: { enabled: true, severity: "error", weight: 30 },
    format: { enabled: true, severity: "warning", weight: 15 },
    consistency: { enabled: true, severity: "warning", weight: 25 },
    timeliness: { enabled: true, severity: "info", weight: 15 },
    uniqueness: { enabled: true, severity: "error", weight: 15 },
  },
  alertChannels: { email: false, slack: false, in_app: true },
  alertThreshold: 80,
};

const CATEGORY_LABELS: Record<string, string> = {
  completeness: "Completeness",
  format: "Format & Validity",
  consistency: "Consistency",
  timeliness: "Timeliness",
  uniqueness: "Uniqueness",
};

const SEVERITY_OPTIONS = [
  { value: "error", label: "Error (critical)" },
  { value: "warning", label: "Warning" },
  { value: "info", label: "Info" },
];

// ─── Component ──────────────────────────────────────────────────

export function DataQualityTab() {
  const [settings, setSettings] = useState<DqSettings>(DEFAULT_SETTINGS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setLoadError(null);
    fetchJson<{ settings?: Partial<DqSettings> }>("/api/data-quality/settings")
      .then((data) => {
        if (data.settings) {
          setSettings({ ...DEFAULT_SETTINGS, ...data.settings });
        }
      })
      .catch((e: Error) => setLoadError(e.message || "Failed to load data quality settings"))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function handleSave() {
    // Validate weights sum to ~100
    const totalWeight = Object.values(settings.categories).reduce((s, c) => s + c.weight, 0);
    if (totalWeight < 95 || totalWeight > 105) {
      setError(`Category weights must sum to approximately 100 (currently ${totalWeight})`);
      return;
    }

    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const res = await fetch("/api/data-quality/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ settings }),
      });
      if (!res.ok) throw new Error("Save failed");
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    } catch {
      setError("Failed to save settings. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  function updateCategory(key: string, field: string, value: unknown) {
    setSettings((prev) => ({
      ...prev,
      categories: {
        ...prev.categories,
        [key]: { ...(prev.categories as Record<string, CategoryConfig>)[key], [field]: value },
      },
    }));
  }

  if (loadError) {
    return <ErrorState title="Data quality settings could not be loaded" message={loadError} onRetry={load} />;
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-6 w-6 animate-spin text-foreground-muted" />
      </div>
    );
  }

  const totalWeight = Object.values(settings.categories).reduce((s, c) => s + c.weight, 0);

  return (
    <div className="space-y-6">
      {/* Check Management */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5" />
            Check Categories
          </CardTitle>
          <CardDescription>
            Enable/disable check categories and set their severity levels
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {Object.entries(settings.categories).map(([key, config]) => (
            <div
              key={key}
              className="flex items-center justify-between gap-4 rounded-lg border border-border p-3"
            >
              <div className="flex items-center gap-3 flex-1">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={config.enabled}
                    onChange={(e) => updateCategory(key, "enabled", e.target.checked)}
                    className="rounded border-border"
                  />
                  <span className="text-sm font-medium text-foreground">
                    {CATEGORY_LABELS[key] ?? key}
                  </span>
                </label>
              </div>
              <select
                value={config.severity}
                onChange={(e) => updateCategory(key, "severity", e.target.value)}
                className="rounded-lg border border-border bg-surface text-foreground px-2 py-1 text-xs"
              >
                {SEVERITY_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
          ))}
        </CardContent>
      </Card>

      {/* Scoring Weights */}
      <Card>
        <CardHeader>
          <CardTitle>Scoring Weights</CardTitle>
          <CardDescription>
            Adjust how much each category contributes to the overall data quality score (must sum to 100)
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {Object.entries(settings.categories).map(([key, config]) => (
            <div key={key} className="flex items-center gap-3">
              <span className="text-sm text-foreground-secondary w-32">
                {CATEGORY_LABELS[key] ?? key}
              </span>
              <input
                type="range"
                min={0}
                max={50}
                value={config.weight}
                onChange={(e) => updateCategory(key, "weight", Number(e.target.value))}
                className="flex-1"
              />
              <span className="text-sm font-mono text-foreground w-10 text-right">
                {config.weight}
              </span>
            </div>
          ))}
          <div className="flex justify-between pt-2 border-t border-border-subtle">
            <span className="text-xs text-foreground-muted">Total weight</span>
            <span
              className={`text-xs font-mono ${
                totalWeight >= 95 && totalWeight <= 105
                  ? "text-success"
                  : "text-danger"
              }`}
            >
              {totalWeight} / 100
            </span>
          </div>
        </CardContent>
      </Card>

      {/* Alert Configuration */}
      <Card>
        <CardHeader>
          <CardTitle>Alert Configuration</CardTitle>
          <CardDescription>
            Choose notification channels and set the alert threshold
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <p className="text-sm font-medium text-foreground-secondary mb-2">Channels</p>
            <div className="flex gap-4">
              {(["email", "slack", "in_app"] as const).map((ch) => (
                <label key={ch} className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.alertChannels[ch]}
                    onChange={(e) =>
                      setSettings((prev) => ({
                        ...prev,
                        alertChannels: { ...prev.alertChannels, [ch]: e.target.checked },
                      }))
                    }
                    className="rounded border-border"
                  />
                  <span className="text-sm text-foreground">
                    {ch === "in_app" ? "In-app" : ch.charAt(0).toUpperCase() + ch.slice(1)}
                  </span>
                </label>
              ))}
            </div>
          </div>
          <div>
            <p className="text-sm font-medium text-foreground-secondary mb-1">
              Alert when overall score drops below
            </p>
            <div className="flex items-center gap-3">
              <input
                type="range"
                min={0}
                max={100}
                value={settings.alertThreshold}
                onChange={(e) =>
                  setSettings((prev) => ({
                    ...prev,
                    alertThreshold: Number(e.target.value),
                  }))
                }
                className="flex-1"
              />
              <span className="text-sm font-mono text-foreground w-12 text-right">
                {settings.alertThreshold}%
              </span>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Save */}
      {error && (
        <div className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2">
          <p className="text-xs text-danger">{error}</p>
        </div>
      )}
      {saved && (
        <div className="rounded-lg border border-success/30 bg-success/10 px-3 py-2">
          <p className="text-xs text-success">Settings saved successfully</p>
        </div>
      )}
      <div className="flex justify-end">
        <Button onClick={handleSave} disabled={saving}>
          {saving ? (
            <Loader2 className="h-4 w-4 mr-2 animate-spin" />
          ) : (
            <Save className="h-4 w-4 mr-2" />
          )}
          Save Settings
        </Button>
      </div>
    </div>
  );
}
