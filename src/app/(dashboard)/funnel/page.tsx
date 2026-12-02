"use client";

import { useState, useMemo, useEffect } from "react";
import { useCrmQuery } from "@/hooks/use-crm-query";
import { useOwnerMap } from "@/hooks/use-owner-map";
import { useStageMap } from "@/hooks/use-stage-map";
import { useOrgSettings } from "@/hooks/use-org-settings";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Filter, X } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { FunnelChart } from "@/components/charts/funnel-chart";
import { BarChart } from "@/components/charts/bar-chart";
import { RelativeDatePicker } from "@/components/filters/relative-date-picker";
import type { DateRange } from "@/lib/date-presets";
import { buildDateRangeFilters } from "@/lib/filters/date-range-filters";

export default function FunnelPage() {
  const { ownerOptions, resolveOwner } = useOwnerMap();
  const { resolveStage } = useStageMap();
  const orgSettings = useOrgSettings();

  // Filter state
  const [ownerFilter, setOwnerFilter] = useState<string>("");
  const [pipelineFilter, setPipelineFilter] = useState<string>("");
  const [closeDateRange, setCloseDateRange] = useState<DateRange | null>(null);
  const [createDateRange, setCreateDateRange] = useState<DateRange | null>(null);
  const [pipelines, setPipelines] = useState<{ id: string; label: string }[]>([]);

  useEffect(() => {
    fetch("/api/pipelines")
      .then((r) => r.json())
      .then((data) => {
        setPipelines(
          (data.pipelines ?? []).map((p: { id: string; label: string }) => ({
            id: p.id,
            label: p.label,
          }))
        );
      })
      .catch(() => {});
  }, []);

  // Build advanced filters
  const advancedFilters: { field: string; op: string; value: string | string[] }[] = [];
  if (ownerFilter) advancedFilters.push({ field: "hubspot_owner_id", op: "eq", value: ownerFilter });
  if (pipelineFilter) advancedFilters.push({ field: "pipeline", op: "eq", value: pipelineFilter });
  advancedFilters.push(...buildDateRangeFilters(closeDateRange, createDateRange));
  const hasFilters = ownerFilter || pipelineFilter || closeDateRange || createDateRange;

  const lifecycleStages = useCrmQuery("contacts", {
    groupBy: "lifecyclestage",
    aggregation: "count",
  });

  const dealStages = useCrmQuery("deals", {
    groupBy: "dealstage",
    aggregation: "count",
    advancedFilters: advancedFilters.length > 0 ? advancedFilters : undefined,
  });

  const funnelData = useMemo(() => {
    if (!lifecycleStages.data?.length) return [];
    return lifecycleStages.data.map((row) => ({
      name: resolveStage(String(row.group || "")),
      value: Number(row.value || 0),
    }));
  }, [lifecycleStages.data, resolveStage]);

  const stageBarData = useMemo(() => {
    if (!dealStages.data?.length) return [];
    return dealStages.data.map((row) => ({
      name: resolveStage(String(row.group || "")),
      value: Number(row.value || 0),
    }));
  }, [dealStages.data, resolveStage]);

  const hasData = lifecycleStages.data?.length > 0 || dealStages.data?.length > 0;
  const loading = lifecycleStages.loading || dealStages.loading;
  // Only treat as an error when both sources fail; a single failing query still
  // renders whatever the other returned.
  const loadError =
    lifecycleStages.error && dealStages.error
      ? lifecycleStages.error
      : null;

  const clearFilters = () => {
    setOwnerFilter("");
    setPipelineFilter("");
    setCloseDateRange(null);
    setCreateDateRange(null);
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground">Funnel Analytics</h1>
        <p className="text-sm text-foreground-secondary">Lifecycle stage conversion funnel, deal stage analysis, and pipeline filtering</p>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-surface px-4 py-2.5">
        <div className="flex items-center gap-2 text-sm text-foreground-secondary">
          <Filter className="h-3.5 w-3.5" />
          <span className="text-xs font-medium">Filters</span>
        </div>
        <div className="h-4 w-px bg-skeleton" />

        {/* Owner filter */}
        <select
          value={ownerFilter}
          onChange={(e) => setOwnerFilter(e.target.value)}
          className="rounded-md border border-border bg-surface px-2 py-1.5 text-xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent-muted"
        >
          <option value="">All Owners</option>
          {ownerOptions.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>

        {/* Pipeline filter */}
        <select
          value={pipelineFilter}
          onChange={(e) => setPipelineFilter(e.target.value)}
          className="rounded-md border border-border bg-surface px-2 py-1.5 text-xs focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent-muted"
        >
          <option value="">All Pipelines</option>
          {pipelines.map((p) => (
            <option key={p.id} value={p.id}>{p.label}</option>
          ))}
        </select>

        <div className="h-4 w-px bg-skeleton" />

        {/* Close date */}
        <RelativeDatePicker
          label="Close Date"
          value={closeDateRange}
          onChange={setCloseDateRange}
          fiscalYearStartMonth={orgSettings.fiscalYearStartMonth}
          compact
        />

        {/* Create date */}
        <RelativeDatePicker
          label="Create Date"
          value={createDateRange}
          onChange={setCreateDateRange}
          fiscalYearStartMonth={orgSettings.fiscalYearStartMonth}
          compact
        />

        {/* Clear */}
        {hasFilters && (
          <Button variant="ghost" size="sm" className="gap-1 text-xs text-foreground-secondary ml-auto" onClick={clearFilters}>
            <X className="h-3 w-3" /> Clear
          </Button>
        )}
      </div>

      {loadError && !loading ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center gap-3 py-16 text-center">
            <p className="text-sm text-danger max-w-md">
              We couldn&apos;t load your funnel data. Retry, and if this keeps happening confirm HubSpot is connected and a sync has completed.
            </p>
            <div className="flex items-center gap-3">
              <Button variant="outline" size="sm" onClick={() => { lifecycleStages.refetch(); dealStages.refetch(); }}>
                Retry
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : !hasData && !loading ? (
        <EmptyState
          title="No funnel data yet"
          description="This funnel needs contacts with lifecycle stages set and deals assigned to pipeline stages. Connect HubSpot and run a sync to populate both."
          actionLabel="Go to integrations"
          actionHref="/settings#integrations"
        />
      ) : (
        <>
          <Card>
            <CardHeader><CardTitle>Lifecycle Stage Funnel</CardTitle></CardHeader>
            <CardContent><FunnelChart data={funnelData} loading={lifecycleStages.loading} /></CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Deals by Stage{ownerFilter ? ` (${resolveOwner(ownerFilter)})` : ""}</CardTitle></CardHeader>
            <CardContent><BarChart data={stageBarData} loading={dealStages.loading} /></CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
