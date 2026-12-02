"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Plug } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { ApolloConnectForm } from "@/components/gtm/apollo-connect-form";
import { CreditControlsPanel } from "@/components/gtm/credit-controls-panel";
import { formatCount } from "@/lib/format";

interface Source {
  id: string;
  provider: string;
  displayName: string | null;
  status: string;
  statusReason: string | null;
  adapterVersion: string | null;
  lastVerifiedAt: string | null;
}

interface Balance {
  used: number;
  cap: number | null;
  remaining: number | null;
  balanceReported: number | null;
}

interface AssumedRate {
  key: string;
  endpoint: string;
  min: number;
  max: number;
  note: string;
}

interface Load {
  key: number;
  sources: Source[];
  balance: Balance | null;
  assumedRates: AssumedRate[];
  error: string | null;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

async function loadSources(key: number): Promise<Load> {
  const fail = (error: string): Load => ({ key, sources: [], balance: null, assumedRates: [], error });
  try {
    const res = await fetch("/api/gtm/sources");
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      body = undefined;
    }
    if (!res.ok) {
      const msg = isObject(body) && typeof body.error === "string" && body.error.trim() ? body.error : null;
      return fail(msg ?? `Could not load sources (HTTP ${res.status})`);
    }
    if (!isObject(body) || !Array.isArray(body.sources) || !isObject(body.balance)) {
      return fail("The sources response was not understood");
    }
    return {
      key,
      sources: body.sources as Source[],
      balance: body.balance as unknown as Balance,
      assumedRates: Array.isArray(body.assumedRates) ? (body.assumedRates as AssumedRate[]) : [],
      error: null,
    };
  } catch {
    return fail("Could not reach the server. Check your connection and try again.");
  }
}

const STATUS_STYLE: Record<string, string> = {
  ok: "bg-success/10 text-success border-success/30",
  unverified: "bg-background-secondary text-foreground-secondary border-border",
  invalid_key: "bg-danger/10 text-danger border-danger/30",
  insufficient_plan: "bg-warning/10 text-warning border-warning/30",
  error: "bg-danger/10 text-danger border-danger/30",
};

const STATUS_LABEL: Record<string, string> = {
  ok: "Verified",
  unverified: "Not yet verified",
  invalid_key: "Key rejected",
  insufficient_plan: "Plan does not allow this",
  error: "Could not be reached",
};

export default function GtmSourcesPage() {
  const [load, setLoad] = useState<Load | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    loadSources(reloadKey).then((next) => {
      if (!cancelled) setLoad(next);
    });
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  // Keep the last load on screen while a reload is in flight, so the connect form (and the
  // result message it just showed) is not unmounted by a "Loading…" swap.
  const current = load;

  if (current === null) return <div className="text-sm text-foreground-secondary">Loading sources…</div>;
  if (current.error) return <ErrorState message={current.error} onRetry={() => setReloadKey((k) => k + 1)} />;


  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-foreground">Sources and credits</h1>
        <p className="mt-1 text-sm text-foreground-secondary">
          Where accounts are discovered, and what has been spent finding them this month.
        </p>
      </div>

      {/* Credit controls: cap, spend by source, budgets and estimate accuracy. Loads on its own so a
          failure there shows its own error instead of a misleading "0 used". */}
      <CreditControlsPanel key={reloadKey} />

      {current.assumedRates.length > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <AlertTriangle className="h-4 w-4 text-warning" />
              {formatCount(current.assumedRates.length)} cost rates are our own reading
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {/* An estimate built on a guessed rate can be wrong by a multiple. Saying which ones
                they are is the difference between a number you can act on and one you cannot. */}
            <p className="text-foreground-secondary">
              Estimates that depend on these are shown as unverified. Reconcile them against the
              provider&apos;s own usage figures after the first real run.
            </p>
            <ul className="space-y-2">
              {current.assumedRates.map((rate) => (
                <li key={rate.key} className="rounded border border-warning/30 bg-warning/10 p-2">
                  <div className="flex items-center justify-between">
                    <code className="text-xs text-warning">{rate.endpoint}</code>
                    <span className="text-xs font-medium text-warning">
                      {rate.min === rate.max ? formatCount(rate.max) : `${formatCount(rate.min)}–${formatCount(rate.max)}`} credits
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-warning">{rate.note}</p>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <Plug className="h-4 w-4 text-foreground-muted" />
            Sources
          </CardTitle>
        </CardHeader>
        <CardContent className={current.sources.length === 0 ? "" : "space-y-2 text-sm"}>
          {current.sources.length === 0 ? (
            <EmptyState
              icon={<Plug className="h-7 w-7 text-foreground-muted" />}
              title="No source connected"
              description="Connect Apollo below. Until then, plays can be written and saved but no run can discover anything."
              // No CTA button: the connect form sits directly below.
              actionLabel=""
              compact
            />
          ) : (
            current.sources.map((source) => (
              <div key={source.id} className="flex items-center justify-between gap-4">
                <div>
                  <span className="font-medium text-foreground">{source.displayName ?? source.provider}</span>
                  {source.statusReason && <p className="text-xs text-foreground-secondary">{source.statusReason}</p>}
                </div>
                <Badge
                  variant="outline"
                  className={STATUS_STYLE[source.status] ?? "bg-background-secondary text-foreground-secondary border-border"}
                >
                  {STATUS_LABEL[source.status] ?? source.status}
                </Badge>
              </div>
            ))
          )}
          <ApolloConnectForm
            connected={current.sources.some((s) => s.provider === "apollo" && s.status === "ok")}
            onChanged={() => setReloadKey((k) => k + 1)}
          />
        </CardContent>
      </Card>
    </div>
  );
}
