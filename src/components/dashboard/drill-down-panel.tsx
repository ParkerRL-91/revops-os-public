"use client";

import { useState, useEffect, useMemo, useCallback } from "react";
import { X, ArrowUpDown, ChevronUp, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { DrillDownEvent } from "@/lib/dashboard/drill-down";
import { buildDrillDownQuery, deriveDrillDownColumns } from "@/lib/dashboard/drill-down";
import { fetchJson } from "@/lib/fetch-json";
import { useOwnerMap } from "@/hooks/use-owner-map";
import { useStageMap } from "@/hooks/use-stage-map";
import { useFieldLabels } from "@/hooks/use-field-labels";
import { resolveFieldLabel } from "@/lib/field-labels";

interface DrillDownPanelProps {
  event: DrillDownEvent | null;
  onClose: () => void;
}

type SortDir = "asc" | "desc" | null;

export function DrillDownPanel({ event, onClose }: DrillDownPanelProps) {
  const [records, setRecords] = useState<Record<string, unknown>[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [sortField, setSortField] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<SortDir>(null);

  const { resolveOwner } = useOwnerMap();
  const { resolveStage } = useStageMap();
  const { schemaLabels } = useFieldLabels();

  const load = useCallback(() => {
    if (!event) return;
    if (event.dataSource === "dataset") {
      // Dataset drill-down: filter records from recipe result data
      if (event.datasetRecords && event.groupByField) {
        const filtered = event.datasetRecords.filter(
          (r) => String(r[event.groupByField] ?? "") === String(event.groupByValue)
        );
        setRecords(filtered);
      } else {
        setRecords([]);
      }
      return;
    }

    const query = buildDrillDownQuery(event);
    setLoading(true);
    setError(false);
    setSortField(null);
    setSortDir(null);

    const params = new URLSearchParams({
      objectType: query.objectType,
      ...(query.fields ? { fields: query.fields } : {}),
      limit: String(query.limit),
    });
    if (query.filters.length > 0) {
      params.set("filters", JSON.stringify(query.filters));
    }

    fetchJson<{ data?: unknown[] }>(`/api/crm/query?${params}`)
      .then((d) => setRecords(Array.isArray(d.data) ? (d.data as typeof records) : []))
      .catch(() => { setRecords([]); setError(true); })
      .finally(() => setLoading(false));
  }, [event]);

  useEffect(() => {
    load();
  }, [load]);

  const fields = useMemo(
    () => (event ? deriveDrillDownColumns(event, records) : []),
    [event, records],
  );

  function handleSort(field: string) {
    if (sortField === field) {
      if (sortDir === "asc") setSortDir("desc");
      else if (sortDir === "desc") { setSortField(null); setSortDir(null); }
      else setSortDir("asc");
    } else {
      setSortField(field);
      setSortDir("asc");
    }
  }

  const sortedRecords = useMemo(() => {
    if (!sortField || !sortDir) return records;
    return [...records].sort((a, b) => {
      const aVal = a[sortField];
      const bVal = b[sortField];
      if (aVal == null && bVal == null) return 0;
      if (aVal == null) return 1;
      if (bVal == null) return -1;
      const aNum = Number(aVal);
      const bNum = Number(bVal);
      if (!isNaN(aNum) && !isNaN(bNum)) {
        return sortDir === "asc" ? aNum - bNum : bNum - aNum;
      }
      const cmp = String(aVal).localeCompare(String(bVal));
      return sortDir === "asc" ? cmp : -cmp;
    });
  }, [records, sortField, sortDir]);

  function resolveValue(field: string, value: unknown): string {
    if (value == null || value === "") return "\u2014";
    const str = String(value);
    // Dataset columns are recipe-result aliases, not CRM property names \u2014
    // owner/stage/currency resolution keyed on CRM names doesn't apply.
    if (event?.dataSource === "dataset") return str;
    if (field === "hubspot_owner_id") return resolveOwner(str);
    if (field === "dealstage" || field === "pipeline" || field === "hs_pipeline_stage") return resolveStage(str);
    if (field === "amount" || field === "annualrevenue" || field === "hs_arr" || field === "hs_mrr") {
      const n = Number(value);
      if (!isNaN(n)) return n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
    }
    if (field.includes("date") && /^\d{4}-\d{2}/.test(str)) {
      return new Date(str).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
    }
    return str;
  }

  if (!event) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      {/* Panel */}
      <div className="relative w-full max-w-3xl bg-surface border-l border-border shadow-xl flex flex-col animate-in slide-in-from-right duration-200">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <div>
            <h2 className="text-base font-semibold text-foreground">
              {event.widgetTitle}
            </h2>
            <p className="text-sm text-foreground-secondary">
              {event.groupByLabel || event.groupByValue}
              {!loading && ` \u2014 ${sortedRecords.length} record${sortedRecords.length !== 1 ? "s" : ""}`}
            </p>
          </div>
          <Button variant="ghost" size="sm" onClick={onClose}>
            <X className="h-4 w-4" />
          </Button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-auto">
          {loading ? (
            <div className="flex items-center justify-center h-48">
              <div className="h-6 w-6 border-2 border-accent border-t-transparent rounded-full animate-spin" />
            </div>
          ) : error ? (
            <div className="flex flex-col items-center justify-center h-48 text-sm text-danger gap-2">
              <p>Couldn&apos;t load records for this drill-down.</p>
              <button onClick={() => load()} className="underline">Retry</button>
            </div>
          ) : sortedRecords.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-48 text-sm text-foreground-muted gap-2">
              <p>
                {event.dataSource === "dataset"
                  ? "Drill-down is not available for dataset-sourced widgets without matching data."
                  : "No records found"}
              </p>
            </div>
          ) : (
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-background-secondary border-b border-border">
                <tr>
                  {fields.map((field) => (
                    <th
                      key={field}
                      className="px-4 py-2.5 text-left text-xs font-medium text-foreground-secondary cursor-pointer hover:text-foreground select-none"
                      onClick={() => handleSort(field)}
                    >
                      <span className="inline-flex items-center gap-1">
                        {resolveFieldLabel(field, schemaLabels)}
                        {sortField === field ? (
                          sortDir === "asc" ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />
                        ) : (
                          <ArrowUpDown className="h-3 w-3 opacity-30" />
                        )}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {sortedRecords.map((record, i) => (
                  <tr
                    key={i}
                    className="border-b border-border-subtle hover:bg-background-secondary/50 transition-colors"
                  >
                    {fields.map((field) => (
                      <td key={field} className="px-4 py-2 text-foreground whitespace-nowrap">
                        {resolveValue(field, record[field])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
