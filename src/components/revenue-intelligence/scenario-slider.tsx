"use client";

import { useState } from "react";
import { formatCurrency } from "@/lib/utils";
import {
  type ScenarioOverrides,
  DEFAULT_OVERRIDES,
  type ScenarioComparison,
} from "@/lib/revenue-intelligence/scenario-engine";
import { RotateCcw, ChevronDown, ChevronRight } from "lucide-react";

interface ScenarioSliderProps {
  overrides: ScenarioOverrides;
  onChange: (overrides: ScenarioOverrides) => void;
  comparison: ScenarioComparison[] | null;
  stages?: string[];
}

/**
 * Scenario Slider Panel
 *
 * Controls for adjusting win rate and velocity, with comparison indicators.
 * Designed as a collapsible panel that sits above the main content.
 */
export function ScenarioSlider({
  overrides,
  onChange,
  comparison,
  stages = [],
}: ScenarioSliderProps) {
  const [showStages, setShowStages] = useState(false);
  const isModified =
    overrides.winRateOverride !== null ||
    Object.keys(overrides.stageOverrides).length > 0 ||
    overrides.velocityMultiplier !== 1.0;

  return (
    <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-[var(--foreground)]">
          Scenario Modeling
        </h3>
        {isModified && (
          <button
            onClick={() => onChange(DEFAULT_OVERRIDES)}
            className="flex items-center gap-1.5 text-xs text-[var(--foreground-muted)] hover:text-[var(--foreground-secondary)] transition-colors"
          >
            <RotateCcw className="h-3 w-3" />
            Reset to actuals
          </button>
        )}
      </div>

      {/* Win Rate Override */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <label className="text-xs text-[var(--foreground-muted)]">
            Overall Win Rate Override
          </label>
          <span className="text-xs font-medium tabular-nums text-[var(--foreground)]">
            {overrides.winRateOverride !== null
              ? `${overrides.winRateOverride}%`
              : "Actual"}
          </span>
        </div>
        <input
          type="range"
          min="0"
          max="100"
          step="5"
          value={overrides.winRateOverride ?? 50}
          onChange={(e) =>
            onChange({
              ...overrides,
              winRateOverride: Number(e.target.value),
            })
          }
          className="w-full accent-[var(--accent)] h-1.5"
        />
        <div className="flex justify-between text-[10px] text-[var(--foreground-muted)]">
          <span>0%</span>
          <span>50%</span>
          <span>100%</span>
        </div>
      </div>

      {/* Velocity Multiplier */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <label className="text-xs text-[var(--foreground-muted)]">
            Deal Velocity
          </label>
          <span className="text-xs font-medium tabular-nums text-[var(--foreground)]">
            {overrides.velocityMultiplier}x
          </span>
        </div>
        <input
          type="range"
          min="0.5"
          max="2.0"
          step="0.1"
          value={overrides.velocityMultiplier}
          onChange={(e) =>
            onChange({
              ...overrides,
              velocityMultiplier: Number(e.target.value),
            })
          }
          className="w-full accent-[var(--accent)] h-1.5"
        />
        <div className="flex justify-between text-[10px] text-[var(--foreground-muted)]">
          <span>0.5x</span>
          <span>1.0x</span>
          <span>2.0x</span>
        </div>
      </div>

      {/* Per-Stage Overrides */}
      {stages.length > 0 && (
        <div>
          <button
            onClick={() => setShowStages(!showStages)}
            className="flex items-center gap-1 text-xs text-[var(--foreground-muted)] hover:text-[var(--foreground-secondary)]"
          >
            {showStages ? (
              <ChevronDown className="h-3 w-3" />
            ) : (
              <ChevronRight className="h-3 w-3" />
            )}
            Per-stage overrides
          </button>
          {showStages && (
            <div className="mt-2 space-y-2">
              {stages.map((stage) => (
                <div key={stage} className="flex items-center gap-2">
                  <span className="text-xs text-[var(--foreground-secondary)] w-24 truncate">
                    {stage}
                  </span>
                  <input
                    type="range"
                    min="0"
                    max="100"
                    step="5"
                    value={overrides.stageOverrides[stage] ?? 50}
                    onChange={(e) =>
                      onChange({
                        ...overrides,
                        stageOverrides: {
                          ...overrides.stageOverrides,
                          [stage]: Number(e.target.value),
                        },
                      })
                    }
                    className="flex-1 accent-[var(--accent)] h-1"
                  />
                  <span className="text-[10px] tabular-nums text-[var(--foreground-muted)] w-8 text-right">
                    {overrides.stageOverrides[stage] ?? 50}%
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Comparison Table */}
      {comparison && isModified && (
        <div className="border-t border-[var(--border-subtle)] pt-3">
          <h4 className="text-xs font-medium text-[var(--foreground-muted)] mb-2">
            Actuals vs Scenario
          </h4>
          <div className="space-y-1.5">
            {comparison.map((c) => (
              <div
                key={c.metric}
                className="flex items-center justify-between text-xs"
              >
                <span className="text-[var(--foreground-secondary)]">
                  {c.metric}
                </span>
                <div className="flex items-center gap-2">
                  <span className="tabular-nums text-[var(--foreground-muted)]">
                    {formatCurrency(Math.round(c.actual))}
                  </span>
                  <span className="text-[var(--foreground-muted)]">→</span>
                  <span className="tabular-nums font-medium text-[var(--foreground)]">
                    {formatCurrency(Math.round(c.scenario))}
                  </span>
                  <span
                    className={`tabular-nums font-medium ${
                      c.delta > 0
                        ? "text-green-400"
                        : c.delta < 0
                          ? "text-red-400"
                          : "text-[var(--foreground-muted)]"
                    }`}
                  >
                    {c.delta > 0 ? "+" : ""}
                    {c.deltaPercent}%
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
