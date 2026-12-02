"use client";

import { useMemo } from "react";
import { EChartsWrapper } from "./echarts-wrapper";
import type { EChartsOption } from "echarts";

/** Resolve a CSS variable to an actual color value (Canvas can't use var() syntax) */
function resolveColor(cssVar: string, fallback: string): string {
  if (typeof window === "undefined") return fallback;
  const val = getComputedStyle(document.documentElement)
    .getPropertyValue(cssVar)
    .trim();
  return val || fallback;
}

export interface WaterfallSegment {
  /** Display name for the x-axis category */
  name: string;
  /** For "increase"/"decrease", always positive — sign comes from `type`.
   *  For "total", the actual (possibly negative) value being anchored. */
  value: number;
  /** "total" = absolute bar from 0, "increase" = positive (green), "decrease" = negative (red) */
  type: "total" | "increase" | "decrease";
}

interface WaterfallChartProps {
  data: WaterfallSegment[];
  height?: number;
  valueFormatter?: (v: number) => string;
  loading?: boolean;
  onSegmentClick?: (segment: WaterfallSegment) => void;
}

/**
 * Waterfall chart built on ECharts stacked-bar technique.
 *
 * For each category we render two bars stacked:
 * 1. A transparent "base" bar that positions the colored bar correctly
 * 2. A colored "value" bar (blue for totals, green for increases, red for decreases)
 *
 * The running total tracks the cumulative pipeline value. Increases push it up,
 * decreases push it down.
 */
export function WaterfallChart({
  data,
  height = 380,
  valueFormatter = (v) => String(v),
  loading = false,
  onSegmentClick,
}: WaterfallChartProps) {
  const { categories, baseData, valueData, labelData, colors } = useMemo(() => {
    const cats: string[] = [];
    const bases: number[] = [];
    const values: number[] = [];
    const labels: string[] = [];
    const colorList: string[] = [];

    // Resolve CSS variables to actual hex colors — Canvas cannot use var() syntax
    const blueColor = resolveColor("--chart-1", "#3b82f6");
    const greenColor = resolveColor("--chart-success", "#22c55e");
    const redColor = resolveColor("--chart-danger", "#ef4444");

    let running = 0;

    for (const seg of data) {
      cats.push(seg.name);

      if (seg.type === "total") {
        // Total bars sit at 0 and show the full value
        bases.push(0);
        values.push(seg.value);
        labels.push(valueFormatter(seg.value));
        colorList.push(blueColor);
        running = seg.value;
      } else if (seg.type === "increase") {
        // Increase: bar sits on top of current running total
        bases.push(running);
        values.push(seg.value);
        labels.push(`+${valueFormatter(seg.value)}`);
        colorList.push(greenColor);
        running += seg.value;
      } else {
        // Decrease: bar drops down from running total. Base is the
        // post-decrease running total — not clamped to 0, since a scenario's
        // running ARR can legitimately go negative and clamping here would
        // disconnect this bar from the previous one.
        running -= seg.value;
        bases.push(running);
        values.push(seg.value);
        labels.push(`-${valueFormatter(seg.value)}`);
        colorList.push(redColor);
      }
    }

    return {
      categories: cats,
      baseData: bases,
      valueData: values,
      labelData: labels,
      colors: colorList,
    };
  }, [data, valueFormatter]);

  const option: EChartsOption = {
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      formatter: (params: unknown) => {
        const items = params as { name: string; seriesName: string; value: number; dataIndex: number }[];
        const item = items.find((p) => p.seriesName === "Value");
        if (!item) return "";
        return `<b>${item.name}</b><br/>${labelData[item.dataIndex]}`;
      },
    },
    grid: {
      left: "3%",
      right: "4%",
      bottom: "12%",
      top: "8%",
      containLabel: true,
    },
    xAxis: {
      type: "category" as const,
      data: categories,
      axisLabel: {
        rotate: categories.length > 6 ? 25 : 0,
        fontSize: 11,
        interval: 0,
      },
    },
    yAxis: {
      type: "value" as const,
      axisLabel: {
        formatter: (v: number) => {
          if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
          if (v >= 1_000) return `${(v / 1_000).toFixed(0)}K`;
          return String(v);
        },
      },
    },
    series: [
      // Transparent base (positions the colored bar)
      {
        name: "Base",
        type: "bar" as const,
        stack: "waterfall",
        itemStyle: {
          color: "transparent",
          borderColor: "transparent",
        },
        emphasis: {
          itemStyle: { color: "transparent", borderColor: "transparent" },
        },
        data: baseData,
      },
      // Colored value bar
      {
        name: "Value",
        type: "bar" as const,
        stack: "waterfall",
        label: {
          show: true,
          position: "top",
          fontSize: 11,
          fontWeight: 600,
          color: "inherit",
          textBorderColor: "transparent",
          textBorderWidth: 0,
          textShadowColor: "transparent",
          textShadowBlur: 0,
          formatter: (params: { dataIndex: number }) => {
            return labelData[params.dataIndex] || "";
          },
        },
        itemStyle: {
          color: (params: { dataIndex: number }) => {
            return colors[params.dataIndex] || "#3b82f6";
          },
          borderRadius: [4, 4, 0, 0],
        },
        data: valueData,
      },
    ],
  };

  const events = onSegmentClick
    ? {
        click: (params: unknown) => {
          const p = params as { dataIndex: number; seriesName: string };
          if (p.seriesName === "Value" && data[p.dataIndex]) {
            onSegmentClick(data[p.dataIndex]);
          }
        },
      }
    : undefined;

  return (
    <EChartsWrapper
      option={option}
      height={height}
      loading={loading}
      onEvents={events}
    />
  );
}
