"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { signIn } from "next-auth/react";
import { Zap, Check, Loader2, ArrowRight, SkipForward, AlertCircle } from "lucide-react";

interface Props {
  onComplete: () => void;
  onSkip: () => void;
}

type Status = "idle" | "checking" | "connected" | "syncing" | "done" | "error";

const DISPLAY_TYPES = ["deals", "contacts", "companies"] as const;
const POLL_INTERVAL_MS = 2500;

interface ObjectTypeStatus {
  status: string;
  recordCount: number;
  error: string | null;
}

interface SyncStatusResponse {
  objectTypes: Record<string, ObjectTypeStatus>;
  allComplete: boolean;
  anyError: string | null;
  skipped: string[];
}

function formatSkipped(types: string[]): string {
  const labels = types.map((t) => t.replace(/_/g, " "));
  const list =
    labels.length > 1
      ? `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`
      : labels[0];
  const verb = labels.length > 1 ? "were" : "was";
  return `${list} ${verb} skipped — your HubSpot app needs an additional scope for those.`;
}

export function ConnectHubSpotStep({ onComplete, onSkip }: Props) {
  const [status, setStatus] = useState<Status>("checking");
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);
  const [skipped, setSkipped] = useState<string[]>([]);
  // Poll loop control that isn't subject to the stale-closure bug the old code had.
  const pollingRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/setup/prerequisites");
        if (!cancelled && res.ok) {
          const data = await res.json();
          const hasData = Object.values(data.objectCounts ?? {}).some(
            (n) => Number(n) > 0,
          );
          if (data.hubspotConnected || hasData) {
            setCounts(
              Object.fromEntries(
                Object.entries(data.objectCounts ?? {}).map(([k, v]) => [k, Number(v)]),
              ),
            );
            setStatus("connected");
            return;
          }
        }
      } catch {
        /* fall through to idle — user can still start OAuth */
      }
      if (!cancelled) setStatus("idle");
    })();
    return () => {
      cancelled = true;
      pollingRef.current = false;
    };
  }, []);

  const pollStatus = useCallback(async () => {
    while (pollingRef.current) {
      try {
        const res = await fetch("/api/sync/status");
        if (res.ok) {
          const data: SyncStatusResponse = await res.json();
          setCounts(
            Object.fromEntries(
              Object.entries(data.objectTypes).map(([k, v]) => [k, v.recordCount]),
            ),
          );
          setSkipped(data.skipped ?? []);
          if (data.anyError) {
            pollingRef.current = false;
            setError(data.anyError);
            setStatus("error");
            return;
          }
          if (data.allComplete) {
            pollingRef.current = false;
            setStatus("done");
            return;
          }
        }
      } catch {
        /* transient — keep polling */
      }
      await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
    }
  }, []);

  const startSync = useCallback(async () => {
    setStatus("syncing");
    setError(null);
    let res: Response;
    try {
      res = await fetch("/api/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to reach the sync service");
      setStatus("error");
      return;
    }

    // fetch does not reject on HTTP errors — an error status must land in the
    // error state with the server's message, never success.
    const data = await res.json().catch(() => null);
    if (data === null || (!res.ok && !data.results)) {
      setError(data?.error || `Sync failed (${res.status})`);
      setStatus("error");
      return;
    }
    if (Array.isArray(data.errors) && data.errors.length > 0) {
      const first = data.errors[0];
      setError(first?.error ? `${first.type}: ${first.error}` : "Sync completed with errors");
      setStatus("error");
      return;
    }

    // Sync ran server-side (inline). Poll the real status to reflect committed counts.
    pollingRef.current = true;
    pollStatus();
  }, [pollStatus]);

  const startOAuth = () => {
    signIn("hubspot", { callbackUrl: "/onboarding" });
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-orange-500/10">
          <Zap className="h-5 w-5 text-orange-400" />
        </div>
        <div>
          <h2 className="text-lg font-semibold text-foreground">Connect HubSpot</h2>
          <p className="text-sm text-foreground-secondary">Link your CRM to start syncing data</p>
        </div>
      </div>

      {status === "checking" && (
        <div className="flex flex-col items-center py-6 gap-3">
          <Loader2 className="h-8 w-8 animate-spin text-accent" />
          <p className="text-sm text-foreground-secondary">Checking your connection...</p>
        </div>
      )}

      {status === "idle" && (
        <>
          {/* Pre-connection checklist */}
          <div className="rounded-xl border border-border bg-background-elevated p-4 space-y-3">
            <p className="text-sm font-medium text-foreground">Before you connect:</p>
            {[
              "You'll need HubSpot admin or super admin access",
              "RevOps OS will request read access to deals, contacts, and companies",
              "Your data stays in your database — nothing is sent to external servers",
            ].map((item) => (
              <div key={item} className="flex items-start gap-2">
                <Check className="h-4 w-4 text-green-400 mt-0.5 flex-shrink-0" />
                <span className="text-sm text-foreground-secondary">{item}</span>
              </div>
            ))}
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={startOAuth}
              className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-[#ff7a59] px-4 py-3 text-sm font-medium text-white hover:bg-[#ff7a59]/90 transition-colors"
            >
              <Zap className="h-4 w-4" /> Connect HubSpot
            </button>
            <button
              onClick={onSkip}
              className="inline-flex items-center gap-1 text-sm text-foreground-secondary hover:text-foreground"
            >
              <SkipForward className="h-4 w-4" /> Skip
            </button>
          </div>
        </>
      )}

      {status === "connected" && (
        <div className="space-y-4">
          <div className="rounded-xl border border-green-500/20 bg-green-500/5 p-4 flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-full bg-green-500/20">
              <Check className="h-4 w-4 text-green-400" />
            </div>
            <div>
              <p className="text-sm font-medium text-foreground">HubSpot is already connected</p>
              <p className="text-xs text-foreground-secondary">
                Start a sync to pull the latest deals, contacts, and companies.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={startSync}
              className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-accent px-4 py-3 text-sm font-medium text-white hover:bg-accent/90"
            >
              <Zap className="h-4 w-4" /> Start sync
            </button>
            <button
              onClick={onComplete}
              className="inline-flex items-center gap-1 text-sm text-foreground-secondary hover:text-foreground"
            >
              Continue <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {status === "syncing" && (
        <div className="space-y-4">
          <p className="text-sm text-foreground-secondary">Syncing your CRM data...</p>
          {DISPLAY_TYPES.map((type) => (
            <div key={type} className="space-y-1">
              <div className="flex justify-between text-sm">
                <span className="text-foreground capitalize">{type}</span>
                <span className="text-foreground-secondary">
                  {(counts[type] ?? 0).toLocaleString()} records
                </span>
              </div>
              <div className="h-2 rounded-full bg-background-elevated">
                <div className="h-2 rounded-full bg-accent animate-pulse" style={{ width: "60%" }} />
              </div>
            </div>
          ))}
        </div>
      )}

      {status === "done" && (
        <div className="space-y-4">
          <div className="rounded-xl border border-green-500/20 bg-green-500/5 p-4 flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-full bg-green-500/20">
              <Check className="h-4 w-4 text-green-400" />
            </div>
            <div>
              <p className="text-sm font-medium text-foreground">HubSpot connected!</p>
              <p className="text-xs text-foreground-secondary">
                {(counts.deals ?? 0).toLocaleString()} deals, {(counts.contacts ?? 0).toLocaleString()} contacts, {(counts.companies ?? 0).toLocaleString()} companies synced
              </p>
            </div>
          </div>
          {skipped.length > 0 && (
            <p className="text-xs text-foreground-secondary">
              {formatSkipped(skipped)}
            </p>
          )}
          <button
            onClick={onComplete}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-accent px-4 py-3 text-sm font-medium text-white hover:bg-accent/90"
          >
            Continue <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      )}

      {status === "error" && (
        <div className="space-y-4">
          <div className="rounded-xl border border-red-500/20 bg-red-500/5 p-4 flex items-center gap-3">
            <AlertCircle className="h-5 w-5 text-red-400" />
            <div>
              <p className="text-sm font-medium text-foreground">Sync failed</p>
              <p className="text-xs text-foreground-secondary">{error}</p>
            </div>
          </div>
          <div className="flex gap-3">
            <button onClick={startSync} className="flex-1 rounded-xl border border-border px-4 py-2 text-sm hover:bg-background-elevated">
              Try again
            </button>
            <button onClick={onSkip} className="text-sm text-foreground-secondary hover:text-foreground">
              Skip for now
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
