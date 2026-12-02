"use client";

import { Card, CardContent } from "@/components/ui/card";
import { ArrowUp, ArrowDown, Minus } from "lucide-react";

interface ComparisonMetricCardProps {
  title: string;
  /** Formatted primary value, e.g. "$1.18M" */
  value: string;
  /** Formatted comparison value, e.g. "$940K" */
  comparisonValue: string;
  /** Raw numeric values for delta calculation */
  rawValue: number;
  rawComparisonValue: number;
  /** Label for the metric card */
  label?: string;
  icon?: React.ReactNode;
  tooltip?: string;
  /** When true, a negative delta is good (e.g. stage age, close date pushes) */
  lowerIsBetter?: boolean;
  loading?: boolean;
}

function formatDelta(delta: number, isCurrency: boolean): string {
  const abs = Math.abs(delta);
  if (isCurrency) {
    if (abs >= 1_000_000) return `$${(abs / 1_000_000).toFixed(1)}M`;
    if (abs >= 1_000) return `$${(abs / 1_000).toFixed(0)}K`;
    return `$${abs.toFixed(0)}`;
  }
  if (abs >= 1_000_000) return `${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${(abs / 1_000).toFixed(0)}K`;
  return abs.toFixed(1);
}

function formatPct(pct: number): string {
  if (!isFinite(pct)) return "N/A";
  return `${Math.abs(pct).toFixed(1)}%`;
}

export function ComparisonMetricCard({
  title,
  value,
  comparisonValue,
  rawValue,
  rawComparisonValue,
  icon,
  tooltip,
  lowerIsBetter = false,
  loading = false,
}: ComparisonMetricCardProps) {
  const delta = rawValue - rawComparisonValue;
  const deltaPct =
    rawComparisonValue !== 0 ? (delta / rawComparisonValue) * 100 : 0;

  // Determine if the delta is "good" or "bad"
  const isPositiveDelta = delta > 0;
  const isGood = lowerIsBetter ? !isPositiveDelta : isPositiveDelta;
  const isNeutral = delta === 0;

  // Detect if values look like currency (starts with $ or is large number)
  const isCurrency =
    value.startsWith("$") || comparisonValue.startsWith("$");

  const deltaColor = isNeutral
    ? "text-foreground-muted"
    : isGood
    ? "text-success"
    : "text-danger";

  return (
    <Card>
      <CardContent className="p-5">
        {loading ? (
          <div className="animate-pulse space-y-3">
            <div className="h-3 w-24 rounded bg-skeleton" />
            <div className="h-7 w-32 rounded bg-skeleton" />
            <div className="h-3 w-20 rounded bg-skeleton" />
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <p className="text-xs font-medium text-foreground-muted">
                  {title}
                </p>
                {tooltip && (
                  <div className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-gray-300 dark:bg-gray-600">
                    <span className="text-[9px] font-bold leading-none text-gray-600 dark:text-gray-300">
                      ?
                    </span>
                  </div>
                )}
              </div>
              {icon && (
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent-light">
                  {icon}
                </div>
              )}
            </div>

            {/* Primary value */}
            <p className="mt-2 text-2xl font-bold text-foreground">{value}</p>

            {/* Comparison line */}
            <div className="mt-1.5 flex items-center gap-2">
              <span className="text-xs text-foreground-muted">
                was {comparisonValue}
              </span>
            </div>

            {/* Delta line */}
            <div className="mt-1 flex items-center gap-1">
              {isPositiveDelta ? (
                <ArrowUp className={`h-3 w-3 ${deltaColor}`} />
              ) : delta < 0 ? (
                <ArrowDown className={`h-3 w-3 ${deltaColor}`} />
              ) : (
                <Minus className="h-3 w-3 text-foreground-muted" />
              )}
              <span className={`text-xs font-medium ${deltaColor}`}>
                {delta > 0 ? "+" : delta < 0 ? "-" : ""}
                {formatDelta(delta, isCurrency)} ({delta >= 0 ? "+" : "-"}
                {formatPct(deltaPct)})
              </span>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
