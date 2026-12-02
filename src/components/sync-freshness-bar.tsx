"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import Link from "next/link";
import { fetchJson } from "@/lib/fetch-json";

/**
 * Returns true if the given timestamp is stale (older than thresholdMs or null).
 * Exported for unit testing.
 */
export function isStaleSync(
  lastCompleted: Date | null,
  thresholdMs = 2 * 60 * 60 * 1000,
): boolean {
  if (!lastCompleted) return true;
  return Date.now() - lastCompleted.getTime() > thresholdMs;
}

/** Format a Date as a human-readable "X ago" string without date-fns import overhead. */
function formatAgo(date: Date): string {
  const diffMs = Date.now() - date.getTime();
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return "just now";
  if (diffMin < 60) return `${diffMin} minute${diffMin === 1 ? "" : "s"} ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} hour${diffHr === 1 ? "" : "s"} ago`;
  const diffDays = Math.floor(diffHr / 24);
  return `${diffDays} day${diffDays === 1 ? "" : "s"} ago`;
}

interface SyncStatus {
  lastSyncCompleted: string | null;
  isStale: boolean;
}

export function SyncFreshnessBar() {
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);

  const loadStatus = useCallback(() => {
    fetchJson<SyncStatus>("/api/sync")
      .then(setStatus)
      .catch(() => {
        // Status read failure renders no banner and makes no freshness claim
      });
  }, []);

  useEffect(loadStatus, [loadStatus]);

  function runSync() {
    setSyncing(true);
    setSyncError(null);
    fetchJson("/api/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    })
      .then(loadStatus)
      .catch((e: unknown) => {
        setSyncError(e instanceof Error ? e.message : "Sync failed");
      })
      .finally(() => setSyncing(false));
  }

  if (!status) return null;

  const lastCompleted = status.lastSyncCompleted
    ? new Date(status.lastSyncCompleted)
    : null;

  // Not yet synced
  if (!lastCompleted) {
    return (
      <div className="flex items-center gap-2 border-b border-border bg-surface px-6 py-1.5 text-xs text-foreground-muted">
        <RefreshCw className="h-3 w-3 shrink-0" />
        <span>
          No sync yet —{" "}
          <Link href="/settings#integrations" className="underline hover:text-foreground">
            run one in Settings
          </Link>
        </span>
      </div>
    );
  }

  if (syncing) {
    return (
      <div className="flex items-center gap-2 border-b border-border bg-surface px-6 py-1.5 text-xs text-foreground-muted">
        <RefreshCw className="h-3 w-3 shrink-0 animate-spin" />
        <span>Syncing from HubSpot — this usually takes about a minute.</span>
      </div>
    );
  }

  if (syncError) {
    return (
      <div className="flex items-center gap-2 border-b border-danger/30 bg-danger/10 px-6 py-1.5 text-xs text-danger">
        <AlertTriangle className="h-3 w-3 shrink-0" />
        <span>
          Sync failed: {syncError}{" "}
          <button type="button" onClick={runSync} className="underline">
            Try again
          </button>{" "}
          or{" "}
          <Link href="/settings#integrations" className="underline">
            check the HubSpot connection in Settings
          </Link>
          .
        </span>
      </div>
    );
  }

  if (status.isStale) {
    return (
      <div className="flex items-center gap-2 border-b border-amber-500/20 bg-amber-500/5 px-6 py-1.5 text-xs text-amber-400">
        <AlertTriangle className="h-3 w-3 shrink-0" />
        <span>
          Last synced {formatAgo(lastCompleted)} — data may be stale.{" "}
          <button type="button" onClick={runSync} className="underline hover:text-amber-300">
            Sync now
          </button>
        </span>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-2 border-b border-border bg-surface px-6 py-1.5 text-xs text-foreground-muted">
      <RefreshCw className="h-3 w-3 shrink-0 text-success" />
      <span>Synced {formatAgo(lastCompleted)}</span>
    </div>
  );
}
