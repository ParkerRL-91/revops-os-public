'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Plus, Star, Trash2, ExternalLink } from 'lucide-react';
import { quotingQuotesApi } from '@/lib/quoting/client';
import type { QuoteSummary } from '@/lib/quoting/types';
import { QuoteGuide } from '@/components/quoting/quote-guide';
import { NewQuoteDialog } from './new-quote-dialog';

function builderUrl(dealId: string, quoteId: string): string {
  return `/quoting/build?dealId=${encodeURIComponent(dealId)}&quoteId=${encodeURIComponent(quoteId)}`;
}

function formatUpdated(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

interface DealQuotesPanelProps {
  dealId: string;
  dealName: string;
  initialQuotes: QuoteSummary[];
}

export function DealQuotesPanel({ dealId, dealName, initialQuotes }: DealQuotesPanelProps) {
  const router = useRouter();
  const [quotes, setQuotes] = useState<QuoteSummary[]>(initialQuotes);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [guide, setGuide] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleCreate = async (name: string, makePrimary: boolean) => {
    if (creating) return;
    setCreating(true);
    setError(null);
    try {
      const quote = await quotingQuotesApi.create({ dealId, name, makePrimary });
      setDialogOpen(false);
      // A new quote starts on the Line items step.
      router.push(`/quoting/build/lines?dealId=${encodeURIComponent(dealId)}&quoteId=${encodeURIComponent(quote.id)}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the quote.');
      setCreating(false);
    }
  };

  const handleDelete = async (quoteId: string) => {
    if (deletingId) return;
    setDeletingId(quoteId);
    setError(null);
    try {
      await quotingQuotesApi.remove(quoteId);
      setQuotes((current) => current.filter((q) => q.id !== quoteId));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete the quote.');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="rounded-lg border border-border bg-surface p-6" data-testid="deal-quotes-panel">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="truncate text-lg font-semibold text-foreground">{dealName}</h1>
          <p className="mt-1 text-sm text-foreground-secondary">
            These are the quotes on this deal you can see. Open one to keep building, or start a
            new quote.
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
        <button
          type="button"
          onClick={() => setGuide(true)}
          className="inline-flex items-center rounded-md border border-accent px-3 py-2 text-sm font-medium text-accent hover:bg-accent-light"
          data-testid="open-quote-guide"
        >
          Build a quote with a guide
        </button>
        <button
          type="button"
          onClick={() => setDialogOpen(true)}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-accent px-3 py-2 text-sm font-medium text-background hover:opacity-90"
          data-testid="new-quote-open"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          New quote
        </button>
        </div>
      </div>
      {guide && <QuoteGuide initialDeal={{ id: dealId, name: dealName }} onClose={() => setGuide(false)} />}

      {error && (
        <p className="mt-3 rounded-md border border-danger/40 bg-danger-muted px-3 py-2 text-sm text-danger" data-testid="deal-quotes-error">
          {error}
        </p>
      )}

      <ul className="mt-4 divide-y divide-border rounded-md border border-border" data-testid="deal-quotes-list">
        {quotes.map((quote) => (
          <li
            key={quote.id}
            className="flex items-center justify-between gap-4 px-4 py-3"
            data-testid={`deal-quote-row-${quote.id}`}
          >
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="truncate text-sm font-medium text-foreground">{quote.name}</span>
                {quote.isPrimary && (
                  <span
                    className="inline-flex items-center gap-1 rounded-full bg-accent/10 px-2 py-0.5 text-xs font-medium text-accent"
                    data-testid={`primary-badge-${quote.id}`}
                  >
                    <Star className="h-3 w-3" aria-hidden="true" />
                    Primary
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-foreground-muted">
                Updated {formatUpdated(quote.updatedAt)}
                {quote.ownerName ? ` · ${quote.ownerName}` : ''}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-3">
              {quote.canEdit !== false ? (
                <Link
                  href={builderUrl(dealId, quote.id)}
                  className="inline-flex items-center gap-1 text-sm font-medium text-accent hover:underline"
                  data-testid={`open-quote-${quote.id}`}
                >
                  <ExternalLink className="h-4 w-4" aria-hidden="true" />
                  Open
                </Link>
              ) : (
                <span
                  className="inline-flex items-center gap-1 text-sm text-foreground-muted"
                  title="This quote belongs to another user and can't be edited under the current access mode."
                  data-testid={`view-only-${quote.id}`}
                >
                  View only
                </span>
              )}
              {quote.canEdit !== false && (
                <button
                  type="button"
                  onClick={() => void handleDelete(quote.id)}
                  disabled={deletingId === quote.id}
                  className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-sm font-medium text-foreground-secondary hover:bg-background-secondary disabled:opacity-50"
                  aria-label={`Delete ${quote.name}`}
                  data-testid={`delete-quote-${quote.id}`}
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>

      {dialogOpen && (
        <NewQuoteDialog
          dealName={dealName}
          isFirst={quotes.length === 0}
          onCancel={() => setDialogOpen(false)}
          onCreate={(name, makePrimary) => void handleCreate(name, makePrimary)}
        />
      )}
    </div>
  );
}
