"use client";

import { useEffect, useState, useCallback } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useScenarioStore } from "@/lib/forecast/scenario-store";
import { SetupGate } from "@/components/setup-gate";
import { ChevronDown, ChevronRight, Users, AlertCircle } from "lucide-react";

const QUARTER_OPTIONS = (() => {
  const now = new Date();
  const year = now.getFullYear();
  const q = Math.ceil((now.getMonth() + 1) / 3);
  const quarters: string[] = [];
  for (let i = 0; i < 4; i++) {
    const qNum = ((q - 1 + i) % 4) + 1;
    const qYear = year + Math.floor((q - 1 + i) / 4);
    quarters.push(`${qYear}-Q${qNum}`);
  }
  return quarters;
})();

interface RepData {
  userId: string;
  name: string;
  submitted: number;
  overridden: number;
  effective: number;
  weightedPipeline: number;
  target: number;
  gap: number;
}

interface TeamData {
  teamName: string;
  reps: RepData[];
  submitted: number;
  effective: number;
  target: number;
  gap: number;
}

interface HierarchyData {
  submitted: number;
  effective: number;
  target: number;
  gap: number;
  teams: TeamData[];
}

export default function HierarchyPage() {
  const { activeScenarioId } = useScenarioStore();
  const [period, setPeriod] = useState(QUARTER_OPTIONS[0]);
  const [data, setData] = useState<HierarchyData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedTeams, setExpandedTeams] = useState<Set<string>>(new Set());

  const fetch_ = useCallback(async () => {
    if (!activeScenarioId) { setLoading(false); return; }
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/forecast/hierarchy?scenarioId=${activeScenarioId}&period=${period}`);
      if (!res.ok) throw new Error(`Failed to load the forecast hierarchy (status ${res.status}).`);
      setData(await res.json());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load the forecast hierarchy.");
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [activeScenarioId, period]);

  useEffect(() => { fetch_(); }, [fetch_]);

  const fmt = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);
  const toggleTeam = (name: string) => {
    setExpandedTeams((prev) => {
      const next = new Set(prev);
      next.has(name) ? next.delete(name) : next.add(name);
      return next;
    });
  };

  const gapColor = (gap: number) => gap <= 0 ? "text-green-500" : gap < 50000 ? "text-yellow-500" : "text-red-500";

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-4">
        <label className="text-sm font-medium text-muted-foreground">Period:</label>
        <select value={period} onChange={(e) => setPeriod(e.target.value)} className="rounded-md border border-border bg-background px-3 py-1.5 text-sm">
          {QUARTER_OPTIONS.map((q) => <option key={q} value={q}>{q}</option>)}
        </select>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-20">
          <div className="animate-pulse text-sm text-foreground-muted">Loading the forecast hierarchy...</div>
        </div>
      ) : error ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center gap-3 py-12 text-center">
            <AlertCircle className="h-8 w-8 text-danger" />
            <p className="text-sm font-medium text-foreground">We could not load the forecast hierarchy.</p>
            <p className="max-w-md text-sm text-foreground-secondary">{error}</p>
            <Button variant="outline" size="sm" onClick={fetch_}>Retry loading the hierarchy</Button>
          </CardContent>
        </Card>
      ) : !data || data.teams.length === 0 ? (
        <Card>
          <CardContent className="py-4">
            <SetupGate
              icon={Users}
              title="This hierarchy needs rep forecast submissions before it can roll up."
              description="The organization, team, and rep breakdown is built from the forecast amounts your reps submit for this period. No submissions exist for this scenario and period yet."
              actionLabel="Collect rep forecast submissions"
              actionHref="/forecast/submissions"
            />
          </CardContent>
        </Card>
      ) : (
        <>
          {/* Org Summary */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Users className="h-4 w-4" /> Organization Summary
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-4 gap-4 text-sm">
                <div><p className="text-muted-foreground">Submitted</p><p className="text-lg font-semibold">{fmt(data.submitted)}</p></div>
                <div><p className="text-muted-foreground">Effective</p><p className="text-lg font-semibold">{fmt(data.effective)}</p></div>
                <div><p className="text-muted-foreground">Target</p><p className="text-lg font-semibold">{fmt(data.target)}</p></div>
                <div><p className="text-muted-foreground">Gap</p><p className={`text-lg font-semibold ${gapColor(data.gap)}`}>{fmt(data.gap)}</p></div>
              </div>
            </CardContent>
          </Card>

          {/* Teams */}
          {data.teams.map((team) => (
            <Card key={team.teamName}>
              <div
                className="flex items-center justify-between p-4 cursor-pointer hover:bg-muted/50"
                onClick={() => toggleTeam(team.teamName)}
              >
                <div className="flex items-center gap-2">
                  {expandedTeams.has(team.teamName) ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                  <span className="font-medium">{team.teamName}</span>
                  <Badge variant="outline">{team.reps.length} reps</Badge>
                </div>
                <div className="flex gap-6 text-sm">
                  <span>Submitted: {fmt(team.submitted)}</span>
                  <span>Effective: {fmt(team.effective)}</span>
                  <span className={gapColor(team.gap)}>Gap: {fmt(team.gap)}</span>
                </div>
              </div>
              {expandedTeams.has(team.teamName) && (
                <CardContent className="pt-0">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b text-left text-muted-foreground">
                        <th className="pb-2">Rep</th>
                        <th className="pb-2 text-right">Submitted</th>
                        <th className="pb-2 text-right">Effective</th>
                        <th className="pb-2 text-right">Pipeline</th>
                        <th className="pb-2 text-right">Target</th>
                        <th className="pb-2 text-right">Gap</th>
                      </tr>
                    </thead>
                    <tbody>
                      {team.reps.map((rep) => (
                        <tr key={rep.userId} className="border-b border-border/30">
                          <td className="py-2">{rep.name}</td>
                          <td className="py-2 text-right font-mono">{fmt(rep.submitted)}</td>
                          <td className="py-2 text-right font-mono">{fmt(rep.effective)}</td>
                          <td className="py-2 text-right font-mono">{fmt(rep.weightedPipeline)}</td>
                          <td className="py-2 text-right font-mono">{fmt(rep.target)}</td>
                          <td className={`py-2 text-right font-mono ${gapColor(rep.gap)}`}>{fmt(rep.gap)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </CardContent>
              )}
            </Card>
          ))}
        </>
      )}
    </div>
  );
}
