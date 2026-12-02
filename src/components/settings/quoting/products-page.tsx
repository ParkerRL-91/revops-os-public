"use client";

/**
 * Settings, Quoting, Price Book: named price books (each with a deal condition and
 * a priority), and per book the HubSpot products with their default pricing model. Entries are saved
 * inactive; activating, applying a change to an active entry, or deactivating goes through an impact
 * preview whose token the apply call needs.
 */
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { shadowSentence, shadowedBooks } from "@/lib/quoting/price-book";
import type { CatalogProduct } from "@/lib/quoting/products";
import type { Money, PricingAction } from "@/lib/quoting/rules/types";
import {
  CURRENCIES,
  CurrencyFields,
  DiscountFields,
  EntrySample,
  MinimumField,
  ModelField,
  PriceFields,
  describeEntry,
  formFromEntry,
  money,
  saveEntry,
  useEntryForm,
  type EntryForm,
} from "./entry-fields";
import { quotingFetch, QuotingApiError, errorText, useLoad } from "./api";
import { ConditionBuilder, useFieldCatalog } from "./condition-builder";
import { PricingGuide } from "@/components/quoting/pricing-guide";
import { NewProductDialog, type CreatedProduct } from "./new-product-form";
import { withCreatedProduct } from "@/lib/quoting/product-form";
import { Input } from "@/components/ui/input";
import { ErrorBox, Field, Loading, Panel, SavedNote, Select } from "./ui";

export interface Book {
  id: string;
  name: string;
  description: string | null;
  when: unknown;
  priority: number;
}

export interface Entry {
  id: string;
  bookId: string;
  productId: string;
  productName: string;
  productSku: string | null;
  steps: PricingAction[];
  minLine: Money | null;
  active: boolean;
  draftSteps: PricingAction[] | null;
  draftMinLine: Money | null;
  version: number;
}

interface ImpactResult {
  dealsWithProduct: number;
  dealsPriced: number;
  dealsNotPriced: number;
  changes: Array<{
    dealId: string;
    dealName: string;
    lines: Array<{
      lineItemId: string;
      name: string;
      quantity: number;
      hubspotPrice: number;
      before: number;
      after: number;
      fromZero?: boolean;
    }>;
  }>;
  approvals: Array<{
    dealId: string;
    dealName: string;
    quoteName: string;
    state: string;
    buildId: string;
  }>;
  termsNeeded: Array<{
    dealId: string;
    dealName: string;
    lineItemId: string;
    name: string;
    startDate: string | null;
  }>;
  manualEdits: Array<{
    dealId: string;
    dealName: string;
    lineItemId: string;
    name: string;
    hubspotPrice: number;
    writtenPrice: number;
  }>;
  errors: Array<{ dealId: string; message: string }>;
}

interface Preview {
  id: string;
  action: Action;
  status: "RUNNING" | "DONE" | "FAILED";
  result: ImpactResult | null;
  error: string | null;
  expiresAt: string;
  used: boolean;
}

export type Action = "activate" | "apply_draft" | "deactivate";

/** An active entry with a waiting draft is edited from the draft, as the page saves changes to it as a draft. */
export function formForEntry(entry: Entry | null, currency: string): EntryForm {
  return entry
    ? formFromEntry(
        entry.active && entry.draftSteps ? entry.draftSteps : entry.steps,
        entry.active && entry.draftSteps ? entry.draftMinLine : entry.minLine,
        currency,
      )
    : formFromEntry(null, null, currency);
}

function EntryEditor({
  book,
  product,
  entry,
  currency,
  onSaved,
  onCancel,
}: {
  book: Book;
  product: { id: string; name: string; sku: string };
  entry: Entry | null;
  currency: string;
  onSaved: (draft: boolean) => void;
  onCancel: () => void;
}) {
  const state = useEntryForm(() => formForEntry(entry, currency));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // scrollIntoView returns a Promise in current Chrome; an effect must not return it.
    void root.current?.scrollIntoView({ block: "nearest" });
  }, []);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      onSaved((await saveEntry(book.id, product, state.built)).draft);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      ref={root}
      className="space-y-4 rounded-md border border-border bg-background-secondary p-4"
      data-testid="entry-editor"
    >
      <p className="text-sm font-medium text-foreground">
        {product.name} in {book.name}
        {entry?.active
          ? " (active: your change is saved as a draft until you preview and apply it)"
          : ""}
      </p>
      <CurrencyFields state={state} />
      <ModelField state={state} />
      <PriceFields state={state} />
      <DiscountFields state={state} />
      <MinimumField state={state} />
      <EntrySample state={state} product={product} currency={currency} />
      {error && <ErrorBox>{error}</ErrorBox>}
      <div className="flex gap-2">
        <button
          type="button"
          onClick={save}
          disabled={saving || state.problems.length > 0}
          className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
          data-testid="entry-save"
        >
          {saving
            ? "Saving…"
            : entry?.active
              ? "Save as a draft"
              : "Save the entry (inactive)"}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="rounded-md border border-border px-3 py-1.5 text-sm"
          data-testid="entry-cancel"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

// ── Preview and apply ────────────────────────────────────────────────────────

export function PreviewDialog({
  book,
  entry,
  action,
  currency,
  onClose,
  onApplied,
}: {
  book: Book;
  entry: Entry;
  action: Action;
  currency: string;
  onClose: () => void;
  onApplied: () => void;
}) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const fail = (err: unknown) => {
    setError(errorText(err));
    setErrorCode(err instanceof QuotingApiError ? (err.code ?? null) : null);
  };
  const [attempt, setAttempt] = useState(0);
  const [applying, setApplying] = useState(false);
  const [freeConfirmed, setFreeConfirmed] = useState(false);
  const [terms, setTerms] = useState<
    Record<string, { year: string; uplift: string }>
  >({});
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // scrollIntoView returns a Promise in current Chrome; an effect must not return it.
    void root.current?.scrollIntoView({ block: "nearest" });
  }, []);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setPreview(null);
    setError(null);
    setErrorCode(null);
    setFreeConfirmed(false);
    quotingFetch<{ previewId: string }>(
      `price-book/books/${book.id}/products/${entry.productId}/impact`,
      { method: "POST", body: { action } },
    )
      .then(({ previewId }) => {
        const poll = async () => {
          try {
            const { preview: p } = await quotingFetch<{ preview: Preview }>(
              `price-book/previews/${previewId}`,
            );
            if (cancelled) return;
            setPreview(p);
            if (p.status === "RUNNING") timer = setTimeout(poll, 2000);
          } catch (err) {
            if (!cancelled) fail(err);
          }
        };
        void poll();
      })
      .catch((err) => !cancelled && fail(err));
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [book.id, entry.productId, action, attempt]);

  const result = preview?.result ?? null;
  const verb =
    action === "activate"
      ? "Activate"
      : action === "apply_draft"
        ? "Apply the draft"
        : "Deactivate";
  const changedLines = (result?.changes ?? []).flatMap((d) =>
    d.lines.map((l) => ({ ...l, dealId: d.dealId, dealName: d.dealName })),
  );
  const freeLines = changedLines.filter((l) => l.fromZero);
  const otherLines = changedLines.filter((l) => !l.fromZero);
  const freeCount = freeLines.length;
  const needsFreeConfirm = action !== "deactivate" && freeCount > 0;
  const blocked =
    !result ||
    (action === "activate" && result.termsNeeded.length > 0) ||
    result.errors.length > 0 ||
    (needsFreeConfirm && !freeConfirmed);

  const saveTerms = async () => {
    if (!result) return;
    try {
      await quotingFetch("price-book/terms", {
        method: "PUT",
        body: {
          terms: result.termsNeeded.map((t) => ({
            lineItemId: t.lineItemId,
            dealId: t.dealId,
            yearIndex: Number(terms[t.lineItemId]?.year ?? "1") - 1,
            upliftPercent: Number(terms[t.lineItemId]?.uplift ?? "0"),
          })),
        },
      });
      setAttempt((a) => a + 1);
    } catch (err) {
      fail(err);
    }
  };

  const apply = async () => {
    if (!preview) return;
    setApplying(true);
    setError(null);
    try {
      await quotingFetch(
        `price-book/books/${book.id}/products/${entry.productId}/apply`,
        { method: "POST", body: { action, token: preview.id } },
      );
      onApplied();
    } catch (err) {
      fail(err);
    } finally {
      setApplying(false);
    }
  };

  return (
    <div
      ref={root}
      className="space-y-3 rounded-md border border-warning bg-warning-muted p-4 text-sm"
      data-testid="price-book-preview"
    >
      <p className="font-medium text-foreground">
        {verb}: {entry.productName} in {book.name}
      </p>
      {error && (
        <ErrorBox>
          {error}{" "}
          {errorCode === "price_book_off" ? (
            <a href="/settings#modules" className="underline">
              Open Settings, Modules
            </a>
          ) : (
            <button
              type="button"
              className="underline"
              data-testid="preview-retry"
              onClick={() => setAttempt((a) => a + 1)}
            >
              Run the preview again
            </button>
          )}
        </ErrorBox>
      )}
      {!error && (!preview || preview.status === "RUNNING") && (
        <Loading what="the open deals with this product (each is priced from HubSpot, so this can take a minute)" />
      )}
      {preview?.status === "FAILED" && <ErrorBox>{preview.error}</ErrorBox>}
      {result && (
        <div className="space-y-3 text-foreground-secondary">
          <p>
            {`${result.dealsWithProduct} open ${result.dealsWithProduct === 1 ? "deal has" : "deals have"} this product; ${result.dealsPriced} priced${result.dealsNotPriced ? `, ${result.dealsNotPriced} more not priced (limit 200)` : ""}. Nothing changes in HubSpot until a rep pushes or a manager reprices.`}
          </p>
          {freeCount > 0 && (
            <div data-testid="preview-free-lines">
              <p className="font-medium text-foreground">
                Lines that are free today
              </p>
              <p>
                {`HubSpot holds ${freeCount === 1 ? "this line" : `these ${freeCount} lines`} at a price of 0, and the next push or reprice would charge the price shown. Check that ${freeCount === 1 ? "it is" : "they are"} not meant to stay free, for example as a customer-success concession.`}
              </p>
              <ul className="list-disc pl-5">
                {freeLines.map((l) => (
                  <li
                    key={`${l.dealId}-${l.lineItemId}`}
                    data-testid="preview-free-line"
                  >{`${l.dealName}: ${l.name} (${l.quantity}) is free in HubSpot today and would be priced at ${money(l.after, currency)}.`}</li>
                ))}
              </ul>
            </div>
          )}
          <div>
            <p className="font-medium text-foreground">
              {changedLines.length === 0
                ? "No line price changes."
                : otherLines.length === 0
                  ? "No other line price changes."
                  : freeCount > 0
                    ? "Other line prices that change"
                    : "Line prices that change"}
            </p>
            <ul className="list-disc pl-5">
              {otherLines.map((l) => (
                <li
                  key={`${l.dealId}-${l.lineItemId}`}
                >{`${l.dealName}: ${l.name} (${l.quantity}) from ${money(l.hubspotPrice, currency)} in HubSpot to ${money(l.after, currency)}`}</li>
              ))}
            </ul>
          </div>
          {result.approvals.length > 0 && (
            <div>
              <p className="font-medium text-foreground">
                Quotes awaiting approval or approved on these deals (their
                approval is voided if their prices change)
              </p>
              <ul className="list-disc pl-5">
                {result.approvals.map((a) => (
                  <li
                    key={a.buildId}
                  >{`${a.dealName}: ${a.quoteName} (${a.state === "APPROVED" ? "approved" : "awaiting approval"})`}</li>
                ))}
              </ul>
            </div>
          )}
          {result.manualEdits.length > 0 && (
            <div>
              <p className="font-medium text-foreground">
                Lines whose price was edited in HubSpot (the next push restores
                the book price unless a rep pins it)
              </p>
              <ul className="list-disc pl-5">
                {result.manualEdits.map((m) => (
                  <li
                    key={m.lineItemId}
                  >{`${m.dealName}: ${m.name} at ${money(m.hubspotPrice, currency)} (last written ${money(m.writtenPrice, currency)})`}</li>
                ))}
              </ul>
            </div>
          )}
          {action === "activate" && result.termsNeeded.length > 0 && (
            <div data-testid="terms-needed">
              <p className="font-medium text-foreground">
                These lines look like later contract years. Enter each
                one&apos;s year and yearly uplift before activating, so the book
                keeps the uplift.
              </p>
              {result.termsNeeded.map((t) => (
                <div
                  key={t.lineItemId}
                  className="mt-1 flex flex-wrap items-end gap-2"
                >
                  <span className="min-w-48">{`${t.dealName}: ${t.name}${t.startDate ? ` (starts ${t.startDate})` : ""}`}</span>
                  <label className="text-xs">
                    Contract year
                    <Input
                      type="number"
                      min="1"
                      max="10"
                      value={terms[t.lineItemId]?.year ?? ""}
                      onChange={(e) =>
                        setTerms((x) => ({
                          ...x,
                          [t.lineItemId]: {
                            year: e.target.value,
                            uplift: x[t.lineItemId]?.uplift ?? "",
                          },
                        }))
                      }
                      className="w-20"
                    />
                  </label>
                  <label className="text-xs">
                    Yearly uplift %
                    <Input
                      type="number"
                      min="0"
                      max="25"
                      step="0.1"
                      value={terms[t.lineItemId]?.uplift ?? ""}
                      onChange={(e) =>
                        setTerms((x) => ({
                          ...x,
                          [t.lineItemId]: {
                            year: x[t.lineItemId]?.year ?? "",
                            uplift: e.target.value,
                          },
                        }))
                      }
                      className="w-24"
                    />
                  </label>
                </div>
              ))}
              <button
                type="button"
                className="mt-2 rounded-md border border-border px-3 py-1 text-xs"
                data-testid="preview-save-terms"
                onClick={saveTerms}
              >
                Save the years and uplifts, then preview again
              </button>
            </div>
          )}
          {result.errors.length > 0 && (
            <ErrorBox>{`${result.errors.length} deal(s) could not be priced from HubSpot. Run the preview again in a moment.`}</ErrorBox>
          )}
          {needsFreeConfirm && (
            <label
              className="flex items-start gap-2 text-foreground"
              data-testid="preview-free-confirm"
            >
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4 accent-[var(--accent)]"
                checked={freeConfirmed}
                onChange={(e) => setFreeConfirmed(e.target.checked)}
              />
              {`I have checked the ${freeCount === 1 ? "line that is" : `${freeCount} lines that are`} free today, and I accept that the next push or reprice will charge the new price on ${freeCount === 1 ? "it" : "them"}.`}
            </label>
          )}
          <p className="text-xs">{`This preview can be used once, until ${new Date(preview!.expiresAt).toLocaleTimeString()}.`}</p>
        </div>
      )}
      <div className="flex gap-2">
        <button
          type="button"
          onClick={apply}
          disabled={blocked || applying}
          className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
          data-testid="price-book-apply"
        >
          {applying ? "Applying…" : `${verb} now`}
        </button>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md border border-border px-3 py-1.5 text-sm"
          data-testid="preview-close"
        >
          Close
        </button>
      </div>
    </div>
  );
}

// ── Book form ────────────────────────────────────────────────────────────────

function BookForm({
  book,
  books,
  onSaved,
  onCancel,
}: {
  book: Book | null;
  books: Book[];
  onSaved: () => void;
  onCancel: () => void;
}) {
  const fieldCatalog = useFieldCatalog();
  // A book is chosen per deal before its lines are priced, so its condition can read only the deal and the company.
  const catalog = useMemo(
    () => ({
      ...fieldCatalog,
      catalog: fieldCatalog.catalog.filter((f) => f.source !== "lineItems"),
    }),
    [fieldCatalog],
  );
  const [name, setName] = useState(book?.name ?? "");
  const [priority, setPriority] = useState(String(book?.priority ?? 100));
  const [description, setDescription] = useState(book?.description ?? "");
  const [when, setWhen] = useState(
    book?.when ? JSON.stringify(book.when, null, 2) : "",
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const shadowNote = when.trim()
    ? null
    : shadowSentence(
        shadowedBooks(books, {
          id: book?.id ?? null,
          name: name.trim(),
          when: null,
          priority: Number(priority),
        }),
      );
  const save = async () => {
    setError(null);
    let parsed: unknown = null;
    if (when.trim()) {
      try {
        parsed = JSON.parse(when);
      } catch {
        setError("The condition is not valid.");
        return;
      }
    }
    setSaving(true);
    try {
      await quotingFetch(
        book ? `price-book/books/${book.id}` : "price-book/books",
        {
          method: book ? "PUT" : "POST",
          body: { name, priority: Number(priority), description, when: parsed },
        },
      );
      onSaved();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div
      className="space-y-3 rounded-md border border-border bg-background-secondary p-4"
      data-testid="book-form"
    >
      <Field label="Name">
        <Input
          data-testid="book-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="For example Standard - Europe"
        />
      </Field>
      <Field
        label="Priority"
        hint="Lower numbers are checked first; the first matching book with an entry for a product prices it."
      >
        <Input
          type="number"
          min="0"
          max="10000"
          data-testid="book-priority"
          value={priority}
          onChange={(e) => setPriority(e.target.value)}
          className="w-32"
        />
      </Field>
      <Field label="Description">
        <Input
          data-testid="book-description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </Field>
      <Field label="Which deals use this book">
        <ConditionBuilder
          value={when}
          onChange={setWhen}
          catalog={catalog}
          noneText="No condition is set, so the book applies to every deal."
        />
      </Field>
      {shadowNote && (
        <p
          className="rounded-md bg-warning-muted px-3 py-2 text-sm text-foreground"
          data-testid="book-form-shadow-note"
        >
          {`${shadowNote} To limit it to some deals, give it a condition or a priority number larger than theirs.`}
        </p>
      )}
      {error && <ErrorBox>{error}</ErrorBox>}
      <div className="flex gap-2">
        <button
          type="button"
          onClick={save}
          disabled={saving}
          className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
          data-testid="book-save"
        >
          {saving
            ? "Saving the book…"
            : book
              ? "Save the book"
              : "Create the book"}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="rounded-md border border-border px-3 py-1.5 text-sm"
          data-testid="book-cancel"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

// ── Page ─────────────────────────────────────────────────────────────────────

/** Shown in place of the product table when the HubSpot product library has no products. */
function CatalogEmpty({ onCreate }: { onCreate: () => void }) {
  return (
    <div
      className="rounded-md border border-dashed border-border px-4 py-6 text-center text-sm text-foreground-secondary"
      data-testid="catalog-empty"
    >
      <p className="font-medium text-foreground">Your HubSpot product library has no products yet.</p>
      <p className="mt-1">
        Quotes are built from products, and each product can then get a price in a price book. Create one here and it is saved to
        HubSpot, or add products in HubSpot&apos;s product library and they appear here on the next load.
      </p>
      <button
        type="button"
        onClick={onCreate}
        className="mt-3 rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white"
        data-testid="catalog-empty-create"
      >
        Create your first product
      </button>
    </div>
  );
}

export function ProductsPage() {
  const book = useLoad(() =>
    quotingFetch<{
      priceBookEnabled: boolean;
      books: Book[];
      entries: Entry[];
    }>("price-book"),
  );
  const [currency, setCurrency] = useState("USD");
  const [products, setProducts] = useState<CatalogProduct[] | null>(null);
  const [productsError, setProductsError] = useState<string | null>(null);
  const [productsAttempt, setProductsAttempt] = useState(0);
  const [selectedBookId, setSelectedBookId] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ productId: string } | null>(null);
  const [bookForm, setBookForm] = useState<"new" | Book | null>(null);
  const [previewing, setPreviewing] = useState<{
    entry: Entry;
    action: Action;
  } | null>(null);
  // A note shows on the product row it is about, or above the table when it is about the book.
  const [saved, setSaved] = useState<{
    text: string;
    productId: string | null;
    error?: boolean;
  } | null>(null);
  const [query, setQuery] = useState("");
  const [creatingProduct, setCreatingProduct] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setProductsError(null);
    setProducts(null);
    quotingFetch<{ products: CatalogProduct[] }>(
      `products?currency=${currency}`,
    )
      .then((body) => !cancelled && setProducts(body.products))
      .catch((err) => !cancelled && setProductsError(errorText(err)));
    return () => {
      cancelled = true;
    };
  }, [currency, productsAttempt]);

  const books = book.data?.books ?? [];
  const selected =
    books.find((b) => b.id === selectedBookId) ?? books[0] ?? null;
  const entries = useMemo(
    () => (book.data?.entries ?? []).filter((e) => e.bookId === selected?.id),
    [book.data, selected],
  );
  const entryByProduct = useMemo(
    () => new Map(entries.map((e) => [e.productId, e])),
    [entries],
  );
  const reload = useCallback(() => book.reload(), [book]);
  // The catalog is read live from HubSpot; the new product is shown at once rather than waiting for a reload.
  const productCreated = useCallback(
    ({ product, currency: createdIn }: CreatedProduct) => {
      setCreatingProduct(false);
      setQuery("");
      if (createdIn === currency) setProducts((list) => withCreatedProduct(list ?? [], product));
      else setProductsAttempt((a) => a + 1);
      setSaved({
        text: `${product.name} was created in the HubSpot product library. Use Add a price on its row to give it a price book entry.`,
        productId: books.length > 0 ? product.id : null,
      });
    },
    [currency, books.length],
  );
  // The guided setup; `initial` prefills the book and product when opened from a row.
  const [guide, setGuide] = useState<{ initial?: { bookId: string; productId: string } } | null>(null);

  if (book.error)
    return (
      <ErrorBox>{`The price book could not be loaded: ${book.error}`}</ErrorBox>
    );
  if (book.loading) return <Loading what="the price book" />;

  // Without the HubSpot library the stored entries are still listed, with no HubSpot price.
  const listed: CatalogProduct[] =
    products ??
    (productsError
      ? entries.map((e) => ({
          id: e.productId,
          name: e.productName,
          sku: e.productSku ?? "",
          listPrice: null,
          recurringBillingFrequency: null,
          billingPeriod: null,
          unavailableReason: null,
        }))
      : []);
  const rows = listed
    .map((p) => ({ product: p, entry: entryByProduct.get(p.id) ?? null }))
    .filter(
      ({ product }) =>
        !query.trim() ||
        `${product.name} ${product.sku}`
          .toLowerCase()
          .includes(query.trim().toLowerCase()),
    );
  const orphaned = entries.filter(
    (e) => products && !products.some((p) => p.id === e.productId),
  );
  const anyActive = (book.data?.entries ?? []).some((e) => e.active);
  const selectedShadowNote = selected
    ? shadowSentence(shadowedBooks(books, selected))
    : null;

  return (
    <div className="space-y-4" data-testid="price-book-page">
      {guide && (
        <PricingGuide
          initial={guide.initial}
          onClose={(changed) => {
            setGuide(null);
            if (changed) reload();
          }}
        />
      )}
      <NewProductDialog
        open={creatingProduct}
        defaultCurrency={currency}
        onClose={() => setCreatingProduct(false)}
        onCreated={productCreated}
      />
      <Panel
        actions={
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => setCreatingProduct(true)}
              className="rounded-md border border-border px-3 py-1.5 text-sm font-medium text-foreground"
              data-testid="new-product"
            >
              New product
            </button>
            <button
              type="button"
              onClick={() => setGuide({})}
              className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white"
              data-testid="open-pricing-guide"
            >
              Set up pricing with a guide
            </button>
          </div>
        }
        title="Each product's default price is set in a price book, and deal rules apply on top."
        description="A price book gives every HubSpot product a pricing model: a flat fee, a price per user, volume, graduated or block tiers, discounts and a product minimum. Books apply to the deals their condition matches, highest priority first. Entries are saved inactive; activate one only after its preview shows which open deals and approvals it changes."
      >
        <p
          className="text-sm text-foreground-secondary"
          data-testid="price-book-switch"
        >
          {book.data?.priceBookEnabled
            ? "The Quoting Price Book switch is on, so active entries price quotes."
            : "The product price book switch is off (Settings, Modules), so no entry prices quotes yet. Entries can still be prepared."}
        </p>
        {!anyActive && (
          <p
            className="mt-2 text-sm text-foreground-secondary"
            data-testid="price-book-guide"
          >
            No entry is active yet. To start: create a book (or use an existing
            one), add a price to a product, check the sample, then preview and
            activate it.
          </p>
        )}
      </Panel>

      <div
        className="flex flex-wrap items-center gap-2"
        role="tablist"
        aria-label="Price books"
      >
        {books.map((b) => (
          <button
            key={b.id}
            type="button"
            role="tab"
            data-testid="book-tab"
            aria-selected={selected?.id === b.id}
            onClick={() => {
              setSaved(null);
              setSelectedBookId(b.id);
            }}
            className={`rounded-full px-3 py-1 text-sm ${selected?.id === b.id ? "bg-accent text-white" : "border border-border text-foreground-secondary"}`}
          >
            {`${b.name} (priority ${b.priority})`}
          </button>
        ))}
        <button
          type="button"
          onClick={() => setBookForm("new")}
          className="rounded-full border border-dashed border-border px-3 py-1 text-sm text-accent"
          data-testid="new-book"
        >
          New price book
        </button>
      </div>

      {bookForm && (
        <BookForm
          book={bookForm === "new" ? null : bookForm}
          books={books}
          onCancel={() => setBookForm(null)}
          onSaved={() => {
            setBookForm(null);
            setSaved({ text: "The price book was saved.", productId: null });
            reload();
          }}
        />
      )}
      {saved &&
        saved.productId === null &&
        (saved.error ? (
          <ErrorBox>{saved.text}</ErrorBox>
        ) : (
          <SavedNote>{saved.text}</SavedNote>
        ))}

      {!selected && products?.length === 0 && <CatalogEmpty onCreate={() => setCreatingProduct(true)} />}

      {selected && (
        <Panel
          title={`${selected.name} prices ${entries.length} products (${entries.filter((e) => e.active).length} active).`}
          description={`${selected.description ?? ""} ${selected.when ? "Applies to deals matching its condition." : "Applies to every deal."}`}
          actions={
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setBookForm(selected)}
                data-testid="edit-book"
                className="text-sm text-accent underline"
              >
                Edit this book
              </button>
              <button
                type="button"
                data-testid="delete-book"
                onClick={async () => {
                  const active = entries.filter((e) => e.active).length;
                  if (active) {
                    setSaved({
                      text: `${selected.name} has ${active} active ${active === 1 ? "entry" : "entries"}. Preview and deactivate ${active === 1 ? "it" : "them"} before deleting the book.`,
                      productId: null,
                      error: true,
                    });
                    return;
                  }
                  if (
                    !window.confirm(
                      `Delete the ${selected.name} price book${entries.length ? ` and its ${entries.length} inactive ${entries.length === 1 ? "entry" : "entries"}` : ""}? Products it priced fall through to the next matching book or their HubSpot price.`,
                    )
                  )
                    return;
                  try {
                    await quotingFetch(`price-book/books/${selected.id}`, {
                      method: "DELETE",
                    });
                    setSelectedBookId(null);
                    setSaved({
                      text: `The ${selected.name} price book was deleted.`,
                      productId: null,
                    });
                    reload();
                  } catch (err) {
                    setSaved({
                      text: errorText(err),
                      productId: null,
                      error: true,
                    });
                  }
                }}
                className="text-sm text-danger underline"
              >
                Delete this book
              </button>
            </div>
          }
        >
          {selectedShadowNote && (
            <p
              className="mb-3 rounded-md bg-warning-muted px-3 py-2 text-sm text-foreground"
              data-testid="book-shadow-note"
            >
              {selectedShadowNote}
            </p>
          )}
          <div className="mb-3 flex flex-wrap items-end gap-2">
            <label className="text-xs text-foreground-secondary">
              Show prices in
              <Select
                data-testid="currency-select"
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
              >
                {CURRENCIES.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </Select>
            </label>
            <Input
              data-testid="product-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search products by name or SKU"
              className="w-72"
            />
          </div>
          {entries.length === 0 && products?.length !== 0 && (
            <p className="mb-3 rounded-md border border-dashed border-border px-3 py-2 text-sm text-foreground-secondary" data-testid="book-empty-guide">
              {`${selected.name} has no prices yet. `}
              <button type="button" className="font-medium text-accent underline" onClick={() => setGuide({})}>
                Set up pricing with a guide
              </button>
              {" to price the first product step by step, or use Add a price on a product below."}
            </p>
          )}
          {productsError && (
            <ErrorBox>
              {`The HubSpot product library could not be loaded, so HubSpot prices are not shown and new products cannot be added: ${productsError} `}
              <button
                type="button"
                className="underline"
                onClick={() => setProductsAttempt((a) => a + 1)}
              >
                Try again
              </button>
            </ErrorBox>
          )}
          {products === null && !productsError ? (
            <Loading what="the HubSpot product library" />
          ) : products?.length === 0 ? (
            <CatalogEmpty onCreate={() => setCreatingProduct(true)} />
          ) : (
            <div className="overflow-x-auto">
              <table
                className="w-full min-w-[860px] text-sm"
                data-testid="price-book-table"
              >
                <thead className="text-left text-xs text-foreground-secondary">
                  <tr>
                    <th className="px-2 py-1">Product</th>
                    <th className="px-2 py-1 text-right">
                      HubSpot price ({currency})
                    </th>
                    <th className="px-2 py-1">Price book ({currency})</th>
                    <th className="px-2 py-1">Status</th>
                    <th className="px-2 py-1" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {rows.map(({ product, entry }) => (
                    <Fragment key={product.id}>
                      <tr data-testid="price-book-row">
                        <td className="px-2 py-2">
                          <p className="font-medium text-foreground">
                            {product.name}
                          </p>
                          <p className="text-xs text-foreground-muted">
                            {product.sku || "No SKU"}
                          </p>
                        </td>
                        <td className="px-2 py-2 text-right tabular-nums">
                          {product.listPrice === null
                            ? "none"
                            : money(product.listPrice, currency)}
                        </td>
                        <td className="px-2 py-2 text-foreground-secondary">
                          {entry
                            ? describeEntry(
                                entry.steps,
                                entry.minLine,
                                currency,
                              )
                            : "no entry; uses the HubSpot price"}
                          {entry?.draftSteps && (
                            <p className="text-xs text-warning">{`Draft waiting: ${describeEntry(entry.draftSteps, entry.draftMinLine, currency)}`}</p>
                          )}
                        </td>
                        <td className="px-2 py-2">
                          {entry ? (entry.active ? "Active" : "Inactive") : "—"}
                        </td>
                        <td className="px-2 py-2 text-right">
                          <div className="flex flex-wrap justify-end gap-2 text-xs">
                            <button
                              type="button"
                              className="text-accent underline"
                              data-testid="row-edit"
                              onClick={() => {
                                setPreviewing(null);
                                setSaved(null);
                                setEditing({ productId: product.id });
                              }}
                            >
                              {entry ? "Edit" : "Add a price"}
                            </button>
                            <button
                              type="button"
                              className="text-accent underline"
                              data-testid="row-guide"
                              onClick={() => setGuide({ initial: { bookId: selected.id, productId: product.id } })}
                            >
                              Use the guide
                            </button>
                            {entry && !entry.active && (
                              <button
                                type="button"
                                className="text-accent underline"
                                onClick={() => {
                                  setEditing(null);
                                  setSaved(null);
                                  setPreviewing({ entry, action: "activate" });
                                }}
                                data-testid="preview-activate"
                              >
                                Preview and activate
                              </button>
                            )}
                            {entry?.active && entry.draftSteps && (
                              <button
                                type="button"
                                className="text-accent underline"
                                data-testid="preview-apply-draft"
                                onClick={() => {
                                  setSaved(null);
                                  setPreviewing({
                                    entry,
                                    action: "apply_draft",
                                  });
                                }}
                              >
                                Preview and apply the draft
                              </button>
                            )}
                            {entry?.active && (
                              <button
                                type="button"
                                className="text-accent underline"
                                data-testid="preview-deactivate"
                                onClick={() => {
                                  setSaved(null);
                                  setPreviewing({ entry, action: "deactivate" });
                                }}
                              >
                                Preview and deactivate
                              </button>
                            )}
                            {entry && !entry.active && (
                              <button
                                type="button"
                                className="text-danger underline"
                                data-testid="row-delete"
                                onClick={async () => {
                                  if (
                                    !window.confirm(
                                      `Delete the ${product.name} entry from ${selected.name}? The product goes back to its HubSpot price in this book.`,
                                    )
                                  )
                                    return;
                                  try {
                                    await quotingFetch(
                                      `price-book/books/${selected.id}/products/${product.id}`,
                                      { method: "DELETE" },
                                    );
                                    setSaved({
                                      text: `${product.name}: the entry was deleted.`,
                                      productId: product.id,
                                    });
                                    reload();
                                  } catch (err) {
                                    setSaved({
                                      text: errorText(err),
                                      productId: product.id,
                                      error: true,
                                    });
                                  }
                                }}
                              >
                                Delete
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                      {saved?.productId === product.id && (
                        <tr data-testid="row-note">
                          <td colSpan={5} className="px-2 pb-2">
                            {saved.error ? (
                              <ErrorBox>{saved.text}</ErrorBox>
                            ) : (
                              <SavedNote>{saved.text}</SavedNote>
                            )}
                          </td>
                        </tr>
                      )}
                      {/* The editor and the preview open directly under the product they act on. */}
                      {editing?.productId === product.id && (
                        <tr>
                          <td colSpan={5} className="px-2 pb-3">
                            <EntryEditor
                              book={selected}
                              product={{
                                id: product.id,
                                name: product.name,
                                sku: product.sku,
                              }}
                              entry={entry}
                              currency={currency}
                              onCancel={() => setEditing(null)}
                              onSaved={(draft) => {
                                setEditing(null);
                                setSaved({
                                  text: draft
                                    ? `${product.name}: saved as a draft. Preview and apply it to put it in force.`
                                    : `${product.name}: saved inactive. Preview and activate it to put it in force.`,
                                  productId: product.id,
                                });
                                reload();
                              }}
                            />
                          </td>
                        </tr>
                      )}
                      {previewing &&
                        previewing.entry.productId === product.id && (
                          <tr>
                            <td colSpan={5} className="px-2 pb-3">
                              <PreviewDialog
                                book={selected}
                                entry={previewing.entry}
                                action={previewing.action}
                                currency={currency}
                                onClose={() => setPreviewing(null)}
                                onApplied={() => {
                                  setPreviewing(null);
                                  setSaved({
                                    text: `${product.name}: done. Prices change in HubSpot only when a rep pushes or a manager reprices.`,
                                    productId: product.id,
                                  });
                                  reload();
                                }}
                              />
                            </td>
                          </tr>
                        )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
              {orphaned.length > 0 && (
                <p className="mt-2 text-xs text-warning">{`${orphaned.length} entries are for products no longer in HubSpot: ${orphaned.map((o) => o.productName).join(", ")}.`}</p>
              )}
            </div>
          )}
        </Panel>
      )}
    </div>
  );
}
