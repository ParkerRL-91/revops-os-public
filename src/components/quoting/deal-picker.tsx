'use client';

/**
 * Reusable HubSpot deal picker, extracted from the home page's deal
 * search. Loads the rep's recent deals on mount so the common case
 * needs zero typing, then searches HubSpot as the rep types (debounced). A raw
 * numeric id pasted into the box still resolves directly. When HubSpot is not
 * connected the card explains the connection must be set up.
 *
 * Presentation is variant-agnostic: the caller decides what selecting a deal
 * does. Pass `buildHref` to render each result as a link (the home page's "Build
 * a quote" behavior), or `onSelect` to receive the chosen deal (the settings
 * dry-run, which runs the rules against it). Passing both is supported — the link
 * is rendered and onSelect fires on click.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Search } from 'lucide-react';
import { quotingDealsApi } from '@/lib/quoting/client';
import type { QuotingDealSearchResult } from '@/lib/quoting/client';

function formatAmount(amount: number, currency: string | null): string {
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: currency || 'USD',
      maximumFractionDigits: 0,
    }).format(amount);
  } catch {
    return `${currency ?? ''} ${Math.round(amount)}`.trim();
  }
}

function formatCloseDate(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export interface DealPickerProps {
  /** Called when a deal result is chosen (the dry-run's select-then-run flow). */
  onSelect?: (deal: QuotingDealSearchResult) => void;
  /** When set, each result renders as a link to this href (the home page flow). */
  buildHref?: (deal: QuotingDealSearchResult) => string;
  /** Label for the per-result action button/link. */
  actionLabel?: string;
  placeholder?: string;
  autoFocus?: boolean;
  inputTestId?: string;
}

export function DealPicker({
  onSelect,
  buildHref,
  actionLabel = 'Build a quote',
  placeholder = 'Search synced deals by name',
  autoFocus = false,
  inputTestId = 'deal-search-input',
}: DealPickerProps) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<QuotingDealSearchResult[]>([]);
  const [configured, setConfigured] = useState(true);
  const [unmapped, setUnmapped] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);

  const run = useCallback((q: string) => {
    const id = ++requestId.current;
    setLoading(true);
    setError(null);
    quotingDealsApi
      .search(q)
      .then((data) => {
        if (id !== requestId.current) return; // a newer query superseded this one
        setResults(data.results);
        setConfigured(data.configured);
        setUnmapped(data.reason === 'unmapped');
      })
      .catch((err) => {
        if (id !== requestId.current) return;
        setError(err instanceof Error ? err.message : 'Could not search deals.');
        setResults([]);
      })
      .finally(() => {
        if (id === requestId.current) setLoading(false);
      });
  }, []);

  useEffect(() => {
    const handle = setTimeout(() => run(query), query.trim() ? 250 : 0);
    return () => clearTimeout(handle);
  }, [query, run]);

  const showingRecent = !query.trim();

  return (
    <div data-testid="deal-picker">
      <div className="flex items-center gap-2 rounded-md border border-border px-3 py-2 focus-within:border-accent">
        <Search className="h-4 w-4 text-foreground-muted" aria-hidden="true" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={placeholder}
          aria-label={placeholder}
          autoFocus={autoFocus}
          className="w-full bg-transparent text-sm text-foreground focus:outline-none"
          data-testid={inputTestId}
        />
      </div>

      {!configured && (
        <p className="mt-4 rounded-md border border-border bg-background-secondary px-3 py-2 text-sm text-foreground-secondary" role="status" data-testid="deal-picker-not-connected">
          HubSpot is not connected for this organization. An admin needs to connect it in Settings before deal search will work.
        </p>
      )}

      {error && (
        <p className="mt-4 rounded-md bg-danger-muted px-3 py-2 text-sm text-danger" role="alert" data-testid="deal-picker-error">
          {error}
        </p>
      )}

      {configured && !error && unmapped && (
        <p className="mt-4 rounded-md border border-border bg-background-secondary px-3 py-2 text-sm text-foreground-secondary" role="status" data-testid="deal-picker-unmapped">
          Your account isn&apos;t linked to a HubSpot user yet, so no deals are visible
          under the current access mode. Ask an admin to link your account in Settings.
        </p>
      )}

      {configured && !error && !unmapped && (
        <div className="mt-4">
          {showingRecent && results.length > 0 && (
            <p className="mb-2 text-xs font-medium uppercase tracking-wide text-foreground-muted">
              Recent deals
            </p>
          )}

          {loading && results.length === 0 ? (
            <p className="py-6 text-center text-sm text-foreground-muted" data-testid="deal-search-loading">
              Searching deals…
            </p>
          ) : results.length === 0 ? (
            <p className="py-6 text-center text-sm text-foreground-muted" data-testid="deal-picker-empty">
              {showingRecent
                ? 'Type at least two letters of a deal name to search the deals synced from HubSpot.'
                : 'No synced deal matched that name, or the deal belongs to another owner under the current access mode.'}
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {results.map((deal) => {
                const closeDate = formatCloseDate(deal.closedate);
                return (
                  <li
                    key={deal.id}
                    className="flex items-center justify-between gap-4 py-3"
                    data-testid="deal-result"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">{deal.dealname}</p>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs text-foreground-muted">
                        {deal.amount !== null && (
                          <span className="font-medium text-foreground-secondary">
                            {formatAmount(deal.amount, deal.currency)}
                          </span>
                        )}
                        {closeDate && <span>Closes {closeDate}</span>}
                        <span className="text-foreground-muted">Deal {deal.id}</span>
                      </div>
                    </div>
                    {buildHref ? (
                      <Link
                        href={buildHref(deal)}
                        onClick={() => onSelect?.(deal)}
                        className="shrink-0 rounded-md bg-foreground px-3 py-1.5 text-sm font-medium text-background hover:bg-foreground-secondary"
                        data-testid="deal-result-build"
                      >
                        {actionLabel}
                      </Link>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onSelect?.(deal)}
                        className="shrink-0 rounded-md bg-foreground px-3 py-1.5 text-sm font-medium text-background hover:bg-foreground-secondary"
                        data-testid="deal-result-build"
                      >
                        {actionLabel}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
