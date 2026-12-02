"use client";

/**
 * Lazy-loaded ECharts wrapper.
 *
 * Uses next/dynamic with ssr:false so that echarts (~1.8MB) is split into a
 * separate async chunk and does not inflate the initial JS bundle.
 * A lightweight pulse skeleton is shown while the chunk loads.
 *
 * All existing consumers import { EChartsWrapper } from "./echarts-wrapper"
 * and get the lazy-loaded version automatically — no import changes needed.
 *
 * getThemeOverrides is re-exported as a lightweight helper for components
 * that build EChartsOption objects at render time.
 */

import dynamic from "next/dynamic";

export type { EChartsWrapperProps } from "./echarts-wrapper-inner";
export { getThemeOverrides } from "./echarts-wrapper-inner";

export const EChartsWrapper = dynamic(
  () =>
    import("./echarts-wrapper-inner").then((m) => ({
      default: m.EChartsWrapper,
    })),
  {
    ssr: false,
    loading: () => (
      <div
        className="animate-pulse rounded bg-background-tertiary"
        style={{ height: 400, width: "100%" }}
      />
    ),
  }
);
