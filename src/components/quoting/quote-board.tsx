'use client';

/**
 * Quote board — a read-only kanban of every quote grouped by its
 * approval lifecycle. Cards are links into the real workflows (builder, review,
 * PDF); no state ever moves by dragging. The role-aware view toggle (Mine /
 * Waiting on me / All) is fetched server-side and re-fetched on change so the
 * server stays the single authority on what each role may see.
 */
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, Clock, Plus } from 'lucide-react';
import { quotingBoardApi } from '@/lib/quoting/client';
import { QuoteGuide } from '@/components/quoting/quote-guide';
import type {
  QuotingBoardCard,
  QuotingBoardColumnKey,
  QuotingBoardResponse,
  QuotingBoardView,
} from '@/lib/quoting/client';

const COLUMN_TITLES: Record<QuotingBoardColumnKey, string> = {
  draft: 'Draft',
  awaiting: 'Awaiting approval',
  approved: 'Approved',
  exported: 'Exported',
};

const COLUMN_ORDER: QuotingBoardColumnKey[] = ['draft', 'awaiting', 'approved', 'exported'];

const VIEW_LABELS: Record<QuotingBoardView, string> = {
  mine: 'Mine',
  waiting: 'Waiting on me',
  all: 'All',
};

function formatAge(iso: string): string {
  const then = new Date(iso).getTime();
  const mins = Math.max(0, Math.round((Date.now() - then) / 60000));
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  return `${days}d ago`;
}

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

function Card({ card, isAdmin }: { card: QuotingBoardCard; isAdmin: boolean }) {
  const stitched = card.customCount > 0;
  const href = card.href;
  const isExternal = href.startsWith('http');
  const className = [
    'block rounded-lg bg-surface p-3 text-left shadow-sm transition hover:shadow',
    stitched ? 'border-2 border-dashed border-accent' : 'border border-border',
    card.stale ? 'ring-2 ring-danger' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const body = (
    <>
      <div className="flex items-start justify-between gap-2">
        <p className="text-sm font-medium text-foreground">{card.title}</p>
        {card.isPrimary && (
          <span className="inline-flex items-center rounded-full bg-accent-light px-2 py-0.5 text-xs font-medium text-accent">
            Primary
          </span>
        )}
      </div>
      {card.quoteName && card.quoteName !== card.dealName && (
        <p className="mt-0.5 text-xs font-medium text-foreground-secondary">{card.quoteName}</p>
      )}
      <p className="mt-0.5 text-xs text-foreground-muted">{card.dealName}</p>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-foreground-muted">
        {card.ownerName && <span>{card.ownerName}</span>}
        {card.amount !== null && (
          <span className="font-medium text-foreground-secondary">{formatAmount(card.amount, card.currency)}</span>
        )}
        <span
          className={
            card.stale ? 'inline-flex items-center gap-1 font-semibold text-danger' : 'text-foreground-muted'
          }
        >
          {card.stale && <Clock className="h-3 w-3" aria-hidden="true" />}
          {formatAge(card.updatedAt)}
        </span>
        {stitched && (
          <span className="rounded-full bg-accent-light px-1.5 py-0.5 font-medium text-accent">
            {card.customCount} edited
          </span>
        )}
        {card.version !== null && (
          <span
            className={`rounded-full px-1.5 py-0.5 font-medium ${
              card.superseded ? 'bg-background-secondary text-foreground-muted' : 'bg-accent-light text-accent'
            }`}
            data-testid="board-card-version"
          >
            v{card.version}
            {card.superseded ? ' · superseded' : ''}
          </span>
        )}
      </div>
      {card.pendingOn.length > 0 && (
        <p className="mt-2 text-xs text-foreground-secondary">Waiting on {card.pendingOn.join(', ')}</p>
      )}
      {card.rejectionReason && (
        <p className="mt-2 rounded bg-danger-muted px-2 py-1 text-xs text-danger">
          Rejected: {card.rejectionReason}
        </p>
      )}
      {card.errorNote && (
        <p className="mt-2 rounded bg-danger-muted px-2 py-1 text-xs text-danger">{card.errorNote}</p>
      )}
      {card.attachError && (
        <p className="mt-2 inline-flex items-center gap-1 rounded bg-danger-muted px-2 py-1 text-xs text-danger">
          <AlertTriangle className="h-3 w-3" aria-hidden="true" />
          Attachment failed — open the builder to retry.
        </p>
      )}
    </>
  );

  // Stuck/failed builds block their build id — point admins at the release page.
  // Rendered as a sibling of the card link, never nested inside it.
  const adminClaimsHint =
    isAdmin && card.source === 'build' && card.errorNote ? (
      <Link
        href="/settings#quoting-claims"
        className="block px-1 text-xs font-medium text-danger underline"
        data-testid="board-claims-link"
      >
        Release the stuck build in Quoting settings
      </Link>
    ) : null;

  const cardLink = isExternal ? (
    <a href={href} target="_blank" rel="noreferrer" className={className} data-testid="board-card">
      {body}
    </a>
  ) : (
    <Link href={href} className={className} data-testid="board-card">
      {body}
    </Link>
  );

  if (!adminClaimsHint) return cardLink;
  return (
    <div className="space-y-1">
      {cardLink}
      {adminClaimsHint}
    </div>
  );
}

export function QuoteBoard({
  initialView,
  isAdmin = false,
}: {
  initialView: QuotingBoardView;
  isAdmin?: boolean;
}) {
  const [view, setView] = useState<QuotingBoardView>(initialView);
  const [board, setBoard] = useState<QuotingBoardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback((next?: QuotingBoardView) => {
    setLoading(true);
    setError(null);
    quotingBoardApi
      .get(next)
      .then((data) => {
        setBoard(data);
        setView(data.view);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Could not load the board.'))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const availableViews = board?.availableViews ?? [initialView];
  const [guide, setGuide] = useState(false);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-lg font-semibold text-foreground">Quote board</h1>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => setGuide(true)}
            className="inline-flex items-center gap-1.5 rounded-md border border-accent px-3 py-1.5 text-sm font-medium text-accent hover:bg-accent-light"
            data-testid="open-quote-guide"
          >
            Build a quote with a guide
          </button>
          <Link
            href="/quoting/build"
            className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white hover:bg-accent-hover"
            data-testid="board-build-quote"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Build a quote
          </Link>
          <div className="inline-flex rounded-md border border-border bg-surface p-0.5" role="tablist">
            {availableViews.map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => load(v)}
                aria-pressed={view === v}
                data-testid={`view-${v}`}
                className={`rounded px-3 py-1 text-sm font-medium ${
                  view === v ? 'bg-foreground text-background' : 'text-foreground-secondary hover:bg-background-secondary'
                }`}
              >
                {VIEW_LABELS[v]}
              </button>
            ))}
          </div>
        </div>
      </div>

      {error && (
        <p className="rounded-md bg-danger-muted px-3 py-2 text-sm text-danger" role="alert" data-testid="board-error">
          {error}
        </p>
      )}

      {board && COLUMN_ORDER.every((key) => board.counts[key] === 0) && (
        <div className="rounded-lg border border-border bg-surface p-4 text-sm text-foreground-secondary" data-testid="board-setup-guide">
          No quotes exist yet.{' '}
          <Link href="/settings#quoting" className="font-medium text-accent hover:text-accent-hover">
            Open the Quoting setup guide
          </Link>{' '}
          to check your sections, templates and approval chain, then{' '}
          <button type="button" onClick={() => setGuide(true)} className="font-medium text-accent underline" data-testid="board-empty-guide">
            build the first quote with a guide
          </button>
          .
        </div>
      )}
      {guide && (
        <QuoteGuide
          onClose={() => {
            setGuide(false);
            load(view);
          }}
        />
      )}

      {loading && !board ? (
        <div className="h-64 animate-pulse rounded-lg bg-background-secondary" data-testid="board-skeleton" />
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
          {COLUMN_ORDER.map((key) => {
            const cards = board?.columns[key] ?? [];
            return (
              <section key={key} className="rounded-lg bg-background-secondary p-3" data-testid={`column-${key}`}>
                <div className="mb-3 flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-foreground-secondary">{COLUMN_TITLES[key]}</h2>
                  <span
                    className="rounded-full bg-background-tertiary px-2 text-xs font-medium text-foreground-secondary"
                    data-testid={`count-${key}`}
                  >
                    {cards.length}
                  </span>
                </div>
                <div className="space-y-2">
                  {cards.length === 0 ? (
                    key === 'draft' ? (
                      <p className="px-1 py-6 text-center text-xs text-foreground-muted" data-testid="empty-draft">
                        <Link href="/quoting/build" className="text-accent hover:text-foreground">
                          Find a deal to build your first quote.
                        </Link>
                      </p>
                    ) : (
                      <p className="px-1 py-6 text-center text-xs text-foreground-muted" data-testid={`empty-${key}`}>
                        No quotes here yet — they arrive as drafts move through the workflow.
                      </p>
                    )
                  ) : (
                    cards.map((card) => <Card key={card.id} card={card} isAdmin={isAdmin} />)
                  )}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
