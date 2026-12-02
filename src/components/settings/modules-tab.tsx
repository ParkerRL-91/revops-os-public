"use client";

import { useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorState } from "@/components/error-state";

interface ModulesConfig {
  enabled: { revops: boolean; gtm: boolean; quoting: boolean };
  quotingPricing: boolean;
  quotingPriceBook: boolean;
}

function Toggle({ checked, onChange, label, help, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; help: string; disabled?: boolean }) {
  return (
    <label className={`flex items-start gap-3 rounded-md border border-border p-3 ${disabled ? "opacity-60" : ""}`}>
      <input type="checkbox" className="mt-1" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="block text-sm font-medium text-foreground">{label}</span>
        <span className="block text-xs text-foreground-secondary">{help}</span>
      </span>
    </label>
  );
}

export function ModulesTab() {
  const { data: session, status } = useSession();
  // The save route enforces admin (403). Lock the form only when the session says the user is not an admin;
  // with no session (dev sign-in fallback) the server decides.
  const isAdmin = status !== "authenticated" || session?.role === "admin";
  const [config, setConfig] = useState<ModulesConfig | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    fetch("/api/settings/section/modules")
      .then(async (res) => {
        if (!res.ok) throw new Error(`The module settings could not be loaded (HTTP ${res.status}).`);
        const body = (await res.json()) as ModulesConfig;
        if (!cancelled) setConfig({ ...body, quotingPriceBook: Boolean(body.quotingPriceBook) });
      })
      .catch((err) => !cancelled && setLoadError(err instanceof Error ? err.message : "The module settings could not be loaded."));
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  if (loadError) return <ErrorState title="Module settings could not be loaded" message={loadError} onRetry={() => setAttempt((a) => a + 1)} />;
  if (!config) return <div className="h-40 animate-pulse rounded-lg bg-background-tertiary" />;

  const patch = (next: Partial<ModulesConfig>) => setConfig({ ...config, ...next });
  const setModule = (key: keyof ModulesConfig["enabled"], value: boolean) => patch({ enabled: { ...config.enabled, [key]: value } });

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/settings/section/modules", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(config),
      });
      if (!res.ok) {
        const body = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
        const fieldErrors = (body?.fieldErrors ?? {}) as Record<string, string[] | string>;
        const messages = Object.values(fieldErrors).flat();
        throw new Error(messages.length ? messages.join(" ") : body?.error ?? `The module settings could not be saved (HTTP ${res.status}).`);
      }
      // The menu is resolved on the server from these switches, so reload to show the new menu.
      window.location.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The module settings could not be saved.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Modules decide which parts of RevOps OS this organization uses.</CardTitle>
        <CardDescription>
          A module that is off disappears from the menu, its pages redirect and its API answers 404. At least one module stays on.
          {!isAdmin && " Only admins can change these settings."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <Toggle checked={config.enabled.revops} disabled={!isAdmin} onChange={(v) => setModule("revops", v)} label="RevOps" help="Pipeline, forecasting, revenue, dashboards and reports." />
        <Toggle checked={config.enabled.gtm} disabled={!isAdmin} onChange={(v) => setModule("gtm", v)} label="GTM" help="Go-to-market lists, signals and plays." />
        <Toggle checked={config.enabled.quoting} disabled={!isAdmin} onChange={(v) => setModule("quoting", v)} label="Quoting" help="Quote board, quote builder, approvals and quote PDFs." />
        <div className="ml-6 space-y-3">
          <Toggle
            checked={config.quotingPricing}
            disabled={!isAdmin || !config.enabled.quoting}
            onChange={(v) => patch({ quotingPricing: v })}
            label="Quoting pricing engine"
            help="Pricing rules and price overrides price quote lines, and line prices can be pushed to HubSpot."
          />
          <Toggle
            checked={config.quotingPriceBook}
            disabled={!isAdmin || !config.enabled.quoting || !config.quotingPricing}
            onChange={(v) => patch({ quotingPriceBook: v })}
            label="Product price book"
            help="Active price book entries set each product's default price. It can be switched only while no entry is active, so every price change is previewed first."
          />
        </div>
        {error && (
          <p className="rounded-md bg-danger-muted px-3 py-2 text-sm text-danger" role="alert">
            {error}
          </p>
        )}
        {isAdmin && (
          <Button onClick={save} disabled={saving} data-testid="modules-save">
            {saving ? "Saving the module settings…" : "Save the module settings"}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
