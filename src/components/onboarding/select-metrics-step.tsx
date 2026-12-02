"use client";

import { useState } from "react";
import { BarChart3, Check, ArrowRight, SkipForward } from "lucide-react";
import { cn } from "@/lib/utils";

interface Props {
  onComplete: () => void;
  onSkip: () => void;
}

interface MetricOption {
  id: string;
  label: string;
  description: string;
  category: "pipeline" | "revenue" | "team" | "forecast";
  default: boolean;
}

const AVAILABLE_METRICS: MetricOption[] = [
  { id: "total_pipeline", label: "Total Pipeline Value", description: "Sum of all open deal amounts", category: "pipeline", default: true },
  { id: "deal_count", label: "Deal Count", description: "Number of active deals", category: "pipeline", default: true },
  { id: "avg_deal_size", label: "Average Deal Size", description: "Mean deal amount across pipeline", category: "pipeline", default: true },
  { id: "win_rate", label: "Win Rate", description: "Percentage of deals closed won", category: "pipeline", default: true },
  { id: "sales_velocity", label: "Sales Velocity", description: "Revenue per day based on pipeline flow", category: "revenue", default: false },
  { id: "pipeline_coverage", label: "Pipeline Coverage", description: "Pipeline value vs quota ratio", category: "forecast", default: false },
  { id: "avg_sales_cycle", label: "Avg Sales Cycle", description: "Average days from create to close", category: "revenue", default: false },
  { id: "revenue_by_rep", label: "Revenue by Rep", description: "Closed revenue broken down by owner", category: "team", default: false },
  { id: "stage_conversion", label: "Stage Conversion", description: "Conversion rates between stages", category: "pipeline", default: false },
  { id: "forecast_accuracy", label: "Forecast Accuracy", description: "Forecast vs actuals comparison", category: "forecast", default: false },
  { id: "stale_deals", label: "Stale Deals", description: "Deals with no activity in 14+ days", category: "pipeline", default: false },
  { id: "monthly_trend", label: "Monthly Revenue Trend", description: "Revenue over time by month", category: "revenue", default: true },
];

const CATEGORY_LABELS: Record<string, string> = {
  pipeline: "Pipeline",
  revenue: "Revenue",
  team: "Team",
  forecast: "Forecast",
};

export function SelectMetricsStep({ onComplete, onSkip }: Props) {
  const [selected, setSelected] = useState<Set<string>>(
    new Set(AVAILABLE_METRICS.filter((m) => m.default).map((m) => m.id))
  );

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const handleSave = async () => {
    try {
      await fetch("/api/onboarding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "complete",
          step: "select-metrics",
          metrics: Array.from(selected),
        }),
      });
    } catch {
      /* ignore */
    }
    onComplete();
  };

  const categories = [...new Set(AVAILABLE_METRICS.map((m) => m.category))];

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-purple-500/10">
          <BarChart3 className="h-5 w-5 text-purple-400" />
        </div>
        <div>
          <h2 className="text-lg font-semibold text-foreground">Select Key Metrics</h2>
          <p className="text-sm text-foreground-secondary">
            Choose the metrics for your starter dashboard ({selected.size} selected)
          </p>
        </div>
      </div>

      <div className="space-y-4 max-h-[400px] overflow-y-auto pr-1">
        {categories.map((cat) => (
          <div key={cat} className="space-y-2">
            <h3 className="text-xs font-medium uppercase tracking-wider text-foreground-secondary">
              {CATEGORY_LABELS[cat]}
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {AVAILABLE_METRICS.filter((m) => m.category === cat).map((metric) => (
                <button
                  key={metric.id}
                  onClick={() => toggle(metric.id)}
                  className={cn(
                    "flex items-start gap-3 rounded-xl border p-3 text-left transition-colors",
                    selected.has(metric.id)
                      ? "border-accent bg-accent/5"
                      : "border-border hover:border-accent/30"
                  )}
                >
                  <div
                    className={cn(
                      "mt-0.5 flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-md border transition-colors",
                      selected.has(metric.id)
                        ? "border-accent bg-accent text-white"
                        : "border-border"
                    )}
                  >
                    {selected.has(metric.id) && <Check className="h-3 w-3" />}
                  </div>
                  <div>
                    <p className="text-sm font-medium text-foreground">{metric.label}</p>
                    <p className="text-xs text-foreground-secondary">{metric.description}</p>
                  </div>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>

      <div className="flex items-center gap-3">
        <button
          onClick={handleSave}
          disabled={selected.size === 0}
          className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-accent px-4 py-3 text-sm font-medium text-white hover:bg-accent/90 disabled:opacity-50"
        >
          Continue with {selected.size} metrics <ArrowRight className="h-4 w-4" />
        </button>
        <button onClick={onSkip} className="inline-flex items-center gap-1 text-sm text-foreground-secondary hover:text-foreground">
          <SkipForward className="h-4 w-4" /> Skip
        </button>
      </div>
    </div>
  );
}
