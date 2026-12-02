'use client';

/**
 * Deal lookup card for the home page. A thin wrapper around the shared
 * DealPicker: it keeps the home card's heading and copy and links each
 * result into the quote builder for that deal.
 */
import { DealPicker } from '@/components/quoting/deal-picker';

export function DealSearch() {
  return (
    <section
      className="rounded-xl border border-border bg-surface p-5 shadow-[var(--shadow-card)]"
      data-testid="deal-search"
    >
      <h2 className="text-base font-semibold text-foreground">
        Find a deal to build its quote from HubSpot.
      </h2>
      <p className="mt-1 text-sm text-foreground-secondary">
        Search by deal name to open its quotes.
      </p>

      <div className="mt-4">
        <DealPicker
          actionLabel="Build a quote"
          buildHref={(deal) => `/quoting/build?dealId=${encodeURIComponent(deal.id)}`}
        />
      </div>
    </section>
  );
}
