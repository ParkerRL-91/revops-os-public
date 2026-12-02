"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { History } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { formatCount } from "@/lib/format";

interface RunRow {
  id: string;
  playId: string;
  playName: string;
  runNumber: number;
  status: string;
  startedAt: string;
  found: number;
  suppressed: number;
  accepted: number;
  reserved: number;
  settled: number;
}

interface Load {
  key: string;
  runs: RunRow[] | null;
  error: string | null;
}

const STATUS_LABEL: Record<string, string> = {
  discovering: "Finding accounts",
  awaiting_enrichment: "Waiting for you",
  enriching: "Enriching",
  ready_for_review: "Ready to review",
  complete: "Complete",
  failed: "Failed",
  cancelled: "Cancelled",
};

async function loadRuns(playId: string | null, key: string): Promise<Load> {
  const fail = (error: string): Load => ({ key, runs: null, error });
  try {
    const res = await fetch(`/api/gtm/runs${playId ? `?playId=${encodeURIComponent(playId)}` : ""}`);
    const body = (await res.json().catch(() => undefined)) as { runs?: unknown; error?: unknown } | undefined;
    if (!res.ok) return fail(typeof body?.error === "string" ? body.error : `Could not load runs (HTTP ${res.status})`);
    // A malformed body must not render as "no runs yet".
    if (!Array.isArray(body?.runs)) return fail("The runs response was not understood");
    return { key, runs: body.runs as RunRow[], error: null };
  } catch {
    return fail("Could not reach the server. Check your connection and try again.");
  }
}

function RunsIndex() {
  const playId = useSearchParams().get("playId");
  const [reload, setReload] = useState(0);
  const key = `${playId ?? ""}:${reload}`;
  const [load, setLoad] = useState<Load | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadRuns(playId, key).then((next) => {
      if (!cancelled) setLoad(next);
    });
    return () => {
      cancelled = true;
    };
  }, [playId, key]);

  const current = load?.key === key ? load : null;
  if (current === null) return <div className="text-sm text-foreground-secondary">Loading runs…</div>;
  if (current.error) return <ErrorState message={current.error} onRetry={() => setReload((k) => k + 1)} />;
  const runs = current.runs!;
  const playName = playId ? runs[0]?.playName : null;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-foreground">{playName ? `Runs of ${playName}` : "Runs"}</h1>
        <p className="mt-1 text-sm text-foreground-secondary">
          Each run lists what it found, what it removed because you already know the account, what you accepted for
          enrichment, and the credits it reserved and settled. Settled credits include the Apollo search pages.
        </p>
        {playId && (
          <Link href="/gtm/runs" className="mt-1 inline-block text-xs text-accent hover:underline">
            Show runs of every play
          </Link>
        )}
      </div>
      {runs.length === 0 ? (
        <EmptyState
          icon={<History className="h-7 w-7 text-foreground-muted" />}
          title={playId ? "This play has not been run yet" : "No runs yet"}
          description="A run finds accounts that match a play and removes the ones you already know. Start one with Run this play on the Plays page."
          actionLabel="Go to Plays"
          actionHref="/gtm/plays"
        />
      ) : (
        <Card>
          <CardContent className="p-0">
            <table className="w-full text-sm">
              <thead className="border-b border-border bg-background-secondary text-left text-xs uppercase tracking-wide text-foreground-secondary">
                <tr>
                  <th className="px-4 py-2 font-medium">Run</th>
                  <th className="px-4 py-2 font-medium">Status</th>
                  <th className="px-4 py-2 text-right font-medium">Found</th>
                  <th className="px-4 py-2 text-right font-medium">Removed</th>
                  <th className="px-4 py-2 text-right font-medium">Accepted</th>
                  <th className="px-4 py-2 text-right font-medium">Reserved</th>
                  <th className="px-4 py-2 text-right font-medium">Settled</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {runs.map((r) => (
                  <tr key={r.id} className="hover:bg-background-tertiary">
                    <td className="px-4 py-3">
                      <Link href={`/gtm/runs/${r.id}`} className="font-medium text-foreground hover:underline">
                        {r.playName} · run {r.runNumber}
                      </Link>
                      <div className="text-xs text-foreground-secondary">{new Date(r.startedAt).toISOString().replace("T", " ").slice(0, 16)} UTC</div>
                    </td>
                    <td className="px-4 py-3">
                      <Badge variant="outline">{STATUS_LABEL[r.status] ?? r.status}</Badge>
                    </td>
                    <td className="px-4 py-3 text-right">{formatCount(r.found)}</td>
                    <td className="px-4 py-3 text-right">{formatCount(r.suppressed)}</td>
                    <td className="px-4 py-3 text-right">{formatCount(r.accepted)}</td>
                    <td className="px-4 py-3 text-right">{formatCount(r.reserved)}</td>
                    <td className="px-4 py-3 text-right">{formatCount(r.settled)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

export default function GtmRunsPage() {
  return (
    <Suspense fallback={<div className="text-sm text-foreground-secondary">Loading runs…</div>}>
      <RunsIndex />
    </Suspense>
  );
}
