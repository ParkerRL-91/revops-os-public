"use client";

import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";

interface KanbanDeal {
  id: string;
  name: string;
  amount: number;
  owner?: string;
  daysInStage?: number;
}

interface KanbanColumn {
  stage: string;
  label: string;
  deals: KanbanDeal[];
  totalValue: number;
}

interface KanbanBoardProps {
  columns: KanbanColumn[];
  loading?: boolean;
}

function formatCurrency(n: number) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(n);
}

export function KanbanBoard({ columns, loading = false }: KanbanBoardProps) {
  if (loading) {
    return (
      <div className="flex gap-3 overflow-x-auto pb-4">
        {Array.from({ length: 5 }).map((_, i) => (
          <div
            key={i}
            className="min-w-[240px] animate-pulse rounded-lg border border-border bg-background-secondary p-3"
          >
            <div className="h-4 w-24 rounded bg-skeleton mb-3" />
            <div className="space-y-2">
              <div className="h-16 rounded bg-skeleton" />
              <div className="h-16 rounded bg-skeleton" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="flex gap-3 overflow-x-auto pb-4">
      {columns.map((col) => (
        <div
          key={col.stage}
          className="min-w-[240px] max-w-[280px] flex-shrink-0 rounded-lg border border-border bg-background-secondary/50"
        >
          <div className="flex items-center justify-between border-b border-border px-3 py-2.5">
            <div>
              <p className="text-xs font-semibold text-foreground-secondary">{col.label}</p>
              <p className="text-[10px] text-foreground-muted">
                {col.deals.length} deal{col.deals.length !== 1 ? "s" : ""}
              </p>
            </div>
            <Badge variant="secondary" className="text-[10px]">
              {formatCurrency(col.totalValue)}
            </Badge>
          </div>
          <div className="space-y-2 p-2 max-h-[500px] overflow-y-auto">
            {col.deals.length === 0 ? (
              <p className="text-center text-[10px] text-foreground-muted py-4">
                No deals
              </p>
            ) : (
              col.deals.map((deal) => (
                <Card key={deal.id} className="p-2.5">
                  <p className="text-xs font-medium text-foreground truncate">
                    {deal.name}
                  </p>
                  <p className="text-xs font-semibold text-accent mt-0.5">
                    {formatCurrency(deal.amount)}
                  </p>
                  <div className="flex items-center justify-between mt-1">
                    {deal.owner && (
                      <span className="text-[10px] text-foreground-muted truncate">
                        {deal.owner}
                      </span>
                    )}
                    {deal.daysInStage !== undefined && (
                      <span
                        className={`text-[10px] ${
                          deal.daysInStage > 30
                            ? "text-danger"
                            : deal.daysInStage > 14
                            ? "text-warning"
                            : "text-foreground-muted"
                        }`}
                      >
                        {deal.daysInStage}d
                      </span>
                    )}
                  </div>
                </Card>
              ))
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
