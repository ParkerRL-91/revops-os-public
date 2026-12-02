"use client";

import { useState, useEffect } from "react";
import { X, RefreshCw, Check, AlertCircle, ExternalLink, Loader2 } from "lucide-react";
import type { RenewalProposal } from "@/lib/renewals/types";

interface RenewalPreviewPanelProps {
  dealId: string | null;
  dealName?: string;
  onClose: () => void;
}

function formatCurrency(n: number | string): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(Number(n));
}

function formatDate(d: string | null | undefined): string {
  if (!d) return "—";
  return new Date(d).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function RenewalPreviewPanel({
  dealId,
  dealName,
  onClose,
}: RenewalPreviewPanelProps) {
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [proposal, setProposal] = useState<RenewalProposal | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [successDealId, setSuccessDealId] = useState<string | null>(null);

  // Editable fields
  const [dealName_, setDealName] = useState("");
  const [closeDate, setCloseDate] = useState("");
  const [amount, setAmount] = useState("");

  // Fetch proposal when panel opens
  useEffect(() => {
    if (!dealId) return;
    setLoading(true);
    setError(null);
    setProposal(null);
    setSuccessDealId(null);

    fetch(`/api/renewals/preview?dealId=${encodeURIComponent(dealId)}`)
      .then((r) => r.json())
      .then((data) => {
        if (data.error) {
          setError(data.error);
          return;
        }
        const p: RenewalProposal = data.proposal;
        setProposal(p);
        setDealName(p.renewalDeal.dealname);
        setCloseDate(p.renewalDeal.closedate);
        setAmount(p.renewalDeal.amount);
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [dealId]);

  async function handleConfirm() {
    if (!proposal) return;
    setCreating(true);
    setError(null);

    // Build the updated proposal with edited fields
    const updatedProposal: RenewalProposal = {
      ...proposal,
      renewalDeal: {
        ...proposal.renewalDeal,
        dealname: dealName_,
        closedate: closeDate,
        amount,
      },
    };

    try {
      const res = await fetch("/api/renewals/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ proposal: updatedProposal }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        setError(data.error || "Failed to create renewal");
        return;
      }
      setSuccessDealId(data.renewalDealId);
      // Auto-close after 3s
      setTimeout(onClose, 3000);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unknown error");
    } finally {
      setCreating(false);
    }
  }

  const isOpen = !!dealId;

  return (
    <>
      {/* Backdrop */}
      {isOpen && (
        <div
          className="fixed inset-0 z-40 bg-overlay/60 backdrop-blur-sm"
          onClick={onClose}
        />
      )}

      {/* Slide-over panel */}
      <div
        className={`fixed inset-y-0 right-0 z-50 flex w-full max-w-xl flex-col bg-background shadow-xl transition-transform duration-300 ${
          isOpen ? "translate-x-0" : "translate-x-full"
        }`}
        role="dialog"
        aria-modal="true"
        aria-label="Renewal Preview"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border px-6 py-4">
          <div>
            <h2 className="text-base font-semibold text-foreground">Renewal Preview</h2>
            {dealName && (
              <p className="mt-0.5 text-xs text-foreground-muted truncate max-w-xs">{dealName}</p>
            )}
          </div>
          <button
            onClick={onClose}
            className="rounded-md p-1.5 text-foreground-muted hover:bg-background-secondary"
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {/* Loading */}
          {loading && (
            <div className="flex items-center justify-center py-16">
              <Loader2 className="h-6 w-6 animate-spin text-foreground-muted" />
              <span className="ml-3 text-sm text-foreground-muted">Loading proposal…</span>
            </div>
          )}

          {/* Error */}
          {error && (
            <div className="flex items-start gap-3 rounded-lg border border-red-500/30 bg-red-500/10 p-4">
              <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0 text-red-400" />
              <p className="text-sm text-red-400">{error}</p>
            </div>
          )}

          {/* Success */}
          {successDealId && (
            <div className="flex items-start gap-3 rounded-lg border border-green-500/30 bg-green-500/10 p-4">
              <Check className="mt-0.5 h-4 w-4 flex-shrink-0 text-green-400" />
              <div>
                <p className="text-sm font-medium text-green-400">Renewal created successfully</p>
                <p className="mt-1 text-xs text-foreground-muted">
                  HubSpot Deal ID: {successDealId}
                </p>
                <p className="mt-0.5 text-xs text-foreground-muted">Closing in 3 seconds…</p>
              </div>
            </div>
          )}

          {/* Proposal content */}
          {proposal && !successDealId && (
            <>
              {/* Original deal summary */}
              <section>
                <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-foreground-muted">
                  Original Deal
                </h3>
                <div className="rounded-lg border border-border bg-background-secondary p-4 space-y-2">
                  <div className="flex justify-between text-sm">
                    <span className="text-foreground-muted">Deal name</span>
                    <span className="font-medium text-foreground">{proposal.originalDeal.dealName}</span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-foreground-muted">Billing period</span>
                    <span className="font-medium text-foreground">
                      {formatDate(proposal.originalDeal.billingStartDate)} →{" "}
                      {formatDate(proposal.originalDeal.endDate)}
                    </span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-foreground-muted">Term</span>
                    <span className="font-medium text-foreground">
                      {proposal.originalDeal.termMonths} months
                    </span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-foreground-muted">Amount</span>
                    <span className="font-medium text-foreground">
                      {formatCurrency(proposal.originalDeal.amount)}
                    </span>
                  </div>
                </div>
              </section>

              {/* Renewal deal — editable */}
              <section>
                <div className="mb-3 flex items-center gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-foreground-muted">
                    Renewal Deal
                  </h3>
                  <span className="rounded-full bg-accent/20 px-2 py-0.5 text-xs font-medium text-accent">
                    Renewal {proposal.renewalNumber}
                  </span>
                </div>
                <div className="rounded-lg border border-border bg-background p-4 space-y-4">
                  <div>
                    <label className="mb-1 block text-xs text-foreground-muted">Deal name</label>
                    <input
                      type="text"
                      value={dealName_}
                      onChange={(e) => setDealName(e.target.value)}
                      className="w-full rounded-lg border border-border bg-background-secondary px-3 py-2 text-sm text-foreground focus:border-accent focus:outline-none"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="mb-1 block text-xs text-foreground-muted">
                        Close date (renewal start)
                      </label>
                      <input
                        type="date"
                        value={closeDate}
                        onChange={(e) => setCloseDate(e.target.value)}
                        className="w-full rounded-lg border border-border bg-background-secondary px-3 py-2 text-sm text-foreground focus:border-accent focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs text-foreground-muted">
                        Amount ({proposal.renewalDeal.deal_currency_code})
                      </label>
                      <input
                        type="number"
                        value={amount}
                        onChange={(e) => setAmount(e.target.value)}
                        className="w-full rounded-lg border border-border bg-background-secondary px-3 py-2 text-sm text-foreground focus:border-accent focus:outline-none"
                      />
                    </div>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-foreground-muted">Billing start</span>
                    <span className="font-medium text-foreground">
                      {formatDate(proposal.renewalBillingStart)}
                    </span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-foreground-muted">Renewal end</span>
                    <span className="font-medium text-foreground">
                      {formatDate(proposal.renewalEndDate)}
                    </span>
                  </div>
                </div>
              </section>

              {/* Line items */}
              {proposal.renewalLineItems.length > 0 && (
                <section>
                  <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-foreground-muted">
                    Line Items ({proposal.renewalLineItems.length})
                  </h3>
                  <div className="divide-y divide-border rounded-lg border border-border overflow-hidden">
                    {proposal.renewalLineItems.map((li, idx) => (
                      <div key={idx} className="flex items-center justify-between bg-background-secondary px-4 py-3">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium text-foreground">{li.name}</p>
                          {li.hs_recurring_billing_period && (
                            <p className="text-xs text-foreground-muted">
                              {li.hs_recurring_billing_period} · qty {li.quantity}
                            </p>
                          )}
                        </div>
                        <span className="ml-4 text-sm font-medium text-foreground">
                          {formatCurrency(li.amount)}
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {proposal.renewalLineItems.length === 0 && (
                <p className="rounded-lg border border-border bg-background-secondary px-4 py-3 text-sm text-foreground-muted">
                  No line items on this deal.
                </p>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        {proposal && !successDealId && (
          <div className="flex items-center justify-end gap-3 border-t border-border px-6 py-4">
            <button
              onClick={onClose}
              disabled={creating}
              className="rounded-lg border border-border px-4 py-2 text-sm text-foreground-muted hover:bg-background-secondary disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              onClick={handleConfirm}
              disabled={creating || !dealName_}
              className="flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent/90 disabled:opacity-50"
            >
              {creating ? (
                <>
                  <Loader2 size={14} className="animate-spin" />
                  Creating in HubSpot…
                </>
              ) : (
                <>
                  <ExternalLink size={14} />
                  Confirm &amp; Create in HubSpot
                </>
              )}
            </button>
          </div>
        )}
      </div>
    </>
  );
}
