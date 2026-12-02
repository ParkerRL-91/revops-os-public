"use client";

import { useComparisonStore, type ComparisonPreset } from "@/lib/comparison-context";
import { ArrowLeftRight } from "lucide-react";

const PRESET_LABELS: Record<ComparisonPreset, string> = {
  "last-quarter": "Last Quarter",
  "same-quarter-last-year": "Same Quarter Last Year",
  "last-week": "Last Week",
  custom: "Custom",
};

export function ComparisonToggle() {
  const {
    comparisonEnabled,
    comparisonPreset,
    comparisonStartDate,
    comparisonEndDate,
    enableComparison,
    disableComparison,
    setComparisonPreset,
    setCustomRange,
  } = useComparisonStore();

  const handleToggle = () => {
    if (comparisonEnabled) {
      disableComparison();
    } else {
      enableComparison("last-quarter");
    }
  };

  const handlePresetChange = (preset: ComparisonPreset) => {
    if (preset === "custom") {
      // Keep existing custom dates or clear
      setCustomRange(comparisonStartDate, comparisonEndDate);
    } else {
      setComparisonPreset(preset);
    }
  };

  return (
    <div className="flex items-center gap-2">
      <button
        onClick={handleToggle}
        className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
          comparisonEnabled
            ? "border-accent/40 bg-accent/10 text-accent"
            : "border-border text-foreground-muted hover:bg-surface-hover hover:text-foreground"
        }`}
      >
        <ArrowLeftRight className="h-3.5 w-3.5" />
        Compare
      </button>

      {comparisonEnabled && (
        <div className="flex items-center gap-2">
          <span className="text-xs text-foreground-muted">vs</span>
          <select
            value={comparisonPreset}
            onChange={(e) =>
              handlePresetChange(e.target.value as ComparisonPreset)
            }
            className="h-7 rounded-md border border-border bg-surface px-2 text-xs text-foreground"
          >
            {Object.entries(PRESET_LABELS).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>

          {comparisonPreset === "custom" && (
            <div className="flex items-center gap-1">
              <input
                type="date"
                value={comparisonStartDate}
                onChange={(e) =>
                  setCustomRange(e.target.value, comparisonEndDate)
                }
                className="h-7 rounded-md border border-border bg-surface px-1.5 text-xs text-foreground"
              />
              <span className="text-xs text-foreground-muted">-</span>
              <input
                type="date"
                value={comparisonEndDate}
                onChange={(e) =>
                  setCustomRange(comparisonStartDate, e.target.value)
                }
                className="h-7 rounded-md border border-border bg-surface px-1.5 text-xs text-foreground"
              />
            </div>
          )}

          {comparisonPreset !== "custom" &&
            comparisonStartDate &&
            comparisonEndDate && (
              <span className="text-[10px] text-foreground-muted">
                {comparisonStartDate} to {comparisonEndDate}
              </span>
            )}
        </div>
      )}
    </div>
  );
}
