"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertCircle, Loader2 } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { failureBannerSentence, latestUnresolvedFailure, type ResultsAvailability } from "@/lib/recipes/run-history";

interface RunRow {
  id: string;
  status: string;
  startedAt: string;
  completedAt: string | null;
  durationMs: number | null;
  rowCount: number | null;
  truncated: boolean;
  trigger: string;
  error: string | null;
}

function relativeTime(iso: string): string {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
}

function statusVariant(status: string): "success" | "destructive" | "secondary" {
  if (status === "success") return "success";
  if (status === "error") return "destructive";
  return "secondary";
}

export function RunHistory({ recipeId, refreshKey, results = "unknown" }: { recipeId: string; refreshKey: number; results?: ResultsAvailability }) {
  const [runs, setRuns] = useState<RunRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/recipes/${recipeId}/runs`);
      const body = await res.json().catch(() => null);
      if (!res.ok || body === null) {
        setError(body?.error ?? "Could not load run history.");
        return;
      }
      setRuns(body.runs ?? []);
    } catch {
      setError("Could not load run history.");
    } finally {
      setLoading(false);
    }
  }, [recipeId]);

  useEffect(() => {
    setRuns(null);
    load();
  }, [load, refreshKey]);

  const failure = runs ? latestUnresolvedFailure(runs) : null;

  return (
    <div className="space-y-3">
      {failure && (
        <div className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger-muted px-4 py-3">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
          <div>
            <p className="text-sm font-medium text-foreground">
              The most recent run failed {relativeTime(failure.startedAt)}.{" "}
              {failureBannerSentence(results)}
            </p>
            <p className="mt-0.5 text-xs text-foreground-secondary">{failure.error ?? "No error message was recorded."}</p>
          </div>
        </div>
      )}
      <h2 className="text-lg font-semibold text-foreground">Run history</h2>
      <Card>
        <CardContent className="p-0">
          {loading && runs === null ? (
            <div className="flex items-center gap-2 px-4 py-6 text-sm text-foreground-secondary">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading run history...
            </div>
          ) : error ? (
            <div className="flex items-center justify-between gap-3 px-4 py-6">
              <p className="text-sm text-danger">{error}</p>
              <Button variant="outline" size="sm" onClick={load}>Retry loading run history</Button>
            </div>
          ) : runs && runs.length === 0 ? (
            <p className="px-4 py-6 text-sm text-foreground-secondary">This recipe has never run.</p>
          ) : (
            <div className="max-h-72 overflow-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs text-foreground-secondary">
                    <th className="px-4 py-2 font-medium">Status</th>
                    <th className="px-4 py-2 font-medium">Started</th>
                    <th className="px-4 py-2 font-medium">Duration</th>
                    <th className="px-4 py-2 font-medium">Rows</th>
                    <th className="px-4 py-2 font-medium">Trigger</th>
                    <th className="px-4 py-2 font-medium">Error</th>
                  </tr>
                </thead>
                <tbody>
                  {(runs ?? []).map((r) => (
                    <tr key={r.id} className="border-b border-border-subtle last:border-0 align-top">
                      <td className="px-4 py-2"><Badge variant={statusVariant(r.status)}>{r.status}</Badge></td>
                      <td className="px-4 py-2 text-foreground-secondary" title={new Date(r.startedAt).toLocaleString()}>
                        {relativeTime(r.startedAt)}
                        <span className="ml-1 text-xs text-foreground-muted">{new Date(r.startedAt).toLocaleString()}</span>
                      </td>
                      <td className="px-4 py-2 text-foreground-secondary">{r.durationMs == null ? "—" : `${r.durationMs}ms`}</td>
                      <td className="px-4 py-2 text-foreground-secondary">
                        {r.rowCount == null ? "—" : r.rowCount.toLocaleString()}
                        {r.truncated && <Badge variant="warning" className="ml-2">truncated</Badge>}
                      </td>
                      <td className="px-4 py-2 text-foreground-secondary">{r.trigger === "cron" ? "scheduled" : "manual"}</td>
                      <td className="px-4 py-2 text-xs text-foreground-secondary">{r.error ?? ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
