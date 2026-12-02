"use client";

import { EChartsWrapper } from "./echarts-wrapper";
import type { EChartsOption } from "echarts";

interface FunnelChartProps {
  data: { name: string; value: number }[];
  title?: string;
  height?: number;
  loading?: boolean;
  onSegmentClick?: (name: string, value: number) => void;
}

export function FunnelChart({
  data,
  title,
  height = 350,
  loading = false,
  onSegmentClick,
}: FunnelChartProps) {
  const option: EChartsOption = {
    title: title
      ? { text: title, textStyle: { fontSize: 14, fontWeight: 600 } }
      : undefined,
    tooltip: { trigger: "item", formatter: "{b}: {c} ({d}%)" },
    legend: { bottom: 0, type: "scroll" },
    series: [
      {
        type: "funnel",
        left: "10%",
        top: title ? 40 : 20,
        bottom: 40,
        width: "80%",
        sort: "descending",
        gap: 2,
        label: {
          show: true,
          position: "inside",
          fontSize: 12,
        },
        data: data.map((d) => ({ name: d.name, value: d.value })),
        itemStyle: {
          borderColor: "var(--background, #ffffff)",
          borderWidth: 1,
        },
      },
    ],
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
