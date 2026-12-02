"use client";

import { useState, useRef, useEffect } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { ArrowUp, ArrowDown, Minus } from "lucide-react";
import { MetricTooltip } from "@/components/onboarding/metric-tooltip";
import { getHelpEntry } from "@/lib/onboarding/help-registry";

interface MetricCardProps {
  title: string;
  value: string;
  change?: number | null;
  changeLabel?: string;
  icon?: React.ReactNode;
  /** Tooltip text shown on hover over a "?" icon next to the title — explains what this metric means and how it's calculated */
  tooltip?: string;
  /**
   * Help-registry entry id (`@/lib/onboarding/help-registry`). When set and the
   * entry exists, the registry-backed MetricTooltip renders next to the title,
   * taking precedence over the bespoke `tooltip` string.
   */
  helpId?: string;
  loading?: boolean;
  /** Makes the card body clickable — e.g. to open a drill-down of the underlying records */
  onClick?: () => void;
}

export function MetricCard({
  title,
  value,
  change,
  changeLabel,
  icon,
  tooltip,
  helpId,
  loading = false,
  onClick,
}: MetricCardProps) {
  const [showTooltip, setShowTooltip] = useState(false);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const iconRef = useRef<HTMLDivElement>(null);

  // Close tooltip on outside click
  useEffect(() => {
    if (!showTooltip) return;
    const handler = (e: MouseEvent) => {
      if (tooltipRef.current && !tooltipRef.current.contains(e.target as Node) &&
          iconRef.current && !iconRef.current.contains(e.target as Node)) {
        setShowTooltip(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [showTooltip]);

  const clickable = Boolean(onClick) && !loading;
  const registryHelp = helpId ? getHelpEntry(helpId) : undefined;

  return (
    <Card
      {...(clickable
        ? {
            onClick,
            role: "button",
            tabIndex: 0,
            "aria-label": `View the deals behind ${title}`,
            onKeyDown: (e: React.KeyboardEvent) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onClick?.();
              }
            },
            className:
              "cursor-pointer hover:border-accent/50 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          }
        : {})}
    >
      <CardContent className="p-5">
        {loading ? (
          <div className="animate-pulse space-y-3">
            <div className="h-3 w-24 rounded bg-skeleton" />
            <div className="h-7 w-32 rounded bg-skeleton" />
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <p className="text-xs font-medium text-foreground-muted">
                  {title}
                </p>
                {registryHelp && (
                  // stopPropagation so opening the help popover never triggers the card's drill-down click
                  <div onClick={(e) => e.stopPropagation()}>
                    <MetricTooltip helpId={helpId!} />
                  </div>
                )}
                {!registryHelp && tooltip && (
                  // stopPropagation so interacting with the "?" tooltip never triggers the card's drill-down click
                  <div className="relative" onClick={(e) => e.stopPropagation()}>
                    <div
                      ref={iconRef}
                      className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-gray-300 dark:bg-gray-600 cursor-help select-none"
                      onMouseEnter={() => setShowTooltip(true)}
                      onMouseLeave={() => setShowTooltip(false)}
                    >
                      <span className="text-[9px] font-bold leading-none text-gray-600 dark:text-gray-300">?</span>
                    </div>
                    {showTooltip && (
                      <div
                        ref={tooltipRef}
                        className="absolute left-1/2 -translate-x-1/2 bottom-full z-50 mb-2 w-56 rounded-lg border border-border bg-gray-900 dark:bg-gray-800 p-2.5 shadow-lg"
                      >
                        <p className="text-[11px] leading-relaxed text-gray-100">{tooltip}</p>
                      </div>
                    )}
                  </div>
                )}
              </div>
              {icon && (
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent-light">
                  {icon}
                </div>
              )}
            </div>
            <p className="mt-2 text-2xl font-bold text-foreground">{value}</p>
            {change !== undefined && change !== null && (
              <div className="mt-1 flex items-center gap-1">
                {change > 0 ? (
                  <ArrowUp className="h-3 w-3 text-success" />
                ) : change < 0 ? (
                  <ArrowDown className="h-3 w-3 text-danger" />
                ) : (
                  <Minus className="h-3 w-3 text-foreground-muted" />
                )}
                <span
                  className={`text-xs font-medium ${
                    change > 0
                      ? "text-success"
                      : change < 0
                      ? "text-danger"
                      : "text-foreground-muted"
                  }`}
                >
                  {Math.abs(change).toFixed(1)}%
                </span>
                {changeLabel && (
                  <span className="text-xs text-foreground-muted">
                    {changeLabel}
                  </span>
                )}
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
