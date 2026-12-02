"use client";

import { useEffect, useState, useCallback } from "react";
import { signIn } from "next-auth/react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { usePrerequisites } from "@/hooks/use-prerequisites";
import { fetchJson } from "@/lib/fetch-json";
import { ErrorState } from "@/components/error-state";
import {
  RefreshCw,
  Shield,
  ExternalLink,
  AlertCircle,
  ListFilter,
  Check,
  X,
  Eye,
  EyeOff,
  CheckCircle2,
} from "lucide-react";

interface SyncObject {
  type: string;
  label: string;
  status: "idle" | "syncing" | "queued" | "error";
  records: number;
  lastSync: string;
}

const DEFAULT_SYNC_OBJECTS: SyncObject[] = [
  { type: "deals", label: "Deals", status: "idle", records: 0, lastSync: "" },
  { type: "contacts", label: "Contacts", status: "idle", records: 0, lastSync: "" },
  { type: "companies", label: "Companies", status: "idle", records: 0, lastSync: "" },
  { type: "tickets", label: "Tickets", status: "idle", records: 0, lastSync: "" },
  { type: "line_items", label: "Line Items", status: "idle", records: 0, lastSync: "" },
  { type: "products", label: "Products", status: "idle", records: 0, lastSync: "" },
  { type: "quotes", label: "Quotes", status: "idle", records: 0, lastSync: "" },
  { type: "notes", label: "Notes", status: "idle", records: 0, lastSync: "" },
  { type: "calls", label: "Calls", status: "idle", records: 0, lastSync: "" },
  { type: "meetings", label: "Meetings", status: "idle", records: 0, lastSync: "" },
  { type: "tasks", label: "Tasks", status: "idle", records: 0, lastSync: "" },
  { type: "feedback_submissions", label: "Feedback Submissions", status: "idle", records: 0, lastSync: "" },
  { type: "campaigns", label: "Campaigns (Marketing Hub Pro+)", status: "idle", records: 0, lastSync: "" },
];

// ─── HubSpot Config Modal ────────────────────────────────────────

function HubSpotConfigModal({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: () => void;
}) {
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [status, setStatus] = useState<"idle" | "saving" | "success" | "error">("idle");
  const [errorMessage, setErrorMessage] = useState("");

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setStatus("saving");
    setErrorMessage("");
    try {
      const res = await fetch("/api/setup/hubspot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientId, clientSecret }),
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Failed to save credentials");
      }
      setStatus("success");
      setTimeout(() => { onSaved(); onClose(); }, 1200);
    } catch (err) {
      setStatus("error");
      setErrorMessage(err instanceof Error ? err.message : "Something went wrong");
    }
  }

  const redirectUri =
    typeof window !== "undefined"
      ? `${window.location.origin}/api/auth/callback/hubspot`
      : "/api/auth/callback/hubspot";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-overlay">
      <div className="w-full max-w-lg rounded-xl bg-surface shadow-2xl flex flex-col">
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-foreground">Configure HubSpot OAuth App</h2>
            <p className="text-xs text-foreground-secondary mt-0.5">
              Enter your HubSpot app credentials to enable sign-in
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-foreground-muted hover:bg-surface-hover hover:text-foreground-secondary"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="px-5 pt-4">
          <div className="rounded-lg border border-border-subtle bg-background-secondary p-4 text-sm text-foreground-secondary">
            <p className="font-medium text-foreground mb-2">How to get your credentials</p>
            <ol className="list-decimal list-inside space-y-1 text-foreground-secondary">
              <li>Go to your HubSpot developer account and open your public app</li>
              <li>Under <strong>Auth</strong>, add this redirect URI:</li>
            </ol>
            <code className="mt-2 block rounded bg-background-tertiary px-2 py-1 text-xs font-mono text-foreground-secondary break-all">
              {redirectUri}
            </code>
            <p className="mt-2">3. Copy your <strong>Client ID</strong> and <strong>Client Secret</strong> below</p>
          </div>
        </div>
        <form onSubmit={handleSubmit} className="px-5 py-4 space-y-4">
          <div className="space-y-2">
            <Label htmlFor="hs-client-id">Client ID</Label>
            <Input
              id="hs-client-id"
              type="text"
              placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              required
              autoComplete="off"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="hs-client-secret">Client Secret</Label>
            <div className="relative">
              <Input
                id="hs-client-secret"
                type={showSecret ? "text" : "password"}
                placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                value={clientSecret}
                onChange={(e) => setClientSecret(e.target.value)}
                required
                autoComplete="off"
                className="pr-10"
              />
              <button
                type="button"
                onClick={() => setShowSecret((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-foreground-muted hover:text-foreground-secondary"
                tabIndex={-1}
              >
                {showSecret ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>
          {status === "error" && (
            <div className="flex items-center gap-2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">
              <AlertCircle className="h-4 w-4 shrink-0" />
              {errorMessage}
            </div>
          )}
          {status === "success" && (
            <div className="flex items-center gap-2 rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-sm text-success">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              Credentials saved!
            </div>
          )}
          <div className="flex items-center justify-between pt-1">
            <p className="text-xs text-foreground-muted">Encrypted at rest - never exposed to the browser</p>
            <div className="flex gap-2">
              <Button type="button" variant="outline" size="sm" onClick={onClose}>
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={status === "saving" || status === "success"}
              >
                {status === "saving" ? "Saving..." : "Save Credentials"}
              </Button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

// ─── Field Picker Modal ──────────────────────────────────────────

function FieldPickerModal({
  objectType,
  objectLabel,
  onClose,
}: {
  objectType: string;
  objectLabel: string;
  onClose: () => void;
}) {
  const [properties, setProperties] = useState<{ name: string; label: string; type: string; groupName: string }[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [usingDefaults, setUsingDefaults] = useState(true);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    fetch(`/api/sync/fields?objectType=${objectType}`)
      .then((r) => r.json())
      .then((data) => {
        if (data.error) { setError(data.error); return; }
        setProperties(data.properties ?? []);
        setUsingDefaults(data.usingDefaults);
        if (data.selectedFields) setSelected(new Set(data.selectedFields));
      })
      .catch(() => setError("Failed to load properties"))
      .finally(() => setLoading(false));
  }, [objectType]);

  const filtered = properties.filter((p) => {
    const q = search.toLowerCase();
    return p.name.toLowerCase().includes(q) || p.label.toLowerCase().includes(q);
  });
  const allFilteredSelected = filtered.length > 0 && filtered.every((p) => selected.has(p.name));

  function toggleAll() {
    setUsingDefaults(false);
    if (allFilteredSelected) {
      const next = new Set(selected);
      for (const p of filtered) next.delete(p.name);
      setSelected(next);
    } else {
      const next = new Set(selected);
      for (const p of filtered) next.add(p.name);
      setSelected(next);
    }
  }

  function toggle(name: string) {
    setUsingDefaults(false);
    const next = new Set(selected);
    if (next.has(name)) next.delete(name); else next.add(name);
    setSelected(next);
  }

  async function handleSave() {
    setSaving(true);
    try {
      const fields = usingDefaults ? null : Array.from(selected);
      const res = await fetch("/api/sync/fields", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ objectType, fields }),
      });
      if (!res.ok) { const d = await res.json(); throw new Error(d.error || "Save failed"); }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally { setSaving(false); }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-overlay">
      <div className="w-full max-w-lg rounded-xl bg-surface shadow-2xl max-h-[80vh] flex flex-col">
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-foreground">Sync Fields — {objectLabel}</h2>
            <p className="text-xs text-foreground-secondary mt-0.5">
              {selected.size > 0 ? `${selected.size} of ${properties.length} fields selected` : usingDefaults ? "Using default fields" : "No fields selected"}
            </p>
          </div>
          <button onClick={onClose} className="rounded-lg p-1.5 text-foreground-muted hover:bg-surface-hover hover:text-foreground-secondary"><X className="h-5 w-5" /></button>
        </div>
        <div className="border-b border-border-subtle px-5 py-3 space-y-2">
          <input type="text" placeholder="Search fields..." value={search} onChange={(e) => setSearch(e.target.value)} className="w-full rounded-lg border border-border px-3 py-2 text-sm focus:border-accent focus:outline-none focus:ring-1 focus:ring-ring" />
          <div className="flex items-center justify-between">
            <button onClick={toggleAll} className="text-xs font-medium text-accent hover:text-accent">{allFilteredSelected ? "Deselect all" : "Select all"}{search && ` (${filtered.length} shown)`}</button>
            <button onClick={() => { setUsingDefaults(true); setSelected(new Set()); }} className="text-xs text-foreground-secondary hover:text-foreground-secondary">Reset to defaults</button>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-2">
          {loading ? (
            <div className="flex items-center justify-center py-12"><div className="animate-pulse text-sm text-foreground-muted">Loading fields from HubSpot...</div></div>
          ) : error ? (
            <div className="flex items-center justify-center py-12"><p className="text-sm text-danger">{error}</p></div>
          ) : (
            <div className="space-y-0.5">
              {filtered.map((prop) => {
                const isSelected = usingDefaults ? false : selected.has(prop.name);
                return (
                  <button key={prop.name} onClick={() => toggle(prop.name)} className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors ${isSelected ? "bg-accent-light text-accent" : "text-foreground-secondary hover:bg-surface-hover"}`}>
                    <div className={`flex h-5 w-5 shrink-0 items-center justify-center rounded border ${isSelected ? "border-accent bg-accent" : "border-border"}`}>{isSelected && <Check className="h-3.5 w-3.5 text-white" />}</div>
                    <div className="min-w-0 flex-1"><span className="font-medium">{prop.label}</span><span className="ml-2 text-xs text-foreground-muted">{prop.name}</span></div>
                    <span className="shrink-0 rounded bg-background-tertiary px-1.5 py-0.5 text-[10px] font-medium text-foreground-secondary">{prop.type}</span>
                  </button>
                );
              })}
              {filtered.length === 0 && !loading && <p className="py-8 text-center text-sm text-foreground-muted">No fields match &ldquo;{search}&rdquo;</p>}
            </div>
          )}
        </div>
        <div className="flex items-center justify-between border-t border-border px-5 py-3">
          <p className="text-xs text-foreground-muted">Changes take effect on next sync</p>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
            <Button size="sm" onClick={handleSave} disabled={saving || loading}>{saving ? "Saving..." : "Save"}</Button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Integrations Tab ────────────────────────────────────────────

export function IntegrationsTab() {
  const [hubspotConfigured, setHubspotConfigured] = useState<boolean | null>(null);
  const prerequisites = usePrerequisites();
  const hubspotConnected = prerequisites.data?.hubspotConnected === true;
  const hubspotPortalId = prerequisites.data?.hubspotPortalId ?? null;
  const [syncObjects, setSyncObjects] = useState<SyncObject[]>(DEFAULT_SYNC_OBJECTS);
  const [syncingAll, setSyncingAll] = useState(false);
  const [fieldPicker, setFieldPicker] = useState<{ objectType: string; label: string } | null>(null);
  const [showHubSpotConfig, setShowHubSpotConfig] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);

  const [statusError, setStatusError] = useState<string | null>(null);
  const [syncStatusError, setSyncStatusError] = useState<string | null>(null);

  const fetchSyncStatus = useCallback(() => {
    fetchJson<{ syncStatus?: Array<{ objectType: string; status: string; recordCount: number; lastSyncCompleted: string | null }> }>("/api/sync")
      .then((data) => {
        setSyncStatusError(null);
        if (data.syncStatus && Array.isArray(data.syncStatus)) {
          const cursorMap = new Map<string, { status: string; recordCount: number; lastSyncCompleted: string | null }>();
          for (const cursor of data.syncStatus) {
            cursorMap.set(cursor.objectType, cursor);
          }
          setSyncObjects((prev) =>
            prev.map((obj) => {
              const cursor = cursorMap.get(obj.type);
              if (!cursor) return obj;
              return {
                ...obj,
                status: (cursor.status === "error" ? "error" : cursor.status === "syncing" ? "syncing" : "idle") as SyncObject["status"],
                records: cursor.recordCount ?? 0,
                lastSync: cursor.lastSyncCompleted
                  ? new Date(cursor.lastSyncCompleted).toLocaleString()
                  : "",
              };
            })
          );
        }
      })
      .catch((e) => setSyncStatusError(e instanceof Error ? e.message : "Request failed"));
  }, []);

  const fetchSetupStatus = useCallback(() => {
    fetchJson<{ configured: boolean }>("/api/setup/status")
      .then((d) => {
        setStatusError(null);
        setHubspotConfigured(d.configured);
      })
      .catch((e) => setStatusError(e instanceof Error ? e.message : "Request failed"));
  }, []);

  useEffect(() => {
    fetchSetupStatus();
    fetchSyncStatus();
  }, [fetchSetupStatus, fetchSyncStatus]);

  if (statusError) {
    return (
      <ErrorState
        title="Integration status could not be loaded"
        message={statusError}
        onRetry={() => {
          fetchSetupStatus();
          fetchSyncStatus();
        }}
      />
    );
  }

  return (
    <div className="space-y-6">
      {/* HubSpot Connection */}
      <Card>
        <CardHeader>
          <CardTitle>Connected Integrations</CardTitle>
          <CardDescription>
            HubSpot connection and notification channels
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-orange-50">
                <Shield className="h-5 w-5 text-orange-600" />
              </div>
              <div>
                <p className="text-sm font-medium text-foreground">HubSpot</p>
                {hubspotConfigured === null && (
                  <p className="text-xs text-foreground-muted">Checking status...</p>
                )}
                {hubspotConfigured === false && (
                  <p className="text-xs text-foreground-secondary">OAuth app not configured</p>
                )}
                {hubspotConfigured === true && hubspotConnected && (
                  <p className="text-xs text-foreground-secondary">
                    Connected{hubspotPortalId ? ` to portal ${hubspotPortalId}` : ""}. Use Sync All Now below to pull the latest data.
                  </p>
                )}
                {hubspotConfigured === true && !hubspotConnected && (
                  <p className="text-xs text-foreground-secondary">OAuth app configured - click Connect to sign in</p>
                )}
              </div>
            </div>
            <div className="flex items-center gap-3">
              {hubspotConfigured === null && <Badge variant="secondary">Loading...</Badge>}
              {hubspotConfigured === false && (
                <>
                  <Badge variant="destructive" className="flex items-center gap-1">
                    <AlertCircle className="h-3 w-3" />
                    Not configured
                  </Badge>
                  <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setShowHubSpotConfig(true)}>
                    <ExternalLink className="h-3.5 w-3.5" />
                    Configure OAuth App
                  </Button>
                </>
              )}
              {hubspotConfigured === true && (
                <>
                  {hubspotConnected ? (
                    <>
                      <Badge variant="secondary" className="flex items-center gap-1 text-success">
                        <CheckCircle2 className="h-3 w-3" />
                        Connected
                      </Badge>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => signIn("hubspot", { callbackUrl: "/settings#integrations" })}
                      >
                        Reconnect
                      </Button>
                    </>
                  ) : (
                    <>
                  <Badge variant="secondary">App configured</Badge>
                  <Button
                    size="sm"
                    className="gap-1.5 bg-[#ff7a59] hover:bg-[#e8654a] text-white"
                    onClick={() => signIn("hubspot", { callbackUrl: "/settings#integrations" })}
                  >
                    <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M18.16 5.67V3.39a1.71 1.71 0 0 0 1-1.55 1.72 1.72 0 1 0-3.43 0 1.71 1.71 0 0 0 1 1.55v2.28A5.8 5.8 0 0 0 13 8.09l-6.9-5.36a2.07 2.07 0 0 0 .09-.58 2.07 2.07 0 1 0-2.07 2.07 2.05 2.05 0 0 0 1.17-.37l6.78 5.27a5.81 5.81 0 0 0 .14 6.85l-2.06 2.06a1.66 1.66 0 0 0-.48-.07 1.68 1.68 0 1 0 1.68 1.68 1.66 1.66 0 0 0-.07-.48l2.02-2.02a5.82 5.82 0 1 0 4.86-11.47zm-.45 8.67a3.25 3.25 0 1 1 0-6.5 3.25 3.25 0 0 1 0 6.5z" />
                    </svg>
                    Connect with HubSpot
                  </Button>
                    </>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-xs text-foreground-muted hover:text-foreground-secondary"
                    onClick={() => setShowHubSpotConfig(true)}
                  >
                    Reconfigure
                  </Button>
                </>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Sync Status */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle>Sync Status</CardTitle>
              <CardDescription>HubSpot data sync health and configuration</CardDescription>
            </div>
            <Button
              variant="outline"
              className="gap-2"
              disabled={!hubspotConfigured || syncingAll}
              onClick={() => {
                if (!hubspotConfigured) return;
                setSyncingAll(true);
                setSyncError(null);
                setSyncObjects((prev) => prev.map((o) => ({ ...o, status: "syncing" as const })));
                fetch("/api/sync", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({}),
                })
                  .then(async (res) => {
                    const data = await res.json().catch(() => ({}));
                    if (!res.ok && !data.results) {
                      setSyncError(data.error || `Sync failed (${res.status})`);
                      setSyncObjects((prev) =>
                        prev.map((o) =>
                          o.status === "syncing" || o.status === "queued"
                            ? { ...o, status: "error" as const }
                            : o
                        )
                      );
                      return;
                    }
                    if (data.results) {
                      setSyncObjects((prev) =>
                        prev.map((obj) => {
                          const result = data.results[obj.type];
                          if (!result) return { ...obj, status: "idle" as const };
                          return {
                            ...obj,
                            status: result.error ? ("error" as const) : ("idle" as const),
                            records: result.recordCount ?? obj.records,
                          };
                        })
                      );
                    }
                    fetchSyncStatus();
                  })
                  .catch(() => {
                    setSyncError("Network error — could not reach the server to sync.");
                    setSyncObjects((prev) => prev.map((o) => ({ ...o, status: "error" as const })));
                  })
                  .finally(() => setSyncingAll(false));
              }}
            >
              <RefreshCw className={`h-4 w-4 ${syncingAll ? "animate-spin" : ""}`} />
              {syncingAll ? "Syncing..." : "Sync All Now"}
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {syncError && (
            <div className="mb-4 flex items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">
              <div className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" />
                {syncError}
              </div>
              <button
                onClick={() => setSyncError(null)}
                className="shrink-0 rounded p-0.5 text-danger hover:bg-danger/10"
                aria-label="Dismiss error"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
          {syncStatusError && (
            <div className="mb-4 flex items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">
              <div className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" />
                Sync status could not be loaded ({syncStatusError}). Record counts and last-sync times below may be out of date.
              </div>
              <Button type="button" size="sm" variant="outline" onClick={fetchSyncStatus}>
                Retry
              </Button>
            </div>
          )}
          {hubspotConfigured === null ? (
            <div className="flex flex-col items-center justify-center py-12 text-center text-foreground-muted">
              <RefreshCw className="h-10 w-10 mb-3 text-foreground-muted animate-spin" />
              <p className="text-sm font-medium text-foreground-secondary">Checking connection...</p>
            </div>
          ) : hubspotConfigured === false ? (
            <div className="flex flex-col items-center justify-center py-12 text-center text-foreground-muted">
              <RefreshCw className="h-10 w-10 mb-3 text-foreground-muted" />
              <p className="text-sm font-medium text-foreground-secondary">HubSpot not connected</p>
              <p className="text-xs mt-1">Connect HubSpot above to start syncing data.</p>
            </div>
          ) : (
            <table className="w-full">
              <thead>
                <tr className="border-b border-border text-left">
                  <th className="pb-3 text-xs font-medium text-foreground-secondary">Object Type</th>
                  <th className="pb-3 text-xs font-medium text-foreground-secondary">Status</th>
                  <th className="pb-3 text-xs font-medium text-foreground-secondary text-right">Records</th>
                  <th className="pb-3 text-xs font-medium text-foreground-secondary">Last Synced</th>
                  <th className="pb-3 text-xs font-medium text-foreground-secondary"></th>
                </tr>
              </thead>
              <tbody>
                {syncObjects.map((obj) => (
                  <tr key={obj.type} className="border-b border-border-subtle">
                    <td className="py-3 text-sm font-medium text-foreground">{obj.label}</td>
                    <td className="py-3">
                      <Badge
                        variant={
                          obj.status === "syncing" ? "default"
                            : obj.status === "queued" ? "warning"
                            : obj.status === "error" ? "destructive"
                            : "secondary"
                        }
                      >
                        {obj.status === "syncing" ? "Syncing..." : obj.status === "queued" ? "Queued" : obj.status === "error" ? "Error" : "Ready"}
                      </Badge>
                    </td>
                    <td className="py-3 text-sm text-right text-foreground-secondary">
                      {obj.records > 0 ? obj.records.toLocaleString() : "\u2014"}
                    </td>
                    <td className="py-3 text-sm text-foreground-secondary">{obj.lastSync || "Never"}</td>
                    <td className="py-3">
                      <div className="flex items-center gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          className="gap-1.5 text-foreground-secondary"
                          onClick={() => setFieldPicker({ objectType: obj.type, label: obj.label })}
                        >
                          <ListFilter className="h-3.5 w-3.5" />
                          Fields
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={obj.status === "syncing" || obj.status === "queued"}
                          onClick={() => {
                            setSyncError(null);
                            setSyncObjects((prev) =>
                              prev.map((o) => o.type === obj.type ? { ...o, status: "syncing" as const } : o)
                            );
                            fetch("/api/sync", {
                              method: "POST",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({ objectType: obj.type }),
                            })
                              .then(async (res) => {
                                const data = await res.json().catch(() => ({}));
                                if (!res.ok) {
                                  setSyncError(data.error || `Sync failed (${res.status})`);
                                }
                                setSyncObjects((prev) =>
                                  prev.map((o) =>
                                    o.type === obj.type
                                      ? { ...o, status: !res.ok || data.error ? ("error" as const) : ("idle" as const), records: data.recordCount ?? o.records }
                                      : o
                                  )
                                );
                                fetchSyncStatus();
                              })
                              .catch(() => {
                                setSyncError("Network error — could not reach the server to sync.");
                                setSyncObjects((prev) =>
                                  prev.map((o) => o.type === obj.type ? { ...o, status: "error" as const } : o)
                                );
                              });
                          }}
                        >
                          Sync Now
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      {/* Engagement Tools */}
      <Card>
        <CardHeader>
          <CardTitle>Engagement Tools</CardTitle>
          <CardDescription>
            Connect sales engagement platforms for call and email activity data
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {[
            { name: "Gong", description: "Call recording and conversation intelligence", icon: "🎙️" },
            { name: "Outreach", description: "Sales engagement and sequencing platform", icon: "📧" },
            { name: "Salesloft", description: "Revenue workflow and sales engagement", icon: "📞" },
          ].map((tool) => (
            <div key={tool.name} className="flex items-center justify-between rounded-lg border border-border p-4">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-background-secondary text-lg">
                  {tool.icon}
                </div>
                <div>
                  <p className="text-sm font-medium text-foreground">{tool.name}</p>
                  <p className="text-xs text-foreground-secondary">{tool.description}</p>
                </div>
              </div>
              <div className="flex items-center gap-3">
                <Badge variant="secondary">Coming Soon</Badge>
                <div className="w-48">
                  <Input
                    type="password"
                    placeholder="API key (for future use)"
                    className="text-xs"
                    disabled
                  />
                </div>
              </div>
            </div>
          ))}
        </CardContent>
      </Card>

      {fieldPicker && (
        <FieldPickerModal
          objectType={fieldPicker.objectType}
          objectLabel={fieldPicker.label}
          onClose={() => setFieldPicker(null)}
        />
      )}
      {showHubSpotConfig && (
        <HubSpotConfigModal
          onClose={() => setShowHubSpotConfig(false)}
          onSaved={() => {
            setHubspotConfigured(true);
            setShowHubSpotConfig(false);
          }}
        />
      )}
    </div>
  );
}
