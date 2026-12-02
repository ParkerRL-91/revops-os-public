"use client";

/**
 * Bookings & deal classification settings tab
 *
 * Bespoke tab for `orgConfig.bookingsConfig` (src/lib/config/registry.ts
 * bookingsConfigSchema). Booking types, fallback, measure, and the renewal
 * deal-type value are simple fields; the classification rules use the
 * shared <RuleBuilder> (src/lib/rules FilterGroup) with field options seeded
 * from the org's real deal properties (GET /api/schema). "Preview
 * classification" runs the CANDIDATE rules (not yet saved) against live
 * deals via the read-only POST /api/bookings/classify-preview endpoint, so
 * an admin sees "412 deals -> new_business, 88 -> renewal" before
 * committing. Saving goes through the generic
 * PUT /api/settings/section/bookingsConfig route — the preview never writes
 * anything.
 */

import { useEffect, useState, useCallback } from "react";
import { fetchJson } from "@/lib/fetch-json";
import { ErrorState } from "@/components/error-state";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Check, AlertCircle, Package, Plus, Trash2, PlayCircle } from "lucide-react";
import { RuleBuilder, type FieldOption } from "@/components/settings/rule-builder";
import type { BookingsConfig, BookingsType, BookingsRule } from "@/lib/config/registry";

interface PreviewResult {
  totalDeals: number;
  truncated: boolean;
  results: { typeId: string; name: string; count: number }[];
}

function newType(): BookingsType {
  return { id: `type_${Date.now()}`, name: "New Type", archived: false };
}

function newRule(fallbackTypeId: string): BookingsRule {
  return { id: `rule_${Date.now()}`, typeId: fallbackTypeId, scope: { match: "all", rules: [] } };
}

export function BookingsTab() {
  const [config, setConfig] = useState<BookingsConfig | null>(null);
  const [fieldOptions, setFieldOptions] = useState<FieldOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setLoadError(null);
    Promise.all([
      fetchJson<BookingsConfig>("/api/settings/section/bookingsConfig"),
      fetchJson<{ properties?: { deals?: { name: string; label: string }[] } }>("/api/schema").catch(() => null), // Deal-property dropdown enrichment only
    ])
      .then(([bookingsConfig, crmSchema]) => {
        setConfig(bookingsConfig);
        const dealProps = crmSchema?.properties?.deals ?? [];
        setFieldOptions(dealProps.map((p: { name: string; label: string }) => ({ value: p.name, label: p.label })));
      })
      .catch((e: Error) => setLoadError(e.message || "Failed to load bookings settings"))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function handleSave() {
    if (!config) return;
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      const res = await fetch("/api/settings/section/bookingsConfig", {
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

  async function handlePreview() {
    if (!config) return;
    setPreviewing(true);
    setPreviewError(null);
    setPreview(null);
    try {
      const res = await fetch("/api/bookings/classify-preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rules: config.rules, fallbackTypeId: config.fallbackTypeId }),
      });
      const body = await res.json();
      if (!res.ok) {
        setPreviewError(body.error ?? "Preview failed");
        return;
      }
      setPreview(body);
    } catch {
      setPreviewError("Network error — could not compute preview.");
    } finally {
      setPreviewing(false);
    }
  }

  if (loadError) {
    return <ErrorState title="Bookings settings could not be loaded" message={loadError} onRetry={load} />;
  }

  if (loading || !config) {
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
            <Package className="h-4 w-4" />
            Booking Types
          </CardTitle>
          <CardDescription>
            Admin-defined taxonomy of booking types. Archive instead of delete to preserve historical
            classification.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {config.types.map((type, i) => (
            <div key={type.id} className="flex items-center gap-2">
              <Input
                value={type.id}
                onChange={(e) => {
                  const types = config.types.map((t, idx) => (idx === i ? { ...t, id: e.target.value } : t));
                  setConfig({ ...config, types });
                }}
                placeholder="id"
                className="h-8 w-40 font-mono text-xs"
              />
              <Input
                value={type.name}
                onChange={(e) => {
                  const types = config.types.map((t, idx) => (idx === i ? { ...t, name: e.target.value } : t));
                  setConfig({ ...config, types });
                }}
                placeholder="Display name"
                className="h-8 flex-1"
              />
              <label className="flex items-center gap-1.5 text-xs text-foreground-secondary whitespace-nowrap">
                <input
                  type="checkbox"
                  checked={type.archived}
                  onChange={(e) => {
                    const types = config.types.map((t, idx) => (idx === i ? { ...t, archived: e.target.checked } : t));
                    setConfig({ ...config, types });
                  }}
                />
                Archived
              </label>
              <button
                type="button"
                onClick={() => setConfig({ ...config, types: config.types.filter((_, idx) => idx !== i) })}
                aria-label="Remove type"
                className="text-foreground-muted hover:text-danger p-1"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setConfig({ ...config, types: [...config.types, newType()] })}
          >
            <Plus className="h-3.5 w-3.5 mr-1.5" />
            Add booking type
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Classification Rules</CardTitle>
          <CardDescription>
            Ordered rules scoping a booking type to matching deals. First match wins; unmatched deals use the
            fallback type below.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {config.rules.map((rule, i) => (
            <div key={rule.id} className="space-y-2 rounded-lg border border-border-subtle p-3">
              <div className="flex items-center gap-2">
                <span className="text-xs text-foreground-secondary">Classify as</span>
                <select
                  value={rule.typeId}
                  onChange={(e) => {
                    const rules = config.rules.map((r, idx) => (idx === i ? { ...r, typeId: e.target.value } : r));
                    setConfig({ ...config, rules });
                  }}
                  className="h-8 rounded-md border border-border bg-surface px-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  {config.types.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => setConfig({ ...config, rules: config.rules.filter((_, idx) => idx !== i) })}
                  aria-label="Remove rule"
                  className="ml-auto text-foreground-muted hover:text-danger p-1"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              <RuleBuilder
                value={rule.scope}
                onChange={(scope) => {
                  const rules = config.rules.map((r, idx) => (idx === i ? { ...r, scope } : r));
                  setConfig({ ...config, rules });
                }}
                fieldOptions={fieldOptions}
              />
            </div>
          ))}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setConfig({ ...config, rules: [...config.rules, newRule(config.fallbackTypeId)] })}
          >
            <Plus className="h-3.5 w-3.5 mr-1.5" />
            Add rule
          </Button>

          <div className="flex items-center gap-3 pt-2">
            <span className="text-sm font-medium text-foreground">Fallback type</span>
            <select
              value={config.fallbackTypeId}
              onChange={(e) => setConfig({ ...config, fallbackTypeId: e.target.value })}
              className="h-8 rounded-md border border-border bg-surface px-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            >
              {config.types.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>

          <div className="pt-2 border-t border-border-subtle">
            <Button type="button" variant="outline" size="sm" onClick={handlePreview} disabled={previewing}>
              <PlayCircle className="h-3.5 w-3.5 mr-1.5" />
              {previewing ? "Running preview..." : "Preview classification against live deals"}
            </Button>
            {previewError && (
              <p className="text-xs text-danger flex items-center gap-1.5 mt-2">
                <AlertCircle className="h-3.5 w-3.5" />
                {previewError}
              </p>
            )}
            {preview && (
              <div className="mt-3 space-y-1 text-sm">
                <p className="text-foreground-secondary">
                  {preview.totalDeals} deals classified{preview.truncated ? " (preview capped)" : ""}:
                </p>
                {preview.results.map((r) => (
                  <p key={r.typeId} className="text-foreground">
                    <span className="font-medium">{r.count}</span> deals &rarr; {r.name}
                  </p>
                ))}
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Measures</CardTitle>
          <CardDescription>Which deal value basis bookings are computed from, and the renewal deal-type stamp.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center gap-3">
            <span className="text-sm font-medium text-foreground w-40">Booking measure</span>
            <select
              value={config.measure}
              onChange={(e) => setConfig({ ...config, measure: e.target.value as typeof config.measure })}
              className="h-8 rounded-md border border-border bg-surface px-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            >
              <option value="tcv">TCV (total contract value)</option>
              <option value="acv">ACV (annual contract value)</option>
              <option value="arr">ARR</option>
            </select>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-sm font-medium text-foreground w-40">Renewal deal type value</span>
            <Input
              value={config.renewalDealTypeValue}
              onChange={(e) => setConfig({ ...config, renewalDealTypeValue: e.target.value })}
              className="h-8 w-56"
            />
          </div>
        </CardContent>
      </Card>

      <div className="flex items-center gap-3">
        <Button onClick={handleSave} disabled={saving}>
          {saving ? "Saving..." : saved ? "Saved" : "Save"}
        </Button>
        {saved && (
          <span className="text-sm text-green-600 dark:text-green-400 flex items-center gap-1">
            <Check className="h-3.5 w-3.5" />
            Bookings settings saved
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
