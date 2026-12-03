"use client";

import { useMemo } from "react";
import { BarChart } from "@/components/charts/bar-chart";
import { LineChart } from "@/components/charts/line-chart";
import { useOwnerMap } from "@/hooks/use-owner-map";
import { useStageMap } from "@/hooks/use-stage-map";
import { formatReportValue, type ReportColumnFormat } from "@/lib/reports/format";
import type { ColumnDef, PipelineInfo, Visualization } from "@/lib/guided-metrics/types";

export interface GuidedResult {
  title: string;
  description?: string;
  definition: string[];
  columns: ColumnDef[];
  primary: string;
  visualization: Visualization;
  rows: Record<string, unknown>[];
  warnings?: string[];
  truncated?: boolean;
  additive?: boolean;
}

/** Owner, stage and pipeline IDs as names; everything else through the report formatter. */
export function useCellFormatter(currency: string, pipelines: PipelineInfo[]) {
  const { resolveOwner } = useOwnerMap();
  const { resolveStage } = useStageMap();
  return useMemo(() => {
    const pipelineNames = new Map(pipelines.map((p) => [p.id, p.label]));
    const stageNames = new Map(pipelines.flatMap((p) => p.stages.map((s) => [s.id, s.label] as const)));
    return (value: unknown, format: ColumnDef["format"]): string => {
      if (value === null || value === undefined || value === "") {
        return format === "owner" ? "Unassigned" : format === "text" || format === "stage" || format === "pipeline" ? "(none)" : "";
      }
      if (format === "owner") return resolveOwner(String(value));
      if (format === "stage") return stageNames.get(String(value)) ?? resolveStage(String(value));
      if (format === "pipeline") return pipelineNames.get(String(value)) ?? String(value);
      if (format === "text") return humanize(String(value));
      return formatReportValue(value, format as ReportColumnFormat, currency);
    };
    // resolveOwner/resolveStage change identity every render; their maps are cached module-wide.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currency, pipelines]);
}

/** ORGANIC_SEARCH -> Organic search; other text passes through. */
function humanize(value: string): string {
  if (!/^[A-Z0-9_]+$/.test(value) || !value.includes("_")) return value;
  const s = value.toLowerCase().replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function ResultView({ result, currency, pipelines }: { result: GuidedResult; currency: string; pipelines: PipelineInfo[] }) {
  const format = useCellFormatter(currency, pipelines);
  const { columns, rows, primary, visualization } = result;
  const primaryCol = columns.find((c) => c.key === primary);
  const groupCol = columns.find((c) => c.key !== primary && ["owner", "stage", "pipeline", "text", "month", "quarter"].includes(c.format) && rows.length > 0 && c === columns[0]);
  const header = (c: ColumnDef) => (c.format === "currency" ? `${c.label} (${currency})` : c.label);

  if (rows.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-border p-6 text-sm text-foreground-secondary" data-testid="guided-preview-empty">
        <p className="font-medium text-foreground">No records matched.</p>
        <p className="mt-1">This is not an error: the query ran and found nothing for these settings. Check the definition below, try a longer time window, or check that HubSpot data has synced.</p>
      </div>
    );
  }

  let visual: React.ReactNode = null;
  if (visualization === "number" && primaryCol) {
    const row = rows[0];
    visual = (
      <div className="rounded-lg border border-border bg-surface p-5" data-testid="guided-preview-number">
        <p className="text-xs uppercase tracking-wide text-foreground-muted">{primaryCol.label}</p>
        <p className="mt-1 text-3xl font-semibold text-foreground">{format(row[primary], primaryCol.format) || "No value"}</p>
        <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-sm text-foreground-secondary">
          {columns
            .filter((c) => c.key !== primary)
            .map((c) => (
              <span key={c.key}>
                {header(c)}: <span className="font-medium text-foreground">{format(row[c.key], c.format) || "-"}</span>
              </span>
            ))}
        </div>
      </div>
    );
  } else if ((visualization === "bar" || visualization === "funnel") && groupCol && primaryCol) {
    const data = rows.slice(0, 25).map((r) => ({ name: format(r[groupCol.key], groupCol.format), value: Number(r[primary]) || 0 }));
    visual = <BarChart data={data} height={280} valueFormatter={(v) => format(v, primaryCol.format)} />;
  } else if (visualization === "trend" && groupCol && primaryCol) {
    const data = rows.map((r) => ({ name: format(r[groupCol.key], groupCol.format), value: Number(r[primary]) || 0 }));
    visual = <LineChart data={data} height={280} valueFormatter={(v: number) => format(v, primaryCol.format)} />;
  }

  const total =
    result.additive && groupCol && primaryCol && rows.length > 1
      ? rows.reduce((s, r) => s + (Number(r[primary]) || 0), 0)
      : null;

  return (
    <div className="space-y-4" data-testid="guided-preview">
      {visual}
      <div className="max-h-[360px] overflow-auto rounded-lg border border-border">
        <table className="w-full text-sm" data-testid="guided-preview-table">
          <thead className="sticky top-0 bg-background-secondary text-left text-xs text-foreground-secondary">
            <tr>
              {columns.map((c) => (
                <th key={c.key} className="px-3 py-2 font-medium">
                  {header(c)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className="border-t border-border-subtle">
                {columns.map((c) => (
                  <td key={c.key} className="px-3 py-1.5 text-foreground">
                    {format(r[c.key], c.format)}
                  </td>
                ))}
              </tr>
            ))}
            {total !== null && primaryCol && (
              <tr className="border-t border-border bg-background-secondary font-medium" data-testid="guided-preview-total">
                <td className="px-3 py-1.5">Total</td>
                {columns.slice(1).map((c) => (
                  <td key={c.key} className="px-3 py-1.5">
                    {c.key === primary ? format(total, c.format) : ""}
                  </td>
                ))}
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {result.truncated && <p className="text-xs text-foreground-muted">The preview shows the first {rows.length} rows. The saved report runs on everything.</p>}
    </div>
  );
}
