"use client";

import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DataTable } from "@/components/charts/data-table";
import { BarChart } from "@/components/charts/bar-chart";
import { MetricCard } from "@/components/charts/metric-card";
import type { DashboardPreset } from "@/lib/dashboard/presets";

type PresetSection = DashboardPreset["sections"][number];

/** Find the first array of records in a JSON response — used for table/feed sections. */
function findRecordArray(payload: Record<string, unknown>): Record<string, unknown>[] | null {
  for (const value of Object.values(payload)) {
    if (Array.isArray(value) && (value.length === 0 || typeof value[0] === "object")) {
      return value as Record<string, unknown>[];
    }
  }
  return null;
}

/** Flatten top-level numeric/string leaf values into stat entries — used for stat_cards sections. */
function findStatEntries(payload: Record<string, unknown>): { label: string; value: number | string }[] {
  const entries: { label: string; value: number | string }[] = [];
  for (const [key, value] of Object.entries(payload)) {
    if (typeof value === "number") {
      entries.push({ label: key, value });
    } else if (Array.isArray(value)) {
      // Array of { name, value } entries (e.g. forecast/multi-method's methods[])
      for (const item of value) {
        if (item && typeof item === "object" && "name" in item && typeof (item as Record<string, unknown>).value === "number") {
          entries.push({ label: String((item as Record<string, unknown>).name), value: (item as Record<string, unknown>).value as number });
        }
      }
    } else if (typeof value === "object" && value !== null) {
      for (const [nestedKey, nestedValue] of Object.entries(value as Record<string, unknown>)) {
        if (typeof nestedValue === "number") {
          entries.push({ label: `${key} ${nestedKey}`, value: nestedValue });
        }
      }
    }
  }
  return entries;
}

/** Find a { name, value }[]-shaped array for chart sections. */
function findChartData(payload: Record<string, unknown>): { name: string; value: number }[] | null {
  for (const value of Object.values(payload)) {
    if (Array.isArray(value) && value.length > 0) {
      const first = value[0] as Record<string, unknown>;
      const nameKey = "name" in first ? "name" : "weekStart" in first ? "weekStart" : "month" in first ? "month" : null;
      const numericKeys = Object.keys(first).filter((k) => typeof first[k] === "number");
      if (nameKey && numericKeys.length > 0) {
        const valueKey = numericKeys.includes("value") ? "value" : numericKeys[0];
        return (value as Record<string, unknown>[]).map((row) => ({
          name: String(row[nameKey]),
          value: Number(row[valueKey] ?? 0),
        }));
      }
    }
  }
  return null;
}

function formatLabel(key: string): string {
  return key
    .replace(/([A-Z])/g, " $1")
    .replace(/_/g, " ")
    .replace(/^./, (c) => c.toUpperCase())
    .trim();
}

export function PresetSectionCard({ section }: { section: PresetSection }) {
  const [payload, setPayload] = useState<Record<string, unknown> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true);
    setError(false);
    fetch(section.endpoint)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d) => { if (!cancelled) setPayload(d); })
      .catch(() => { if (!cancelled) setError(true); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [section.endpoint]);

  if (loading) {
    return (
      <Card className="h-full">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">{section.title}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex items-center justify-center h-[200px]">
            <RefreshCw className="h-5 w-5 animate-spin text-foreground-muted" />
          </div>
        </CardContent>
      </Card>
    );
  }

  if (error || !payload) {
    return (
      <Card className="h-full">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">{section.title}</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-xs text-foreground-muted text-center py-8">Unable to load data</p>
        </CardContent>
      </Card>
    );
  }

  if (section.type === "stat_cards") {
    const stats = findStatEntries(payload);
    if (stats.length === 0) {
      return (
        <Card className="h-full">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">{section.title}</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-xs text-foreground-muted text-center py-8">No data</p>
          </CardContent>
        </Card>
      );
    }
    return (
      <div className="grid grid-cols-2 gap-3">
        {stats.slice(0, 4).map((stat) => (
          <MetricCard
            key={stat.label}
            title={formatLabel(stat.label)}
            value={typeof stat.value === "number" ? stat.value.toLocaleString() : String(stat.value)}
          />
        ))}
      </div>
    );
  }

  if (section.type === "chart") {
    const chartData = findChartData(payload);
    return (
      <Card className="h-full">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">{section.title}</CardTitle>
        </CardHeader>
        <CardContent>
          {!chartData || chartData.length === 0 ? (
            <p className="text-xs text-foreground-muted text-center py-8">No data</p>
          ) : (
            <BarChart data={chartData} height={250} />
          )}
        </CardContent>
      </Card>
    );
  }

  // table / feed — render the first record array found
  const rows = findRecordArray(payload);
  return (
    <Card className="h-full">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">{section.title}</CardTitle>
      </CardHeader>
      <CardContent>
        {!rows || rows.length === 0 ? (
          <p className="text-xs text-foreground-muted text-center py-8">No data</p>
        ) : (
          <DataTable data={rows} height={300} />
        )}
      </CardContent>
    </Card>
  );
}
