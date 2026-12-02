"use client";

import { useState, useEffect, useCallback } from "react";
import { Brain, AlertTriangle, TrendingDown, ChevronRight, Lightbulb, X, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { crossFlagLabel, type RiskPanelFlaggedIds } from "@/lib/pipeline/risk-cross-reference";

// ─── Types ──────────────────────────────────────────────────────

interface RiskScore {
  dealId: string;
  dealName: string;
  score: number;
  level: "low" | "medium" | "high";
  topRisk: string;
  factors: Array<{ factor: string; description: string; score: number }>;
}

interface Anomaly {
  type: string;
  severity: "high" | "medium";
  title: string;
  description: string;
  currentValue: number;
  baselineValue: number;
  affectedDeals?: string[];
}

interface RiskData {
  scores: RiskScore[];
  summary: string;
  aiEnabled: boolean;
  aiGenerated: boolean;
  riskBreakdown: { high: number; medium: number; low: number };
}

interface AnomalyData {
  anomalies: Anomaly[];
  aiNarrative: string | null;
  aiGenerated: boolean;
}

// ─── Severity Styling ───────────────────────────────────────────

const RISK_COLORS = {
  high: "bg-red-500/10 text-red-400 border-red-500/20",
  medium: "bg-amber-500/10 text-amber-400 border-amber-500/20",
  low: "bg-green-500/10 text-green-400 border-green-500/20",
};

const RISK_DOT = {
  high: "bg-red-500",
  medium: "bg-amber-500",
  low: "bg-green-500",
};

// ─── Component ──────────────────────────────────────────────────

interface AIInsightsPanelProps {
  /** Query string built from the Pipeline page's filter bar (pipeline/owner/close date/create date). */
  filterParams: string;
  open: boolean;
  onClose: () => void;
  /** Deal IDs currently flagged "at risk" by the Risks/Deal Health/Slipping tabs. */
  flaggedByPanel: RiskPanelFlaggedIds;
  /** Reports this panel's own at-risk deal IDs up to the Pipeline page. */
  onFlaggedIds: (ids: Set<string>) => void;
}

export function AIInsightsPanel({ filterParams, open, onClose, flaggedByPanel, onFlaggedIds }: AIInsightsPanelProps) {
  const [risks, setRisks] = useState<RiskData | null>(null);
  const [anomalies, setAnomalies] = useState<AnomalyData | null>(null);
  const [loading, setLoading] = useState(false);

  const fetchInsights = useCallback(async () => {
    setLoading(true);
    try {
      const params = filterParams ? `?${filterParams}` : "";
      const [riskRes, anomalyRes] = await Promise.all([
        fetch(`/api/pipeline/risk-scores${params}`),
        fetch("/api/pipeline/anomalies"),
      ]);
      if (riskRes.ok) {
        const riskData: RiskData = await riskRes.json();
        setRisks(riskData);
        onFlaggedIds(new Set(riskData.scores.filter((s) => s.level !== "low").map((s) => s.dealId)));
      }
      if (anomalyRes.ok) setAnomalies(await anomalyRes.json());
    } catch {
      // Silently fail
    }
    setLoading(false);
  }, [filterParams, onFlaggedIds]);

  useEffect(() => {
    fetchInsights();
  }, [fetchInsights]);

  if (!open) return null;

  const topRisks = risks?.scores.filter((s) => s.level !== "low").slice(0, 5) || [];

  return (
    <div className="fixed inset-y-0 right-0 z-40 w-96 border-l border-border bg-background shadow-2xl flex flex-col overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-border px-4 py-3 bg-gradient-to-r from-violet-500/10 to-blue-500/10">
        <div className="flex items-center gap-2">
          <Brain className="h-5 w-5 text-violet-400" />
          <h2 className="text-sm font-semibold text-foreground">AI Insights</h2>
          {risks?.aiEnabled && (
            <span className="rounded-full bg-violet-500/10 px-2 py-0.5 text-xs text-violet-400">AI</span>
          )}
        </div>
        <button onClick={onClose} className="text-foreground-secondary hover:text-foreground">
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-4 space-y-6">
        {loading ? (
          <div className="flex flex-col items-center justify-center py-12 gap-3">
            <Loader2 className="h-6 w-6 animate-spin text-violet-400" />
            <p className="text-sm text-foreground-secondary">Analyzing pipeline...</p>
          </div>
        ) : (
          <>
            {/* Summary */}
            {risks?.summary && (
              <div className="rounded-xl border border-border bg-background-elevated p-4">
                <p className="text-sm text-foreground leading-relaxed">{risks.summary}</p>
                {risks.aiGenerated && (
                  <p className="text-xs text-violet-400 mt-2 flex items-center gap-1">
                    <Brain className="h-3 w-3" /> AI-generated insight
                  </p>
                )}
              </div>
            )}

            {/* Risk Breakdown */}
            {risks?.riskBreakdown && (
              <div className="grid grid-cols-3 gap-2">
                {(["high", "medium", "low"] as const).map((level) => (
                  <div key={level} className={cn("rounded-lg border p-3 text-center", RISK_COLORS[level])}>
                    <p className="text-lg font-bold">{risks.riskBreakdown[level]}</p>
                    <p className="text-xs capitalize">{level}</p>
                  </div>
                ))}
              </div>
            )}

            {/* Top Risks */}
            {topRisks.length > 0 && (
              <div>
                <h3 className="text-xs font-semibold uppercase text-foreground-secondary mb-3 flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5" /> At-Risk Deals
                </h3>
                <div className="space-y-2">
                  {topRisks.map((risk) => (
                    <div
                      key={risk.dealId}
                      className="rounded-lg border border-border bg-background-elevated p-3 hover:bg-background transition-colors"
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2 min-w-0">
                          <div className={cn("h-2 w-2 rounded-full flex-shrink-0", RISK_DOT[risk.level])} />
                          <span className="text-sm font-medium text-foreground truncate">{risk.dealName}</span>
                        </div>
                        <span className={cn("rounded-md border px-1.5 py-0.5 text-xs font-medium flex-shrink-0", RISK_COLORS[risk.level])}>
                          {risk.score}
                        </span>
                      </div>
                      <p className="text-xs text-foreground-secondary mt-1 pl-4">{risk.topRisk}</p>
                      {(() => {
                        const label = crossFlagLabel(risk.dealId, "aiInsights", flaggedByPanel);
                        return label ? (
                          <p
                            className="text-[10px] text-violet-400 mt-1 pl-4"
                            title="Each panel uses its own risk definition; this only notes the overlap."
                          >
                            {label}
                          </p>
                        ) : null;
                      })()}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Anomalies */}
            {anomalies && anomalies.anomalies.length > 0 && (
              <div>
                <h3 className="text-xs font-semibold uppercase text-foreground-secondary mb-3 flex items-center gap-1.5">
                  <TrendingDown className="h-3.5 w-3.5" /> Pipeline Anomalies
                </h3>
                <div className="space-y-2">
                  {anomalies.anomalies.map((anomaly, idx) => (
                    <div key={idx} className="rounded-lg border border-border bg-background-elevated p-3">
                      <div className="flex items-center gap-2">
                        <span className={cn(
                          "rounded-md border px-1.5 py-0.5 text-xs font-medium",
                          anomaly.severity === "high" ? RISK_COLORS.high : RISK_COLORS.medium
                        )}>
                          {anomaly.severity}
                        </span>
                        <span className="text-sm font-medium text-foreground">{anomaly.title}</span>
                      </div>
                      <p className="text-xs text-foreground-secondary mt-1">{anomaly.description}</p>
                      {anomaly.affectedDeals && anomaly.affectedDeals.length > 0 && (
                        <p className="text-xs text-foreground-secondary mt-1">
                          Deals: {anomaly.affectedDeals.join(", ")}
                        </p>
                      )}
                    </div>
                  ))}
                </div>

                {anomalies.aiNarrative && (
                  <div className="mt-3 rounded-lg border border-violet-500/20 bg-violet-500/5 p-3">
                    <p className="text-xs text-foreground leading-relaxed">{anomalies.aiNarrative}</p>
                    <p className="text-xs text-violet-400 mt-1 flex items-center gap-1">
                      <Brain className="h-3 w-3" /> AI analysis
                    </p>
                  </div>
                )}
              </div>
            )}

            {/* Suggested Actions */}
            {topRisks.length > 0 && (
              <div>
                <h3 className="text-xs font-semibold uppercase text-foreground-secondary mb-3 flex items-center gap-1.5">
                  <Lightbulb className="h-3.5 w-3.5" /> Suggested Actions
                </h3>
                <div className="space-y-1.5">
                  {topRisks.slice(0, 3).map((risk) => (
                    <div key={risk.dealId} className="flex items-center gap-2 rounded-lg border border-border bg-background-elevated px-3 py-2">
                      <ChevronRight className="h-3.5 w-3.5 text-accent flex-shrink-0" />
                      <span className="text-xs text-foreground">
                        Follow up on <strong>{risk.dealName}</strong> — {risk.topRisk}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Empty state */}
            {topRisks.length === 0 && (!anomalies || anomalies.anomalies.length === 0) && (
              <div className="flex flex-col items-center justify-center py-12 text-center">
                <div className="rounded-full bg-green-500/10 p-3 mb-3">
                  <Brain className="h-6 w-6 text-green-400" />
                </div>
                <p className="text-sm font-medium text-foreground">Pipeline looks healthy</p>
                <p className="text-xs text-foreground-secondary mt-1">No significant risks or anomalies detected</p>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

// ─── Risk Badge (for deal rows) ─────────────────────────────────

interface RiskBadgeProps {
  level: "low" | "medium" | "high";
  score: number;
}

export function RiskBadge({ level, score }: RiskBadgeProps) {
  return (
    <span className={cn("inline-flex items-center rounded-md border px-1.5 py-0.5 text-xs font-medium", RISK_COLORS[level])}>
      {score}
    </span>
  );
}
