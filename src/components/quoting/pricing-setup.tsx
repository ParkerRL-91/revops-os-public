'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ErrorState } from '@/components/error-state';
import { PricingPage } from '@/components/settings/quoting/pricing-page';
import { ProductsPage } from '@/components/settings/quoting/products-page';
import { useQuotingGate } from '@/components/settings/quoting/quoting-tab';

type Tab = 'products' | 'rules';

export function PricingSetup() {
  const { gate, retry } = useQuotingGate();
  const [tab, setTab] = useState<Tab>('products');

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-lg font-semibold text-foreground">Products & pricing</h1>
        <p className="mt-1 text-sm text-foreground-secondary">
          Each product&apos;s default price comes from its price book entry, and pricing rules adjust it for particular deals.
        </p>
      </div>

      {gate.status === 'loading' && <div className="h-32 animate-pulse rounded-lg bg-background-tertiary" data-testid="pricing-setup-loading" />}
      {gate.status === 'error' && <ErrorState title="Quoting pricing could not be loaded" message="The capabilities check failed." onRetry={retry} />}
      {gate.status === 'on' && !gate.pricingEnabled && (
        <p className="rounded-md border border-border bg-background-secondary px-3 py-2 text-sm text-foreground-secondary" data-testid="pricing-off">
          The Quoting pricing engine is off, so products have no price book and no pricing rule applies.{' '}
          <Link href="/settings#modules" className="font-medium text-accent hover:text-accent-hover">
            Turn on Quoting pricing engine in Settings, Modules
          </Link>{' '}
          to set prices here.
        </p>
      )}
      {gate.status === 'on' && gate.pricingEnabled && (
        <>
          <div className="inline-flex rounded-md border border-border bg-surface p-0.5" role="tablist" aria-label="Pricing setup">
            {(
              [
                ['products', 'Product price books'],
                ['rules', 'Pricing rules'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                onClick={() => setTab(key)}
                data-testid={`pricing-tab-${key}`}
                className={`rounded px-3 py-1 text-sm font-medium ${tab === key ? 'bg-foreground text-background' : 'text-foreground-secondary hover:bg-background-secondary'}`}
              >
                {label}
              </button>
            ))}
          </div>
          {tab === 'products' ? <ProductsPage /> : <PricingPage />}
        </>
      )}
    </div>
  );
}
