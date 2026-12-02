"use client";

import { useState, useMemo } from "react";
import { BarChart } from "@/components/charts/bar-chart";
import { LineChart } from "@/components/charts/line-chart";
import { PieChart } from "@/components/charts/pie-chart";
import { ScatterChart } from "@/components/charts/scatter-chart";

// ─── Types ────────────────────────────────────────────────────────

type ChartType = "bar" | "line" | "area" | "pie" | "scatter";

interface RecipeChartProps {
  data: Record<string, unknown>[];
  height?: number;
}

const CHART_TYPES: { value: ChartType; label: string }[] = [
  { value: "bar", label: "Bar" },
  { value: "line", label: "Line" },
  { value: "area", label: "Area" },
  { value: "pie", label: "Pie" },
  { value: "scatter", label: "Scatter" },
];

// ─── Column type detection ────────────────────────────────────────

/** Returns all column names from the first row of data */
function getColumns(data: Record<string, unknown>[]): string[] {
  if (data.length === 0) return [];
  return Object.keys(data[0]);
}

/** Heuristic: a column is numeric if the majority of its non-null values parse as numbers */
function isNumericColumn(data: Record<string, unknown>[], col: string): boolean {
  const sample = data.slice(0, 20);
  const nonNull = sample.filter((r) => r[col] != null && r[col] !== "");
  if (nonNull.length === 0) return false;
  const numericCount = nonNull.filter((r) => !isNaN(Number(r[col]))).length;
  return numericCount / nonNull.length >= 0.7;
}

/** Best-guess default columns: first categorical for X, first numeric for Y */
function defaultColumns(
  data: Record<string, unknown>[],
  cols: string[],
): { xField: string; yField: string } {
  const firstCat = cols.find((c) => !isNumericColumn(data, c)) ?? cols[0] ?? "";
  const firstNum = cols.find((c) => isNumericColumn(data, c)) ?? cols[1] ?? cols[0] ?? "";
  return { xField: firstCat, yField: firstNum };
}

// ─── Data transformation helpers ─────────────────────────────────

function toNameValue(
  data: Record<string, unknown>[],
  xField: string,
  yField: string,
): { name: string; value: number }[] {
  const groups = new Map<string, number[]>();
  for (const row of data) {
    const key = String(row[xField] ?? "Unknown");
    const val = Number(row[yField] ?? 0);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(val);
  }
  return Array.from(groups.entries())
    .map(([name, nums]) => ({ name, value: nums.reduce((a, b) => a + b, 0) }))
    .sort((a, b) => b.value - a.value);
}

function toScatterPoints(
  data: Record<string, unknown>[],
  xField: string,
  yField: string,
): { name: string; x: number; y: number }[] {
  return data
    .map((row, i) => ({
      name: String(row[xField] ?? i),
      x: Number(row[xField] ?? 0),
      y: Number(row[yField] ?? 0),
    }))
    .filter((p) => !isNaN(p.x) && !isNaN(p.y));
}

// ─── Component ───────────────────────────────────────────────────

export function RecipeChart({ data, height = 300 }: RecipeChartProps) {
  const cols = useMemo(() => getColumns(data), [data]);
  const defaults = useMemo(() => defaultColumns(data, cols), [data, cols]);

  const [chartType, setChartType] = useState<ChartType>("bar");
  const [xField, setXField] = useState(defaults.xField);
  const [yField, setYField] = useState(defaults.yField);

  if (data.length === 0 || cols.length === 0) {
    return (
      <p className="text-xs text-foreground-muted text-center py-8">No data to visualize</p>
    );
  }

  const nameValueData = toNameValue(data, xField, yField);
  const scatterData = toScatterPoints(data, xField, yField);

  const SELECT_CLASS =
    "w-full rounded-md border border-border bg-background-secondary px-2.5 py-1.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-accent";

  return (
    <div className="space-y-3">
      {/* Controls */}
      <div className="flex flex-wrap items-end gap-3">
        {/* Chart type pills */}
        <div>
          <p className="text-[10px] font-medium text-foreground-secondary mb-1">Chart Type</p>
          <div className="flex gap-1">
            {CHART_TYPES.map((ct) => (
              <button
                key={ct.value}
                onClick={() => setChartType(ct.value)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                  chartType === ct.value
                    ? "bg-accent text-white"
                    : "bg-surface border border-border text-foreground-secondary hover:text-foreground"
                }`}
              >
                {ct.label}
              </button>
            ))}
          </div>
        </div>

        {/* X axis */}
        <div className="min-w-[140px]">
          <p className="text-[10px] font-medium text-foreground-secondary mb-1">
            {chartType === "scatter" ? "X Axis (numeric)" : "X Axis (category)"}
          </p>
          <select value={xField} onChange={(e) => setXField(e.target.value)} className={SELECT_CLASS}>
            {cols.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>

        {/* Y axis */}
        <div className="min-w-[140px]">
          <p className="text-[10px] font-medium text-foreground-secondary mb-1">Y Axis (numeric)</p>
          <select value={yField} onChange={(e) => setYField(e.target.value)} className={SELECT_CLASS}>
            {cols.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>
      </div>

      {/* Chart */}
      <div>
        {chartType === "bar" && <BarChart data={nameValueData} height={height} />}
        {chartType === "line" && <LineChart data={nameValueData} height={height} />}
        {chartType === "area" && <LineChart data={nameValueData} area height={height} />}
        {chartType === "pie" && <PieChart data={nameValueData} height={height} donut />}
        {chartType === "scatter" && (
          <ScatterChart
            data={scatterData}
            xLabel={xField}
            yLabel={yField}
            height={height}
          />
        )}
      </div>
    </div>
  );
}
