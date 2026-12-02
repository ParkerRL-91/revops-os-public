"use client";

import { useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { formatCurrency } from "@/lib/utils";
import { X } from "lucide-react";
import type { NRRResult } from "@/lib/rev-rec/nrr";

// ─── Color helpers ───────────────────────────────────────────────

function nrrColor(value: number): string {
  if (value >= 1.0) return "text-green-400";
  if (value >= 0.9) return "text-amber-400";
  return "text-red-400";
}

function nrrBgColor(value: number): string {
  if (value >= 1.0) return "bg-green-500/10 border-green-500/20";
  if (value >= 0.9) return "bg-amber-500/10 border-amber-500/20";
  return "bg-red-500/10 border-red-500/20";
}

// ─── Period labels ───────────────────────────────────────────────

function periodLabel(months: number): string {
  if (months === 12) return "TTM";
  if (months === 6) return "Last 6 Months";
  if (months === 3) return "Last 3 Months";
  return `Last ${months}M`;
}

// ─── Sparkline ───────────────────────────────────────────────────

function Sparkline({
  data,
  width = 120,
  height = 32,
  color = "#22c55e",
}: {
  data: number[];
  width?: number;
  height?: number;
  color?: string;
}) {
  if (data.length < 2) return null;

  const min = Math.min(...data);
  const max = Math.max(...data);
  const range = max - min || 0.01;
  const padding = 2;

  const points = data.map((v, i) => {
    const x = padding + (i / (data.length - 1)) * (width - padding * 2);
    const y = height - padding - ((v - min) / range) * (height - padding * 2);
    return `${x},${y}`;
  });

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="overflow-visible"
    >
      <polyline
        fill="none"
        stroke={color}
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        points={points.join(" ")}
      />
      {/* Dot on the last point */}
      {points.length > 0 && (
        <circle
          cx={points[points.length - 1].split(",")[0]}
          cy={points[points.length - 1].split(",")[1]}
          r={2.5}
          fill={color}
        />
      )}
    </svg>
  );
}

// ─── Decomposition Panel ─────────────────────────────────────────

function DecompositionPanel({
  data,
  onClose,
}: {
  data: NRRResult;
  onClose: () => void;
}) {
  const rows = [
    {
      label: "Starting ARR",
      value: data.startingArr,
      description: `${data.cohortSize} accounts at start of period`,
      color: "text-foreground",
    },
    {
      label: "Expansion",
      value: data.expansion,
      description: "Upsells and new spend from existing accounts",
      color: "text-green-400",
      prefix: "+",
      hide: data.expansion === 0,
    },
    {
      label: "Contraction",
      value: data.contraction,
      description: "Revenue decrease from downgrades",
      color: "text-amber-400",
      prefix: "-",
      hide: data.contraction === 0,
    },
    {
      label: "Churn",
      value: data.churn,
      description: "Revenue lost — billing lapsed, no open renewal deal",
      color: "text-red-400",
      prefix: "-",
      hide: data.churn === 0,
    },
    ...(data.pendingArr > 0
      ? [
          {
            label: "Pending Renewal",
            value: data.pendingArr,
            description: `${data.pendingAccounts} account${data.pendingAccounts !== 1 ? "s" : ""} — billing lapsed, renewal deal in progress`,
            color: "text-amber-400",
            prefix: "~",
            isPending: true,
          },
        ]
      : []),
    {
      label: "Current ARR",
      value: data.currentArr,
      description: `${data.activeAccounts} active accounts (incl. ${data.pendingAccounts} pending)`,
      color: "text-foreground",
      isBold: true,
    },
  ].filter((r) => !("hide" in r && r.hide));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm">
      <div className="w-full max-w-md rounded-lg border border-[var(--border)] bg-[var(--surface)] shadow-xl">
        <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-4">
          <div>
            <h3 className="text-base font-semibold text-[var(--foreground)]">
              ARR Decomposition
            </h3>
            <p className="text-xs text-[var(--foreground-muted)] mt-0.5">
              {periodLabel(data.periodMonths)} &middot; {data.cohortSize} accounts
              {data.pendingAccounts > 0 && ` · ${data.pendingAccounts} pending renewal`}
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded p-1 hover:bg-[var(--surface-hover)] transition-colors"
          >
            <X className="h-4 w-4 text-[var(--foreground-muted)]" />
          </button>
        </div>
        <div className="p-5 space-y-3">
          {rows.map((row) => (
            <div
              key={row.label}
              className={`flex items-center justify-between ${row.isBold ? "border-t border-[var(--border)] pt-3 mt-1" : ""}`}
            >
              <div>
                <div className="flex items-center gap-1.5">
                  <span
                    className={`text-sm ${row.isBold ? "font-semibold text-[var(--foreground)]" : "text-[var(--foreground-secondary)]"}`}
                  >
                    {row.label}
                  </span>
                  {"isPending" in row && row.isPending && (
                    <span className="rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-medium text-amber-400 uppercase tracking-wide">
                      in-flight
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-[var(--foreground-muted)]">
                  {row.description}
                </p>
              </div>
              <span
                className={`text-sm font-medium tabular-nums ${row.color} ${row.isBold ? "text-base font-bold" : ""}`}
              >
                {row.prefix ?? ""}
                {formatCurrency(Math.round(row.value))}
              </span>
            </div>
          ))}

          {/* Summary metrics */}
          <div className="mt-4 grid grid-cols-3 gap-3 rounded-lg bg-[var(--background-tertiary)] p-3">
            <div className="text-center">
              <div className={`text-lg font-bold tabular-nums ${nrrColor(data.nrr)}`}>
                {formatPercent(data.nrr)}
              </div>
              <div className="text-[10px] text-[var(--foreground-muted)]">NRR</div>
            </div>
            <div className="text-center">
              <div className={`text-lg font-bold tabular-nums ${nrrColor(data.grr)}`}>
                {formatPercent(data.grr)}
              </div>
              <div className="text-[10px] text-[var(--foreground-muted)]">GRR</div>
            </div>
            <div className="text-center">
              <div className="text-lg font-bold tabular-nums text-blue-400">
                {formatPercent(data.logoRetention)}
              </div>
              <div className="text-[10px] text-[var(--foreground-muted)]">
                Logo Retention
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── NRR Card ────────────────────────────────────────────────────

export function NRRCard({
  data,
  loading,
  metricKey = "nrr",
}: {
  data: NRRResult | null;
  loading: boolean;
  metricKey?: "nrr" | "grr" | "logo";
}) {
  const [showTip, setShowTip] = useState(false);
  const [showDecomposition, setShowDecomposition] = useState(false);

  const value =
    metricKey === "nrr"
      ? data?.nrr
      : metricKey === "grr"
        ? data?.grr
        : data?.logoRetention;

  const label =
    metricKey === "nrr"
      ? "Net Revenue Retention"
      : metricKey === "grr"
        ? "Gross Revenue Retention"
        : "Logo Retention";

  const shortLabel =
    metricKey === "nrr" ? "NRR" : metricKey === "grr" ? "GRR" : "Logo Ret.";

  const tooltip =
    metricKey === "nrr"
      ? "NRR = (Starting ARR + Expansion - Contraction - Churn) / Starting ARR. Measures total revenue retention including upsells. >100% means expansion exceeds losses."
      : metricKey === "grr"
        ? "GRR = (Starting ARR - Contraction - Churn) / Starting ARR. Measures base revenue retention excluding expansion. Cannot exceed 100%. Floor at 0%."
        : "Logo Retention = Active Accounts / Total Cohort Accounts. Percentage of customer accounts still generating revenue, regardless of deal size.";

  const sparkData =
    data?.trend.map((t) =>
      metricKey === "nrr" ? t.nrr : metricKey === "grr" ? t.grr : t.nrr
    ) ?? [];

  const sparkColor =
    value !== undefined
      ? value >= 1.0
        ? "#22c55e"
        : value >= 0.9
          ? "#f59e0b"
          : "#ef4444"
      : "#22c55e";

  return (
    <>
      <Card
        className={`border transition-colors cursor-pointer hover:border-[var(--border-subtle)] ${
          !loading && data && value !== undefined
            ? nrrBgColor(value)
            : "border-[var(--border)] bg-[var(--surface)]"
        }`}
        onClick={() => data && setShowDecomposition(true)}
      >
        <CardContent className="py-4">
          <div className="flex items-center gap-2 mb-1">
            <span className="text-xs text-foreground-muted">{shortLabel}</span>
            {data && (
              <span className="text-[10px] text-foreground-muted">
                {periodLabel(data.periodMonths)}
              </span>
            )}
            {/* Tooltip */}
            <div className="relative ml-auto">
              <div
                className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-gray-300 dark:bg-gray-600 cursor-help select-none"
                onMouseEnter={() => setShowTip(true)}
                onMouseLeave={() => setShowTip(false)}
              >
                <span className="text-[9px] font-bold leading-none text-gray-600 dark:text-gray-300">
                  ?
                </span>
              </div>
              {showTip && (
                <div className="absolute right-0 bottom-full z-50 mb-2 w-64 rounded-lg border border-border bg-gray-900 dark:bg-gray-800 p-2.5 shadow-lg pointer-events-none">
                  <p className="text-[11px] leading-relaxed text-gray-100">
                    {tooltip}
                  </p>
                </div>
              )}
            </div>
          </div>

          {loading ? (
            <div className="h-7 w-16 animate-pulse rounded bg-[var(--background-tertiary)]" />
          ) : (
            <div className="flex items-end justify-between gap-2">
              <div
                className={`text-2xl font-bold tabular-nums ${value !== undefined ? nrrColor(value) : "text-foreground"}`}
              >
                {value !== undefined ? formatPercent(value) : "--"}
              </div>
              {sparkData.length >= 2 && (
                <Sparkline data={sparkData} color={sparkColor} />
              )}
            </div>
          )}

          {!loading && data && (
            <div className="mt-1 text-[10px] text-foreground-muted">
              {label} &middot; {data.cohortSize} accounts &middot; Click for
              breakdown
            </div>
          )}
        </CardContent>
      </Card>

      {showDecomposition && data && (
        <DecompositionPanel
          data={data}
          onClose={() => setShowDecomposition(false)}
        />
      )}
    </>
  );
}

// ─── Period Selector ─────────────────────────────────────────────

export function NRRPeriodSelector({
  value,
  onChange,
}: {
  value: number;
  onChange: (period: number) => void;
}) {
  const options = [
    { label: "TTM", value: 12 },
    { label: "Last 6M", value: 6 },
    { label: "Last 3M", value: 3 },
  ];

  return (
    <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--surface)] p-0.5">
      {options.map((opt) => (
        <button
          key={opt.value}
          onClick={() => onChange(opt.value)}
          className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
            value === opt.value
              ? "bg-accent text-white"
              : "text-foreground-muted hover:text-foreground"
          }`}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

// ─── Helpers ─────────────────────────────────────────────────────

function formatPercent(value: number): string {
  return `${Math.round(value * 100)}%`;
}
