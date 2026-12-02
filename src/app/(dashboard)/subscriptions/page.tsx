"use client";

import { useState, useEffect, useMemo, useCallback } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { MetricCard } from "@/components/charts/metric-card";
import { DataTable } from "@/components/charts/data-table";
import { EmptyState } from "@/components/empty-state";
import { fetchJson } from "@/lib/fetch-json";
import {
  Building2,
  DollarSign,
  TrendingUp,
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Clock,
  Users,
  BarChart3,
  RefreshCw,
} from "lucide-react";
import { RenewalPreviewPanel } from "@/components/renewals/renewal-preview-panel";

function formatCurrency(n: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(n);
}

function formatDate(d: string | Date | null): string {
  if (!d) return "-";
  return new Date(d).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

interface LineItemMrr {
  hubspotId: string;
  name: string;
  amount: number;
  billingPeriod: string | null;
  mrr: number;
  isRecurring: boolean;
}

interface DealSubscription {
  dealId: string;
  dealName: string;
  companyName: string | null;
  closeDate: string;
  endDate: string;
  termMonths: number;
  totalMrr: number;
  totalArr: number;
  oneTimeRevenue: number;
  isActive: boolean;
  isRenewingSoon: boolean;
  status: string;
  lineItems: LineItemMrr[];
}

interface CompanySubscription {
  companyId: string | null;
  companyName: string;
  totalMrr: number;
  totalArr: number;
  totalOneTime: number;
  activeDeals: number;
  expiredDeals: number;
  deals: DealSubscription[];
}

interface SubscriptionSummary {
  totalMrr: number;
  totalArr: number;
  totalOneTime: number;
  activeSubscriptions: number;
  expiredSubscriptions: number;
  renewingSoon: number;
  companies: CompanySubscription[];
  deals: DealSubscription[];
}

interface NrrMetrics {
  nrr: number | null;   // Net Revenue Retention % (industry formula)
  grr: number | null;   // Gross Revenue Retention % (never > 100%)
}

export default function SubscriptionsPage() {
  const [data, setData] = useState<SubscriptionSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showExpired, setShowExpired] = useState(false);
  const [expandedCompanies, setExpandedCompanies] = useState<Set<string>>(new Set());
  const [expandedDeals, setExpandedDeals] = useState<Set<string>>(new Set());
  const [renewingDealId, setRenewingDealId] = useState<string | null>(null);
  const [renewingDealName, setRenewingDealName] = useState<string | undefined>(undefined);
  const [nrrMetrics, setNrrMetrics] = useState<NrrMetrics>({ nrr: null, grr: null });
  const [nrrError, setNrrError] = useState(false);

  const fetchData = useCallback(() => {
    setLoading(true);
    setError(null);
    fetch("/api/subscriptions/arr")
      .then((r) => r.json())
      .then((d) => {
        if (d.error) {
          setError(d.error);
        } else {
          setData(d);
        }
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, []);

  // Compute trailing-12-month NRR and GRR from ARR movement data.
  // NRR = (BeginARR + Expansion - Churn - Contraction) / BeginARR × 100
  // GRR = (BeginARR - Churn - Contraction) / BeginARR × 100  (capped at 100%)
  useEffect(() => {
    fetchJson<{ months?: Array<{ endingArr: number; netChange: number; expansion: number; churn: number; contraction: number }> }>("/api/analytics/arr-movement?months=12")
      .then((d) => {
        const months: Array<{
          endingArr: number;
          netChange: number;
          expansion: number;
          churn: number;
          contraction: number;
        }> = d.months ?? [];
        if (months.length === 0) return;

        // beginningArr = ARR before the 12-month window
        const first = months[0];
        const beginningArr = first.endingArr - first.netChange;
        if (beginningArr <= 0) return;

        const totalExpansion = months.reduce((s, m) => s + m.expansion, 0);
        const totalChurn = months.reduce((s, m) => s + m.churn, 0);
        const totalContraction = months.reduce((s, m) => s + m.contraction, 0);

        const nrr = Math.round(
          ((beginningArr + totalExpansion - totalChurn - totalContraction) / beginningArr) * 100
        );
        const grr = Math.min(
          100,
          Math.round(((beginningArr - totalChurn - totalContraction) / beginningArr) * 100)
        );
        setNrrMetrics({ nrr, grr });
      })
      .catch(() => setNrrError(true));
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const toggleCompany = (key: string, dealIds: string[]) => {
    setExpandedCompanies((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
        // auto-expand all deals under this company so products are immediately visible
        setExpandedDeals((d) => {
          const nd = new Set(d);
          for (const id of dealIds) nd.add(id);
          return nd;
        });
      }
      return next;
    });
  };

  const toggleDeal = (dealId: string) => {
    setExpandedDeals((prev) => {
      const next = new Set(prev);
      if (next.has(dealId)) next.delete(dealId);
      else next.add(dealId);
      return next;
    });
  };

  // Filter companies based on showExpired toggle
  const filteredCompanies = useMemo(() => {
    if (!data?.companies) return [];
    if (showExpired) return data.companies;
    return data.companies.filter((c) => c.activeDeals > 0);
  }, [data, showExpired]);

  // Renewing soon deals
  const renewingSoonDeals = useMemo(() => {
    if (!data?.deals) return [];
    return data.deals
      .filter((d) => d.isRenewingSoon)
      .sort((a, b) => new Date(a.endDate).getTime() - new Date(b.endDate).getTime());
  }, [data]);

  // Renewing soon table columns
  const renewingSoonColumns = useMemo(
    () => [
      { field: "dealName", headerName: "Deal", width: 240 },
      { field: "companyName", headerName: "Company", width: 180 },
      {
        field: "totalMrr",
        headerName: "MRR",
        width: 120,
        valueFormatter: (p: { value: unknown }) =>
          p.value != null ? formatCurrency(Number(p.value)) : "-",
      },
      {
        field: "endDate",
        headerName: "Ends",
        width: 130,
        valueFormatter: (p: { value: unknown }) =>
          p.value ? formatDate(String(p.value)) : "-",
      },
      {
        field: "daysLeft",
        headerName: "Days Left",
        width: 100,
      },
    ],
    []
  );

  const renewingSoonData = useMemo(
    () =>
      renewingSoonDeals.map((d) => ({
        ...d,
        companyName: d.companyName || "-",
        daysLeft: Math.max(
          0,
          Math.ceil(
            (new Date(d.endDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24)
          )
        ),
      })),
    [renewingSoonDeals]
  );

  if (loading) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Subscriptions</h1>
          <p className="text-sm text-foreground-secondary">Active subscription tracking with MRR/ARR metrics</p>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
          {[...Array(5)].map((_, i) => (
            <MetricCard key={i} title="" value="" loading />
          ))}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Subscriptions</h1>
        </div>
        <Card>
          <CardContent className="flex items-center justify-center py-16">
            <p className="text-sm text-danger">Error: {error}</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (!data || (data.activeSubscriptions === 0 && data.expiredSubscriptions === 0)) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Subscriptions</h1>
          <p className="text-sm text-foreground-secondary">Active subscription tracking with MRR/ARR metrics</p>
        </div>
        <EmptyState
          title="No subscription data yet"
          description="Subscriptions and recurring revenue metrics are derived from closed-won deals that carry recurring line items. Connect HubSpot and sync so those deals and their line items are available."
          icon={<Building2 className="h-7 w-7 text-foreground-muted" />}
          actionLabel="Go to integrations"
          actionHref="/settings#integrations"
        />
      </div>
    );
  }

  const churnRate =
    data.activeSubscriptions + data.expiredSubscriptions > 0
      ? Math.round(
          (data.expiredSubscriptions /
            (data.activeSubscriptions + data.expiredSubscriptions)) *
            100
        )
      : 0;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground">Subscriptions</h1>
        <p className="text-sm text-foreground-secondary">
          Active subscription tracking with MRR/ARR metrics
        </p>
      </div>

      {/* KPI Cards — MRR is largest/first (industry standard) */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <MetricCard
          title="Monthly Recurring Revenue"
          value={formatCurrency(data.totalMrr)}
          icon={<DollarSign className="h-4 w-4 text-accent" />}
        />
        <MetricCard
          title="Annual Recurring Revenue"
          value={formatCurrency(data.totalArr)}
          icon={<TrendingUp className="h-4 w-4 text-accent" />}
        />
        <MetricCard
          title="Active Subscriptions"
          value={data.activeSubscriptions.toLocaleString()}
          icon={<Users className="h-4 w-4 text-accent" />}
        />
        {/* NRR: (BeginARR + Expansion - Churn - Contraction) / BeginARR × 100 — trailing 12 months */}
        <MetricCard
          title="Net Revenue Retention"
          value={nrrMetrics.nrr !== null ? `${nrrMetrics.nrr}%` : nrrError ? "Unavailable" : "N/A"}
          icon={<TrendingUp className="h-4 w-4 text-accent" />}
        />
        {/* GRR: (BeginARR - Churn - Contraction) / BeginARR × 100 — never exceeds 100% */}
        <MetricCard
          title="Gross Revenue Retention"
          value={nrrMetrics.grr !== null ? `${nrrMetrics.grr}%` : nrrError ? "Unavailable" : "N/A"}
          icon={<BarChart3 className="h-4 w-4 text-accent" />}
        />
        <MetricCard
          title="Renewing Soon"
          value={data.renewingSoon.toLocaleString()}
          icon={<Clock className="h-4 w-4 text-warning" />}
        />
      </div>

      {/* Renewing Soon Section (Market Gap — differentiator) */}
      {renewingSoonDeals.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm font-semibold text-warning">
              <AlertTriangle className="h-4 w-4" />
              Renewing Within 90 Days ({renewingSoonDeals.length})
            </CardTitle>
          </CardHeader>
          <CardContent>
            <DataTable
              data={renewingSoonData}
              columns={renewingSoonColumns}
              height={Math.min(200, renewingSoonDeals.length * 42 + 48)}
            />
          </CardContent>
        </Card>
      )}

      {/* Company-Grouped Subscription Table */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle className="text-sm font-semibold text-foreground-secondary">
              Subscriptions by Company
            </CardTitle>
            <label className="flex items-center gap-2 text-xs text-foreground-secondary">
              <input
                type="checkbox"
                checked={showExpired}
                onChange={(e) => setShowExpired(e.target.checked)}
                className="rounded border-border"
              />
              Show expired
            </label>
          </div>
        </CardHeader>
        <CardContent>
          {filteredCompanies.length === 0 ? (
            <p className="py-8 text-center text-sm text-foreground-muted">
              No subscriptions found.
            </p>
          ) : (
            <div className="divide-y divide-border-subtle">
              {filteredCompanies.map((company) => {
                const companyKey = company.companyId || company.companyName;
                const isExpanded = expandedCompanies.has(companyKey);

                return (
                  <div key={companyKey}>
                    {/* Company Row */}
                    <button
                      onClick={() => toggleCompany(companyKey, company.deals.map((d) => d.dealId))}
                      className="flex w-full items-center gap-3 px-3 py-3 text-left hover:bg-surface-hover transition-colors"
                    >
                      {isExpanded ? (
                        <ChevronDown className="h-4 w-4 text-foreground-muted flex-shrink-0" />
                      ) : (
                        <ChevronRight className="h-4 w-4 text-foreground-muted flex-shrink-0" />
                      )}
                      <div className="flex-1 min-w-0">
                        <span className="font-medium text-sm text-foreground">
                          {company.companyName}
                        </span>
                        <span className="ml-2 text-xs text-foreground-muted">
                          {company.activeDeals} active
                          {company.expiredDeals > 0 &&
                            `, ${company.expiredDeals} expired`}
                        </span>
                      </div>
                      <div className="flex items-center gap-6 text-sm">
                        <div className="text-right">
                          <div className="text-xs text-foreground-muted">MRR</div>
                          <div className="font-medium text-foreground">
                            {formatCurrency(company.totalMrr)}
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="text-xs text-foreground-muted">ARR</div>
                          <div className="font-medium text-foreground">
                            {formatCurrency(company.totalArr)}
                          </div>
                        </div>
                        {company.totalOneTime > 0 && (
                          <div className="text-right">
                            <div className="text-xs text-foreground-muted">One-Time</div>
                            <div className="font-medium text-foreground-secondary">
                              {formatCurrency(company.totalOneTime)}
                            </div>
                          </div>
                        )}
                      </div>
                    </button>

                    {/* Expanded: Deal rows */}
                    {isExpanded && (
                      <div className="ml-7 border-l border-border-subtle">
                        {company.deals
                          .filter((d) => showExpired || d.isActive)
                          .map((deal) => {
                            const dealExpanded = expandedDeals.has(deal.dealId);

                            return (
                              <div key={deal.dealId}>
                                <div className="flex w-full items-center gap-3 px-3 py-2 hover:bg-surface-hover/50 transition-colors">
                                  {/* Expand toggle */}
                                  <button
                                    onClick={() => toggleDeal(deal.dealId)}
                                    className="flex flex-1 items-center gap-3 text-left min-w-0"
                                  >
                                    {deal.lineItems.length > 0 ? (
                                      dealExpanded ? (
                                        <ChevronDown className="h-3 w-3 text-foreground-muted flex-shrink-0" />
                                      ) : (
                                        <ChevronRight className="h-3 w-3 text-foreground-muted flex-shrink-0" />
                                      )
                                    ) : (
                                      <ChevronRight className="h-3 w-3 text-foreground-muted flex-shrink-0 opacity-0" />
                                    )}
                                    <div className="flex-1 min-w-0">
                                      <span className="text-sm text-foreground-secondary">
                                        {deal.dealName}
                                      </span>
                                      <span
                                        className={`ml-2 inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
                                          deal.status === "renewing_soon"
                                            ? "bg-warning-muted text-warning"
                                            : deal.isActive
                                            ? "bg-success-muted text-success"
                                            : "bg-background-tertiary text-foreground-secondary"
                                        }`}
                                      >
                                        {deal.status === "renewing_soon"
                                          ? "Renewing Soon"
                                          : deal.isActive
                                          ? "Active"
                                          : "Expired"}
                                      </span>
                                    </div>
                                    <div className="flex items-center gap-4 text-xs text-foreground-secondary">
                                      <span>{formatDate(deal.closeDate)} → {formatDate(deal.endDate)}</span>
                                      <span>{deal.termMonths}mo</span>
                                      <span className="font-medium text-foreground-secondary w-20 text-right">
                                        {formatCurrency(deal.totalMrr)}/mo
                                      </span>
                                    </div>
                                  </button>
                                  {/* Renew button — only for renewing_soon or expired */}
                                  {(deal.status === "renewing_soon" || !deal.isActive) && (
                                    <button
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setRenewingDealId(deal.dealId);
                                        setRenewingDealName(deal.dealName);
                                      }}
                                      className="ml-2 flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1 text-xs font-medium text-foreground-secondary hover:bg-background-secondary hover:text-foreground transition-colors flex-shrink-0"
                                      title="Create renewal deal in HubSpot"
                                    >
                                      <RefreshCw size={11} />
                                      Renew
                                    </button>
                                  )}
                                </div>

                                {/* Expanded: Line item / product rows */}
                                {dealExpanded && (
                                  <div className="ml-6 mb-2 border-l border-border-subtle">
                                    <div className="grid grid-cols-[1fr_100px_80px_80px] gap-2 px-3 py-1 text-xs text-foreground-muted font-medium">
                                      <div>Line Item</div>
                                      <div className="text-right">Amount</div>
                                      <div className="text-right">Period</div>
                                      <div className="text-right">MRR</div>
                                    </div>
                                    {deal.lineItems.length > 0 ? (
                                      [...deal.lineItems].sort((a, b) => b.mrr - a.mrr).map((li) => (
                                        <div
                                          key={li.hubspotId}
                                          className="grid grid-cols-[1fr_100px_80px_80px] gap-2 px-3 py-1 text-xs hover:bg-surface-hover/50 transition-colors"
                                        >
                                          <div className="text-foreground-secondary truncate">
                                            {li.name}
                                          </div>
                                          <div className="text-right text-foreground-secondary">
                                            {li.amount > 0 ? formatCurrency(li.amount) : "—"}
                                          </div>
                                          <div className="text-right text-foreground-muted">
                                            {li.billingPeriod || "One-time"}
                                          </div>
                                          <div
                                            className={`text-right font-medium ${
                                              li.isRecurring
                                                ? "text-foreground-secondary"
                                                : "text-foreground-muted"
                                            }`}
                                          >
                                            {li.isRecurring
                                              ? formatCurrency(li.mrr)
                                              : "—"}
                                          </div>
                                        </div>
                                      ))
                                    ) : (
                                      <div className="grid grid-cols-[1fr_100px_80px_80px] gap-2 px-3 py-1.5 text-xs">
                                        <div className="text-foreground-muted truncate italic">
                                          {deal.dealName}
                                          <span className="ml-1.5 text-foreground-muted/50 not-italic">(deal total)</span>
                                        </div>
                                        <div className="text-right text-foreground-muted">
                                          {deal.totalArr > 0 ? formatCurrency(deal.totalArr) : "—"}
                                        </div>
                                        <div className="text-right text-foreground-muted">
                                          {deal.termMonths}mo
                                        </div>
                                        <div className="text-right font-medium text-foreground-secondary">
                                          {deal.totalMrr > 0 ? formatCurrency(deal.totalMrr) : "—"}
                                        </div>
                                      </div>
                                    )}
                                    {deal.oneTimeRevenue > 0 && (
                                      <div className="grid grid-cols-[1fr_100px_80px_80px] gap-2 px-3 py-1 text-xs border-t border-gray-50 mt-0.5">
                                        <div className="text-gray-400 italic">One-time revenue</div>
                                        <div className="text-right text-gray-400">{formatCurrency(deal.oneTimeRevenue)}</div>
                                        <div className="text-right text-gray-300">—</div>
                                        <div className="text-right text-gray-300">—</div>
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Renewal preview slide-over */}
      <RenewalPreviewPanel
        dealId={renewingDealId}
        dealName={renewingDealName}
        onClose={() => {
          setRenewingDealId(null);
          setRenewingDealName(undefined);
        }}
      />
    </div>
  );
}
