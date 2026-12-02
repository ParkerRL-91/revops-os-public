'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { quotingBoardApi } from '@/lib/quoting/client';
import type { QuotingBoardColumnKey, QuotingBoardResponse } from '@/lib/quoting/client';
import { ErrorState } from '@/components/error-state';

const LABELS: Record<QuotingBoardColumnKey, string> = {
  draft: 'Drafts',
  awaiting: 'Awaiting approval',
  approved: 'Approved',
  exported: 'Exported',
};

const ORDER: QuotingBoardColumnKey[] = ['draft', 'awaiting', 'approved', 'exported'];

/** The signed-in user's quotes by stage, for the home dashboard. Mount it only when the Quoting module is on. */
export function HomeQuoteWidget() {
  const [board, setBoard] = useState<QuotingBoardResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    quotingBoardApi
      .get('mine')
      .then(setBoard)
      .catch((err) => setError(err instanceof Error ? err.message : 'Could not load your quotes.'));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  if (error) return <ErrorState compact title="Your quotes could not be loaded" message={error} onRetry={load} />;

  return (
    <section className="rounded-lg border border-border bg-surface p-4" data-testid="home-quote-widget">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-foreground">Your quotes by stage</h2>
        <Link href="/quoting" className="text-xs font-medium text-accent hover:text-accent-hover">
          Open the quote board
        </Link>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {ORDER.map((key) => (
          <div key={key}>
            <dt className="text-xs text-foreground-muted">{LABELS[key]}</dt>
            <dd className="text-xl font-semibold text-foreground" data-testid={`home-quote-count-${key}`}>
              {board ? board.counts[key] : '–'}
            </dd>
          </div>
        ))}
      </dl>
      {board && ORDER.every((key) => board.counts[key] === 0) && (
        <p className="mt-3 text-sm text-foreground-secondary">
          You have no quotes yet.{' '}
          <Link href="/quoting/build" className="font-medium text-accent hover:text-accent-hover">
            Find a deal to build the first one.
          </Link>
        </p>
      )}
    </section>
  );
}
