"use client";

import { useEffect, useRef, useState } from "react";
import { X, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fetchHubId, hubspotDealUrl } from "@/lib/hubspot-links";

export interface DrillDeal {
  hubspotId?: string;
  dealName: string;
  amount: number;
  stage?: string;
  closeDate?: string | null;
  owner?: string;
  flags?: string[];
  daysInStage?: number;
  /** e.g. "47d (team avg: 18d — 2.6× slower)" — shown in "Time in Stage" column */
  timeInStageLabel?: string;
}

interface DealDrawerProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  deals: DrillDeal[];
  loading?: boolean;
  resolveStage?: (id: string) => string;
  resolveOwner?: (id: string) => string;
  formatCurrency?: (n: number) => string;
}

const defaultFmt = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);

export function DealDrawer({
  open,
  onClose,
  title,
  subtitle,
  deals,
  loading = false,
  resolveStage,
  resolveOwner,
  formatCurrency = defaultFmt,
}: DealDrawerProps) {
  const panelRef = useRef<HTMLDivElement>(null);

  // HubSpot portal ID for deep links; link is hidden until it resolves.
  const [hubId, setHubId] = useState<string | null>(null);
  useEffect(() => {
    if (open) fetchHubId().then(setHubId);
  }, [open]);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [open, onClose]);

  // Prevent body scroll when open
  useEffect(() => {
    if (open) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
    }
    return () => { document.body.style.overflow = ""; };
  }, [open]);

  if (!open) return null;

  const total = deals.reduce((s, d) => s + d.amount, 0);

  return (
    <>
      {/* Backdrop */}
      <div
        className="fixed inset-0 z-40 bg-black/40 backdrop-blur-sm transition-opacity"
        onClick={onClose}
      />

      {/* Drawer panel */}
      <div
        ref={panelRef}
        className="fixed right-0 top-0 z-50 flex h-full w-full max-w-lg flex-col border-l border-border bg-surface shadow-xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <div>
            <h2 className="text-sm font-semibold text-foreground">{title}</h2>
            {subtitle && <p className="text-xs text-foreground-secondary mt-0.5">{subtitle}</p>}
          </div>
          <Button variant="ghost" size="sm" onClick={onClose} className="h-7 w-7 p-0">
            <X className="h-4 w-4" />
          </Button>
        </div>

        {/* Summary bar */}
        <div className="flex items-center gap-4 border-b border-border bg-background-secondary px-5 py-2.5">
          <span className="text-xs text-foreground-secondary">
            {deals.length} deal{deals.length !== 1 ? "s" : ""}
          </span>
          <span className="text-xs font-medium text-foreground">
            Total: {formatCurrency(total)}
          </span>
        </div>

        {/* Deal list */}
        <div className="flex-1 overflow-y-auto">
          {loading ? (
            <div className="flex items-center justify-center py-16">
              <div className="animate-pulse text-sm text-foreground-muted">Loading deals...</div>
            </div>
          ) : deals.length === 0 ? (
            <div className="flex items-center justify-center py-16">
              <p className="text-sm text-foreground-muted">No deals found</p>
            </div>
          ) : (
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-surface">
                <tr className="border-b border-border text-left text-xs text-foreground-secondary">
                  <th className="px-5 py-2 font-medium">Deal</th>
                  <th className="px-3 py-2 font-medium text-right">Amount</th>
                  <th className="px-3 py-2 font-medium">Stage</th>
                  {deals.some((d) => d.owner) && <th className="px-3 py-2 font-medium">Owner</th>}
                  {deals.some((d) => d.flags?.length) && <th className="px-3 py-2 font-medium">Flags</th>}
                  {deals.some((d) => d.timeInStageLabel) && <th className="px-3 py-2 font-medium">Time in Stage</th>}
                  <th className="px-3 py-2 font-medium">Close Date</th>
                </tr>
              </thead>
              <tbody>
                {deals.map((deal, i) => (
                  <tr
                    key={deal.hubspotId || i}
                    className="border-b border-border/50 hover:bg-surface-hover"
                  >
                    <td className="px-5 py-2.5">
                      <div className="flex items-center gap-1.5">
                        <span className="font-medium text-foreground truncate max-w-[200px]">
                          {deal.dealName || "Untitled"}
                        </span>
                        {hubId && deal.hubspotId && (
                          <a
                            href={hubspotDealUrl(hubId, deal.hubspotId)}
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
                    <td className="px-3 py-2.5 text-right text-foreground-secondary whitespace-nowrap">
                      {formatCurrency(deal.amount)}
                    </td>
                    <td className="px-3 py-2.5 text-foreground-secondary text-xs">
                      {resolveStage && deal.stage ? resolveStage(deal.stage) : deal.stage || "—"}
                    </td>
                    {deals.some((d) => d.owner) && (
                      <td className="px-3 py-2.5 text-foreground-secondary text-xs">
                        {resolveOwner && deal.owner ? resolveOwner(deal.owner) : deal.owner || "—"}
                      </td>
                    )}
                    {deals.some((d) => d.flags?.length) && (
                      <td className="px-3 py-2.5">
                        <div className="flex gap-1 flex-wrap">
                          {deal.flags?.map((f) => (
                            <span
                              key={f}
                              className={`inline-flex rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                                f === "stale"
                                  ? "bg-warning/10 text-warning"
                                  : f === "slipped"
                                  ? "bg-error/10 text-error"
                                  : "bg-foreground-muted/10 text-foreground-muted"
                              }`}
                            >
                              {f}
                            </span>
                          ))}
                        </div>
                      </td>
                    )}
                    {deals.some((d) => d.timeInStageLabel) && (
                      <td className="px-3 py-2.5 text-xs">
                        {deal.timeInStageLabel ? (
                          <span className="text-amber-600 dark:text-amber-400 font-medium">{deal.timeInStageLabel}</span>
                        ) : "—"}
                      </td>
                    )}
                    <td className="px-3 py-2.5 text-foreground-secondary text-xs whitespace-nowrap">
                      {deal.closeDate
                        ? new Date(deal.closeDate).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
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
