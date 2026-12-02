"use client";

import { EChartsWrapper } from "./echarts-wrapper";
import type { EChartsOption } from "echarts";

interface PieChartProps {
  data: { name: string; value: number }[];
  title?: string;
  height?: number;
  donut?: boolean;
  loading?: boolean;
  onSegmentClick?: (name: string, value: number) => void;
}

export function PieChart({
  data,
  title,
  height = 350,
  donut = false,
  loading = false,
  onSegmentClick,
}: PieChartProps) {
  const option: EChartsOption = {
    title: title
      ? { text: title, textStyle: { fontSize: 14, fontWeight: 600 } }
      : undefined,
    tooltip: { trigger: "item", formatter: "{b}: {c} ({d}%)" },
    legend: { bottom: 0, type: "scroll" },
    series: [
      {
        type: "pie",
        radius: donut ? ["40%", "70%"] : "70%",
        center: ["50%", "45%"],
        data: data.map((d) => ({ name: d.name, value: d.value })),
        label: { show: true, fontSize: 11 },
        emphasis: {
          itemStyle: {
            shadowBlur: 10,
            shadowOffsetX: 0,
            shadowColor: "rgba(0, 0, 0, 0.2)",
          },
        },
        itemStyle: {
          borderColor: "var(--background, #ffffff)",
          borderWidth: 2,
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
