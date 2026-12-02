/**
 * Tooltip content builder for dashboard widgets.
 * Used by ECharts tooltip.formatter to produce consistent,
 * formatted tooltip HTML across all chart types.
 */

import { formatWidgetValue, type WidgetFormatting } from "./number-format";
import { formatDateTooltipLabel, type DateGranularity } from "./date-formatters";

interface AxisTooltipParam {
  name: string;
  value: number;
  seriesName: string;
  color: string;
  axisValue: string;
  percent?: number;
}

interface ItemTooltipParam {
  name: string;
  value: number | [number, number, string];
  seriesName?: string;
  color?: string;
  percent?: number;
}

type TooltipParam = AxisTooltipParam | AxisTooltipParam[];

/**
 * Build tooltip HTML for axis-triggered charts (bar, line, area).
 * `params` is an array when `trigger: "axis"` is used in ECharts.
 */
export function buildAxisTooltipContent(
  params: AxisTooltipParam[],
  formatting: WidgetFormatting = {},
  granularity?: DateGranularity
): string {
  if (!params || params.length === 0) return "";

  const axisValue = params[0].axisValue ?? params[0].name;
  const dateLabel =
    granularity && /^\d{4}-\d{2}-\d{2}/.test(axisValue)
      ? formatDateTooltipLabel(axisValue, granularity)
      : axisValue;

  const rows = params.map((p) => {
    const formattedValue = formatWidgetValue(p.value, formatting) || String(p.value);
    const dot = `<span style="display:inline-block;width:6px;height:6px;border-radius:50%;
      background:${p.color};margin-right:4px;flex-shrink:0"></span>`;
    const label = params.length > 1 ? `${dot}${p.seriesName}` : "";
    return `<div style="display:flex;align-items:center;gap:4px;padding:2px 0">
      ${label}
      <span style="flex:1"></span>
      <span style="font-weight:600">${formattedValue}</span>
    </div>`;
  });

  return `<div style="font-weight:600;margin-bottom:4px;color:var(--color-foreground-secondary,#888)">
    ${dateLabel}
  </div>${rows.join("")}`;
}

/**
 * Build tooltip HTML for item-triggered charts (pie, scatter).
 */
export function buildItemTooltipContent(
  params: ItemTooltipParam,
  formatting: WidgetFormatting = {}
): string {
  const name = params.name;
  const percentStr =
    params.percent != null
      ? `<div style="color:var(--color-foreground-muted,#888);font-size:11px">${params.percent.toFixed(1)}% of total</div>`
      : "";

  if (Array.isArray(params.value)) {
    // Scatter: value is [x, y] or [x, y, label]; name is the point label
    const [x, y] = params.value as number[];
    const label = params.name || (params.value as (string | number)[])[2] || "";
    const formattedX = formatWidgetValue(x, formatting);
    const formattedY = formatWidgetValue(y, formatting);
    return `<div style="font-weight:600;margin-bottom:4px">${label}</div>
      <div>X: ${formattedX}</div>
      <div>Y: ${formattedY}</div>`;
  }

  const formattedValue = formatWidgetValue(params.value as number, formatting) || String(params.value);
  return `<div style="font-weight:600;margin-bottom:2px">${name}</div>
    <div>${formattedValue}</div>
    ${percentStr}`;
}

/**
 * ECharts formatter function factory — returns a function suitable for
 * `tooltip.formatter` in an EChartsOption.
 *
 * Handles both array (axis trigger) and single-item (item trigger) params.
 */
export function makeTooltipFormatter(
  formatting: WidgetFormatting = {},
  granularity?: DateGranularity
) {
  return (params: unknown): string => {
    if (Array.isArray(params)) {
      return buildAxisTooltipContent(params as AxisTooltipParam[], formatting, granularity);
    }
    return buildItemTooltipContent(params as ItemTooltipParam, formatting);
  };
}
