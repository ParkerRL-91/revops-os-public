"use client";

import { EChartsWrapper } from "./echarts-wrapper";
import type { EChartsOption } from "echarts";

const MULTI_COLORS = [
  "var(--chart-1, #6366f1)",
  "var(--chart-2, #22d3ee)",
  "var(--chart-3, #f59e0b)",
  "var(--chart-4, #10b981)",
  "var(--chart-5, #ef4444)",
];

interface LineChartProps {
  data: Record<string, unknown>[];
  xKey?: string;
  series?: string[];
  title?: string;
  height?: number;
  color?: string;
  area?: boolean;
  loading?: boolean;
  valueFormatter?: (v: number) => string;
  onSegmentClick?: (name: string, value: number) => void;
}

export function LineChart({
  data,
  xKey = "name",
  series,
  title,
  height = 350,
  color,
  area = false,
  loading = false,
  valueFormatter,
  onSegmentClick,
}: LineChartProps) {
  const categories = data.map((d) => String(d[xKey] ?? ""));
  const isMultiSeries = series && series.length > 0;

  const lineColor = color || MULTI_COLORS[0];

  const seriesConfig: EChartsOption["series"] = isMultiSeries
    ? series.map((key, idx) => ({
        name: key,
        type: "line" as const,
        data: data.map((d) => (d[key] as number) ?? 0),
        smooth: true,
        lineStyle: { color: MULTI_COLORS[idx % MULTI_COLORS.length], width: 2 },
        itemStyle: { color: MULTI_COLORS[idx % MULTI_COLORS.length] },
        areaStyle: area ? { color: `${MULTI_COLORS[idx % MULTI_COLORS.length]}20` } : undefined,
      }))
    : [
        {
          type: "line" as const,
          data: data.map((d) => (d.value as number) ?? 0),
          smooth: true,
          lineStyle: { color: lineColor, width: 2 },
          itemStyle: { color: lineColor },
          areaStyle: area ? { color: `${lineColor}20` } : undefined,
        },
      ];

  const option: EChartsOption = {
    title: title
      ? { text: title, textStyle: { fontSize: 14, fontWeight: 600 } }
      : undefined,
    tooltip: {
      trigger: "axis",
      formatter: valueFormatter && !isMultiSeries
        ? (params: unknown) => {
            const p = (params as { name: string; value: number }[])[0];
            return `${p.name}: ${valueFormatter(p.value)}`;
          }
        : undefined,
    },
    legend: isMultiSeries ? { data: series, bottom: 0 } : undefined,
    grid: {
      left: "3%",
      right: "4%",
      bottom: isMultiSeries ? "12%" : "3%",
      top: title ? "15%" : "8%",
      containLabel: true,
    },
    xAxis: {
      type: "category" as const,
      data: categories,
      axisLabel: { fontSize: 11 },
    },
    yAxis: { type: "value" as const },
    series: seriesConfig,
  };

  const events = onSegmentClick
    ? {
        click: (params: unknown) => {
          const p = params as { name: string; value: number };
          onSegmentClick(p.name, p.value);
        },
      }
    : undefined;

  return <EChartsWrapper option={option} height={height} loading={loading} onEvents={events} />;
}
