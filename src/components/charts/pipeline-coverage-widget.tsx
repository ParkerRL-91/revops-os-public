"use client";

import { useState, useEffect, useCallback } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { HelpCircle, Settings, AlertTriangle, ChevronDown, ChevronUp } from "lucide-react";
import Link from "next/link";
import type { CoverageResult, CoverageDeal } from "@/lib/pipeline/coverage";
import { fetchJson } from "@/lib/fetch-json";

interface PipelineCoverageWidgetProps {
  period?: string;
}

function formatCurrency(n: number): string {
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(0)}K`;
  return `$${n.toFixed(0)}`;
}

function coverageColor(ratio: number): { bg: string; text: string; label: string } {
  if (ratio >= 2.5) return { bg: "bg-green-50 dark:bg-green-950/40", text: "text-green-700 dark:text-green-300", label: "Healthy" };
  if (ratio >= 1.5) return { bg: "bg-amber-50 dark:bg-amber-950/40", text: "text-amber-700 dark:text-amber-300", label: "Needs Attention" };
  return { bg: "bg-red-50 dark:bg-red-950/40", text: "text-red-700 dark:text-red-300", label: "At Risk" };
}

const METHODOLOGY_TOOLTIP =
  "Coverage ratio = weighted pipeline ÷ team quota for this period. " +
  "Weighted pipeline = sum of (deal amount × deal stage probability) for open deals " +
  "with a close date in this quarter. Closed-won and closed-lost deals are excluded. " +
  "Probability is sourced from hs_deal_stage_probability on each deal, which HubSpot " +
  "sets based on the stage's configured probability percentage.";

export function PipelineCoverageWidget({ period }: PipelineCoverageWidgetProps) {
  const [data, setData] = useState<CoverageResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [showTooltip, setShowTooltip] = useState(false);
  const [showDeals, setShowDeals] = useState(false);

  const load = useCallback(() => {
    const params = new URLSearchParams();
    if (period) params.set("period", period);
    setLoading(true);
    setError(false);
    fetchJson<CoverageResult>(`/api/pipeline/coverage?${params}`)
      .then((d) => setData(d))
      .catch(() => { setData(null); setError(true); })
      .finally(() => setLoading(false));
  }, [period]);

  useEffect(() => {
    load();
  }, [load]);

  if (loading) {
    return (
      <Card className="col-span-full">
        <CardContent className="py-5 px-5">
          <div className="animate-pulse flex items-center gap-6">
            <div className="h-10 w-16 rounded bg-muted" />
            <div className="space-y-2">
              <div className="h-4 w-40 rounded bg-muted" />
              <div className="h-3 w-56 rounded bg-muted" />
            </div>
          </div>
        </CardContent>
      </Card>
    );
  }

  if (error) {
    return (
      <Card className="col-span-full">
        <CardContent className="py-5 px-5 text-sm text-danger flex items-center justify-between">
          <span>
            Couldn&apos;t load pipeline coverage.{" "}
            <button onClick={() => load()} className="underline">Retry</button>
          </span>
        </CardContent>
      </Card>
    );
  }

  // No quota set
  if (!data || data.quota === 0) {
    return (
      <Card className="col-span-full border-dashed">
        <CardContent className="py-4 px-5 flex items-center gap-3">
          <AlertTriangle className="h-4 w-4 text-amber-500 shrink-0" />
          <p className="text-sm text-foreground-secondary">
            Pipeline coverage ratio requires a quota to be set.{" "}
            <Link href="/settings#quotas" className="text-accent hover:underline font-medium">
              Add quota in Settings →
            </Link>
          </p>
        </CardContent>
      </Card>
    );
  }

  const { bg, text, label } = coverageColor(data.coverageRatio);
  const ratioDisplay = data.coverageRatio > 0 ? `${data.coverageRatio.toFixed(1)}x` : "—";

  return (
    <Card className={`col-span-full ${bg} border-0`}>
      <CardContent className="py-4 px-5">
        <div className="flex flex-wrap items-center gap-x-8 gap-y-3">

          {/* Primary number */}
          <div className="flex items-baseline gap-2">
            <span className={`text-4xl font-bold tabular-nums ${text}`}>
              {ratioDisplay}
            </span>
            <span className={`text-sm font-medium ${text}`}>coverage</span>
            <span className={`text-xs px-1.5 py-0.5 rounded-full font-medium ${text} bg-white/30 dark:bg-black/20`}>
              {label}
            </span>
          </div>

          {/* Supporting numbers */}
          <div className="flex items-center gap-6 text-sm">
            <div>
              <span className="text-foreground-secondary text-xs uppercase tracking-wide block">Weighted Pipeline</span>
              <span className="font-semibold text-foreground">{formatCurrency(data.weightedPipeline)}</span>
            </div>
            <div className="text-foreground-secondary">÷</div>
            <div>
              <span className="text-foreground-secondary text-xs uppercase tracking-wide block">Quota ({data.period})</span>
              <span className="font-semibold text-foreground">{formatCurrency(data.quota)}</span>
            </div>
            <div className="text-foreground-secondary">·</div>
            <div>
              <span className="text-foreground-secondary text-xs uppercase tracking-wide block">Days Remaining</span>
              <span className="font-semibold text-foreground">{data.daysRemaining}d</span>
            </div>
            <div>
              <span className="text-foreground-secondary text-xs uppercase tracking-wide block">Deals in Calc</span>
              <span className="font-semibold text-foreground">{data.dealCount}</span>
            </div>
          </div>

          {/* Actions */}
          <div className="ml-auto flex items-center gap-3">
            {/* How is this calculated? */}
            <div className="relative">
              <button
                onClick={() => setShowTooltip(!showTooltip)}
                className="flex items-center gap-1 text-xs text-foreground-secondary hover:text-foreground transition-colors"
              >
                <HelpCircle className="h-3.5 w-3.5" />
                How is this calculated?
              </button>
              {showTooltip && (
                <div className="absolute right-0 top-6 z-20 w-80 rounded-lg border border-border bg-surface shadow-lg p-3 text-xs text-foreground-secondary leading-relaxed">
                  {METHODOLOGY_TOOLTIP}
                  <button
                    onClick={() => setShowTooltip(false)}
                    className="mt-2 text-accent hover:underline block"
                  >
                    Close
                  </button>
                </div>
              )}
            </div>

            <Link
              href="/settings#quotas"
              className="flex items-center gap-1 text-xs text-foreground-secondary hover:text-foreground transition-colors"
            >
              <Settings className="h-3.5 w-3.5" />
              Edit quota
            </Link>
          </div>
        </div>

        {/* Deal drill-down toggle */}
        <div className="mt-3 pt-3 border-t border-black/10 dark:border-white/10">
          <button
            onClick={() => setShowDeals(!showDeals)}
            className="flex items-center gap-1.5 text-xs text-foreground-secondary hover:text-foreground transition-colors"
          >
            {showDeals ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            {showDeals ? "Hide" : "Show all"} {data.dealCount} deals in this calculation
          </button>

          {showDeals && (
            <div className="mt-3 rounded-md border border-black/10 dark:border-white/10 overflow-hidden">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-black/5 dark:bg-white/5 text-foreground-secondary">
                    <th className="text-left px-3 py-2 font-medium">Deal</th>
                    <th className="text-right px-3 py-2 font-medium">Amount</th>
                    <th className="text-right px-3 py-2 font-medium">Probability</th>
                    <th className="text-right px-3 py-2 font-medium">Weighted</th>
                    <th className="text-right px-3 py-2 font-medium">Close Date</th>
                    <th className="text-left px-3 py-2 font-medium">Stage</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/5 dark:divide-white/5">
                  {data.deals
                    .sort((a: CoverageDeal, b: CoverageDeal) => b.weightedAmount - a.weightedAmount)
                    .map((deal: CoverageDeal) => (
                      <tr key={deal.hubspotId} className="hover:bg-black/5 dark:hover:bg-white/5">
                        <td className="px-3 py-2 text-foreground max-w-[200px] truncate">{deal.dealName}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{formatCurrency(deal.amount)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{deal.probability.toFixed(0)}%</td>
                        <td className="px-3 py-2 text-right tabular-nums font-medium">{formatCurrency(deal.weightedAmount)}</td>
                        <td className="px-3 py-2 text-right">
                          {deal.closeDate
                            ? new Date(deal.closeDate).toLocaleDateString("en-US", { month: "short", day: "numeric" })
                            : "—"}
                        </td>
                        <td className="px-3 py-2 text-foreground-secondary max-w-[140px] truncate">{deal.stage ?? "—"}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
