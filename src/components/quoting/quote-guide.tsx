"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { quotingQuotesApi, quoteLinesApi, QuoteLinesPushError } from "@/lib/quoting/client";
import type { CatalogProduct } from "@/lib/quoting/products";
import { QUOTE_STEPS, builderHref, pricedRows, quoteStepProblem, type QuoteStep } from "@/lib/quoting/quote-guide";
import type { StagedPricingResult } from "@/lib/quoting/staged-pricing";
import { multiYearLines, StagedLineInputError, type StagedLine } from "@/lib/quoting/staged-lines";
import type { QuotingDealSearchResult, QuoteSummary } from "@/lib/quoting/types";
import { Input } from "@/components/ui/input";
import { quotingFetch } from "@/components/settings/quoting/api";
import { money } from "@/components/settings/quoting/entry-fields";
import type { TemplateSummary } from "@/components/settings/quoting/templates-page";
import { DealPicker } from "./deal-picker";
import { GuideChoice, GuideModal } from "./guide-modal";

const newKey = () => `n_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
const message = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

const HEADINGS: Record<QuoteStep, string> = {
  overview: "Build a quote one decision at a time.",
  deal: "Choose the deal the quote is for.",
  name: "Name the quote and decide whether it is the deal's primary quote.",
  products: "Choose the products and quantities on the quote.",
  prices: "Check the prices before the lines are saved.",
  push: "Save the line items and decide whether to push them to HubSpot now.",
  template: "Choose the quote template, then open the draft in the builder.",
};

interface PushOutcome {
  ok: boolean;
  text: string;
  details: string[];
}

function describePush(err: unknown): PushOutcome {
  if (!(err instanceof QuoteLinesPushError)) return { ok: false, text: `The push failed: ${message(err, "unknown error")}`, details: [] };
  const b = err.body;
  const details = [
    ...(b.quotes ?? []).map((q) => `${q.name} is ${q.state === "APPROVED" ? "approved" : "awaiting approval"}, so its lines are locked until the approval is withdrawn.`),
    ...(b.conflicts ?? []).map((c) => `${c.name} was ${c.reason === "added_in_hubspot" ? "added in HubSpot" : c.reason === "deleted_in_hubspot" ? "deleted in HubSpot" : "changed in HubSpot"} after the lines were loaded.`),
    ...(b.problems ?? []).map((p) => p.message),
    ...(b.mismatches ?? []).map((m) => `${m.name}: expected ${m.field.replace("_", " ")} ${m.expected}, HubSpot holds ${m.actual}.`),
  ];
  return { ok: false, text: err.message, details };
}

export function QuoteGuide({ onClose, initialDeal }: { onClose: () => void; initialDeal?: { id: string; name: string } }) {
  const router = useRouter();
  const [index, setIndex] = useState(initialDeal ? QUOTE_STEPS.indexOf("name") : 0);
  const [deal, setDeal] = useState<{ id: string; name: string; amount?: number | null; currency?: string | null } | null>(initialDeal ?? null);
  const [existing, setExisting] = useState<{ dealId: string; quotes: QuoteSummary[] | null; error: string | null } | null>(null);
  const [name, setName] = useState(initialDeal ? `${initialDeal.name} — quote` : "");
  const [makePrimary, setMakePrimary] = useState(true);
  const [quoteId, setQuoteId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [stepError, setStepError] = useState<string | null>(null);

  const [currency, setCurrency] = useState<string | null>(null);
  const [lines, setLines] = useState<StagedLine[]>([]);
  const [linesError, setLinesError] = useState<string | null>(null);
  const [linesAttempt, setLinesAttempt] = useState(0);
  const [catalog, setCatalog] = useState<CatalogProduct[] | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<CatalogProduct | null>(null);
  const [quantity, setQuantity] = useState("1");
  const [startDate, setStartDate] = useState("");
  const [addError, setAddError] = useState<string | null>(null);

  const [pricing, setPricing] = useState<{ key: string; result: StagedPricingResult } | null>(null);
  const [pricingError, setPricingError] = useState<string | null>(null);
  const [pricingAttempt, setPricingAttempt] = useState(0);
  const [saved, setSaved] = useState(false);
  const [pushOutcome, setPushOutcome] = useState<PushOutcome | null>(null);

  const [templates, setTemplates] = useState<TemplateSummary[] | null>(null);
  const [templatesError, setTemplatesError] = useState<string | null>(null);
  const [templateId, setTemplateId] = useState<string | null>(null);

  const step = QUOTE_STEPS[index];
  const linesKey = JSON.stringify(lines);

  // The deal's existing quotes, shown once a deal is chosen; the first quote on a deal is always primary.
  useEffect(() => {
    if (!deal) return;
    let cancelled = false;
    quotingQuotesApi
      .list(deal.id)
      .then((quotes) => !cancelled && setExisting({ dealId: deal.id, quotes, error: null }))
      .catch((err) => !cancelled && setExisting({ dealId: deal.id, quotes: null, error: `The deal's existing quotes could not be loaded, so the guide cannot tell whether this is its first quote: ${message(err, "unknown error")}` }));
    return () => {
      cancelled = true;
    };
  }, [deal]);
  const dealQuotes = existing?.dealId === deal?.id ? existing : null;
  const isFirst = dealQuotes?.quotes?.length === 0;

  // The quote's current HubSpot lines and its currency, once the draft exists.
  useEffect(() => {
    if (!quoteId) return;
    let cancelled = false;
    quoteLinesApi
      .live(quoteId)
      .then((live) => {
        if (cancelled) return;
        setLinesError(null);
        setCurrency(live.currency);
        setLines(live.lines);
      })
      .catch((err) => !cancelled && setLinesError(message(err, "The deal's line items could not be loaded.")));
    return () => {
      cancelled = true;
    };
  }, [quoteId, linesAttempt]);

  useEffect(() => {
    if (!currency) return;
    let cancelled = false;
    quoteLinesApi
      .products(currency)
      .then((list) => {
        if (cancelled) return;
        setCatalogError(null);
        setCatalog(list);
      })
      .catch((err) => !cancelled && setCatalogError(message(err, "The product library could not be loaded.")));
    return () => {
      cancelled = true;
    };
  }, [currency, linesAttempt]);

  // Price the lines whenever the review step is shown for a new set of lines.
  useEffect(() => {
    if (step !== "prices" || !quoteId || pricing?.key === linesKey) return;
    let cancelled = false;
    quoteLinesApi
      .price(quoteId, lines)
      .then((result) => {
        if (cancelled) return;
        setPricingError(null);
        setPricing({ key: linesKey, result });
      })
      .catch((err) => !cancelled && setPricingError(message(err, "The prices could not be worked out.")));
    return () => {
      cancelled = true;
    };
  }, [step, quoteId, lines, linesKey, pricing?.key, pricingAttempt]);

  useEffect(() => {
    if (step !== "template" || templates) return;
    let cancelled = false;
    quotingFetch<{ templates: TemplateSummary[] }>("templates")
      .then((body) => {
        if (cancelled) return;
        setTemplatesError(null);
        setTemplates(body.templates.filter((t) => t.active));
      })
      .catch((err) => !cancelled && setTemplatesError(message(err, "The templates could not be loaded.")));
    return () => {
      cancelled = true;
    };
  }, [step, templates]);

  const currentPricing = pricing?.key === linesKey ? pricing.result : null;
  const rows = useMemo(() => (currentPricing ? pricedRows(lines, currentPricing) : []), [currentPricing, lines]);
  const noticeByKey = useMemo(() => new Map((currentPricing?.notices ?? []).map((n) => [n.key, n.message])), [currentPricing]);
  const blockedReason = quoteStepProblem(step, { dealId: deal?.id ?? null, name, lines, pricing: currentPricing, pricingError, saved });

  const changeLines = (next: StagedLine[]) => {
    setLines(next);
    setSaved(false);
    setPushOutcome(null);
  };

  const createDraft = async () => {
    if (!deal) return;
    setBusy(true);
    setStepError(null);
    try {
      const quote = await quotingQuotesApi.create({ dealId: deal.id, name: name.trim(), makePrimary: isFirst || makePrimary });
      setQuoteId(quote.id);
      setIndex((i) => i + 1);
    } catch (err) {
      setStepError(`The draft quote could not be created: ${message(err, "unknown error")}`);
    } finally {
      setBusy(false);
    }
  };

  const saveLines = async (push: boolean) => {
    if (!quoteId) return;
    setBusy(true);
    setPushOutcome(null);
    setStepError(null);
    try {
      await quoteLinesApi.save(quoteId, lines);
    } catch (err) {
      setStepError(`The line items could not be saved: ${message(err, "unknown error")}`);
      setBusy(false);
      return;
    }
    if (!push) {
      setSaved(true);
      setPushOutcome({ ok: true, text: "The line items are saved on the quote but not pushed. The quote document shows the deal's current HubSpot lines until you push them from the line items step.", details: [] });
      setBusy(false);
      return;
    }
    try {
      const result = await quoteLinesApi.push(quoteId);
      setSaved(true);
      setLines(result.lines);
      setPushOutcome(
        result.status === "pushed"
          ? { ok: true, text: `The line items are in HubSpot: ${result.created.length} created, ${result.updated} updated, ${result.archived} removed.`, details: [] }
          : { ok: false, text: "The push finished, but HubSpot does not hold what was written for some lines.", details: result.mismatches.map((m) => `${m.name}: expected ${m.field.replace("_", " ")} ${m.expected}, HubSpot holds ${m.actual}.`) },
      );
    } catch (err) {
      // The lines are saved even though the push failed, so the user can carry on and push from the line items step.
      setSaved(true);
      setPushOutcome(describePush(err));
    } finally {
      setBusy(false);
    }
  };

  const add = () => {
    if (!chosen) return;
    setAddError(null);
    try {
      const recurring = Boolean(chosen.recurringBillingFrequency);
      if (recurring && !startDate) throw new StagedLineInputError("This product bills on a schedule, so choose its start date.");
      const added = multiYearLines({ product: chosen, years: 1, startDate: startDate || "2000-01-01", upliftPercent: 0, quantity: Number(quantity), newKey });
      changeLines([...lines, ...(startDate ? added : added.map((l) => ({ ...l, startDate: null })))]);
      setChosen(null);
      setQuantity("1");
      setStartDate("");
    } catch (err) {
      setAddError(err instanceof StagedLineInputError ? err.message : "This product could not be added.");
    }
  };

  const lineItemsHref = deal && quoteId ? `/quoting/build/lines?dealId=${encodeURIComponent(deal.id)}&quoteId=${encodeURIComponent(quoteId)}` : null;

  const onNext =
    step === "name" && !quoteId
      ? createDraft
      : step === "template"
        ? () => {
            if (deal && quoteId) router.push(builderHref(deal.id, quoteId, templateId));
            onClose();
          }
        : () => {
            setStepError(null);
            setIndex((i) => i + 1);
          };
  const nextLabel = step === "name" && !quoteId ? (busy ? "Creating the draft…" : "Create the draft quote") : step === "template" ? "Open the draft in the builder" : "Next";

  const retryBox = (text: string, retry: () => void) => (
    <div className="rounded-md bg-danger-muted px-3 py-2 text-sm text-danger" role="alert">
      {text}{" "}
      <button type="button" className="underline" data-testid="guide-retry" onClick={retry}>
        Try again
      </button>
    </div>
  );

  let explanation: React.ReactNode = null;
  let body: React.ReactNode = null;

  if (step === "overview") {
    explanation = "The guide creates an ordinary quote: it appears on the quote board, goes through approval and exports like any other. Nothing is created until you confirm the quote's name.";
    body = (
      <ol className="list-decimal space-y-1 pl-5 text-sm text-foreground" data-testid="guide-overview">
        <li>Choose the deal the quote is for.</li>
        <li>Name the quote and decide whether it is the deal&apos;s primary quote; this creates the draft.</li>
        <li>Choose the products and quantities; the deal&apos;s existing HubSpot line items are loaded first.</li>
        <li>Check each line&apos;s price and the quote total.</li>
        <li>Save the line items, and push them to HubSpot now or later.</li>
        <li>Choose the template, then open the draft in the builder to finish the document and send it for approval.</li>
      </ol>
    );
  } else if (step === "deal") {
    explanation = "Search the deals synced from HubSpot. You only see deals your quoting access lets you quote.";
    body = (
      <div className="space-y-3">
        <DealPicker
          actionLabel="Choose this deal"
          autoFocus
          onSelect={(d: QuotingDealSearchResult) => {
            setDeal({ id: d.id, name: d.dealname, amount: d.amount, currency: d.currency });
            setName(`${d.dealname} — quote`);
          }}
        />
        {deal && (
          <div className="rounded-md border border-accent bg-accent-light px-3 py-2 text-sm" data-testid="guide-deal-chosen">
            <p className="font-medium text-foreground">{`Chosen: ${deal.name}${deal.amount != null ? `, ${money(deal.amount, deal.currency ?? "USD")}` : ""}`}</p>
            {dealQuotes?.error ? (
              <p className="text-danger">{dealQuotes.error}</p>
            ) : !dealQuotes ? (
              <p className="text-foreground-muted">Checking the deal&apos;s existing quotes…</p>
            ) : dealQuotes.quotes!.length === 0 ? (
              <p className="text-foreground-secondary">This deal has no quotes yet, so this one will be its primary quote.</p>
            ) : (
              <p className="text-foreground-secondary">{`This deal already has ${dealQuotes.quotes!.length} ${dealQuotes.quotes!.length === 1 ? "quote" : "quotes"}: ${dealQuotes.quotes!.map((q) => `${q.name}${q.isPrimary ? " (primary)" : ""}`).join(", ")}.`}</p>
            )}
          </div>
        )}
      </div>
    );
  } else if (step === "name") {
    explanation =
      "The primary quote is the one the deal's amount and line items follow, and the one the quote board and approvals show for the deal. A deal's first quote is always primary; a later quote can take over as primary or sit beside it as an alternative.";
    body = (
      <div className="space-y-3">
        <label className="block text-sm font-medium text-foreground">
          Quote name
          <Input value={name} data-testid="guide-quote-name" onChange={(e) => setName(e.target.value)} disabled={quoteId !== null} aria-label="Quote name" className="mt-1" />
        </label>
        <label className="flex items-center gap-2 text-sm text-foreground">
          <input type="checkbox" data-testid="guide-primary" checked={isFirst || makePrimary} disabled={isFirst || quoteId !== null} onChange={(e) => setMakePrimary(e.target.checked)} />
          Make this the primary quote
        </label>
        {isFirst && <p className="text-xs text-foreground-muted">This is the deal&apos;s first quote, so it is primary.</p>}
        {quoteId && <p className="text-xs text-foreground-muted">The draft is created. You can rename it later in the builder.</p>}
        {stepError && <p className="rounded-md bg-danger-muted px-3 py-2 text-sm text-danger" data-testid="guide-step-error">{stepError}</p>}
      </div>
    );
  } else if (step === "products") {
    explanation = `Each line's price comes from the product's price book entry where one is active, otherwise from its HubSpot price, and your pricing rules then apply on top. Products are listed in the deal's currency${currency ? ` (${currency})` : ""}. Multi-year terms and pinned prices are set on the full line items step.`;
    const q = query.trim().toLowerCase();
    const matches = (catalog ?? []).filter((p) => !q || p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q)).slice(0, 30);
    body = linesError ? (
      retryBox(`The deal's line items could not be loaded: ${linesError}`, () => setLinesAttempt((a) => a + 1))
    ) : currency === null ? (
      <p className="text-sm text-foreground-muted">Loading the deal&apos;s line items…</p>
    ) : (
      <div className="space-y-3">
        <div className="space-y-1" data-testid="guide-lines">
          <p className="text-sm font-medium text-foreground">{lines.filter((l) => !l.removed).length ? "Lines on this quote" : "This deal has no line items yet."}</p>
          {lines.map((l) =>
            l.removed ? null : (
              <div key={l.key} className="flex flex-wrap items-center gap-2 rounded border border-border px-2 py-1 text-sm" data-testid="guide-line">
                <span className="min-w-0 flex-1 truncate">{`${l.name}${l.hubspotId ? " (in HubSpot)" : " (new)"}${l.startDate ? `, starts ${l.startDate}` : ""}`}</span>
                <Input
                  type="number"
                  min="1"
                  aria-label={`Quantity of ${l.name}`}
                  data-testid="guide-line-qty"
                  className="w-24"
                  value={String(l.quantity)}
                  onChange={(e) => changeLines(lines.map((x) => (x.key === l.key ? { ...x, quantity: Number(e.target.value) } : x)))}
                />
                <button
                  type="button"
                  className="text-xs text-danger underline"
                  data-testid="guide-line-remove"
                  onClick={() => changeLines(l.hubspotId ? lines.map((x) => (x.key === l.key ? { ...x, removed: true } : x)) : lines.filter((x) => x.key !== l.key))}
                >
                  Remove
                </button>
              </div>
            ),
          )}
        </div>
        <div className="space-y-2 rounded-md border border-border bg-background-secondary p-3">
          <p className="text-sm font-medium text-foreground">Add a product from the HubSpot product library</p>
          {catalogError ? (
            retryBox(`The product library could not be loaded: ${catalogError}`, () => setLinesAttempt((a) => a + 1))
          ) : !catalog ? (
            <p className="text-sm text-foreground-muted">Loading the product library…</p>
          ) : (
            <>
              <Input placeholder="Search by product name or SKU" data-testid="guide-product-search" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search products" />
              {catalog.length === 0 ? (
                <p className="text-sm text-foreground-secondary" data-testid="guide-catalog-empty">
                  {"The HubSpot product library has no products yet. An admin can create one in "}
                  <Link href="/settings#quoting-products" className="text-accent underline">
                    Settings, Quoting, Price Book
                  </Link>
                  {" with New product, or add it in HubSpot's product library."}
                </p>
              ) : (
                <div className="max-h-48 space-y-1 overflow-y-auto">
                  {matches.map((p) => (
                    <GuideChoice key={p.id} selected={chosen?.id === p.id} onSelect={() => setChosen(p)} title={p.name} testId="guide-catalog-product">
                      {p.unavailableReason ?? `${p.sku || "No SKU"}${p.listPrice !== null ? `, HubSpot price ${money(p.listPrice, currency)}` : ""}${p.recurringBillingFrequency ? ", billed on a schedule" : ""}`}
                    </GuideChoice>
                  ))}
                  {matches.length === 0 && <p className="text-sm text-foreground-secondary">No product matches that search.</p>}
                </div>
              )}
              {chosen && (
                <div className="flex flex-wrap items-end gap-2">
                  <label className="text-xs text-foreground-secondary">
                    Quantity
                    <Input type="number" min="1" data-testid="guide-add-qty" value={quantity} onChange={(e) => setQuantity(e.target.value)} className="w-24" aria-label="Quantity to add" />
                  </label>
                  <label className="text-xs text-foreground-secondary">
                    {chosen.recurringBillingFrequency ? "Start date" : "Start date (optional)"}
                    <Input type="date" data-testid="guide-start-date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className="w-40" aria-label="Start date" />
                  </label>
                  <button type="button" onClick={add} disabled={Boolean(chosen.unavailableReason)} className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50" data-testid="guide-add-line">
                    {`Add ${chosen.name}`}
                  </button>
                </div>
              )}
              {addError && <p className="text-sm text-danger" data-testid="guide-add-error">{addError}</p>}
            </>
          )}
        </div>
      </div>
    );
  } else if (step === "prices") {
    explanation = "These are the prices the quote engine works out for each line: the list price from the price book or HubSpot, then your pricing rules. The total is the engine's own total, in the deal's currency.";
    body = pricingError ? (
      retryBox(`The prices could not be worked out: ${pricingError}`, () => setPricingAttempt((a) => a + 1))
    ) : !currentPricing ? (
      <p className="text-sm text-foreground-muted">Working out the prices…</p>
    ) : (
      <div className="space-y-2">
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="guide-price-table">
            <thead className="text-left text-xs text-foreground-secondary">
              <tr>
                <th className="px-2 py-1">Line</th>
                <th className="px-2 py-1 text-right">Quantity</th>
                <th className="px-2 py-1 text-right">List price</th>
                <th className="px-2 py-1 text-right">Price</th>
                <th className="px-2 py-1 text-right">Line total</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} className="border-t border-border" data-testid="guide-price-row">
                  <td className="px-2 py-1">
                    <span className="block text-foreground">{r.name}</span>
                    <span className="block text-xs text-foreground-muted">{`${r.source}${r.discountPercent ? `; ${r.discountPercent}% below list` : ""}`}</span>
                    {noticeByKey.has(r.key) && (
                      <span className="mt-1 block rounded bg-warning-muted px-2 py-1 text-xs text-foreground" data-testid="line-notice">
                        {noticeByKey.get(r.key)}
                      </span>
                    )}
                  </td>
                  <td className="px-2 py-1 text-right tabular-nums">{r.quantity}</td>
                  <td className="px-2 py-1 text-right tabular-nums">{money(r.listUnitPrice, currentPricing.currency)}</td>
                  <td className="px-2 py-1 text-right tabular-nums">{money(r.unitPrice, currentPricing.currency)}</td>
                  <td className="px-2 py-1 text-right tabular-nums">{money(r.amount, currentPricing.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-sm font-medium text-foreground" data-testid="guide-total">
          {`The quote total is ${money(currentPricing.totals.computed, currentPricing.currency)}${currentPricing.totals.discountAmount > 0 ? `, ${money(currentPricing.totals.discountAmount, currentPricing.currency)} below the list total of ${money(currentPricing.totals.list, currentPricing.currency)}` : ""}.`}
        </p>
        {currentPricing.problems.length > 0 && (
          <ul className="list-disc pl-5 text-sm text-danger" data-testid="guide-price-problems">
            {currentPricing.problems.map((p) => (
              <li key={p.key}>{p.message}</li>
            ))}
          </ul>
        )}
      </div>
    );
  } else if (step === "push") {
    explanation =
      "Saving keeps these lines on the quote. Pushing also writes them to the deal's line items in HubSpot, creating, updating or removing lines there, and the quote document is built from the deal's HubSpot lines. Push now if the document should show these lines; otherwise you can push later from the line items step.";
    body = (
      <div className="space-y-3">
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => saveLines(true)} disabled={busy} className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50" data-testid="guide-save-push">
            {busy ? "Saving…" : "Save and push to HubSpot"}
          </button>
          <button type="button" onClick={() => saveLines(false)} disabled={busy} className="rounded-md border border-border px-3 py-1.5 text-sm disabled:opacity-50" data-testid="guide-save-only">
            Save without pushing
          </button>
        </div>
        {stepError && <p className="rounded-md bg-danger-muted px-3 py-2 text-sm text-danger" role="alert" data-testid="guide-step-error">{stepError}</p>}
        {pushOutcome && (
          <div className={`rounded-md px-3 py-2 text-sm ${pushOutcome.ok ? "bg-success-muted text-foreground" : "bg-danger-muted text-danger"}`} role="status" data-testid="guide-push-outcome">
            <p>{pushOutcome.text}</p>
            {pushOutcome.details.length > 0 && (
              <ul className="mt-1 list-disc pl-5">
                {pushOutcome.details.map((d) => (
                  <li key={d}>{d}</li>
                ))}
              </ul>
            )}
            {!pushOutcome.ok && lineItemsHref && (
              <a href={lineItemsHref} className="mt-1 inline-block font-medium underline">
                Open the full line items step to resolve this
              </a>
            )}
          </div>
        )}
      </div>
    );
  } else if (step === "template") {
    explanation = "A template decides which sections the quote document starts with. Letting the template rules choose picks the template your admins set for deals like this one; you can still switch templates in the builder.";
    body = templatesError ? (
      retryBox(`The templates could not be loaded: ${templatesError}`, () => setTemplates(null))
    ) : !templates ? (
      <p className="text-sm text-foreground-muted">Loading the templates…</p>
    ) : (
      <div className="space-y-2">
        <GuideChoice selected={templateId === null} onSelect={() => setTemplateId(null)} title="Let the template rules choose (recommended)" testId="guide-template-auto">
          The builder picks the template that matches this deal.
        </GuideChoice>
        {templates.map((t) => (
          <GuideChoice key={t.id} selected={templateId === t.id} onSelect={() => setTemplateId(t.id)} title={`${t.name}${t.isDefault ? " (default)" : ""}`} testId="guide-template-option">
            {t.description ?? "No description."}
          </GuideChoice>
        ))}
      </div>
    );
  }

  const closeConfirm = quoteId
    ? {
        message: `The draft quote "${name.trim()}" is already saved on the deal${pushOutcome?.ok && saved ? ", and any lines you pushed stay in HubSpot" : ""}. Keep the draft to finish it later from the quote board, or delete it.`,
        options: [
          { label: "Keep the draft", onClick: onClose },
          {
            label: "Delete the draft",
            danger: true,
            onClick: async () => {
              try {
                await quotingQuotesApi.remove(quoteId);
                onClose();
              } catch (err) {
                setStepError(`The draft could not be deleted: ${message(err, "unknown error")}`);
              }
            },
          },
        ],
      }
    : deal
      ? { message: "Leave the guide? Nothing has been created yet, so the choices you made will be lost.", options: [{ label: "Discard my choices", danger: true, onClick: onClose }] }
      : null;

  return (
    <GuideModal
      title="Guided quote"
      testId="quote-guide"
      step={index + 1}
      stepCount={QUOTE_STEPS.length}
      heading={HEADINGS[step]}
      explanation={explanation}
      onClose={onClose}
      closeConfirm={closeConfirm}
      onBack={index > 0 && !(step === "products" && quoteId) ? () => setIndex((i) => i - 1) : undefined}
      onNext={onNext}
      nextLabel={nextLabel}
      blockedReason={blockedReason}
      busy={busy}
    >
      {stepError && step !== "name" && step !== "push" && <p className="rounded-md bg-danger-muted px-3 py-2 text-sm text-danger" data-testid="guide-step-error">{stepError}</p>}
      {body}
    </GuideModal>
  );
}
