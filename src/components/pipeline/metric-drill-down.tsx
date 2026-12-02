"use client";

import { useState, useEffect, useMemo } from "react";
import { X, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useStageMap } from "@/hooks/use-stage-map";
import { useOwnerMap } from "@/hooks/use-owner-map";
import type { PipelineMetricCard } from "@/hooks/use-pipeline-metrics";
import type { CrmFilterSpec } from "@/hooks/use-crm-query";
import {
  toDrillDownRows,
  summarizeDrillDown,
  aggregationLabel,
  describeFilters,
  isCurrencyField,
  type DrillDownRow,
} from "@/lib/pipeline/metric-drill-down";
import { resolveFieldLabel } from "@/lib/field-labels";

/** Matches the /api/crm/query hard cap so the list covers as much of the aggregate as possible. */
const ROW_LIMIT = 5000;

const BASE_FIELDS = [
  "dealname",
  "amount",
  "dealstage",
  "closedate",
  "hubspot_owner_id",
  "hs_exchange_rate",
  "hs_deal_stage_probability",
  "hs_forecast_probability",
];

function formatCurrency(n: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(n);
}

// HubSpot portal ID for deep links, cached across drawer opens.
// undefined = not fetched yet, null = fetched but unavailable.
let cachedHubId: string | null | undefined;
async function fetchHubId(): Promise<string | null> {
  if (cachedHubId !== undefined) return cachedHubId;
  try {
    const r = await fetch("/api/org");
    const d = r.ok ? await r.json() : null;
    cachedHubId = d?.hubId ? String(d.hubId) : null;
  } catch {
    cachedHubId = null;
  }
  return cachedHubId;
}

interface MetricDrillDownProps {
  card: PipelineMetricCard;
  /** The exact filter specs the card's aggregation query used — the drawer reuses them verbatim. */
  filters: CrmFilterSpec[];
  onClose: () => void;
}

/**
 * Slide-over drawer listing the deals behind a pipeline metric card.
 * Queries /api/crm/query row-level with the same filters as the card's
 * aggregate, and shows the applied filters plus a recomputed total so the
 * card's number is auditable deal by deal.
 */
export function MetricDrillDown({ card, filters, onClose }: MetricDrillDownProps) {
  const [rows, setRows] = useState<DrillDownRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hubId, setHubId] = useState<string | null>(null);
  const { resolveStage } = useStageMap();
  const { resolveOwner } = useOwnerMap();

  useEffect(() => {
    fetchHubId().then(setHubId);
  }, []);

  // Close on Escape
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [onClose]);

  // Prevent body scroll while open
  useEffect(() => {
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = "";
    };
  }, []);

  // Serialize the query identity so re-renders with equivalent props don't refetch
  const queryKey = JSON.stringify({ filters, field: card.field, aggregation: card.aggregation });

  useEffect(() => {
    const controller = new AbortController();
    setRows(null);
    setError(null);

    const fields = Array.from(new Set([...BASE_FIELDS, card.field]));
    const params = new URLSearchParams({
      objectType: "deals",
      fields: fields.join(","),
      limit: String(ROW_LIMIT),
    });
    if (filters.length > 0) params.set("filters", JSON.stringify(filters));

    fetch(`/api/crm/query?${params.toString()}`, { signal: controller.signal })
      .then((r) => r.json())
      .then((d) => {
        if (d.error) {
          setError(d.error);
          return;
        }
        setRows(toDrillDownRows(d.data ?? [], card));
      })
      .catch((e: Error) => {
        if (e.name !== "AbortError") setError(e.message);
      });

    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryKey]);

  const resolveFilterValue = (field: string, value: string): string => {
    if (field === "dealstage" || field === "pipeline") return resolveStage(value);
    if (field === "hubspot_owner_id") return resolveOwner(value);
    return value;
  };
  const filterLines = describeFilters(filters, resolveFilterValue);

  const summary = useMemo(
    () => (rows ? summarizeDrillDown(rows, card.aggregation) : null),
    [rows, card.aggregation]
  );

  const currencyMetric =
    card.aggregation === "weighted_pipeline" || isCurrencyField(card.field);
  const formatMetric = (n: number): string =>
    currencyMetric ? formatCurrency(n) : Number(n.toFixed(2)).toLocaleString();
  const summaryValue =
    summary === null
      ? null
      : summary.value === null
      ? "—"
      : card.aggregation === "count"
      ? summary.value.toLocaleString()
      : formatMetric(summary.value);

  // Extra column when the card aggregates something other than the raw amount
  const showWeightedColumn = card.aggregation === "weighted_pipeline";
  const showFieldColumn =
    !showWeightedColumn && card.aggregation !== "count" && card.field !== "amount";
  const truncated = rows !== null && rows.length >= ROW_LIMIT;

  return (
    <>
      {/* Backdrop */}
      <div
        className="fixed inset-0 z-40 bg-black/40 backdrop-blur-sm transition-opacity"
        onClick={onClose}
      />

      {/* Drawer panel */}
      <div className="fixed right-0 top-0 z-50 flex h-full w-full max-w-2xl flex-col border-l border-border bg-surface shadow-xl">
        {/* Header: card title + applied filter summary for auditability */}
        <div className="flex items-start justify-between border-b border-border px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-foreground">
              {card.title} — underlying deals
            </h2>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {filterLines.length === 0 ? (
                <span className="inline-flex rounded-full bg-background-secondary px-2 py-0.5 text-[11px] text-foreground-secondary">
                  All deals — no filters applied
                </span>
              ) : (
                filterLines.map((line) => (
                  <span
                    key={line}
                    className="inline-flex rounded-full bg-background-secondary px-2 py-0.5 text-[11px] text-foreground-secondary"
                  >
                    {line}
                  </span>
                ))
              )}
            </div>
          </div>
          <Button variant="ghost" size="sm" onClick={onClose} className="h-7 w-7 p-0 shrink-0">
            <X className="h-4 w-4" />
          </Button>
        </div>

        {/* Summary bar: deal count + the card's aggregation recomputed over these rows */}
        {summary && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border bg-background-secondary px-5 py-2.5">
            <span className="text-xs text-foreground-secondary">
              {summary.dealCount.toLocaleString()} deal{summary.dealCount !== 1 ? "s" : ""}
            </span>
            <span className="text-xs font-medium text-foreground">
              {aggregationLabel(card)}: {summaryValue}
            </span>
            {truncated && (
              <span className="text-[11px] text-warning">
                Showing the {ROW_LIMIT.toLocaleString()} most recently modified deals — the card
                total covers all matching deals.
              </span>
            )}
          </div>
        )}

        {/* Deal list */}
        <div className="flex-1 overflow-y-auto">
          {error ? (
            <div className="flex items-center justify-center py-16">
              <p className="text-sm text-danger">Failed to load deals: {error}</p>
            </div>
          ) : rows === null ? (
            <div className="flex items-center justify-center py-16">
              <div className="animate-pulse text-sm text-foreground-muted">Loading deals...</div>
            </div>
          ) : rows.length === 0 ? (
            <div className="flex items-center justify-center py-16">
              <p className="text-sm text-foreground-muted">No deals match these filters</p>
            </div>
          ) : (
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-surface">
                <tr className="border-b border-border text-left text-xs text-foreground-secondary">
                  <th className="px-5 py-2 font-medium">Deal</th>
                  <th className="px-3 py-2 font-medium text-right">Amount</th>
                  {showWeightedColumn && (
                    <th className="px-3 py-2 font-medium text-right">Weighted</th>
                  )}
                  {showFieldColumn && (
                    <th className="px-3 py-2 font-medium text-right">
                      {resolveFieldLabel(card.field)}
                    </th>
                  )}
                  <th className="px-3 py-2 font-medium">Stage</th>
                  <th className="px-3 py-2 font-medium">Owner</th>
                  <th className="px-3 py-2 font-medium">Close Date</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((deal, i) => (
                  <tr
                    key={deal.hubspotId || i}
                    className="border-b border-border/50 hover:bg-surface-hover"
                  >
                    <td className="px-5 py-2.5">
                      <div className="flex items-center gap-1.5">
                        <span className="font-medium text-foreground truncate max-w-[220px]">
                          {deal.dealName}
                        </span>
                        {hubId && deal.hubspotId && (
                          <a
                            href={`https://app.hubspot.com/contacts/${hubId}/deal/${deal.hubspotId}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-foreground-muted hover:text-accent shrink-0"
                            title="Open in HubSpot"
                          >
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-right text-foreground-secondary whitespace-nowrap tabular-nums">
                      {deal.amount === null ? "—" : formatCurrency(deal.amount)}
                    </td>
                    {showWeightedColumn && (
                      <td className="px-3 py-2.5 text-right text-foreground-secondary whitespace-nowrap tabular-nums">
                        {deal.metricValue === null ? "—" : formatCurrency(deal.metricValue)}
                      </td>
                    )}
                    {showFieldColumn && (
                      <td className="px-3 py-2.5 text-right text-foreground-secondary whitespace-nowrap tabular-nums">
                        {deal.metricValue === null ? "—" : formatMetric(deal.metricValue)}
                      </td>
                    )}
                    <td className="px-3 py-2.5 text-foreground-secondary text-xs">
                      {deal.stageId ? resolveStage(deal.stageId) : "—"}
                    </td>
                    <td className="px-3 py-2.5 text-foreground-secondary text-xs">
                      {deal.ownerId ? resolveOwner(deal.ownerId) : "Unassigned"}
                    </td>
                    <td className="px-3 py-2.5 text-foreground-secondary text-xs whitespace-nowrap">
                      {deal.closeDate
                        ? new Date(deal.closeDate).toLocaleDateString("en-US", {
                            month: "short",
                            day: "numeric",
                            year: "numeric",
                          })
                        : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </>
  );
}
