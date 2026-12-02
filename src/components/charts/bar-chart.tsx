"use client";

import { EChartsWrapper } from "./echarts-wrapper";
import type { EChartsOption } from "echarts";

interface BarChartProps {
  data: { name: string; value: number }[];
  title?: string;
  height?: number;
  horizontal?: boolean;
  color?: string;
  loading?: boolean;
  valueFormatter?: (v: number) => string;
  onSegmentClick?: (name: string, value: number, dataIndex: number) => void;
}

export function BarChart({
  data,
  title,
  height = 350,
  horizontal = false,
  color,
  loading = false,
  valueFormatter,
  onSegmentClick,
}: BarChartProps) {
  const categories = data.map((d) => d.name);
  const values = data.map((d) => d.value);

  // Use CSS variable for default color
  const barColor = color || "var(--chart-1, #6366f1)";

  const option: EChartsOption = {
    title: title ? { text: title, textStyle: { fontSize: 14, fontWeight: 600 } } : undefined,
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      formatter: valueFormatter
        ? (params: unknown) => {
            const p = (params as { name: string; value: number }[])[0];
            return `${p.name}: ${valueFormatter(p.value)}`;
          }
        : undefined,
    },
    grid: { left: "3%", right: "4%", bottom: "3%", top: title ? "15%" : "8%", containLabel: true },
    xAxis: horizontal
      ? { type: "value" as const }
      : { type: "category" as const, data: categories, axisLabel: { rotate: data.length > 6 ? 30 : 0, fontSize: 11 } },
    yAxis: horizontal
      ? { type: "category" as const, data: categories }
      : { type: "value" as const },
    series: [
      {
        type: "bar",
        data: values,
        itemStyle: { color: barColor, borderRadius: [4, 4, 0, 0] },
        barMaxWidth: 40,
      },
    ],
  };

  const events = onSegmentClick
    ? {
        click: (params: unknown) => {
          const p = params as { name: string; value: number; dataIndex: number };
          onSegmentClick(p.name, p.value, p.dataIndex);
        },
      }
    : undefined;

  return <EChartsWrapper option={option} height={height} loading={loading} onEvents={events} />;
}
