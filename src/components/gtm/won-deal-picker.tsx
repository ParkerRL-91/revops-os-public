"use client";

import { useEffect, useMemo, useState } from "react";
import { Input } from "@/components/ui/input";
import { fetchJson } from "@/lib/fetch-json";
import { formatMoney } from "@/lib/format";
import type { WonDealOption } from "@/lib/gtm/plays/seed";

interface WonDealPickerProps {
  selectedIds: ReadonlySet<string>;
  onToggle: (hubspotId: string) => void;
}

/**
 * Lets the reader choose seed deals by company and deal name instead of copying deal ids out of
 * HubSpot. Selection is owned by the builder; this only renders and toggles.
 */
export function WonDealPicker({ selectedIds, onToggle }: WonDealPickerProps) {
  const [deals, setDeals] = useState<WonDealOption[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  useEffect(() => {
    let cancelled = false;
    fetchJson<{ deals: WonDealOption[] }>("/api/gtm/plays/won-deals")
      .then((body) => {
        if (!cancelled) setDeals(body.deals);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : "Could not load won deals");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const visible = useMemo(() => {
    if (!deals) return [];
    const q = query.trim().toLowerCase();
    if (!q) return deals;
    return deals.filter((d) => `${d.companyName ?? ""} ${d.name ?? ""}`.toLowerCase().includes(q));
  }, [deals, query]);

  if (error) {
    return (
      <p role="alert" className="text-xs text-danger">
        Could not load your won deals ({error}). You can still paste deal IDs below.
      </p>
    );
  }
  if (!deals) return <p className="text-xs text-foreground-muted">Loading your won deals…</p>;
  if (deals.length === 0) {
    return <p className="text-xs text-foreground-secondary">No closed-won deals are synced yet, so there is nothing to seed from.</p>;
  }

  return (
    <div className="space-y-2">
      <Input
        aria-label="Search won deals"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search by company or deal name"
      />
      <ul className="max-h-64 divide-y divide-border overflow-y-auto rounded-md border border-border">
        {visible.map((deal) => {
          const id = `won-${deal.hubspotId}`;
          return (
            <li key={deal.hubspotId}>
              <label htmlFor={id} className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm hover:bg-background-tertiary">
                <input
                  id={id}
                  type="checkbox"
                  checked={selectedIds.has(deal.hubspotId)}
                  onChange={() => onToggle(deal.hubspotId)}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-foreground">
                    {deal.companyName ?? "No associated company"}
                  </span>
                  <span className="block truncate text-xs text-foreground-secondary">{deal.name ?? deal.hubspotId}</span>
                </span>
                <span className="shrink-0 text-right text-xs text-foreground-secondary">
                  {deal.amount !== null && <span className="block">{formatMoney(deal.amount, deal.currency)}</span>}
                  {deal.closeDate && <span className="block">Won {deal.closeDate}</span>}
                </span>
              </label>
            </li>
          );
        })}
        {visible.length === 0 && <li className="px-3 py-2 text-xs text-foreground-secondary">No won deal matches that search.</li>}
      </ul>
      <p className="text-xs text-foreground-secondary">
        {selectedIds.size} selected of {deals.length} won deals.
      </p>
    </div>
  );
}
