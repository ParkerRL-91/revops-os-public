"use client";

import { useState, useMemo } from "react";
import { formatCurrency } from "@/lib/utils";
import type { RevRecProjection } from "@/lib/revenue-intelligence/types";

type ViewMode = "both" | "closed" | "projected";

interface ProjectedRevRecTableProps {
  data: RevRecProjection | null;
  loading?: boolean;
}

function fmtMonth(ym: string): string {
  const [y, m] = ym.split("-");
  return new Date(Number(y), Number(m) - 1).toLocaleDateString("en-US", {
    month: "short",
    year: "numeric",
  });
}

/**
 * Projected Rev-Rec Table
 *
 * Monthly table showing closed vs projected recognized revenue with a toggle
 * between view modes. Closed rows are solid, projected rows are dashed/lighter.
 */
export function ProjectedRevRecTable({
  data,
  loading = false,
}: ProjectedRevRecTableProps) {
  const [mode, setMode] = useState<ViewMode>("both");

  const filteredSchedule = useMemo(() => {
    if (!data) return [];
    return data.monthlySchedule.filter((m) => {
      if (mode === "closed") return m.closedRecognized !== 0;
      if (mode === "projected") return m.projectedRecognized !== 0;
      return m.closedRecognized !== 0 || m.projectedRecognized !== 0;
    });
  }, [data, mode]);

  const totals = useMemo(() => {
    if (!data) return { closed: 0, projected: 0, total: 0 };
    return {
      closed: data.totalClosedRevenue,
      projected: data.totalProjectedRevenue,
      total: data.totalCombined,
    };
  }, [data]);

  if (loading) {
    return (
      <div className="animate-pulse space-y-2">
        {Array.from({ length: 6 }).map((_, i) => (
          <div
            key={i}
            className="h-8 rounded bg-[var(--background-tertiary)]"
          />
        ))}
      </div>
    );
  }

  if (!data || filteredSchedule.length === 0) {
    return (
      <div className="flex items-center justify-center py-12 text-sm text-[var(--foreground-muted)]">
        No revenue recognition data available
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Toggle */}
      <div className="flex items-center gap-1 rounded-lg bg-[var(--background-tertiary)] p-1 w-fit">
        {(["both", "closed", "projected"] as ViewMode[]).map((m) => (
          <button
            key={m}
            onClick={() => setMode(m)}
            className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              mode === m
                ? "bg-[var(--surface)] text-[var(--foreground)] shadow-sm"
                : "text-[var(--foreground-muted)] hover:text-[var(--foreground-secondary)]"
            }`}
          >
            {m === "both"
              ? "Closed + Projected"
              : m === "closed"
                ? "Closed Only"
                : "Projected Only"}
          </button>
        ))}
      </div>

      {/* Table */}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-[var(--border)] text-left text-xs font-medium text-[var(--foreground-muted)]">
              <th className="pb-2 pr-4">Month</th>
              {(mode === "both" || mode === "closed") && (
                <th className="pb-2 pr-4 text-right">Closed</th>
              )}
              {(mode === "both" || mode === "projected") && (
                <th className="pb-2 pr-4 text-right">Projected</th>
              )}
              {mode === "both" && (
                <th className="pb-2 pr-4 text-right">Total</th>
              )}
              <th className="pb-2 text-right">Cumulative</th>
            </tr>
          </thead>
          <tbody>
            {filteredSchedule.map((m) => (
              <tr
                key={m.month}
                className="border-b border-[var(--border-subtle)] hover:bg-[var(--surface-hover)] transition-colors"
              >
                <td className="py-2 pr-4 font-medium text-[var(--foreground)]">
                  {fmtMonth(m.month)}
                </td>
                {(mode === "both" || mode === "closed") && (
                  <td className="py-2 pr-4 text-right tabular-nums text-[var(--foreground)]">
                    {formatCurrency(Math.round(m.closedRecognized))}
                  </td>
                )}
                {(mode === "both" || mode === "projected") && (
                  <td className="py-2 pr-4 text-right tabular-nums text-[var(--foreground-muted)] border-l border-dashed border-[var(--border-subtle)]">
                    {m.projectedRecognized !== 0
                      ? formatCurrency(Math.round(m.projectedRecognized))
                      : "—"}
                  </td>
                )}
                {mode === "both" && (
                  <td className="py-2 pr-4 text-right tabular-nums font-medium text-[var(--foreground)]">
                    {formatCurrency(Math.round(m.totalRecognized))}
                  </td>
                )}
                <td className="py-2 text-right tabular-nums text-[var(--foreground-secondary)]">
                  {formatCurrency(Math.round(m.cumulative))}
                </td>
              </tr>
            ))}

            {/* Totals row */}
            <tr className="border-t-2 border-[var(--border)] font-semibold">
              <td className="py-2 pr-4 text-[var(--foreground)]">Total</td>
              {(mode === "both" || mode === "closed") && (
                <td className="py-2 pr-4 text-right tabular-nums text-[var(--foreground)]">
                  {formatCurrency(Math.round(totals.closed))}
                </td>
              )}
              {(mode === "both" || mode === "projected") && (
                <td className="py-2 pr-4 text-right tabular-nums text-[var(--foreground-muted)] border-l border-dashed border-[var(--border-subtle)]">
                  {formatCurrency(Math.round(totals.projected))}
                </td>
              )}
              {mode === "both" && (
                <td className="py-2 pr-4 text-right tabular-nums text-[var(--foreground)]">
                  {formatCurrency(Math.round(totals.total))}
                </td>
              )}
              <td className="py-2 text-right tabular-nums text-[var(--foreground)]">
                {formatCurrency(Math.round(totals.total))}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}
