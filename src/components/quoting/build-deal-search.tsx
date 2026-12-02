'use client';

/**
 * Empty-state deal search for /quotes/build. When the builder is
 * opened without a dealId, the rep searches for a deal here instead of typing a
 * raw id; each result links into the builder for that deal.
 */
import { useState } from 'react';
import { DealPicker } from '@/components/quoting/deal-picker';
import { QuoteGuide } from '@/components/quoting/quote-guide';

export function BuildDealSearch() {
  const [guide, setGuide] = useState(false);
  return (
    <div className="space-y-3">
      <p className="text-sm text-foreground-secondary">
        New to quoting?{' '}
        <button type="button" onClick={() => setGuide(true)} className="font-medium text-accent underline" data-testid="open-quote-guide">
          Build a quote with a guide
        </button>{' '}
        that walks you from the deal to a priced draft one step at a time.
      </p>
      {guide && <QuoteGuide onClose={() => setGuide(false)} />}
      <DealPicker
        actionLabel="Build a quote"
        buildHref={(deal) => `/quoting/build?dealId=${encodeURIComponent(deal.id)}`}
      />
    </div>
  );
}
