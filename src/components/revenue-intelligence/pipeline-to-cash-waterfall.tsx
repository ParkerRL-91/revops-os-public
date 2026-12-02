"use client";

import { useMemo } from "react";
import {
  WaterfallChart,
  type WaterfallSegment,
} from "@/components/charts/waterfall-chart";
import { formatCurrency } from "@/lib/utils";
import type { RevenueIntelligence } from "@/lib/revenue-intelligence/types";

interface PipelineToCashWaterfallProps {
  data: RevenueIntelligence | null;
  loading?: boolean;
  height?: number;
}

/**
 * Pipeline-to-Cash waterfall chart.
 *
 * Segments: Total Pipeline → Win-Rate Adjusted → Weighted Bookings
 *         → Recognized (Period) → Deferred → Renewal Expected → Net Cash Position
 *
 * Uses the existing WaterfallChart component with transformed data from
 * the RevenueIntelligence composition layer.
 */
export function PipelineToCashWaterfall({
  data,
  loading = false,
  height = 420,
}: PipelineToCashWaterfallProps) {
  const segments = useMemo((): WaterfallSegment[] => {
    if (!data) return [];

    const { pipeline, revRec, renewals } = data;

    // Total Pipeline (all deal amounts, unweighted)
    const totalPipeline = pipeline.totalAmount;

    // Closed-won amount
    const closedWon = pipeline.closedWonAmount;

    // Weighted pipeline (open deals × probability)
    const weightedPipeline = pipeline.weightedPipelineAmount;

    // Total weighted bookings = closed-won + weighted pipeline
    const weightedBookings = closedWon + weightedPipeline;

    // How much pipeline was lost to win-rate adjustment
    const pipelineReduction = totalPipeline - weightedBookings;

    // Recognized revenue (sum of all recognized in the rev-rec schedule)
    const totalRecognized = revRec.totalCombined;

    // Deferred = bookings not yet recognized
    const deferred = Math.max(0, weightedBookings - totalRecognized);

    // Renewal value (weighted)
    const renewalValue = renewals.weightedRenewalValue;

    // Net cash position = recognized + renewals
    const netCash = totalRecognized + renewalValue;

    return [
      {
        name: "Total Pipeline",
        value: totalPipeline,
        type: "total",
      },
      {
        name: "Win-Rate Adj.",
        value: pipelineReduction,
        type: "decrease",
      },
      {
        name: "Weighted Bookings",
        value: weightedBookings,
        type: "total",
      },
      {
        name: "Recognized",
        value: totalRecognized,
        type: "total",
      },
      {
        name: "Deferred",
        value: deferred,
        type: "decrease",
      },
      {
        name: "Renewals",
        value: renewalValue,
        type: "increase",
      },
      {
        name: "Net Cash",
        value: netCash,
        type: "total",
      },
    ];
  }, [data]);

  return (
    <WaterfallChart
      data={segments}
      height={height}
      valueFormatter={(v) => formatCurrency(Math.round(v))}
      loading={loading}
    />
  );
}
