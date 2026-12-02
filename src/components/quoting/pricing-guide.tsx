"use client";

import { useMemo, useState } from "react";
import { Input } from "@/components/ui/input";
import { shadowSentence, shadowedBooks } from "@/lib/quoting/price-book";
import type { CatalogProduct } from "@/lib/quoting/products";
import { validatePricingRule } from "@/lib/quoting/rules/pricing";
import type { PricingRule as PricingDocument } from "@/lib/quoting/rules/types";
import { MODEL_GUIDANCE, PRODUCT_STEPS, RULE_STEPS, productStepProblem, ruleStepProblem, type BookModel, type ProductStep, type RuleStep } from "@/lib/quoting/pricing-guide";
import { errorText, quotingFetch, useLoad } from "@/components/settings/quoting/api";
import { ConditionBuilder, useFieldCatalog } from "@/components/settings/quoting/condition-builder";
import { CurrencyFields, DiscountFields, EntrySample, MinimumField, PriceFields, describeEntry, saveEntry, useEntryForm } from "@/components/settings/quoting/entry-fields";
import { ACTION_GUIDANCE, ACTION_KEYS, APPLIES_GUIDANCE, APPLIES_KEYS, buildDocument, emptyForm, type ActionKey, type PricingForm } from "@/components/settings/quoting/pricing-form";
import { Help, RuleAmountFields, type PricingRule } from "@/components/settings/quoting/pricing-page";
import { PRICING_TEMPLATES } from "@/components/settings/quoting/pricing-templates";
import { PreviewDialog, formForEntry, type Book, type Entry } from "@/components/settings/quoting/products-page";
import { NewProductForm } from "@/components/settings/quoting/new-product-form";
import { describeCondition, describePricingRule } from "@/components/settings/quoting/rule-sentence";
import { DRAFT_RULE_ID, PricingRuleTest } from "@/components/settings/quoting/rule-test-panel";
import { Check2, ErrorBox, Field } from "@/components/settings/quoting/ui";
import { GuideChoice, GuideModal } from "./guide-modal";

type Path = "product" | "rule" | null;

interface PriceBookData {
  priceBookEnabled: boolean;
  books: Book[];
  entries: Entry[];
}

const PRODUCT_HEADINGS: Record<ProductStep, string> = {
  kind: "Choose what kind of pricing you want to set up.",
  book: "Choose the price book this price belongs to.",
  product: "Choose the product you are pricing.",
  currencies: "Choose the currencies you sell this product in.",
  model: "Choose how the product's price depends on quantity.",
  prices: "Enter the prices for this model.",
  extras: "Add any standard discount or product minimum.",
  review: "Check the price before you save it.",
  saved: "The price is saved, and you can preview its effect before it goes live.",
};

const RULE_HEADINGS: Record<RuleStep, string> = {
  kind: "Choose what kind of pricing you want to set up.",
  start: "Start from a template or from a blank rule.",
  action: "Choose what the rule does to a line's price.",
  applies: "Choose which products the rule prices.",
  deals: "Choose which deals the rule applies to.",
  amounts: "Enter the rule's amounts.",
  settings: "Name the rule and decide when it runs.",
  review: "Check the rule before you save it.",
  saved: "The rule is saved.",
};

const KIND_EXPLANATION =
  "Quote prices are worked out in two layers. A product's standard price comes from its price book entry, and it applies to every deal the book covers. Pricing rules then adjust prices on the deals that match them, such as a volume discount on large deals.";

function parsesOrBlank(text: string): boolean {
  if (!text.trim()) return true;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

export function PricingGuide({ onClose, initial }: { onClose: (changed: boolean) => void; initial?: { bookId: string; productId: string } }) {
  const catalog = useFieldCatalog();
  const priceBook = useLoad(() => quotingFetch<PriceBookData>("price-book"));
  const products = useLoad(() => quotingFetch<{ products: CatalogProduct[] }>("products?currency=USD"));
  const rules = useLoad(() => quotingFetch<{ rules: PricingRule[] }>("pricing/rules"));

  const [path, setPath] = useState<Path>(initial ? "product" : null);
  const [index, setIndex] = useState(initial ? PRODUCT_STEPS.indexOf("currencies") : 0);
  const [bookId, setBookId] = useState<string | null>(initial?.bookId ?? null);
  const [productId, setProductId] = useState<string | null>(initial?.productId ?? null);
  const [prefilled, setPrefilled] = useState(!initial);
  const [query, setQuery] = useState("");
  const entryState = useEntryForm(() => formForEntry(null, "USD"));

  const [ruleForm, setRuleForm] = useState<PricingForm>(() => emptyForm("discount-percent"));
  const [template, setTemplate] = useState<string | null>(null);
  const [ruleName, setRuleName] = useState("");
  const [ruleDescription, setRuleDescription] = useState("");
  const [priority, setPriority] = useState("100");
  const [active, setActive] = useState(false);

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [previewing, setPreviewing] = useState(false);

  const steps: readonly string[] = path === "rule" ? RULE_STEPS : PRODUCT_STEPS;
  const step = steps[index];
  const book = priceBook.data?.books.find((b) => b.id === bookId) ?? null;
  const product = products.data?.products.find((p) => p.id === productId) ?? null;
  const existing = priceBook.data?.entries.find((e) => e.bookId === bookId && e.productId === productId) ?? null;
  const currency = entryState.form.currencies[0] ?? "USD";

  // Opened from a product row: load that product's entry once the book data arrives.
  if (!prefilled && priceBook.data) {
    setPrefilled(true);
    entryState.setForm(formForEntry(existing, "USD"));
  }

  const choose = (nextBook: string | null, nextProduct: string | null) => {
    const entry = priceBook.data?.entries.find((e) => e.bookId === nextBook && e.productId === nextProduct) ?? null;
    entryState.setForm(formForEntry(entry, "USD"));
  };

  const ruleDoc = useMemo(() => buildDocument(ruleForm), [ruleForm]);
  const amountProblems = useMemo(() => (ruleDoc.errors.length ? ruleDoc.errors : validatePricingRule(ruleDoc.doc).errors), [ruleDoc]);
  const whenParses = parsesOrBlank(ruleForm.when);
  const patchRule = (p: Partial<PricingForm>) => setRuleForm((f) => ({ ...f, ...p }));

  const blockedReason =
    step === "kind"
      ? path
        ? null
        : "Choose one of the two kinds of pricing."
      : path === "rule"
        ? ruleStepProblem(step as RuleStep, { appliesKey: ruleForm.appliesKey, appliesValue: ruleForm.appliesValue, whenParses, amountProblems, name: ruleName, priority })
        : productStepProblem(step as ProductStep, { bookId, productId, currencies: entryState.form.currencies, entry: entryState.built });

  const save = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      if (path === "product" && book && product) {
        await saveEntry(book.id, { id: product.id, name: product.name, sku: product.sku }, entryState.built);
        priceBook.reload();
      } else {
        await quotingFetch("pricing/rules", {
          method: "POST",
          body: { name: ruleName.trim(), description: ruleDescription.trim() || null, priority: Number(priority), active, ruleJson: ruleDoc.doc },
        });
      }
      setSaved(true);
      setIndex((i) => i + 1);
    } catch (err) {
      setSaveError(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  const onNext = step === "review" ? save : step === "saved" ? () => onClose(true) : () => setIndex((i) => i + 1);
  const nextLabel =
    step === "review"
      ? saving
        ? "Saving…"
        : path === "rule"
          ? "Save the rule"
          : existing?.active
            ? "Save as a draft"
            : "Save the entry (inactive)"
      : step === "saved"
        ? "Finish"
        : "Next";

  const loadError = (what: string, error: string, retry: () => void) => (
    <ErrorBox>
      {`The ${what} could not be loaded: ${error} `}
      <button type="button" className="underline" data-testid="guide-load-retry" onClick={retry}>
        Try again
      </button>
    </ErrorBox>
  );

  const ruleSentence = describePricingRule({ ...ruleDoc.doc, when: whenParses && ruleForm.when.trim() ? JSON.parse(ruleForm.when) : null } as PricingDocument, catalog.catalog);
  const buildRules = () => {
    if (amountProblems.length) return { error: `Fix the problems with the rule before testing it: ${amountProblems.join(" ")}` };
    const savedRules = (rules.data?.rules ?? []).filter((r) => r.active && r.ruleJson).map((r) => ({ ...r.ruleJson, id: r.id, name: r.name, priority: r.priority }));
    const draft = { ...ruleDoc.doc, id: DRAFT_RULE_ID, name: ruleName.trim() || "This rule", priority: Number(priority) || 0 };
    const order = (list: Array<{ priority: number }>) => [...list].sort((a, b) => a.priority - b.priority);
    return { withDraft: order([...savedRules, draft]), withoutDraft: order(savedRules) };
  };

  let explanation: React.ReactNode = KIND_EXPLANATION;
  let body: React.ReactNode = null;

  if (step === "kind") {
    body = (
      <div className="space-y-2">
        <GuideChoice selected={path === "product"} onSelect={() => setPath("product")} title="Set a product's standard price" testId="guide-kind-product">
          <span className="block">You choose a product, how its price depends on quantity, and the price in each currency. The price becomes that product&apos;s list price on every deal its price book covers.</span>
          <span className="block">Example: user licenses at $99 each for the first 50 and $79 each above that.</span>
        </GuideChoice>
        <GuideChoice selected={path === "rule"} onSelect={() => setPath("rule")} title="Adjust prices on certain deals" testId="guide-kind-rule">
          <span className="block">You write a rule that changes prices on the deals and products it matches, after the standard prices are set.</span>
          <span className="block">Example: 10% off every line when a deal&apos;s line items total more than 50,000.</span>
        </GuideChoice>
      </div>
    );
  } else if (path === "product") {
    if (priceBook.error) body = loadError("price books", priceBook.error, priceBook.reload);
    else if (!priceBook.data) body = <p className="text-sm text-foreground-muted">Loading the price books…</p>;
    else if (step === "book") {
      explanation =
        "A price book is a set of standard prices for the deals it covers. When several books cover a deal, the one with the lowest priority number prices a product, and a product the book has no entry for falls through to the next book or to its HubSpot price.";
      body =
        priceBook.data.books.length === 0 ? (
          <p className="text-sm text-foreground-secondary" data-testid="guide-no-books">No price book exists yet. Create one on the Product price books tab first, then come back to the guide.</p>
        ) : (
          <div className="space-y-2">
            {[...priceBook.data.books]
              .sort((a, b) => a.priority - b.priority)
              .map((b) => {
                const shadowNote = shadowSentence(shadowedBooks(priceBook.data!.books, b));
                return (
                  <GuideChoice
                    key={b.id}
                    selected={bookId === b.id}
                    onSelect={() => {
                      setBookId(b.id);
                      choose(b.id, productId);
                    }}
                    title={b.name}
                    testId="guide-book"
                  >
                    <span className="block">{`Priority ${b.priority}. ${b.when ? `Applies to deals where ${describeCondition(b.when, catalog.catalog)}.` : "Applies to every deal."}`}</span>
                    {shadowNote && (
                      <span className="mt-1 block rounded-md bg-warning-muted px-2 py-1 text-foreground" data-testid="guide-book-shadow-note">
                        {shadowNote}
                      </span>
                    )}
                  </GuideChoice>
                );
              })}
          </div>
        );
    } else if (step === "product") {
      explanation = "Products come from your HubSpot product library. A product that already has a price in this book is edited, not duplicated; if that price is active, your change is saved as a draft until you preview and apply it.";
      if (products.error) body = loadError("HubSpot product library", products.error, products.reload);
      else if (!products.data) body = <p className="text-sm text-foreground-muted">Loading the HubSpot product library…</p>;
      else {
        const q = query.trim().toLowerCase();
        const matches = products.data.products.filter((p) => !q || p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q)).slice(0, 40);
        body = (
          <div className="space-y-2">
            <Input placeholder="Search by product name or SKU" data-testid="guide-product-search" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search products" />
            {products.data.products.length === 0 ? (
              <div className="space-y-3" data-testid="guide-no-products">
                <p className="text-sm text-foreground-secondary">
                  The HubSpot product library has no products yet. Create your first product here; it is saved to HubSpot and listed above once created. Products can also be added in HubSpot&apos;s product library.
                </p>
                <NewProductForm defaultCurrency="USD" onCreated={() => products.reload()} />
              </div>
            ) : matches.length === 0 ? (
              <p className="text-sm text-foreground-secondary">No product matches that search.</p>
            ) : (
              <div className="max-h-72 space-y-1 overflow-y-auto">
                {matches.map((p) => {
                  const e = priceBook.data!.entries.find((x) => x.bookId === bookId && x.productId === p.id);
                  return (
                    <GuideChoice
                      key={p.id}
                      selected={productId === p.id}
                      onSelect={() => {
                        setProductId(p.id);
                        choose(bookId, p.id);
                      }}
                      title={p.name}
                      testId="guide-product"
                    >
                      {`${p.sku || "No SKU"}. ${e ? `Already priced in this book (${e.active ? "active" : "inactive"}): ${describeEntry(e.steps, e.minLine, "USD")}.` : "No price in this book yet; deals use its HubSpot price."}`}
                    </GuideChoice>
                  );
                })}
              </div>
            )}
          </div>
        );
      }
    } else if (step === "currencies") {
      explanation = "Tick every currency you quote this product in, and you will enter a price for each. A deal in a currency you leave unticked keeps the product's HubSpot price, and no currency is ever converted.";
      body = (
        <>
          {product && <p className="text-sm font-medium text-foreground">{`${product.name} in ${book?.name ?? "the chosen book"}`}</p>}
          <CurrencyFields state={entryState} />
        </>
      );
    } else if (step === "model") {
      explanation = "The model decides how the line's price grows with quantity. Each choice below shows a worked example with the numbers the quote engine produces.";
      body = (
        <div className="space-y-2">
          {(Object.keys(MODEL_GUIDANCE) as BookModel[]).map((m) => (
            <GuideChoice key={m} selected={entryState.form.model === m} onSelect={() => entryState.patch({ model: m })} title={MODEL_GUIDANCE[m].title} testId={`guide-model-${m}`}>
              <span className="block">{MODEL_GUIDANCE[m].explanation}</span>
              <span className="block">{MODEL_GUIDANCE[m].when}</span>
              <span className="block">{`Example: ${MODEL_GUIDANCE[m].example.text}`}</span>
            </GuideChoice>
          ))}
        </div>
      );
    } else if (step === "prices") {
      const m = MODEL_GUIDANCE[entryState.form.model as BookModel];
      explanation = `${m.title}: ${m.explanation} Enter a price for every ticked currency.${entryState.form.model === "flat" || entryState.form.model === "perUnit" ? "" : " List the tiers lowest first and leave the last tier's upper bound empty, so it covers every larger quantity."}`;
      body = <PriceFields state={entryState} />;
    } else if (step === "extras") {
      explanation =
        "Both are optional, so you can go straight on. A discount here applies to every deal this book prices, after the price above. A product minimum is a floor on the final line amount, applied after deal rules, so a small order never quotes below it.";
      body = (
        <>
          <DiscountFields state={entryState} />
          <MinimumField state={entryState} />
        </>
      );
    } else if (step === "review") {
      explanation = "This is the entry in words, and a sample line you can change to check the numbers. The sample is the list price before any deal rule; saving stores the entry inactive, so no quote changes until you preview and activate it.";
      body = (
        <>
          <ul className="list-disc space-y-1 pl-5 text-sm text-foreground" data-testid="guide-entry-summary">
            {entryState.form.currencies.map((c) => (
              <li key={c}>{`${c}: ${describeEntry(entryState.built.steps, entryState.built.minLine, c)}`}</li>
            ))}
          </ul>
          {product && <EntrySample state={entryState} product={product} currency={currency} />}
          {saveError && <ErrorBox testId="guide-save-error">{saveError}</ErrorBox>}
        </>
      );
    } else if (step === "saved") {
      const entry = priceBook.data.entries.find((e) => e.bookId === bookId && e.productId === productId);
      explanation = entry?.active
        ? "Your change is saved as a draft beside the active price. Previewing shows which open deals and approvals it would change; applying it makes the draft the price."
        : "The entry is saved inactive, so no deal uses it yet. Previewing shows which open deals and approvals activating it would change, and then lets you activate it; Finish leaves it inactive.";
      body =
        previewing && entry && book ? (
          <PreviewDialog book={book} entry={entry} action={entry.active ? "apply_draft" : "activate"} currency={currency} onClose={() => setPreviewing(false)} onApplied={() => onClose(true)} />
        ) : (
          <div className="space-y-2">
            <p className="text-sm text-foreground" data-testid="guide-saved">{`${product?.name ?? "The product"} is priced in ${book?.name ?? "the book"}: ${entry ? describeEntry(entry.active && entry.draftSteps ? entry.draftSteps : entry.steps, entry.active && entry.draftSteps ? entry.draftMinLine : entry.minLine, currency) : "saved"}.`}</p>
            {entry && (
              <button type="button" onClick={() => setPreviewing(true)} className="rounded-md border border-accent px-3 py-1.5 text-sm font-medium text-accent" data-testid="guide-preview">
                {entry.active ? "Preview and apply the draft" : "Preview and activate"}
              </button>
            )}
          </div>
        );
    }
  } else if (path === "rule") {
    if (step === "start") {
      explanation = "A template fills in the rule's structure for a common case. Its amounts are left blank, so nothing is saved with a price you did not choose.";
      body = (
        <div className="space-y-2">
          <GuideChoice
            selected={template === null}
            onSelect={() => {
              setTemplate(null);
              setRuleForm(emptyForm("discount-percent"));
            }}
            title="Start from a blank rule"
            testId="guide-template-blank"
          >
            You choose every part of the rule yourself.
          </GuideChoice>
          {PRICING_TEMPLATES.map((t) => (
            <GuideChoice
              key={t.id}
              selected={template === t.id}
              onSelect={() => {
                setTemplate(t.id);
                setRuleForm(t.form());
                setRuleName(t.name);
                setRuleDescription(t.description);
                setPriority(String(t.priority));
              }}
              title={t.name}
              testId="guide-template"
            >
              <span className="block">{t.summary}</span>
              <span className="block">{t.fillIn}</span>
            </GuideChoice>
          ))}
        </div>
      );
    } else if (step === "action") {
      explanation = "A rule does one thing to the lines it matches: set a price, take a discount, or raise the line or deal to a minimum. Each choice below explains when to use it.";
      body = (
        <div className="space-y-2">
          {ACTION_KEYS.map((k) => (
            <GuideChoice
              key={k}
              selected={ruleForm.actionKey === k}
              onSelect={() => setRuleForm((f) => ({ ...emptyForm(k as ActionKey), appliesKey: f.appliesKey, appliesValue: f.appliesValue, when: f.when, money: f.money, percent: f.percent }))}
              title={ACTION_GUIDANCE[k].label}
              testId={`guide-action-${k}`}
            >
              <span className="block">{ACTION_GUIDANCE[k].guidance}</span>
              <span className="block">{`Example: ${ACTION_GUIDANCE[k].example}`}</span>
            </GuideChoice>
          ))}
        </div>
      );
    } else if (step === "applies") {
      explanation = "The rule only touches the line items you choose here. Every other line on the deal keeps the price it already has.";
      body = (
        <div className="space-y-2">
          {APPLIES_KEYS.map((k) => (
            <GuideChoice key={k} selected={ruleForm.appliesKey === k} onSelect={() => patchRule({ appliesKey: k, appliesValue: "" })} title={APPLIES_GUIDANCE[k].label} testId={`guide-applies-${k}`}>
              {APPLIES_GUIDANCE[k].guidance}
            </GuideChoice>
          ))}
          {ruleForm.appliesKey !== "all" && (
            <>
              <Help g={APPLIES_GUIDANCE[ruleForm.appliesKey]} />
              <Input aria-label="Match value" data-testid="guide-match-value" className="font-mono" placeholder={APPLIES_GUIDANCE[ruleForm.appliesKey].placeholder} value={ruleForm.appliesValue} onChange={(e) => patchRule({ appliesValue: e.target.value })} />
            </>
          )}
        </div>
      );
    } else if (step === "deals") {
      explanation = "Leave this empty and the rule applies to every deal. Add a condition to limit it, for example deals in EUR or deals whose company is in Germany.";
      body = <ConditionBuilder value={ruleForm.when} onChange={(when) => patchRule({ when })} catalog={catalog} noneText="No condition is set, so the rule applies to every deal." />;
    } else if (step === "amounts") {
      explanation = `${ACTION_GUIDANCE[ruleForm.actionKey].label}: ${ACTION_GUIDANCE[ruleForm.actionKey].guidance}`;
      body = <RuleAmountFields form={ruleForm} patch={patchRule} />;
    } else if (step === "settings") {
      explanation =
        "Rules run in priority order, lowest number first, and each rule starts from the price the earlier rules produced. Put price rules before the discounts and minimums that adjust them. A new rule is saved inactive unless you turn it on.";
      body = (
        <div className="space-y-3">
          <Field label="Name">
            <Input data-testid="guide-rule-name" value={ruleName} onChange={(e) => setRuleName(e.target.value)} aria-label="Rule name" />
          </Field>
          <Field label="Priority" hint="Whole number. Lower runs first.">
            <Input type="number" data-testid="guide-rule-priority" value={priority} onChange={(e) => setPriority(e.target.value)} aria-label="Priority" className="w-32" />
          </Field>
          <Field label="Description (optional)">
            <Input data-testid="guide-rule-description" value={ruleDescription} onChange={(e) => setRuleDescription(e.target.value)} aria-label="Description" />
          </Field>
          <Check2 checked={active} onChange={setActive} label="Turn the rule on when it is saved" testId="guide-rule-active" />
          {active && (
            <p className="rounded-md bg-warning-muted px-3 py-2 text-xs text-foreground" data-testid="guide-active-warning">
              An active rule changes prices on every matching deal the next time its lines are priced or repriced, and there is no preview of its effect. Test it against a real deal on the next step before you save.
            </p>
          )}
        </div>
      );
    } else if (step === "review") {
      explanation = "This is the rule in a sentence. Test it against a real synced deal to see the prices with and without it; nothing is saved or written to HubSpot by the test.";
      body = (
        <>
          <p className="rounded-lg border border-accent/40 bg-accent-light px-3 py-2 text-sm text-foreground" data-testid="guide-rule-sentence">
            {ruleSentence}
            {active ? " It is turned on when saved." : " It is saved inactive, so it does not run until you turn it on."}
          </p>
          <PricingRuleTest buildRules={buildRules} />
          {saveError && <ErrorBox testId="guide-save-error">{saveError}</ErrorBox>}
        </>
      );
    } else if (step === "saved") {
      explanation = active ? "The rule is active and prices matching deals from their next pricing." : "The rule is saved inactive. Turn it on from the Pricing rules list when you are ready.";
      body = <p className="text-sm text-foreground" data-testid="guide-saved">{`${ruleName.trim()} is saved. ${ruleSentence}`}</p>;
    }
  }

  const heading = path === "rule" ? RULE_HEADINGS[step as RuleStep] : PRODUCT_HEADINGS[step as ProductStep];
  return (
    <GuideModal
      title="Guided pricing setup"
      testId="pricing-guide"
      step={index + 1}
      stepCount={steps.length}
      heading={heading}
      explanation={explanation}
      onClose={() => onClose(saved)}
      closeConfirm={saved || !path ? null : { message: "Leave the guide? Nothing has been saved yet, so the choices you made will be lost.", options: [{ label: "Discard my choices", danger: true, onClick: () => onClose(false) }] }}
      onBack={index > 0 && step !== "saved" ? () => setIndex((i) => i - 1) : undefined}
      onNext={previewing ? undefined : onNext}
      nextLabel={nextLabel}
      blockedReason={step === "saved" ? null : blockedReason}
      busy={saving}
    >
      {body}
    </GuideModal>
  );
}
