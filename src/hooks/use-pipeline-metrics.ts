"use client";

import { useState, useEffect, useCallback } from "react";

export interface PipelineMetricCard {
  id: string;
  title: string;
  field: string;
  aggregation: "sum" | "avg" | "count" | "min" | "max" | "weighted_pipeline";
  filters: { field: string; op?: string; value: string | string[] }[];
  /** Optional tooltip explaining how this metric is calculated */
  tooltip?: string;
  /**
   * when set, the card resolves its value from the org's
   * metric registry (GET /api/metrics/:key) instead of field/aggregation/
   * filters. Optional and additive — every DEFAULT_CARDS entry and any
   * existing saved card omits it, so the field/aggregation/filters path is
   * unchanged for them.
   */
  metricKey?: string;
}

const DEFAULT_CARDS: PipelineMetricCard[] = [
  { id: "1", title: "Total Pipeline", field: "amount", aggregation: "sum", filters: [], tooltip: "Sum of deal amounts for all open deals (excludes closed won/lost)" },
  { id: "2", title: "Deal Count", field: "amount", aggregation: "count", filters: [], tooltip: "Total number of deals matching the current filters" },
  { id: "3", title: "Avg Deal Size", field: "amount", aggregation: "avg", filters: [], tooltip: "Average deal amount across all deals matching the current filters" },
  { id: "4", title: "Weighted Pipeline", field: "amount", aggregation: "weighted_pipeline", filters: [{ field: "hs_is_closed", value: "false" }], tooltip: "Sum of deal amounts x probability for open deals (hs_deal_stage_probability, falling back to hs_forecast_probability)" },
];

export function usePipelineMetrics() {
  const [cards, setCards] = useState<PipelineMetricCard[]>(DEFAULT_CARDS);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch("/api/org/metrics")
      .then((r) => r.json())
      .then((data) => {
        if (data.pipelineMetricCards && Array.isArray(data.pipelineMetricCards)) {
          setCards(data.pipelineMetricCards);
        }
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const saveCards = useCallback(async (updated: PipelineMetricCard[]) => {
    setCards(updated);
    // Load existing config, merge, and save
    const existing = await fetch("/api/org/metrics").then((r) => r.json()).catch(() => ({}));
    await fetch("/api/org/metrics", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...existing, pipelineMetricCards: updated }),
    });
  }, []);

  return { cards, loading, saveCards };
}
