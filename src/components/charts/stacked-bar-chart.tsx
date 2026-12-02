"use client";

import { EChartsWrapper } from "./echarts-wrapper";
import type { EChartsOption } from "echarts";

interface StackedBarSeries {
  name: string;
  data: number[];
}

interface StackedBarChartProps {
  categories: string[];
  series: StackedBarSeries[];
  height?: number;
  stack100?: boolean;
  loading?: boolean;
  onSegmentClick?: (category: string, seriesName: string, value: number) => void;
}

const CHART_COLORS = [
  "#6366f1", "#8b5cf6", "#ec4899", "#f43f5e",
  "#f97316", "#eab308", "#22c55e", "#10b981",
  "#14b8a6", "#06b6d4", "#3b82f6", "#64748b",
];

export function StackedBarChart({
  categories,
  series,
  height = 350,
  stack100 = false,
  loading = false,
  onSegmentClick,
}: StackedBarChartProps) {
  const option: EChartsOption = {
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
    },
    legend: {
      top: "bottom",
      textStyle: { fontSize: 11 },
    },
    grid: { left: "3%", right: "4%", bottom: "15%", top: "8%", containLabel: true },
    xAxis: {
      type: "category" as const,
      data: categories,
      axisLabel: { rotate: categories.length > 6 ? 30 : 0, fontSize: 11 },
    },
    yAxis: {
      type: "value" as const,
      max: stack100 ? 100 : undefined,
      axisLabel: stack100 ? { formatter: (v: number) => `${v}%` } : undefined,
    },
    series: series.map((s, i) => ({
      type: "bar" as const,
      name: s.name,
      stack: "total",
      data: s.data,
      itemStyle: { color: CHART_COLORS[i % CHART_COLORS.length] },
    })),
  };

  const events = onSegmentClick
    ? {
        click: (params: unknown) => {
          const p = params as { name: string; seriesName: string; value: number };
          onSegmentClick(p.name, p.seriesName, p.value);
        },
      }
    : undefined;

  return <EChartsWrapper option={option} height={height} loading={loading} onEvents={events} />;
}
