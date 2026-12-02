"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Target } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { RunPlayButton } from "@/components/gtm/run-play-button";

interface Play {
  id: string;
  name: string;
  description: string | null;
  provider: string;
  lawfulBasisNote: string | null;
  scheduleEnabled: boolean;
  lastRunAt: string | null;
  lastRunStatus: string | null;
  createdAt: string;
}

interface Load {
  key: number;
  plays: Play[] | null;
  /** True when a verified Apollo source exists; null when that could not be read (the start route still checks). */
  sourceReady: boolean | null;
  error: string | null;
}

async function loadSourceReady(): Promise<boolean | null> {
  try {
    const res = await fetch("/api/gtm/sources");
    if (!res.ok) return null;
    const body = (await res.json()) as { sources?: { provider?: string; status?: string }[] };
    if (!Array.isArray(body.sources)) return null;
    return body.sources.some((s) => s.provider === "apollo" && s.status === "ok");
  } catch {
    return null;
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

async function loadPlays(key: number): Promise<Load> {
  const fail = (error: string): Load => ({ key, plays: null, sourceReady: null, error });
  try {
    const sourceReadyPromise = loadSourceReady();
    const res = await fetch("/api/gtm/plays");
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      body = undefined;
    }
    if (!res.ok) {
      const msg = isObject(body) && typeof body.error === "string" && body.error.trim() ? body.error : null;
      return fail(msg ?? `Could not load plays (HTTP ${res.status})`);
    }
    // A malformed body must not render as "no plays yet", which reads as a working empty state.
    if (!isObject(body) || !Array.isArray(body.plays)) return fail("The plays response was not understood");
    return { key, plays: body.plays as Play[], sourceReady: await sourceReadyPromise, error: null };
  } catch {
    return fail("Could not reach the server. Check your connection and try again.");
  }
}

/** Only `complete` is unambiguously finished; the rest tell you something is still owed. */
const STATUS_STYLE: Record<string, string> = {
  complete: "bg-success/10 text-success border-success/30",
  ready_for_review: "bg-warning/10 text-warning border-warning/30",
  awaiting_enrichment: "bg-warning/10 text-warning border-warning/30",
  enriching: "bg-accent/10 text-accent border-accent/30",
  discovering: "bg-accent/10 text-accent border-accent/30",
  failed: "bg-danger/10 text-danger border-danger/30",
};

const STATUS_LABEL: Record<string, string> = {
  discovering: "Discovering",
  awaiting_enrichment: "Waiting for you",
  enriching: "Enriching",
  ready_for_review: "Ready to review",
  complete: "Complete",
  failed: "Failed",
};

function formatWhen(iso: string | null): string {
  if (!iso) return "never run";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "never run" : d.toISOString().slice(0, 10);
}

export default function GtmPlaysPage() {
  const [load, setLoad] = useState<Load | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    loadPlays(reloadKey).then((next) => {
      if (!cancelled) setLoad(next);
    });
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  const current = load?.key === reloadKey ? load : null;

  if (current === null) return <div className="text-sm text-foreground-secondary">Loading plays…</div>;
  if (current.error) return <ErrorState message={current.error} onRetry={() => setReloadKey((k) => k + 1)} />;

  const plays = current.plays!;

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-foreground">Plays</h1>
          <p className="mt-1 text-sm text-foreground-secondary">
            A play describes who to look for. Running one spends a few Apollo search credits, which you see and
            confirm first; nothing is paid to enrich until you have seen the results and said what to enrich.
          </p>
        </div>
        <Link
          href="/gtm/plays/new"
          className="shrink-0 rounded-md bg-emerald-600 px-3 py-2 text-sm font-medium text-white hover:bg-emerald-700"
        >
          New play
        </Link>
      </div>

      {plays.length === 0 ? (
        <EmptyState
          icon={<Target className="h-7 w-7 text-success" />}
          title="No plays yet"
          description="A play starts from deals you have already won: pick a few, and the profile is derived from what they have in common."
          actionLabel="Build your first play"
          actionHref="/gtm/plays/new"
        />
      ) : (
        <div className="space-y-3">
          {plays.map((play) => (
            <Card key={play.id}>
              <CardContent className="flex items-start justify-between gap-4 p-4">
                <div className="min-w-0">
                  <p className="font-medium text-foreground">{play.name}</p>
                  {play.description && <p className="mt-0.5 text-sm text-foreground-secondary">{play.description}</p>}
                  <p className="mt-1 text-xs text-foreground-muted">
                    {play.provider} · last run {formatWhen(play.lastRunAt)}
                    {play.scheduleEnabled ? " · scheduled" : ""}
                  </p>
                  {/* Carried from the play and shown here, not buried in a dialog: it is the
                      answer to "why are we allowed to contact these people?" */}
                  {play.lawfulBasisNote && (
                    <p className="mt-1 text-xs text-foreground-secondary">Lawful basis: {play.lawfulBasisNote}</p>
                  )}
                </div>
                <div className="flex shrink-0 flex-col items-end gap-2">
                  {play.lastRunStatus && (
                    <Badge
                      variant="outline"
                      className={STATUS_STYLE[play.lastRunStatus] ?? "bg-background-secondary text-foreground-secondary border-border"}
                    >
                      {STATUS_LABEL[play.lastRunStatus] ?? play.lastRunStatus}
                    </Badge>
                  )}
                  <RunPlayButton playId={play.id} sourceReady={current.sourceReady} />
                  <Link href={`/gtm/runs?playId=${encodeURIComponent(play.id)}`} className="text-xs text-accent hover:underline">
                    View runs
                  </Link>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
