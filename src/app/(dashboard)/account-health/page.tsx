"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { RefreshCw, HeartPulse } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { formatCurrency } from "@/lib/utils";
import type {
  AccountHealthResult,
  AccountHealthRow,
  AccountHealthStatus,
} from "@/lib/rev-rec/nrr";

const STATUS_LABELS: Record<AccountHealthStatus, string> = {
  expansion: "Expansion",
  retained: "Retained",
  contraction: "At Risk",
  pending_renewal: "Pending Renewal",
  churned: "Churned",
};

const STATUS_BADGE_VARIANT: Record<
  AccountHealthStatus,
  "success" | "secondary" | "warning" | "destructive"
> = {
  expansion: "success",
  retained: "secondary",
  contraction: "warning",
  pending_renewal: "warning",
  churned: "destructive",
};

function healthScoreColor(score: number): string {
  if (score >= 70) return "text-success";
  if (score >= 40) return "text-warning";
  return "text-danger";
}

const PERIOD_OPTIONS = [3, 6, 12];

export default function AccountHealthPage() {
  const [data, setData] = useState<AccountHealthResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [period, setPeriod] = useState(12);
  const [statusFilter, setStatusFilter] = useState<AccountHealthStatus | "">("");

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/revenue-intelligence/account-health?period=${period}`);
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || "Failed to load account health data");
      }
      setData(await res.json());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unknown error");
    } finally {
      setLoading(false);
    }
  }, [period]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const filteredAccounts = useMemo(() => {
    if (!data) return [];
    if (!statusFilter) return data.accounts;
    return data.accounts.filter((a) => a.status === statusFilter);
  }, [data, statusFilter]);

  const summary = useMemo(() => {
    if (!data) return null;
    const counts: Record<AccountHealthStatus, number> = {
      expansion: 0,
      retained: 0,
      contraction: 0,
      pending_renewal: 0,
      churned: 0,
    };
    for (const a of data.accounts) counts[a.status]++;
    return counts;
  }, [data]);

  const hasData = (data?.accounts.length ?? 0) > 0;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Account Health</h1>
          <p className="text-sm text-foreground-secondary">
            Composite health score and renewal risk per account, derived from the
            same NRR cohort engine used in Revenue Intelligence
          </p>
          <p className="mt-1 text-[10px] text-foreground-muted">
            All accounts, company-wide — not scoped by the Pipeline/Rep filters applied to the
            NRR and Cohort Analysis cards on the Revenue Intelligence page
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg border border-border bg-surface p-0.5">
            {PERIOD_OPTIONS.map((p) => (
              <button
                key={p}
                onClick={() => setPeriod(p)}
                className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                  period === p
                    ? "bg-accent text-white"
                    : "text-foreground-muted hover:text-foreground"
                }`}
              >
                {p}mo
              </button>
            ))}
          </div>
          <Button variant="outline" size="sm" onClick={fetchData} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-red-500/20 bg-red-500/5 px-4 py-3 text-sm text-red-400">
          {error}
        </div>
      )}

      {loading ? (
        <Card>
          <CardContent className="flex items-center justify-center py-16">
            <div className="animate-pulse text-sm text-foreground-muted">
              Loading account health...
            </div>
          </CardContent>
        </Card>
      ) : !hasData ? (
        <EmptyState
          title="No account health data"
          description="Sync HubSpot deals with recurring line items (billing start date and contract term) to compute account-level health scores."
        />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            {(Object.keys(STATUS_LABELS) as AccountHealthStatus[]).map((status) => (
              <Card
                key={status}
                className={`cursor-pointer transition-colors ${
                  statusFilter === status ? "border-accent" : ""
                }`}
                onClick={() =>
                  setStatusFilter((prev) => (prev === status ? "" : status))
                }
              >
                <CardContent className="py-4">
                  <div className="text-xs text-foreground-muted">
                    {STATUS_LABELS[status]}
                  </div>
                  <div className="mt-1 text-xl font-bold tabular-nums text-foreground">
                    {summary?.[status] ?? 0}
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <HeartPulse className="h-4 w-4 text-accent" />
                Accounts by Health Score
              </CardTitle>
              {statusFilter && (
                <button
                  onClick={() => setStatusFilter("")}
                  className="text-xs text-foreground-muted hover:text-foreground"
                >
                  Clear filter
                </button>
              )}
            </CardHeader>
            <CardContent>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border text-left text-xs font-medium text-foreground-muted">
                      <th className="pb-2 pr-3">Account</th>
                      <th className="pb-2 pr-3">Status</th>
                      <th className="pb-2 pr-3 text-right">Health Score</th>
                      <th className="pb-2 pr-3 text-right">Starting ARR</th>
                      <th className="pb-2 pr-3 text-right">Current ARR</th>
                      <th className="pb-2 text-right">ARR Change</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredAccounts.map((account: AccountHealthRow) => (
                      <tr
                        key={account.accountId}
                        className="border-b border-border-subtle hover:bg-surface-hover"
                      >
                        <td className="py-2 pr-3 text-foreground">
                          {account.accountName}
                        </td>
                        <td className="py-2 pr-3">
                          <Badge variant={STATUS_BADGE_VARIANT[account.status]}>
                            {STATUS_LABELS[account.status]}
                          </Badge>
                        </td>
                        <td
                          className={`py-2 pr-3 text-right font-semibold tabular-nums ${healthScoreColor(
                            account.healthScore
                          )}`}
                        >
                          {account.healthScore}
                        </td>
                        <td className="py-2 pr-3 text-right tabular-nums text-foreground-secondary">
                          {formatCurrency(account.startingArr)}
                        </td>
                        <td className="py-2 pr-3 text-right tabular-nums text-foreground-secondary">
                          {formatCurrency(account.currentArr)}
                        </td>
                        <td
                          className={`py-2 text-right tabular-nums ${
                            account.arrDelta > 0
                              ? "text-success"
                              : account.arrDelta < 0
                                ? "text-danger"
                                : "text-foreground-muted"
                          }`}
                        >
                          {account.arrDelta > 0 ? "+" : ""}
                          {formatCurrency(account.arrDelta)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {filteredAccounts.length === 0 && (
                  <div className="py-8 text-center text-sm text-foreground-muted">
                    No accounts match this filter
                  </div>
                )}
              </div>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
