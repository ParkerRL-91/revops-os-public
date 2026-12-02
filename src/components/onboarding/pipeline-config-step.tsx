"use client";

import { useState, useEffect } from "react";
import { Settings, Check, Loader2, ArrowRight, SkipForward, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

interface DetectedPipeline {
  id: string;
  label: string;
  dealCount: number;
  stages: { id: string; label: string; displayOrder: number }[];
}

interface Props {
  onComplete: () => void;
  onSkip: () => void;
}

const STAGE_CATEGORIES = ["Open", "Won", "Lost"] as const;
type StageCategory = (typeof STAGE_CATEGORIES)[number];

export function PipelineConfigStep({ onComplete, onSkip }: Props) {
  const [loading, setLoading] = useState(true);
  const [pipelines, setPipelines] = useState<DetectedPipeline[]>([]);
  const [selectedPipeline, setSelectedPipeline] = useState<string | null>(null);
  const [stageCategories, setStageCategories] = useState<Record<string, StageCategory>>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const detect = async () => {
      try {
        const res = await fetch("/api/setup/pipeline-detect");
        if (res.ok) {
          const data = await res.json();
          setPipelines(data.pipelines || []);
          if (data.pipelines?.length > 0) {
            const primary = data.pipelines.reduce(
              (best: DetectedPipeline, p: DetectedPipeline) =>
                p.dealCount > best.dealCount ? p : best,
              data.pipelines[0]
            );
            setSelectedPipeline(primary.id);
            // Auto-classify stages
            const cats: Record<string, StageCategory> = {};
            for (const p of data.pipelines as DetectedPipeline[]) {
              for (const s of p.stages) {
                const label = s.label.toLowerCase();
                if (label.includes("won") || label.includes("closed won")) {
                  cats[s.id] = "Won";
                } else if (label.includes("lost") || label.includes("closed lost") || label.includes("disqualified")) {
                  cats[s.id] = "Lost";
                } else {
                  cats[s.id] = "Open";
                }
              }
            }
            setStageCategories(cats);
          }
        }
      } catch {
        /* ignore */
      }
      setLoading(false);
    };
    detect();
  }, []);

  const handleSave = async () => {
    setSaving(true);
    try {
      await fetch("/api/setup/pipeline-detect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          primaryPipeline: selectedPipeline,
          stageCategories,
        }),
      });
      onComplete();
    } catch {
      onComplete(); // complete even on error to not block onboarding
    }
  };

  const activePipeline = pipelines.find((p) => p.id === selectedPipeline);

  if (loading) {
    return (
      <div className="flex flex-col items-center py-8 gap-3">
        <Loader2 className="h-8 w-8 animate-spin text-accent" />
        <p className="text-sm text-foreground-secondary">Detecting your pipelines...</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent/10">
          <Settings className="h-5 w-5 text-accent" />
        </div>
        <div>
          <h2 className="text-lg font-semibold text-foreground">Configure Pipeline</h2>
          <p className="text-sm text-foreground-secondary">
            {pipelines.length > 0
              ? "We detected your pipelines — confirm the setup below"
              : "No pipelines detected yet — you can configure this later"}
          </p>
        </div>
      </div>

      {pipelines.length === 0 ? (
        <div className="rounded-xl border border-border bg-background-elevated p-6 text-center space-y-3">
          <p className="text-sm text-foreground-secondary">
            Connect HubSpot first to auto-detect your pipelines, or skip this step and configure later in Settings.
          </p>
          <div className="flex items-center justify-center gap-3">
            <button
              onClick={onComplete}
              className="inline-flex items-center gap-2 rounded-xl bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent/90"
            >
              Continue anyway <ArrowRight className="h-4 w-4" />
            </button>
            <button onClick={onSkip} className="inline-flex items-center gap-1 text-sm text-foreground-secondary hover:text-foreground">
              <SkipForward className="h-4 w-4" /> Skip
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Pipeline selector */}
          {pipelines.length > 1 && (
            <div className="space-y-2">
              <label className="text-sm font-medium text-foreground">Primary Pipeline</label>
              <div className="relative">
                <select
                  value={selectedPipeline || ""}
                  onChange={(e) => setSelectedPipeline(e.target.value)}
                  className="w-full appearance-none rounded-xl border border-border bg-background-elevated px-4 py-2.5 pr-10 text-sm text-foreground focus:border-accent focus:outline-none"
                >
                  {pipelines.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label} ({p.dealCount} deals)
                    </option>
                  ))}
                </select>
                <ChevronDown className="absolute right-3 top-3 h-4 w-4 text-foreground-secondary pointer-events-none" />
              </div>
            </div>
          )}

          {/* Stage classification */}
          {activePipeline && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <label className="text-sm font-medium text-foreground">Stage Classification</label>
                <span className="text-xs text-foreground-secondary">
                  {activePipeline.stages.length} stages
                </span>
              </div>
              <div className="rounded-xl border border-border overflow-hidden">
                {activePipeline.stages
                  .sort((a, b) => a.displayOrder - b.displayOrder)
                  .map((stage, i) => (
                    <div
                      key={stage.id}
                      className={cn(
                        "flex items-center justify-between px-4 py-2.5",
                        i > 0 && "border-t border-border"
                      )}
                    >
                      <span className="text-sm text-foreground">{stage.label}</span>
                      <div className="flex gap-1.5">
                        {STAGE_CATEGORIES.map((cat) => (
                          <button
                            key={cat}
                            onClick={() =>
                              setStageCategories((prev) => ({ ...prev, [stage.id]: cat }))
                            }
                            className={cn(
                              "rounded-lg px-2.5 py-1 text-xs font-medium transition-colors",
                              stageCategories[stage.id] === cat
                                ? cat === "Open"
                                  ? "bg-blue-500/20 text-blue-400"
                                  : cat === "Won"
                                  ? "bg-green-500/20 text-green-400"
                                  : "bg-red-500/20 text-red-400"
                                : "bg-background-elevated text-foreground-secondary hover:text-foreground"
                            )}
                          >
                            {cat}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          )}

          {/* Actions */}
          <div className="flex items-center gap-3">
            <button
              onClick={handleSave}
              disabled={saving}
              className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-accent px-4 py-3 text-sm font-medium text-white hover:bg-accent/90 disabled:opacity-50"
            >
              {saving ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Check className="h-4 w-4" />
              )}
              {saving ? "Saving..." : "Confirm Pipeline"}
            </button>
            <button onClick={onSkip} className="inline-flex items-center gap-1 text-sm text-foreground-secondary hover:text-foreground">
              <SkipForward className="h-4 w-4" /> Skip
            </button>
          </div>
        </>
      )}
    </div>
  );
}
