"use client";

import ReactEChartsCore from "echarts-for-react/lib/core";
import * as echarts from "echarts/core";
import {
  BarChart,
  LineChart,
  PieChart,
  FunnelChart,
  ScatterChart,
  HeatmapChart,
} from "echarts/charts";
import {
  TitleComponent,
  TooltipComponent,
  GridComponent,
  LegendComponent,
  DataZoomComponent,
  ToolboxComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import type { EChartsOption } from "echarts";

// Register required components
echarts.use([
  BarChart,
  LineChart,
  PieChart,
  FunnelChart,
  ScatterChart,
  HeatmapChart,
  TitleComponent,
  TooltipComponent,
  GridComponent,
  LegendComponent,
  DataZoomComponent,
  ToolboxComponent,
  CanvasRenderer,
]);

/** Read a CSS variable from the document root */
function getCSSVar(name: string, fallback: string): string {
  if (typeof window === "undefined") return fallback;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

/** Build dark-aware base options that merge with chart-specific options */
export function getThemeOverrides(): Partial<EChartsOption> {
  const textColor = getCSSVar("--chart-text", "#6b7280");
  const gridColor = getCSSVar("--chart-grid", "#e5e7eb");
  const tooltipBg = getCSSVar("--chart-tooltip-bg", "#ffffff");
  const tooltipBorder = getCSSVar("--chart-tooltip-border", "#e5e7eb");
  const tooltipText = getCSSVar("--chart-tooltip-text", "#111827");

  return {
    textStyle: { color: textColor },
    title: { textStyle: { color: getCSSVar("--foreground", "#111827") } },
    tooltip: {
      backgroundColor: tooltipBg,
      borderColor: tooltipBorder,
      textStyle: { color: tooltipText },
    },
    xAxis: {
      axisLine: { lineStyle: { color: gridColor } },
      axisTick: { lineStyle: { color: gridColor } },
      axisLabel: { color: textColor },
      splitLine: { lineStyle: { color: gridColor } },
    },
    yAxis: {
      axisLine: { lineStyle: { color: gridColor } },
      axisTick: { lineStyle: { color: gridColor } },
      axisLabel: { color: textColor },
      splitLine: { lineStyle: { color: gridColor } },
    },
    legend: { textStyle: { color: textColor } },
  };
}

export interface EChartsWrapperProps {
  option: EChartsOption;
  height?: string | number;
  className?: string;
  loading?: boolean;
  onEvents?: Record<string, (params: unknown) => void>;
}

export function EChartsWrapper({
  option,
  height = 400,
  className,
  loading = false,
  onEvents,
}: EChartsWrapperProps) {
  // Deep merge theme overrides with provided option.
  // xAxis/yAxis need special handling: chart-specific config (type, data, labels)
  // must be preserved while theme colors (splitLine, axisLine, axisTick) are injected.
  const themeOverrides = getThemeOverrides();

  const mergeAxis = (
    theme: Record<string, unknown> | undefined,
    chart: unknown,
  ): unknown => {
    if (!chart) return theme;
    if (Array.isArray(chart)) return chart.map((a) => mergeAxis(theme, a));
    if (typeof chart === "object" && chart !== null) {
      const t = (theme ?? {}) as Record<string, unknown>;
      const c = chart as Record<string, unknown>;
      const merged: Record<string, unknown> = { ...t };
      for (const key of Object.keys(c)) {
        if (
          typeof c[key] === "object" &&
          c[key] !== null &&
          !Array.isArray(c[key]) &&
          typeof merged[key] === "object" &&
          merged[key] !== null
        ) {
          merged[key] = { ...(merged[key] as Record<string, unknown>), ...(c[key] as Record<string, unknown>) };
        } else {
          merged[key] = c[key];
        }
      }
      return merged;
    }
    return chart;
  };

  const mergedOption = {
    ...themeOverrides,
    ...option,
    textStyle: { ...themeOverrides.textStyle, ...(option.textStyle as Record<string, unknown>) },
    title: option.title ? { ...themeOverrides.title, ...(option.title as Record<string, unknown>) } : undefined,
    tooltip: { ...themeOverrides.tooltip, ...(option.tooltip as Record<string, unknown>) },
    xAxis: mergeAxis(themeOverrides.xAxis as Record<string, unknown> | undefined, option.xAxis),
    yAxis: mergeAxis(themeOverrides.yAxis as Record<string, unknown> | undefined, option.yAxis),
  };

  return (
    <ReactEChartsCore
      echarts={echarts}
      option={mergedOption}
      style={{ height, width: "100%" }}
      className={className}
      showLoading={loading}
      notMerge
      lazyUpdate
      onEvents={onEvents}
    />
  );
}
