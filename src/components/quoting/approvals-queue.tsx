'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { quotingBoardApi } from '@/lib/quoting/client';
import type { QuotingBoardCard } from '@/lib/quoting/client';
import { formatAmount } from '@/lib/quoting/render-doc';
import { ErrorState } from '@/components/error-state';

export function ApprovalsQueue() {
  const [cards, setCards] = useState<QuotingBoardCard[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    quotingBoardApi
      .get('waiting')
      .then((board) => setCards(board.columns.awaiting))
      .catch((err) => setError(err instanceof Error ? err.message : 'Could not load the approval queue.'));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  if (error) return <ErrorState title="The approval queue could not be loaded" message={error} onRetry={load} />;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-lg font-semibold text-foreground">Approvals</h1>
        <p className="mt-1 text-sm text-foreground-secondary">
          Open a quote to review the rep&apos;s deviations from the section library, then approve or reject it.
        </p>
      </div>

      {cards === null ? (
        <div className="h-32 animate-pulse rounded-lg bg-background-tertiary" data-testid="approvals-skeleton" />
      ) : cards.length === 0 ? (
        <div className="rounded-lg border border-border bg-surface p-8 text-center text-sm text-foreground-muted" data-testid="approvals-empty">
          No quotes are waiting for your approval right now.
        </div>
      ) : (
        <ul className="space-y-3" data-testid="approvals-queue">
          {cards.map((card) => (
            <li key={card.id} className="rounded-lg border border-border bg-surface p-4" data-testid="approval-card">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <p className="font-medium text-foreground">{card.dealName}</p>
                  <p className="mt-0.5 text-sm text-foreground-muted">
                    {card.title}
                    {card.amount !== null ? ` · ${formatAmount(card.amount, card.currency || 'USD')}` : ''}
                    {card.ownerName ? ` · from ${card.ownerName}` : ''}
                  </p>
                  {card.pendingOn.length > 0 && (
                    <p className="mt-1 text-xs text-foreground-muted">Waiting on {card.pendingOn.join(' or ')}</p>
                  )}
                </div>
                <Link
                  href={card.href}
                  className="inline-flex shrink-0 items-center rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white hover:bg-accent-hover"
                  data-testid="approval-review-link"
                >
                  Review this quote
                </Link>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
