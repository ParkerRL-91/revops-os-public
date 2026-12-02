"use client";

import { useMemo } from "react";
import { formatCurrency } from "@/lib/utils";
import type { RenewalProjection } from "@/lib/revenue-intelligence/types";

interface RenewalImpactPanelProps {
  data: RenewalProjection | null;
  loading?: boolean;
}

function getQuarterLabel(month: string): string {
  const [y, m] = month.split("-");
  const q = Math.ceil(Number(m) / 3);
  return `Q${q} ${y}`;
}

interface QuarterGroup {
  quarter: string;
  entries: {
    dealName: string;
    renewalDate: string;
    amount: number;
    weighted: number;
    isFromPipeline: boolean;
    probability: number;
  }[];
  totalAmount: number;
  weightedAmount: number;
}

/**
 * Renewal Impact Panel
 *
 * Shows upcoming renewals grouped by quarter, distinguishing existing
 * renewals (from closed deals) vs projected renewals (from pipeline deals).
 */
export function RenewalImpactPanel({
  data,
  loading = false,
}: RenewalImpactPanelProps) {
  const quarters = useMemo((): QuarterGroup[] => {
    if (!data) return [];

    const groupMap = new Map<string, QuarterGroup>();

    for (const entry of data.upcomingRenewals) {
      const month = entry.renewalDate.substring(0, 7);
      const quarter = getQuarterLabel(month);

      if (!groupMap.has(quarter)) {
        groupMap.set(quarter, {
          quarter,
          entries: [],
          totalAmount: 0,
          weightedAmount: 0,
        });
      }

      const group = groupMap.get(quarter)!;
      const weighted = entry.renewalAmount * (entry.probability / 100);

      group.entries.push({
        dealName: entry.dealName,
        renewalDate: entry.renewalDate,
        amount: entry.renewalAmount,
        weighted,
        isFromPipeline: entry.isFromPipeline,
        probability: entry.probability,
      });

      group.totalAmount += entry.renewalAmount;
      group.weightedAmount += weighted;
    }

    return Array.from(groupMap.values());
  }, [data]);

  if (loading) {
    return (
      <div className="animate-pulse space-y-3">
        {Array.from({ length: 3 }).map((_, i) => (
          <div
            key={i}
            className="h-16 rounded bg-[var(--background-tertiary)]"
          />
        ))}
      </div>
    );
  }

  if (!data || data.upcomingRenewals.length === 0) {
    return (
      <div className="flex items-center justify-center py-12 text-sm text-[var(--foreground-muted)]">
        No renewal projections available
      </div>
    );
  }

  const existingCount = data.upcomingRenewals.filter(
    (r) => !r.isFromPipeline
  ).length;
  const projectedCount = data.upcomingRenewals.filter(
    (r) => r.isFromPipeline
  ).length;

  return (
    <div className="space-y-4">
      {/* Summary */}
      <div className="grid grid-cols-3 gap-3">
        <div className="rounded-lg bg-[var(--background-tertiary)] p-3">
          <div className="text-xs text-[var(--foreground-muted)]">
            Total Renewal Value
          </div>
          <div className="mt-1 text-lg font-semibold tabular-nums text-[var(--foreground)]">
            {formatCurrency(Math.round(data.totalRenewalValue))}
          </div>
        </div>
        <div className="rounded-lg bg-[var(--background-tertiary)] p-3">
          <div className="text-xs text-[var(--foreground-muted)]">
            Weighted Value
          </div>
          <div className="mt-1 text-lg font-semibold tabular-nums text-[var(--foreground)]">
            {formatCurrency(Math.round(data.weightedRenewalValue))}
          </div>
        </div>
        <div className="rounded-lg bg-[var(--background-tertiary)] p-3">
          <div className="text-xs text-[var(--foreground-muted)]">Renewals</div>
          <div className="mt-1 text-lg font-semibold text-[var(--foreground)]">
            {existingCount} existing · {projectedCount} projected
          </div>
        </div>
      </div>

      {/* Quarter groups */}
      <div className="space-y-3">
        {quarters.map((q) => (
          <div
            key={q.quarter}
            className="rounded-lg border border-[var(--border)] bg-[var(--surface)]"
          >
            {/* Quarter header */}
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-2.5">
              <span className="text-sm font-semibold text-[var(--foreground)]">
                {q.quarter}
              </span>
              <div className="flex items-center gap-3 text-xs text-[var(--foreground-muted)]">
                <span>{q.entries.length} renewals</span>
                <span className="tabular-nums font-medium text-[var(--foreground-secondary)]">
                  {formatCurrency(Math.round(q.weightedAmount))} weighted
                </span>
              </div>
            </div>

            {/* Entries */}
            <div className="divide-y divide-[var(--border-subtle)]">
              {q.entries.map((entry, i) => (
                <div
                  key={`${entry.dealName}-${i}`}
                  className={`flex items-center justify-between px-4 py-2 text-sm ${
                    entry.isFromPipeline
                      ? "border-l-2 border-l-dashed border-l-[var(--foreground-muted)]"
                      : ""
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`inline-flex h-1.5 w-1.5 rounded-full ${
                        entry.isFromPipeline
                          ? "bg-[var(--foreground-muted)]"
                          : "bg-[var(--accent)]"
                      }`}
                    />
                    <span className="truncate text-[var(--foreground)]">
                      {entry.dealName}
                    </span>
                    {entry.isFromPipeline && (
                      <span className="shrink-0 rounded bg-[var(--background-tertiary)] px-1.5 py-0.5 text-[10px] text-[var(--foreground-muted)]">
                        {entry.probability}% prob
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-4 shrink-0 ml-3">
                    <span className="text-xs text-[var(--foreground-muted)]">
                      {new Date(entry.renewalDate).toLocaleDateString("en-US", {
                        month: "short",
                        day: "numeric",
                        year: "numeric",
                      })}
                    </span>
                    <span
                      className={`tabular-nums font-medium ${
                        entry.isFromPipeline
                          ? "text-[var(--foreground-muted)]"
                          : "text-[var(--foreground)]"
                      }`}
                    >
                      {formatCurrency(Math.round(entry.weighted))}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
