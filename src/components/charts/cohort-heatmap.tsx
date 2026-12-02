"use client";

import { useState } from "react";
import { X } from "lucide-react";
import { formatCurrency } from "@/lib/utils";
import type {
  CohortRetentionResult,
  CohortPeriod,
  CohortAccountDetail,
} from "@/lib/rev-rec/cohort-retention";

// ─── Color helpers ───────────────────────────────────────────────

function retentionColor(value: number): string {
  if (value > 1.0) return "bg-emerald-600 text-white"; // expansion >100%
  if (value >= 0.9) return "bg-green-500/80 text-white"; // 90-100%
  if (value >= 0.75) return "bg-yellow-500/80 text-gray-900"; // 75-90%
  if (value >= 0.5) return "bg-orange-500/80 text-white"; // 50-75%
  return "bg-red-500/80 text-white"; // <50%
}

function retentionBorderColor(value: number): string {
  if (value > 1.0) return "border-emerald-700";
  if (value >= 0.9) return "border-green-600";
  if (value >= 0.75) return "border-yellow-600";
  if (value >= 0.5) return "border-orange-600";
  return "border-red-600";
}

// ─── Drill-down modal ────────────────────────────────────────────

function CohortDrillDown({
  cohortLabel,
  period,
  type,
  onClose,
}: {
  cohortLabel: string;
  period: CohortPeriod;
  type: "revenue" | "logo";
  onClose: () => void;
}) {
  const [filter, setFilter] = useState<CohortAccountDetail["status"] | "all">(
    "all"
  );

  const accounts =
    filter === "all"
      ? period.accountDetails
      : period.accountDetails.filter((a) => a.status === filter);

  const statusCounts = {
    retained: period.accountDetails.filter((a) => a.status === "retained")
      .length,
    expanded: period.accountDetails.filter((a) => a.status === "expanded")
      .length,
    contracted: period.accountDetails.filter((a) => a.status === "contracted")
      .length,
    churned: period.accountDetails.filter((a) => a.status === "churned").length,
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm">
      <div className="w-full max-w-2xl rounded-lg border border-[var(--border)] bg-[var(--surface)] shadow-xl">
        <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-4">
          <div>
            <h3 className="text-base font-semibold text-[var(--foreground)]">
              {cohortLabel} Cohort &mdash; Month {period.month}
            </h3>
            <p className="text-xs text-[var(--foreground-muted)] mt-0.5">
              {type === "revenue" ? "Revenue" : "Logo"} Retention:{" "}
              {Math.round(period.retention * 100)}% &middot;{" "}
              {period.accountDetails.length} accounts
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded p-1 hover:bg-[var(--surface-hover)] transition-colors"
          >
            <X className="h-4 w-4 text-[var(--foreground-muted)]" />
          </button>
        </div>

        {/* Status filter chips */}
        <div className="flex items-center gap-2 px-5 py-3 border-b border-[var(--border)]">
          {(
            [
              { key: "all" as const, label: "All", count: period.accountDetails.length },
              { key: "retained" as const, label: "Retained", count: statusCounts.retained },
              { key: "expanded" as const, label: "Expanded", count: statusCounts.expanded },
              { key: "contracted" as const, label: "Contracted", count: statusCounts.contracted },
              { key: "churned" as const, label: "Churned", count: statusCounts.churned },
            ] as const
          ).map((opt) => (
            <button
              key={opt.key}
              onClick={() => setFilter(opt.key)}
              className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                filter === opt.key
                  ? "bg-accent text-white"
                  : "bg-[var(--background-tertiary)] text-[var(--foreground-muted)] hover:text-[var(--foreground)]"
              }`}
            >
              {opt.label} ({opt.count})
            </button>
          ))}
        </div>

        <div className="max-h-80 overflow-y-auto p-5">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-[var(--border)] text-left text-xs font-medium text-[var(--foreground-muted)]">
                <th className="pb-2 pr-3">Account</th>
                <th className="pb-2 pr-3 text-right">Starting ARR</th>
                <th className="pb-2 pr-3 text-right">Current ARR</th>
                <th className="pb-2 pr-3 text-right">Change</th>
                <th className="pb-2">Status</th>
              </tr>
            </thead>
            <tbody>
              {accounts.map((a) => {
                const change = a.currentArr - a.startingArr;
                const changePct =
                  a.startingArr > 0
                    ? Math.round((change / a.startingArr) * 100)
                    : 0;
                return (
                  <tr
                    key={a.accountId}
                    className="border-b border-[var(--border-subtle)] hover:bg-[var(--surface-hover)]"
                  >
                    <td className="py-2 pr-3 text-[var(--foreground)]">
                      {a.accountName}
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums text-[var(--foreground-secondary)]">
                      {formatCurrency(Math.round(a.startingArr))}
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums text-[var(--foreground)]">
                      {formatCurrency(Math.round(a.currentArr))}
                    </td>
                    <td
                      className={`py-2 pr-3 text-right tabular-nums ${
                        change > 0
                          ? "text-green-400"
                          : change < 0
                            ? "text-red-400"
                            : "text-[var(--foreground-muted)]"
                      }`}
                    >
                      {change > 0 ? "+" : ""}
                      {changePct}%
                    </td>
                    <td className="py-2">
                      <StatusBadge status={a.status} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {accounts.length === 0 && (
            <div className="py-8 text-center text-sm text-[var(--foreground-muted)]">
              No accounts match this filter
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function StatusBadge({
  status,
}: {
  status: CohortAccountDetail["status"];
}) {
  const styles: Record<string, string> = {
    retained: "bg-green-500/15 text-green-400 border-green-500/30",
    expanded: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
    contracted: "bg-amber-500/15 text-amber-400 border-amber-500/30",
    churned: "bg-red-500/15 text-red-400 border-red-500/30",
  };

  return (
    <span
      className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-medium ${styles[status]}`}
    >
      {status.charAt(0).toUpperCase() + status.slice(1)}
    </span>
  );
}

// ─── Heatmap ─────────────────────────────────────────────────────

export function CohortHeatmap({
  data,
  loading,
}: {
  data: CohortRetentionResult | null;
  loading: boolean;
}) {
  const [drillDown, setDrillDown] = useState<{
    cohortLabel: string;
    period: CohortPeriod;
  } | null>(null);

  if (loading) {
    return (
      <div className="space-y-3">
        {[1, 2, 3, 4].map((i) => (
          <div
            key={i}
            className="h-10 animate-pulse rounded bg-[var(--background-tertiary)]"
          />
        ))}
      </div>
    );
  }

  if (!data || data.cohorts.length === 0) {
    return (
      <div className="py-12 text-center text-sm text-[var(--foreground-muted)]">
        No cohort data available. Cohorts are defined by the quarter of each
        account&apos;s first closed-won deal.
      </div>
    );
  }

  // Get all unique month offsets across all cohorts
  const allOffsets = Array.from(
    new Set(data.cohorts.flatMap((c) => c.periods.map((p) => p.month)))
  ).sort((a, b) => a - b);

  return (
    <>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr>
              <th className="px-3 py-2 text-left text-xs font-medium text-[var(--foreground-muted)] whitespace-nowrap">
                Cohort
              </th>
              <th className="px-3 py-2 text-right text-xs font-medium text-[var(--foreground-muted)] whitespace-nowrap">
                {data.type === "revenue" ? "Starting ARR" : "Accounts"}
              </th>
              {allOffsets.map((offset) => (
                <th
                  key={offset}
                  className="px-3 py-2 text-center text-xs font-medium text-[var(--foreground-muted)] whitespace-nowrap"
                >
                  M{offset}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.cohorts.map((cohort) => {
              const periodMap = new Map(
                cohort.periods.map((p) => [p.month, p])
              );

              return (
                <tr
                  key={cohort.cohortLabel}
                  className="border-t border-[var(--border-subtle)]"
                >
                  <td className="px-3 py-2 whitespace-nowrap">
                    <div className="text-sm font-medium text-[var(--foreground)]">
                      {cohort.cohortLabel}
                    </div>
                    <div className="text-[10px] text-[var(--foreground-muted)]">
                      {cohort.startDate} to {cohort.endDate}
                    </div>
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums text-[var(--foreground-secondary)] whitespace-nowrap">
                    {data.type === "revenue"
                      ? formatCurrency(Math.round(cohort.startingArr))
                      : cohort.startingAccounts}
                  </td>
                  {allOffsets.map((offset) => {
                    const period = periodMap.get(offset);
                    if (!period) {
                      return (
                        <td
                          key={offset}
                          className="px-3 py-2 text-center text-xs text-[var(--foreground-muted)]"
                        >
                          &mdash;
                        </td>
                      );
                    }

                    const pct = Math.round(period.retention * 100);

                    return (
                      <td key={offset} className="px-1 py-1">
                        <button
                          onClick={() =>
                            setDrillDown({
                              cohortLabel: cohort.cohortLabel,
                              period,
                            })
                          }
                          className={`w-full rounded-md border px-3 py-2 text-center text-xs font-semibold tabular-nums transition-transform hover:scale-105 cursor-pointer ${retentionColor(period.retention)} ${retentionBorderColor(period.retention)}`}
                          title={`${cohort.cohortLabel} at M${offset}: ${pct}% retention (${period.accounts} accounts, ${formatCurrency(Math.round(period.arr))} ARR)`}
                        >
                          {pct}%
                        </button>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Legend */}
      <div className="mt-4 flex items-center gap-3 text-[10px] text-[var(--foreground-muted)]">
        <span>Legend:</span>
        <span className="flex items-center gap-1">
          <span className="inline-block h-3 w-3 rounded bg-emerald-600" />
          &gt;100% (Expansion)
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block h-3 w-3 rounded bg-green-500/80" />
          90-100%
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block h-3 w-3 rounded bg-yellow-500/80" />
          75-90%
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block h-3 w-3 rounded bg-orange-500/80" />
          50-75%
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block h-3 w-3 rounded bg-red-500/80" />
          &lt;50%
        </span>
      </div>

      {/* Drill-down modal */}
      {drillDown && data && (
        <CohortDrillDown
          cohortLabel={drillDown.cohortLabel}
          period={drillDown.period}
          type={data.type}
          onClose={() => setDrillDown(null)}
        />
      )}
    </>
  );
}
