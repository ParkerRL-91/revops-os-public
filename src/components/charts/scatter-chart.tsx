"use client";

import { EChartsWrapper } from "./echarts-wrapper";
import type { EChartsOption } from "echarts";

interface ScatterChartProps {
  /** Each point: [x, y, label]. Optional `size` turns this into a bubble chart (bubble area ~ size). */
  data: { name: string; x: number; y: number; size?: number }[];
  xLabel?: string;
  yLabel?: string;
  /** Label for the `size` dimension, shown in the tooltip when any point has a size. */
  sizeLabel?: string;
  height?: number;
  color?: string;
  loading?: boolean;
  onSegmentClick?: (name: string, x: number, y: number) => void;
}

const MIN_BUBBLE_SIZE = 8;
const MAX_BUBBLE_SIZE = 48;

export function ScatterChart({
  data,
  xLabel = "X",
  yLabel = "Y",
  sizeLabel = "Size",
  height = 350,
  color,
  loading = false,
  onSegmentClick,
}: ScatterChartProps) {
  const dotColor = color || "var(--chart-1, #6366f1)";
  const hasSize = data.some((d) => d.size !== undefined);
  const maxSize = hasSize ? Math.max(1, ...data.map((d) => d.size ?? 0)) : 1;
  const points = data.map((d) => [d.x, d.y, d.name, d.size ?? null]);

  const option: EChartsOption = {
    tooltip: {
      trigger: "item",
      formatter: (params: unknown) => {
        const p = params as { value: [number, number, string, number | null] };
        const [x, y, label, size] = p.value;
        const sizeLine = size !== null
          ? `<div>${sizeLabel}: ${size.toLocaleString()}</div>`
          : "";
        return `<div style="font-weight:600;margin-bottom:4px">${label}</div>
          <div>${xLabel}: ${x.toLocaleString()}</div>
          <div>${yLabel}: ${y.toLocaleString()}</div>${sizeLine}`;
      },
    },
    grid: { left: "3%", right: "4%", bottom: "3%", top: "8%", containLabel: true },
    xAxis: {
      type: "value" as const,
      name: xLabel,
      nameLocation: "middle",
      nameGap: 25,
      axisLabel: { fontSize: 11 },
    },
    yAxis: {
      type: "value" as const,
      name: yLabel,
      nameLocation: "middle",
      nameGap: 40,
      axisLabel: { fontSize: 11 },
    },
    series: [
      {
        type: "scatter",
        data: points,
        symbolSize: hasSize
          ? (value: unknown) => {
              const v = value as [number, number, string, number | null];
              const size = v[3];
              if (size === null) return MIN_BUBBLE_SIZE;
              // Area-proportional sizing (sqrt) so bubble AREA, not diameter, scales with value.
              return MIN_BUBBLE_SIZE + Math.sqrt(size / maxSize) * (MAX_BUBBLE_SIZE - MIN_BUBBLE_SIZE);
            }
          : 10,
        itemStyle: { color: dotColor, opacity: 0.7 },
      },
    ],
  };

  const events = onSegmentClick
    ? {
        click: (params: unknown) => {
          const p = params as { value: [number, number, string, number | null] };
          const [x, y, name] = p.value;
          onSegmentClick(name, x, y);
        },
      }
    : undefined;

  return <EChartsWrapper option={option} height={height} loading={loading} onEvents={events} />;
}
