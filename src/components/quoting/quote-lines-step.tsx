'use client';

/**
 * Line items step (replacing the old builder tab): a full-width page where a rep stages
 * HubSpot products on the quote, sees each line priced by the price book and pricing rules, and
 * pushes the lines and their final prices to the deal before opening the quote document.
 * Staged lines live in the quote draft (the builder autosaves them); nothing reaches HubSpot until
 * the rep confirms the push. Prices shown come from the server, never from this component.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertTriangle, ArrowRight, CheckCircle2, ChevronDown, ChevronRight, Plus, RefreshCw, RotateCcw, Search, Trash2, Upload } from 'lucide-react';
import { quotingQuotesApi, quoteLinesApi, QuoteLinesPushError, type QuoteLinesPushResult } from '@/lib/quoting/client';
import type { CatalogProduct } from '@/lib/quoting/products';
import type { StagedPricingResult } from '@/lib/quoting/staged-pricing';
import { MAX_UPLIFT_PERCENT, MAX_YEARS, multiYearLines, StagedLineInputError, type StagedLine } from '@/lib/quoting/staged-lines';
import { formatAmount } from '@/lib/quoting/render-doc';
import { canEditByYear, expandByYear, groupRows, mergeYears, shapeForPush, yearOf } from '@/lib/quoting/term-lines';
import { formatTermMonths, frequencyLabel, MAX_TERM_MONTHS } from '@/lib/quoting/term';
import { termCheckMessage, type TermCheck } from '@/lib/quoting/term-check';

const newKey = () => `n_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

const btn = 'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium disabled:opacity-50';
const primaryBtn = `${btn} bg-accent text-white hover:bg-accent-hover`;
const quietBtn = `${btn} border border-border text-foreground-secondary hover:bg-background-secondary`;
const input = 'w-full rounded-md border border-border bg-surface px-2 py-1 text-sm text-foreground focus:border-accent focus:outline-none';

interface Change {
  creates: StagedLine[];
  updates: Array<{ line: StagedLine; what: string }>;
  archives: StagedLine[];
}

function pendingChanges(lines: StagedLine[]): Change {
  const change: Change = { creates: [], updates: [], archives: [] };
  for (const line of lines) {
    if (!line.hubspotId) change.creates.push(line);
    else if (line.removed) change.archives.push(line);
    else if (line.baseline) {
      const what: string[] = [];
      if (line.quantity !== line.baseline.quantity) what.push(`quantity ${line.baseline.quantity} to ${line.quantity}`);
      if (line.startDate !== line.baseline.startDate) what.push(`start date ${line.baseline.startDate ?? 'none'} to ${line.startDate ?? 'none'}`);
      // The term and discount the rep staged (a year row's 12 months is shown as a shape change instead).
      if (!line.group && line.termMonths != null && line.baseline.termMonths != null && line.termMonths !== line.baseline.termMonths) {
        what.push(`term ${formatTermMonths(line.baseline.termMonths)} to ${formatTermMonths(line.termMonths)}`);
      }
      if (line.discountPercent != null && line.discountPercent !== (line.baseline.discountPercent ?? 0)) {
        what.push(`discount ${line.baseline.discountPercent ?? 0}% to ${line.discountPercent}%`);
      }
      if (what.length > 0) change.updates.push({ line, what: what.join(', ') });
    }
  }
  return change;
}

/**
 * The Term cell: a one-time line says so; a single recurring line edits its term in months
 * and, when it spans whole years, can be edited year by year; a year row says which year it is, and
 * year 1 offers "Same every year" to merge the rows back.
 */
function TermCell({
  line,
  lines,
  onChange,
  update,
}: {
  line: StagedLine;
  lines: StagedLine[];
  onChange: (next: StagedLine[]) => void;
  update: (patch: Partial<StagedLine>) => void;
}) {
  const year = yearOf(lines, line.key);
  if (year) {
    const rows = groupRows(lines).get(line.group as string) ?? [];
    return (
      <div className="text-xs text-foreground-secondary" data-testid="line-term-year">
        <p>
          Year {year.index + 1} of {year.count} · 12 months
        </p>
        {year.index === 0 && rows.length > 1 && (
          <button type="button" onClick={() => onChange(mergeYears(lines, line.group as string))} className="mt-1 font-medium text-accent hover:text-accent-hover" data-testid="line-same-every-year">
            Same every year
          </button>
        )}
      </div>
    );
  }
  if (!line.frequency && line.termMonths == null) return <span className="text-xs text-foreground-muted">One-time</span>;
  return (
    <div>
      <label className="flex items-center gap-1 text-xs text-foreground-secondary">
        <input
          type="number"
          min="1"
          max={MAX_TERM_MONTHS}
          step="1"
          aria-label={`Term in months of ${line.name}`}
          value={line.termMonths ?? 12}
          onChange={(e) => {
            const n = Number(e.target.value);
            if (Number.isInteger(n) && n >= 1 && n <= MAX_TERM_MONTHS) update({ termMonths: n });
          }}
          className={`${input} w-20`}
          data-testid="line-term-months"
        />
        months
      </label>
      {canEditByYear(line) && (
        <button type="button" onClick={() => onChange(expandByYear(lines, line.key, newKey))} className="mt-1 text-xs font-medium text-accent hover:text-accent-hover" data-testid="line-edit-each-year">
          Edit each year
        </button>
      )}
    </div>
  );
}

function ProductPicker({
  currency,
  onAdd,
  onClose,
}: {
  currency: string;
  onAdd: (lines: StagedLine[]) => void;
  onClose: () => void;
}) {
  const [products, setProducts] = useState<CatalogProduct[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<CatalogProduct | null>(null);
  const [quantity, setQuantity] = useState('1');
  const [startDate, setStartDate] = useState('');
  const [years, setYears] = useState('1');
  const [uplift, setUplift] = useState('0');
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setProducts(null);
    quoteLinesApi
      .products(currency)
      .then((list) => !cancelled && setProducts(list))
      .catch((err) => !cancelled && setError(err instanceof Error ? err.message : 'Could not load the product library.'));
    return () => {
      cancelled = true;
    };
  }, [currency, attempt]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!products) return [];
    return q ? products.filter((p) => p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q)) : products;
  }, [products, query]);

  const recurring = Boolean(chosen?.recurringBillingFrequency);

  const add = () => {
    if (!chosen) return;
    setFormError(null);
    try {
      const n = recurring ? Number(years) : 1;
      if (recurring && !startDate) throw new StagedLineInputError('Choose the contract start date.');
      const lines = multiYearLines({
        product: chosen,
        years: n,
        startDate: recurring ? startDate : '2000-01-01',
        upliftPercent: recurring ? Number(uplift) : 0,
        quantity: Number(quantity),
        newKey,
      });
      onAdd(recurring ? lines : lines.map((line) => ({ ...line, startDate: null })));
      setChosen(null);
    } catch (err) {
      setFormError(err instanceof StagedLineInputError ? err.message : 'Could not add this product.');
    }
  };

  return (
    <div className="rounded-md border border-border bg-background-secondary p-3" data-testid="product-picker">
      <div className="mb-2 flex items-center justify-between">
        <p className="text-sm font-medium text-foreground">Add a product from the HubSpot product library</p>
        <button type="button" onClick={onClose} className="text-xs text-foreground-muted hover:text-foreground" data-testid="product-close">
          Close
        </button>
      </div>

      {error ? (
        <div className="rounded-md bg-danger-muted px-3 py-2 text-sm text-danger" role="alert" data-testid="products-error">
          <p>The product library could not be loaded: {error}</p>
          <button type="button" onClick={() => setAttempt((a) => a + 1)} className="mt-1 font-medium underline" data-testid="product-retry">
            Try loading the products again
          </button>
        </div>
      ) : products === null ? (
        <div className="h-24 animate-pulse rounded-md bg-background-tertiary" data-testid="products-loading" />
      ) : chosen ? (
        <div className="space-y-2" data-testid="product-form">
          <p className="text-sm text-foreground">
            {chosen.name}
            {chosen.sku ? <span className="text-foreground-muted"> · {chosen.sku}</span> : null} at{' '}
            {formatAmount(chosen.listPrice ?? 0, currency)} list
          </p>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs text-foreground-secondary">
              Quantity
              <input type="number" min="0" step="any" value={quantity} onChange={(e) => setQuantity(e.target.value)} className={input} data-testid="product-quantity" />
            </label>
            {recurring && (
              <label className="text-xs text-foreground-secondary">
                Contract start date
                <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className={input} data-testid="product-start-date" />
              </label>
            )}
            {recurring && (
              <label className="text-xs text-foreground-secondary">
                Contract years (one line; with an uplift, one line per year)
                <input type="number" min="1" max={MAX_YEARS} step="1" value={years} onChange={(e) => setYears(e.target.value)} className={input} data-testid="product-years" />
              </label>
            )}
            {recurring && (
              <label className="text-xs text-foreground-secondary">
                Yearly uplift on list price (%)
                <input type="number" min="0" max={MAX_UPLIFT_PERCENT} step="0.1" value={uplift} onChange={(e) => setUplift(e.target.value)} className={input} data-testid="product-uplift" />
              </label>
            )}
          </div>
          {formError && <p className="text-xs text-danger" role="alert" data-testid="product-form-error">{formError}</p>}
          <div className="flex gap-2">
            <button type="button" onClick={add} className={primaryBtn} data-testid="product-add">
              <Plus className="h-4 w-4" aria-hidden="true" />
              Add to the quote
            </button>
            <button type="button" onClick={() => setChosen(null)} className={quietBtn} data-testid="product-choose-other">
              Choose a different product
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="relative mb-2">
            <Search className="pointer-events-none absolute left-2 top-2 h-4 w-4 text-foreground-muted" aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by product name or SKU"
              className={`${input} pl-8`}
              data-testid="product-search"
            />
          </div>
          {products.length === 0 ? (
            <p className="py-4 text-center text-sm text-foreground-muted" data-testid="product-catalog-empty">
              {"The HubSpot product library has no products yet. An admin can create one in "}
              <Link href="/settings#quoting-products" className="text-accent underline">
                Settings, Quoting, Price Book
              </Link>
              {" with New product, or add it in HubSpot's product library."}
            </p>
          ) : (
            <ul className="max-h-64 divide-y divide-border overflow-y-auto rounded-md border border-border bg-surface" data-testid="product-list">
              {filtered.map((product) => (
                <li key={product.id}>
                  <button
                    type="button"
                    disabled={product.listPrice === null}
                    data-testid="product-option"
                    onClick={() => setChosen(product)}
                    title={product.unavailableReason ?? undefined}
                    className="flex w-full items-start justify-between gap-2 px-3 py-2 text-left hover:bg-background-secondary disabled:cursor-not-allowed disabled:hover:bg-surface"
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm text-foreground">{product.name}</span>
                      {product.sku && <span className="block text-xs text-foreground-muted">{product.sku}</span>}
                    </span>
                    <span className="shrink-0 text-right text-sm">
                      {product.listPrice === null ? (
                        <span className="text-xs text-foreground-muted">No {currency} price</span>
                      ) : (
                        <span className="text-foreground-secondary">{formatAmount(product.listPrice, currency)}</span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
              {filtered.length === 0 && <li className="px-3 py-4 text-center text-sm text-foreground-muted">No product matches that search.</li>}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

const cell = 'px-3 py-2 align-top';
const numberCell = `${cell} text-right tabular-nums`;

export function QuoteLinesStep({
  dealId,
  quoteId,
  quoteName,
  dealName,
  currency,
  pricingEnabled,
}: {
  dealId: string;
  quoteId: string;
  quoteName: string;
  dealName: string;
  currency: string;
  pricingEnabled: boolean;
}) {
  const router = useRouter();
  const builderUrl = `/quoting/build?dealId=${encodeURIComponent(dealId)}&quoteId=${encodeURIComponent(quoteId)}`;
  const [lines, setLines] = useState<StagedLine[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [saveError, setSaveError] = useState<string | null>(null);
  const savedKey = useRef<string | null>(null);
  const [priced, setPriced] = useState<{ key: string; result: StagedPricingResult } | null>(null);
  const [pricingError, setPricingError] = useState<string | null>(null);
  const [pricingAttempt, setPricingAttempt] = useState(0);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [openRules, setOpenRules] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [continuing, setContinuing] = useState(false);
  const [pushing, setPushing] = useState(false);
  const [pushError, setPushError] = useState<QuoteLinesPushError | Error | null>(null);
  const [pushed, setPushed] = useState<QuoteLinesPushResult | null>(null);
  const [withdrawing, setWithdrawing] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);
  const [pinning, setPinning] = useState<string | null>(null);
  const [pinError, setPinError] = useState<string | null>(null);
  // HubSpot's own TCV / ACV check from the last push, kept on the quote draft.
  const [termCheck, setTermCheck] = useState<TermCheck | null>(null);
  const pricingSeq = useRef(0);

  // Load: the draft's staged lines, or the deal's live lines when the quote has never staged any.
  useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    (async () => {
      try {
        const quote = await quotingQuotesApi.get(quoteId);
        const saved = (quote.payload as { lines?: StagedLine[] } | null)?.lines;
        const next = saved ?? (await quoteLinesApi.live(quoteId)).lines;
        if (cancelled) return;
        setTermCheck((quote.payload as { termCheck?: TermCheck } | null)?.termCheck ?? null);
        savedKey.current = saved ? JSON.stringify(saved) : null;
        setLines(next);
      } catch (err) {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : "Could not load the quote's line items.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [quoteId, loadAttempt]);

  const linesKey = JSON.stringify(lines);

  const saveNow = useCallback(async () => {
    if (!lines || savedKey.current === linesKey) return;
    await quoteLinesApi.save(quoteId, lines);
    savedKey.current = linesKey;
    setSaveError(null);
  }, [lines, linesKey, quoteId]);

  // Autosave the staged lines a second after the last change.
  useEffect(() => {
    if (!lines || savedKey.current === linesKey) return;
    const handle = setTimeout(() => {
      saveNow().catch((err) => setSaveError(err instanceof Error ? err.message : 'Could not save the line items.'));
    }, 1000);
    return () => clearTimeout(handle);
  }, [lines, linesKey, saveNow]);

  useEffect(() => {
    if (!lines) return;
    const seq = ++pricingSeq.current;
    setPricingError(null);
    const handle = setTimeout(() => {
      quoteLinesApi
        .price(quoteId, lines)
        .then((result) => seq === pricingSeq.current && setPriced({ key: linesKey, result }))
        .catch((err) => seq === pricingSeq.current && setPricingError(err instanceof Error ? err.message : 'Could not price the lines.'));
    }, 500);
    return () => clearTimeout(handle);
    // linesKey stands in for lines so an equal array does not re-price.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linesKey, quoteId, pricingAttempt]);

  const pricing = priced?.result ?? null;
  const pricingStale = priced?.key !== linesKey;
  const priceByKey = useMemo(() => new Map((pricing?.lines ?? []).map((line) => [line.key, line])), [pricing]);
  const problemByKey = useMemo(() => new Map((pricing?.problems ?? []).map((p) => [p.key, p.message])), [pricing]);
  const noticeByKey = useMemo(() => new Map((pricing?.notices ?? []).map((n) => [n.key, n.message])), [pricing]);
  // The HubSpot shape each term line will push as: the server decides the same way, from list prices.
  const shape = useMemo(
    () => shapeForPush(lines ?? [], (line) => priceByKey.get(line.key)?.listUnitPrice ?? null),
    [lines, priceByKey]
  );
  const change = useMemo(() => pendingChanges(shape.lines), [shape]);
  const changeCount = change.creates.length + change.updates.length + change.archives.length;

  const update = (key: string, patch: Partial<StagedLine>) => {
    if (!lines) return;
    setPushed(null);
    setLines(lines.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  };
  const remove = (line: StagedLine) => {
    if (!lines) return;
    setPushed(null);
    setLines(line.hubspotId ? lines.map((l) => (l.key === line.key ? { ...l, removed: true } : l)) : lines.filter((l) => l.key !== line.key));
  };

  const reloadFromHubSpot = async () => {
    setReloading(true);
    try {
      const live = await quoteLinesApi.live(quoteId);
      setLines(live.lines);
      setPushError(null);
    } catch (err) {
      setPushError(err instanceof Error ? err : new Error('Could not reload the line items from HubSpot.'));
    } finally {
      setReloading(false);
    }
  };

  const push = async () => {
    setPushing(true);
    setPushError(null);
    try {
      await saveNow();
      const result = await quoteLinesApi.push(quoteId);
      setConfirming(false);
      setPushed(result);
      setTermCheck(result.termCheck ?? null);
      savedKey.current = JSON.stringify(result.lines);
      setLines(result.lines);
    } catch (err) {
      setConfirming(false);
      setPushError(err instanceof Error ? err : new Error('The push failed.'));
      if (err instanceof QuoteLinesPushError && err.body.lines) setLines(err.body.lines);
    } finally {
      setPushing(false);
    }
  };

  // Keeps a price someone edited in HubSpot by pinning the line at it; otherwise the next push
  // restores the price book price.
  const keepHubSpotPrice = async (line: StagedLine, hubspotPrice: number) => {
    if (!line.hubspotId) return;
    setPinning(line.key);
    setPinError(null);
    try {
      await quoteLinesApi.pin({
        dealId,
        lineItemId: line.hubspotId,
        sku: line.sku || null,
        overridePrice: hubspotPrice,
        currency,
        reason: `Kept the price edited in HubSpot (${hubspotPrice.toFixed(2)}) instead of the price book price.`,
      });
      setPricingAttempt((a) => a + 1);
    } catch (err) {
      setPinError(err instanceof Error ? err.message : 'Could not pin the price.');
    } finally {
      setPinning(null);
    }
  };

  const withdraw = async (buildId: string) => {
    setWithdrawing(buildId);
    try {
      await quoteLinesApi.withdrawApproval(buildId);
      setPushError(null);
    } catch (err) {
      setPushError(err instanceof Error ? err : new Error('Could not withdraw the approval.'));
    } finally {
      setWithdrawing(null);
    }
  };

  const goToDocument = async () => {
    try {
      await saveNow();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Could not save the line items.');
      return;
    }
    router.push(builderUrl);
  };

  const header = (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <p className="text-xs font-medium uppercase tracking-wide text-foreground-muted">{dealName}</p>
        <h1 className="text-lg font-semibold text-foreground">{quoteName}</h1>
        <ol className="mt-2 flex items-center gap-2 text-sm" aria-label="Quote steps">
          <li className="rounded-full bg-accent px-3 py-0.5 font-medium text-white" aria-current="step">
            Step 1: line items
          </li>
          <li aria-hidden="true" className="text-foreground-muted">
            <ChevronRight className="h-4 w-4" />
          </li>
          <li>
            <button type="button" onClick={() => setContinuing(true)} className="rounded-full px-3 py-0.5 text-foreground-secondary hover:bg-background-secondary" data-testid="step-2-button">
              Step 2: quote document
            </button>
          </li>
        </ol>
      </div>
      <button type="button" onClick={() => setContinuing(true)} className={primaryBtn} data-testid="continue-to-document">
        Continue to the quote document
        <ArrowRight className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );

  if (loadError) {
    return (
      <div className="space-y-4">
        {header}
        <div className="rounded-md bg-danger-muted px-3 py-2 text-sm text-danger" role="alert" data-testid="lines-seed-error">
          <p>The quote&apos;s line items could not be loaded: {loadError}</p>
          <button type="button" onClick={() => setLoadAttempt((a) => a + 1)} className="mt-1 font-medium underline" data-testid="lines-seed-retry">
            Try loading the line items again
          </button>
        </div>
      </div>
    );
  }
  if (lines === null) {
    return (
      <div className="space-y-4">
        {header}
        <div className="h-48 animate-pulse rounded-lg bg-background-tertiary" data-testid="lines-loading" />
      </div>
    );
  }

  const active = lines.filter((l) => !l.removed);
  const pushErr = pushError instanceof QuoteLinesPushError ? pushError : null;
  // Lines of one product in the same period are a split order (tiers apply per line); a year-by-year
  // set of the same product is not, so the key includes the start date.
  const splitKey = (line: StagedLine) => `${line.productId}|${line.startDate ?? ''}`;
  const productCounts = new Map<string, number>();
  for (const line of active) if (line.productId) productCounts.set(splitKey(line), (productCounts.get(splitKey(line)) ?? 0) + 1);

  return (
    <div className="space-y-4" data-testid="panel-lines">
      {header}

      {continuing && (
        <div className="rounded-md border border-warning bg-warning-muted p-3 text-sm" data-testid="continue-warning">
          {changeCount > 0 ? (
            <p className="text-foreground">
              {`${changeCount} staged ${changeCount === 1 ? 'change is' : 'changes are'} not in HubSpot yet. The quote document shows the deal's current HubSpot lines, so push first if the document should include them.`}
            </p>
          ) : (
            <p className="text-foreground">The quote document will show the deal&apos;s current HubSpot lines.</p>
          )}
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" onClick={goToDocument} className={primaryBtn} data-testid="continue-confirm">
              Open the quote document
            </button>
            {changeCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  setContinuing(false);
                  setConfirming(true);
                }}
                className={quietBtn}
                data-testid="continue-push-first"
              >
                Push the changes first
              </button>
            )}
            <button type="button" onClick={() => setContinuing(false)} className={quietBtn} data-testid="continue-keep-editing">
              Keep editing
            </button>
          </div>
        </div>
      )}

      <p className="text-sm text-foreground-secondary">
        {pricingEnabled ? 'Each line is priced by its product price book entry, where one is active, and your pricing rules' : 'Lines are priced at the HubSpot catalog price'}. Nothing changes in HubSpot until you push.
      </p>

      {pricingEnabled && pricing?.pricingEnabled && pricing.activeRuleCount === 0 && (
        <p className="rounded-md border border-border bg-background-secondary px-3 py-2 text-xs text-foreground-secondary" data-testid="no-rules-note">
          Your org has no active pricing rules, so lines without a price book entry push at their catalog or HubSpot price.{' '}
          <Link href="/settings#quoting" className="font-medium text-accent hover:text-accent-hover">
            Open the pricing step of the Quoting setup guide
          </Link>{' '}
          to add one.
        </p>
      )}

      {saveError && (
        <p className="rounded-md bg-danger-muted px-3 py-2 text-sm text-danger" role="alert" data-testid="lines-save-error">
          The line items could not be saved: {saveError}
        </p>
      )}

      {pinError && (
        <p className="rounded-md bg-danger-muted px-3 py-2 text-sm text-danger" role="alert" data-testid="lines-pin-error">
          The price could not be pinned: {pinError}
        </p>
      )}

      {pricingError && (
        <div className="rounded-md bg-danger-muted px-3 py-2 text-sm text-danger" role="alert" data-testid="lines-pricing-error">
          <p>The lines could not be priced: {pricingError}</p>
          <button type="button" onClick={() => setPricingAttempt((a) => a + 1)} className="mt-1 font-medium underline" data-testid="lines-pricing-retry">
            Try pricing the lines again
          </button>
        </div>
      )}

      {active.length === 0 && change.archives.length === 0 && !pickerOpen ? (
        <div className="rounded-lg border border-dashed border-border p-8 text-center" data-testid="lines-empty">
          <p className="text-sm text-foreground-secondary">This deal has no line items yet. Add products from the HubSpot product library to start the quote.</p>
          <button type="button" onClick={() => setPickerOpen(true)} className={`${primaryBtn} mt-3`} data-testid="lines-empty-add">
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add the first product
          </button>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border bg-surface">
          <table className="w-full min-w-[920px] text-sm" data-testid="lines-table">
            <thead className="border-b border-border bg-background-secondary text-left text-xs font-medium text-foreground-secondary">
              <tr>
                <th className={cell}>Product</th>
                <th className={`${cell} w-28`}>Quantity</th>
                <th className={`${cell} w-40`}>Billing start date</th>
                <th className={`${cell} w-44`}>Term</th>
                <th className={`${cell} w-24`}>Discount %</th>
                <th className={`${cell} w-32 text-right`}>List price</th>
                <th className={`${cell} w-32 text-right`}>Price each</th>
                <th className={`${cell} w-36 text-right`}>Amount per period</th>
                <th className={`${cell} w-36 text-right`}>Term total</th>
                <th className={`${cell} w-12`}>
                  <span className="sr-only">Remove</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {lines.map((line) => {
                const price = priceByKey.get(line.key);
                const problem = problemByKey.get(line.key);
                const notice = noticeByKey.get(line.key);
                const rulesOpen = openRules === line.key;
                const shared = line.productId && (productCounts.get(splitKey(line)) ?? 0) > 1;
                return (
                  <tr key={line.key} className={line.removed ? 'opacity-60' : ''} data-testid="line-card">
                    <td className={cell}>
                      <p className={`font-medium text-foreground ${line.removed ? 'line-through' : ''}`}>{line.name || 'Unnamed line'}</p>
                      <p className="text-xs text-foreground-muted">
                        {line.sku || 'No SKU'}
                        {!line.hubspotId && <span className="ml-1 rounded-full bg-accent-light px-1.5 py-0.5 font-medium text-accent">Not in HubSpot yet</span>}
                        {line.removed && <span className="ml-1 rounded-full bg-danger-muted px-1.5 py-0.5 font-medium text-danger">Will be removed from HubSpot</span>}
                      </p>
                      {problem && <p className="mt-1 text-xs text-danger" role="alert">{problem}</p>}
                      {notice && !line.removed && (
                        <p className="mt-1 rounded bg-warning-muted px-2 py-1 text-xs text-foreground" data-testid="line-notice">
                          {notice}
                        </p>
                      )}
                      {price?.bookName && !line.removed && (
                        <p className="mt-1 text-xs text-foreground-secondary" data-testid="line-book">
                          Priced by the price book entry for {price.bookName}.
                        </p>
                      )}
                      {price?.bookNote === 'currency' && !line.removed && (
                        <p className="mt-1 text-xs text-foreground-muted" data-testid="line-book-currency">
                          This product&apos;s price book entry has no {currency} price, so the line uses the HubSpot price.
                        </p>
                      )}
                      {price?.manualEdit && !price.overridden && !line.removed && (
                        <div className="mt-1 rounded bg-warning-muted px-2 py-1 text-xs text-foreground" data-testid="line-manual-edit">
                          {`Someone changed this price in HubSpot to ${formatAmount(price.manualEdit.hubspotPrice, currency)}. The next push restores the price book price of ${formatAmount(price.unitPrice, currency)} unless you pin it.`}
                          <button
                            type="button"
                            onClick={() => keepHubSpotPrice(line, price.manualEdit!.hubspotPrice)}
                            disabled={pinning !== null}
                            className="ml-2 font-medium text-accent underline"
                            data-testid="line-keep-hubspot-price"
                          >
                            {pinning === line.key ? 'Pinning…' : `Keep ${formatAmount(price.manualEdit.hubspotPrice, currency)} (pin it)`}
                          </button>
                        </div>
                      )}
                      {price?.overridden && (
                        <p className="mt-1 text-xs text-warning" data-testid="line-pin">
                          A pinned price of {formatAmount(price.unitPrice, currency)} applies: {price.overrideReason ?? 'no reason recorded'}.
                        </p>
                      )}
                      {shared && !line.removed && (
                        <p className="mt-1 text-xs text-foreground-muted" data-testid="line-shared-product">
                          Another line on this quote has the same product and start date; tiered prices apply to each line on its own.
                        </p>
                      )}
                      {price && price.appliedRules.length > 0 && !line.removed && (
                        <button
                          type="button"
                          onClick={() => setOpenRules(rulesOpen ? null : line.key)}
                          className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-accent hover:text-accent-hover"
                        >
                          {rulesOpen ? <ChevronDown className="h-3 w-3" aria-hidden="true" /> : <ChevronRight className="h-3 w-3" aria-hidden="true" />}
                          {rulesOpen ? 'Hide' : 'Show'} how this line was priced
                        </button>
                      )}
                      {rulesOpen && price && (
                        <ul className="mt-1 space-y-1 rounded bg-background-secondary p-2 text-xs" data-testid="line-rules">
                          {price.appliedRules.map((rule) => (
                            <li key={rule.ruleId}>
                              <span className="font-medium text-foreground">{rule.name}</span>
                              {rule.trace.map((entry, i) => (
                                <span key={i} className="block font-mono text-[11px] text-foreground-muted">
                                  {entry}
                                </span>
                              ))}
                            </li>
                          ))}
                        </ul>
                      )}
                    </td>
                    <td className={cell}>
                      {!line.removed && (
                        <input
                          type="number"
                          min="0"
                          step="any"
                          aria-label={`Quantity of ${line.name}`}
                          value={line.quantity}
                          onChange={(e) => {
                            const n = Number(e.target.value);
                            if (Number.isFinite(n) && n >= 0) update(line.key, { quantity: n });
                          }}
                          className={input}
                          data-testid="line-quantity"
                        />
                      )}
                    </td>
                    <td className={cell}>
                      {!line.removed && (
                        <input
                          type="date"
                          aria-label={`Billing start date of ${line.name}`}
                          value={line.startDate ?? ''}
                          onChange={(e) => update(line.key, { startDate: e.target.value || null })}
                          className={input}
                          data-testid="line-start-date"
                        />
                      )}
                    </td>
                    <td className={cell} data-testid="line-term">
                      {!line.removed && <TermCell line={line} lines={lines} onChange={(next) => { setPushed(null); setLines(next); }} update={(patch) => update(line.key, patch)} />}
                    </td>
                    <td className={cell}>
                      {!line.removed && (
                        <>
                          <input
                            type="number"
                            min="0"
                            max="100"
                            step="any"
                            aria-label={`Discount percent of ${line.name}`}
                            value={line.discountPercent ?? ''}
                            placeholder="0"
                            onChange={(e) => {
                              const raw = e.target.value;
                              if (raw === '') return update(line.key, { discountPercent: line.hubspotId ? 0 : null });
                              const n = Number(raw);
                              if (Number.isFinite(n) && n >= 0 && n <= 100) update(line.key, { discountPercent: n });
                            }}
                            className={input}
                            data-testid="line-discount"
                          />
                          {line.discountPerUnit ? (
                            <p className="mt-1 text-xs text-foreground-muted">{formatAmount(line.discountPerUnit, currency)} off each</p>
                          ) : null}
                        </>
                      )}
                    </td>
                    <td className={numberCell} data-testid="line-list-price">{!line.removed && price ? formatAmount(price.listUnitPrice, currency) : null}</td>
                    <td className={numberCell} data-testid="line-price">
                      {!line.removed && price ? formatAmount(price.unitPrice, currency) : !line.removed && !problem ? <span className="inline-block h-4 w-16 animate-pulse rounded bg-background-tertiary" /> : null}
                    </td>
                    <td className={`${numberCell} font-medium text-foreground`} data-testid="line-amount">
                      {!line.removed && price ? formatAmount(price.amount, currency) : null}
                      {!line.removed && price ? <span className="block text-xs font-normal text-foreground-muted">{frequencyLabel(price.frequency ?? null)}</span> : null}
                    </td>
                    <td className={numberCell} data-testid="line-term-total">{!line.removed && price?.termValue !== undefined ? formatAmount(price.termValue, currency) : null}</td>
                    <td className={cell}>
                      {line.removed ? (
                        <button type="button" onClick={() => update(line.key, { removed: false })} className="text-xs font-medium text-accent hover:text-accent-hover" data-testid="line-keep">
                          <RotateCcw className="mr-1 inline h-3 w-3" aria-hidden="true" />
                          Keep
                        </button>
                      ) : (
                        <button type="button" onClick={() => remove(line)} aria-label={`Remove ${line.name}`} className="text-foreground-muted hover:text-danger" data-testid="line-remove">
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            {pricing && !pricingError && active.length > 0 && (
              <tfoot className="border-t border-border bg-background-secondary text-sm" data-testid="lines-total">
                <tr>
                  <td className={cell} colSpan={7}>
                    List total for one billing period
                  </td>
                  <td className={numberCell}>{formatAmount(pricing.totals.list, currency)}</td>
                  <td colSpan={2} />
                </tr>
                {pricing.totals.discountAmount !== 0 && (
                  <tr>
                    <td className={cell} colSpan={7}>
                      Pricing rule and HubSpot line discounts
                    </td>
                    <td className={numberCell}>{formatAmount(-pricing.totals.discountAmount, currency)}</td>
                    <td colSpan={2} />
                  </tr>
                )}
                <tr>
                  <td className={cell} colSpan={7}>
                    Amount for one billing period after the push
                  </td>
                  <td className={numberCell}>{formatAmount(pricing.totals.computed, currency)}</td>
                  <td colSpan={2} />
                </tr>
                {pricing.termTotals && (
                  <>
                    <tr data-testid="lines-total-recurring">
                      <td className={cell} colSpan={8}>
                        Recurring per year
                      </td>
                      <td className={numberCell}>{formatAmount(pricing.termTotals.recurringAnnual, currency)}</td>
                      <td />
                    </tr>
                    <tr data-testid="lines-total-one-time">
                      <td className={cell} colSpan={8}>
                        One-time fees
                      </td>
                      <td className={numberCell}>{formatAmount(pricing.termTotals.oneTime, currency)}</td>
                      <td />
                    </tr>
                    <tr data-testid="lines-total-acv">
                      <td className={cell} colSpan={8}>
                        Annual contract value (ACV)
                      </td>
                      <td className={numberCell}>{formatAmount(pricing.termTotals.acv, currency)}</td>
                      <td />
                    </tr>
                    <tr className="font-semibold text-foreground" data-testid="lines-total-tcv">
                      <td className={cell} colSpan={8}>
                        Total contract value (TCV) after the push
                      </td>
                      <td className={numberCell}>{formatAmount(pricing.termTotals.tcv, currency)}</td>
                      <td />
                    </tr>
                    <tr>
                      <td className={`${cell} text-xs font-normal text-foreground-muted`} colSpan={10} data-testid="lines-total-method">
                        Each line&apos;s term total is its amount per billing period times the billing periods in its term. ACV counts each recurring line for one year (its whole term when that is shorter) plus one-time fees, as HubSpot&apos;s annual contract value does; TCV counts every line for its whole term and one-time fees once.
                      </td>
                    </tr>
                  </>
                )}
              </tfoot>
            )}
          </table>
        </div>
      )}

      {pickerOpen ? (
        <ProductPicker
          currency={currency}
          onClose={() => setPickerOpen(false)}
          onAdd={(added) => {
            setPushed(null);
            setLines([...lines, ...added]);
            setPickerOpen(false);
          }}
        />
      ) : (
        (active.length > 0 || change.archives.length > 0) && (
          <button type="button" onClick={() => setPickerOpen(true)} className={quietBtn} data-testid="lines-add">
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add a product
          </button>
        )
      )}

      {termCheck?.status === 'mismatch' && (
        <div className="rounded-md border border-warning bg-warning-muted px-3 py-2 text-sm text-foreground" role="alert" data-testid="term-check-warning">
          <p className="flex items-start gap-1.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
            {termCheckMessage(termCheck, (n) => formatAmount(n, currency))} Nothing was changed; check the lines&apos; terms and billing frequencies in HubSpot.
          </p>
          {termCheck.lines.length > 0 && (
            <ul className="mt-1 list-disc pl-5 text-xs text-foreground-secondary">
              {termCheck.lines.map((l) => (
                <li key={l.hubspotId}>
                  {l.name}: HubSpot {l.hubspotTcv === null ? 'has no total contract value' : formatAmount(l.hubspotTcv, currency)}, this quote {formatAmount(l.quoteTcv, currency)}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {pushed && (
        <p className="flex items-start gap-1.5 rounded-md bg-success-muted px-3 py-2 text-sm text-success" data-testid="push-success">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          HubSpot now holds these lines: {pushed.created.length} created, {pushed.updated} updated and {pushed.archived} removed, and every line was read back from HubSpot to confirm it.
        </p>
      )}

      {pushError && (
        <div className="rounded-md bg-danger-muted px-3 py-2 text-sm text-danger" role="alert" data-testid="push-error">
          <p className="flex items-start gap-1.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            {pushError.message}
          </p>
          {pushErr?.body.quotes && (
            <ul className="mt-2 space-y-1">
              {pushErr.body.quotes.map((q) => (
                <li key={q.buildId} className="flex items-center justify-between gap-2">
                  <span>
                    {q.name} is {q.state === 'APPROVED' ? 'approved' : 'awaiting approval'}.
                  </span>
                  <button type="button" onClick={() => withdraw(q.buildId)} disabled={withdrawing !== null} className="shrink-0 font-medium underline" data-testid="withdraw-approval">
                    {withdrawing === q.buildId ? 'Withdrawing the approval…' : 'Withdraw the approval and edit'}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {pushErr?.body.conflicts && (
            <>
              <ul className="mt-2 list-disc pl-5">
                {pushErr.body.conflicts.map((c) => (
                  <li key={`${c.hubspotId}-${c.reason}`}>
                    {c.name}:{' '}
                    {c.reason === 'added_in_hubspot' ? 'added in HubSpot' : c.reason === 'deleted_in_hubspot' ? 'deleted in HubSpot' : 'quantity or start date changed in HubSpot'}
                  </li>
                ))}
              </ul>
              <button type="button" onClick={reloadFromHubSpot} disabled={reloading} className="mt-2 font-medium underline" data-testid="reload-from-hubspot">
                <RefreshCw className="mr-1 inline h-3 w-3" aria-hidden="true" />
                Reload the lines from HubSpot (your staged changes are discarded)
              </button>
            </>
          )}
          {pushErr?.body.problems && (
            <ul className="mt-2 list-disc pl-5">
              {pushErr.body.problems.map((p) => (
                <li key={p.key}>{p.message}</li>
              ))}
            </ul>
          )}
          {pushErr?.body.mismatches && (
            <ul className="mt-2 list-disc pl-5" data-testid="push-mismatches">
              {pushErr.body.mismatches.map((m) => (
                <li key={`${m.hubspotId}-${m.field}`}>
                  {m.name}: expected {m.field.replace('_', ' ')} {m.expected}, HubSpot holds {m.actual}
                </li>
              ))}
            </ul>
          )}
          {pushErr?.body.completed && (
            <p className="mt-2">
              Completed before the error: {pushErr.body.completed.created} of {pushErr.body.completed.createTotal} new lines created
              {pushErr.body.completed.updated ? ', changed lines updated' : ''}
              {pushErr.body.completed.archived ? ', removed lines archived' : ''}
              {pushErr.body.completed.repriced ? ', prices written' : ''}.
            </p>
          )}
        </div>
      )}

      {(active.length > 0 || changeCount > 0) && !confirming && (
        <button
          type="button"
          onClick={() => {
            setPushError(null);
            setConfirming(true);
          }}
          disabled={pushing || pricingStale || (pricing?.problems.length ?? 0) > 0}
          className={primaryBtn}
          data-testid="push-open"
        >
          <Upload className="h-4 w-4" aria-hidden="true" />
          Push the lines and final prices to HubSpot
        </button>
      )}

      {confirming && (
        <div className="rounded-md border border-warning bg-warning-muted p-3 text-sm" data-testid="push-confirm">
          <p className="font-medium text-foreground">These changes will be written to the HubSpot deal.</p>
          <ul className="mt-2 list-disc space-y-0.5 pl-5 text-foreground-secondary">
            {change.creates.map((l) => (
              <li key={l.key}>
                Create {l.name || 'a new line'}, quantity {l.quantity}
              </li>
            ))}
            {change.updates.map(({ line, what }) => (
              <li key={line.key}>
                Update {line.name}: {what}
              </li>
            ))}
            {change.archives.map((l) => (
              <li key={l.key}>Remove {l.name} from the deal</li>
            ))}
            {shape.changes.map((c) => (
              <li key={`shape-${c.name}`} data-testid="push-shape-change">
                {c.kind === 'merge'
                  ? `${c.name}: the ${c.years} years are the same, so they are written as one line of ${formatTermMonths(c.years * 12)}`
                  : `${c.name}: the years differ, so each of the ${c.years} years is written as its own 12-month line`}
              </li>
            ))}
            {lines
              .filter((l) => !l.removed && priceByKey.get(l.key)?.manualEdit && !priceByKey.get(l.key)?.overridden)
              .map((l) => {
                const p = priceByKey.get(l.key)!;
                return <li key={`restore-${l.key}`}>{`Restore ${l.name} to the price book price of ${formatAmount(p.unitPrice, currency)} (HubSpot holds ${formatAmount(p.manualEdit!.hubspotPrice, currency)})`}</li>;
              })}
            {pricingEnabled && <li>Write the prices shown above to every line that is not pinned</li>}
          </ul>
          <div className="mt-3 flex gap-2">
            <button type="button" onClick={push} disabled={pushing} className={primaryBtn} data-testid="push-confirm-button">
              {pushing ? 'Pushing to HubSpot…' : 'Confirm and push to HubSpot'}
            </button>
            <button type="button" onClick={() => setConfirming(false)} disabled={pushing} className={quietBtn} data-testid="push-keep-editing">
              Keep editing
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
