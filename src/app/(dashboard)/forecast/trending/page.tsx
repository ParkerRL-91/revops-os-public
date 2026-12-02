"use client";

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useScenarioStore } from "@/lib/forecast/scenario-store";
import { LineChart } from "@/components/charts/line-chart";
import { TrendingUp, TrendingDown, Minus } from "lucide-react";

const QUARTER_OPTIONS = (() => {
  const now = new Date();
  const year = now.getFullYear();
  const q = Math.ceil((now.getMonth() + 1) / 3);
  const quarters: string[] = [];
  for (let i = -2; i < 4; i++) {
    const qNum = ((q - 1 + i + 400) % 4) + 1;
    const qYear = year + Math.floor((q - 1 + i) / 4);
    quarters.push(`${qYear}-Q${qNum}`);
  }
  return quarters;
})();

interface TrendingData {
  weeks: Array<{
    weekNumber: number;
    weekStartDate: string;
    submittedTotal: number;
    overriddenTotal: number;
    weightedPipelineTotal: number;
  }>;
  stability: number;
  direction: "up" | "down" | "flat";
  stabilityLabel: { label: string; color: "green" | "yellow" | "red" };
}

export default function TrendingPage() {
  const { activeScenarioId } = useScenarioStore();
  const [period, setPeriod] = useState(QUARTER_OPTIONS[2]); // current quarter
  const [data, setData] = useState<TrendingData | null>(null);

  const fetchData = useCallback(async () => {
    if (!activeScenarioId) return;
    try {
      const res = await fetch(`/api/forecast/trending?scenarioId=${activeScenarioId}&period=${period}`);
      if (res.ok) setData(await res.json());
    } catch { /* ignore */ }
  }, [activeScenarioId, period]);

  useEffect(() => { fetchData(); }, [fetchData]);

  const fmt = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);
  const DirectionIcon = data?.direction === "up" ? TrendingUp : data?.direction === "down" ? TrendingDown : Minus;

  const chartData = data?.weeks.map((w) => ({
    name: `Week ${w.weekNumber}`,
    Submitted: w.submittedTotal,
    Overridden: w.overriddenTotal,
    "Weighted Pipeline": w.weightedPipelineTotal,
  })) ?? [];

  const badgeColor = data?.stabilityLabel.color === "green" ? "bg-green-500/10 text-green-500" :
    data?.stabilityLabel.color === "yellow" ? "bg-yellow-500/10 text-yellow-500" : "bg-red-500/10 text-red-500";

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-4">
        <label className="text-sm font-medium text-muted-foreground">Quarter:</label>
        <select value={period} onChange={(e) => setPeriod(e.target.value)} className="rounded-md border border-border bg-background px-3 py-1.5 text-sm">
          {QUARTER_OPTIONS.map((q) => <option key={q} value={q}>{q}</option>)}
        </select>
        {data && (
          <div className="flex items-center gap-2">
            <Badge className={badgeColor}>{data.stabilityLabel.label}</Badge>
            <DirectionIcon className="h-4 w-4 text-muted-foreground" />
            <span className="text-xs text-muted-foreground">Stability: {data.stability}%</span>
          </div>
        )}
      </div>

      {data && data.weeks.length > 0 ? (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Forecast Progression — {period}</CardTitle>
            </CardHeader>
            <CardContent className="h-[400px]">
              <LineChart
                data={chartData}
                xKey="name"
                series={["Submitted", "Overridden", "Weighted Pipeline"]}
              />
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>Weekly Data</CardTitle></CardHeader>
            <CardContent>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="pb-2">Week</th>
                    <th className="pb-2 text-right">Submitted</th>
                    <th className="pb-2 text-right">Overridden</th>
                    <th className="pb-2 text-right">Pipeline</th>
                    <th className="pb-2 text-right">W/W Delta</th>
                  </tr>
                </thead>
                <tbody>
                  {data.weeks.map((w, i) => {
                    const prev = i > 0 ? data.weeks[i - 1].overriddenTotal : null;
                    const delta = prev !== null ? w.overriddenTotal - prev : null;
                    return (
                      <tr key={w.weekNumber} className="border-b border-border/30">
                        <td className="py-2">Week {w.weekNumber} ({w.weekStartDate})</td>
                        <td className="py-2 text-right font-mono">{fmt(w.submittedTotal)}</td>
                        <td className="py-2 text-right font-mono">{fmt(w.overriddenTotal)}</td>
                        <td className="py-2 text-right font-mono">{fmt(w.weightedPipelineTotal)}</td>
                        <td className={`py-2 text-right font-mono ${delta && delta > 0 ? "text-green-500" : delta && delta < 0 ? "text-red-500" : ""}`}>
                          {delta !== null ? `${delta >= 0 ? "+" : ""}${fmt(delta)}` : "—"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </>
      ) : (
        <Card>
          <CardContent className="py-12 text-center text-muted-foreground">
            <p className="text-sm max-w-lg mx-auto">
              There is no trending data for {period} yet. This chart plots weekly forecast snapshots, which an external cron captures once a week (see the README under Scheduled Jobs). Submit a forecast to seed the first snapshot, and the trend will build as more weeks are captured.
            </p>
            <div className="mt-4">
              <Link href="/forecast/submissions" className="text-sm font-medium text-accent hover:underline">
                Submit a forecast
              </Link>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
