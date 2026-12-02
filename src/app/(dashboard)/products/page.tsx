"use client";

import { useMemo } from "react";
import { useCrmQuery } from "@/hooks/use-crm-query";
import { Card, CardContent } from "@/components/ui/card";
import { MetricCard } from "@/components/charts/metric-card";
import { DataTable } from "@/components/charts/data-table";
import { EmptyState } from "@/components/empty-state";
import { Package, DollarSign, Hash } from "lucide-react";
import { formatBillingPeriod as formatBillingLabel } from "@/lib/rev-rec/engine";

function formatCurrency(n: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(n);
}

export default function ProductsPage() {
  const { data, loading, error } = useCrmQuery("products", {
    fields: "name,price,hs_sku,description,hs_recurring_billing_period,createdate",
  });

  // Strip metadata fields so DataTable only shows product properties
  const tableData = useMemo(() => {
    if (!data) return [];
    const metaKeys = new Set(["id", "hubspot_id", "first_synced_at", "last_modified_at"]);
    return data.map((row) => {
      const clean: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(row)) {
        if (!metaKeys.has(k)) clean[k] = v;
      }
      return clean;
    });
  }, [data]);

  // Compute metrics from fetched data
  const metrics = useMemo(() => {
    if (!data || data.length === 0) {
      return { total: 0, billingPeriodCounts: {} as Record<string, number> };
    }

    const billingPeriodCounts: Record<string, number> = {};
    for (const row of data) {
      const rawPeriod = row.hs_recurring_billing_period
        ? String(row.hs_recurring_billing_period)
        : null;
      const period = formatBillingLabel(rawPeriod);
      billingPeriodCounts[period] = (billingPeriodCounts[period] || 0) + 1;
    }

    return { total: data.length, billingPeriodCounts };
  }, [data]);

  // Table columns
  const tableColumns = useMemo(
    () => [
      { field: "name", headerName: "Name", width: 250 },
      {
        field: "price",
        headerName: "Price",
        width: 140,
        valueFormatter: (params: { value: unknown }) =>
          params.value != null ? formatCurrency(Number(params.value)) : "-",
      },
      { field: "hs_sku", headerName: "SKU", width: 140 },
      {
        field: "hs_recurring_billing_period",
        headerName: "Billing Period",
        width: 150,
        valueFormatter: (params: { value: unknown }) =>
          formatBillingLabel(params.value ? String(params.value) : null),
      },
      { field: "description", headerName: "Description", width: 300 },
      { field: "createdate", headerName: "Created Date", width: 160 },
    ],
    []
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground">Products</h1>
        <p className="text-sm text-foreground-secondary">
          Product catalog synced from HubSpot
        </p>
      </div>

      {/* Metric Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <MetricCard
          title="Total Products"
          value={metrics.total.toLocaleString()}
          icon={<Package className="h-4 w-4 text-accent" />}
          loading={loading}
        />
        {Object.entries(metrics.billingPeriodCounts).map(([period, count]) => (
          <MetricCard
            key={period}
            title={period}
            value={String(count)}
            icon={
              period === "One-time" ? (
                <DollarSign className="h-4 w-4 text-accent" />
              ) : (
                <Hash className="h-4 w-4 text-accent" />
              )
            }
            loading={loading}
          />
        ))}
      </div>

      {/* Error state */}
      {error && (
        <Card className="border-danger bg-danger-muted/50">
          <CardContent className="py-4">
            <p className="text-sm text-danger">
              Failed to load products: {error}
            </p>
          </CardContent>
        </Card>
      )}

      {/* Loading state */}
      {loading ? (
        <Card>
          <CardContent className="flex items-center justify-center py-16">
            <div className="animate-pulse text-sm text-foreground-muted">
              Loading products...
            </div>
          </CardContent>
        </Card>
      ) : data.length === 0 ? (
        <EmptyState
          title="No products found"
          description="Sync your HubSpot products to see them here."
          icon={<Package className="h-7 w-7 text-foreground-muted" />}
        />
      ) : (
        <Card>
          <CardContent className="p-4">
            <DataTable
              data={tableData}
              columns={tableColumns}
              height={600}
              loading={loading}
              pageSize={50}
            />
          </CardContent>
        </Card>
      )}
    </div>
  );
}
