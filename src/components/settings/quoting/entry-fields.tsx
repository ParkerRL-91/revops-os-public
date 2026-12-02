"use client";

import { useMemo, useState } from "react";
import { bookListAmount, type PriceBookEntry } from "@/lib/quoting/price-book";
import { describeEntryError } from "@/lib/quoting/price-book-messages";
import { entryProblems } from "@/lib/quoting/pricing-guide";
import type { Money, PricingAction, PricingTier } from "@/lib/quoting/rules/types";
import { Input } from "@/components/ui/input";
import { quotingFetch, QuotingApiError, errorText } from "./api";
import { Field, Select } from "./ui";

export type Model = "flat" | "perUnit" | "volume" | "graduated" | "block";

export const CURRENCIES = ["USD", "EUR", "GBP", "CAD", "AUD"];
export const MODEL_LABELS: Record<Model, string> = {
  flat: "Flat fee for the line, whatever the quantity",
  perUnit: "Price per unit or per user",
  volume:
    "Volume tiers: every unit at the price of the tier the quantity falls in",
  graduated: "Graduated tiers: each unit at the price of its own tier",
  block: "Block tiers: a price per block of units, by tier",
};

export const money = (amount: number, currency: string) => {
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency,
      minimumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
};

const priceIn = (m: Money | undefined, ccy: string) =>
  m && typeof m[ccy] === "number" ? money(m[ccy], ccy) : "no price";

/** An entry in words, in one currency, for the table and the preview. */
export function describeEntry(
  steps: PricingAction[],
  minLine: Money | null,
  ccy: string,
): string {
  const parts: string[] = [];
  for (const step of steps) {
    if (step.type === "flat")
      parts.push(`flat ${priceIn(step.flatPrice, ccy)}`);
    else if (step.type === "perUnit")
      parts.push(`${priceIn(step.unitPrice, ccy)} per unit`);
    else if (step.type === "tiered") {
      const tiers = step.tiers.map((t) => {
        const span = t.upTo === null ? "above" : `up to ${t.upTo}`;
        return step.mode === "block"
          ? `${span}: ${priceIn(t.flatPrice, ccy)} per block of ${t.blockSize}`
          : `${span} at ${priceIn(t.unitPrice, ccy)}`;
      });
      parts.push(`${step.mode} tiers (${tiers.join("; ")})`);
    } else if (step.type === "discount")
      parts.push(
        step.percent !== undefined
          ? `then ${step.percent}% off`
          : `then ${priceIn(step.amount, ccy)} off the line`,
      );
  }
  if (minLine) parts.push(`minimum ${priceIn(minLine, ccy)}`);
  return parts.join(", ");
}

// ── Editor form state ─────────────────────────────────────────────────────────

export interface TierForm {
  upTo: string;
  amounts: Record<string, string>;
  blockSize: string;
}
export interface DiscountForm {
  kind: "percent" | "amount";
  percent: string;
  amounts: Record<string, string>;
}
export interface EntryForm {
  currencies: string[];
  model: Model;
  amounts: Record<string, string>;
  tiers: TierForm[];
  discounts: DiscountForm[];
  minimum: Record<string, string>;
}

export const emptyAmounts = (currencies: string[]) =>
  Object.fromEntries(currencies.map((c) => [c, ""]));

export function formFromEntry(
  steps: PricingAction[] | null,
  minLine: Money | null,
  fallbackCurrency: string,
): EntryForm {
  const used = new Set<string>();
  const collect = (m?: Money) =>
    m && Object.keys(m).forEach((c) => used.add(c));
  for (const s of steps ?? []) {
    if (s.type === "flat") collect(s.flatPrice);
    if (s.type === "perUnit") collect(s.unitPrice);
    if (s.type === "tiered")
      s.tiers.forEach((t) => (collect(t.unitPrice), collect(t.flatPrice)));
    if (s.type === "discount") collect(s.amount);
  }
  collect(minLine ?? undefined);
  const currencies = used.size ? [...used] : [fallbackCurrency];
  const str = (m: Money | undefined) =>
    Object.fromEntries(
      currencies.map((c) => [
        c,
        m && typeof m[c] === "number" ? String(m[c]) : "",
      ]),
    );
  const price = (steps ?? [])[0];
  const form: EntryForm = {
    currencies,
    model: "perUnit",
    amounts: emptyAmounts(currencies),
    tiers: [],
    discounts: [],
    minimum: str(minLine ?? undefined),
  };
  if (price?.type === "flat")
    Object.assign(form, { model: "flat", amounts: str(price.flatPrice) });
  if (price?.type === "perUnit")
    Object.assign(form, { model: "perUnit", amounts: str(price.unitPrice) });
  if (price?.type === "tiered") {
    form.model = price.mode;
    form.tiers = price.tiers.map((t) => ({
      upTo: t.upTo === null ? "" : String(t.upTo),
      amounts: str(price.mode === "block" ? t.flatPrice : t.unitPrice),
      blockSize: t.blockSize ? String(t.blockSize) : "",
    }));
  }
  form.discounts = (steps ?? [])
    .slice(1)
    .flatMap((s) =>
      s.type === "discount"
        ? [
            {
              kind:
                s.percent !== undefined
                  ? ("percent" as const)
                  : ("amount" as const),
              percent: s.percent !== undefined ? String(s.percent) : "",
              amounts: str(s.amount),
            },
          ]
        : [],
    );
  if (price?.type !== "tiered" && form.tiers.length === 0)
    form.tiers = [
      { upTo: "", amounts: emptyAmounts(currencies), blockSize: "" },
    ];
  return form;
}

function moneyOf(amounts: Record<string, string>, currencies: string[]): Money {
  const m: Money = {};
  for (const c of currencies)
    if (amounts[c]?.trim() !== "" && amounts[c] !== undefined)
      m[c] = Number(amounts[c]);
  return m;
}

export function stepsFromForm(form: EntryForm): {
  steps: PricingAction[];
  minLine: Money | null;
} {
  const price: PricingAction =
    form.model === "flat"
      ? { type: "flat", flatPrice: moneyOf(form.amounts, form.currencies) }
      : form.model === "perUnit"
        ? { type: "perUnit", unitPrice: moneyOf(form.amounts, form.currencies) }
        : {
            type: "tiered",
            mode: form.model,
            tiers: form.tiers.map((t): PricingTier => {
              const upTo = t.upTo.trim() === "" ? null : Number(t.upTo);
              return form.model === "block"
                ? {
                    upTo,
                    flatPrice: moneyOf(t.amounts, form.currencies),
                    blockSize: Number(t.blockSize),
                  }
                : { upTo, unitPrice: moneyOf(t.amounts, form.currencies) };
            }),
          };
  const discounts: PricingAction[] = form.discounts.map((d) =>
    d.kind === "percent"
      ? { type: "discount", percent: Number(d.percent) }
      : { type: "discount", amount: moneyOf(d.amounts, form.currencies) },
  );
  const minimum = moneyOf(form.minimum, form.currencies);
  return {
    steps: [price, ...discounts],
    minLine: Object.keys(minimum).length ? minimum : null,
  };
}

export function AmountRow({
  currencies,
  amounts,
  onChange,
  label,
}: {
  currencies: string[];
  amounts: Record<string, string>;
  onChange: (a: Record<string, string>) => void;
  label: string;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {currencies.map((c) => (
        <label key={c} className="text-xs text-foreground-secondary">
          {label} ({c})
          <Input
            type="number"
            min="0"
            step="0.01"
            data-testid={`entry-amount-${label.toLowerCase().replace(/\s+/g, "-")}-${c}`}
            value={amounts[c] ?? ""}
            onChange={(e) => onChange({ ...amounts, [c]: e.target.value })}
            className="w-32"
          />
        </label>
      ))}
    </div>
  );
}

export function useEntryForm(initial: () => EntryForm) {
  const [form, setForm] = useState<EntryForm>(initial);
  const patch = (p: Partial<EntryForm>) => setForm((f) => ({ ...f, ...p }));
  const built = useMemo(() => stepsFromForm(form), [form]);
  const problems = useMemo(() => entryProblems(built, form.currencies), [built, form.currencies]);
  const setCurrencies = (next: string[]) =>
    setForm((f) => ({
      ...f,
      currencies: next,
      amounts: { ...emptyAmounts(next), ...f.amounts },
      tiers: f.tiers.map((t) => ({ ...t, amounts: { ...emptyAmounts(next), ...t.amounts } })),
      discounts: f.discounts.map((d) => ({ ...d, amounts: { ...emptyAmounts(next), ...d.amounts } })),
      minimum: { ...emptyAmounts(next), ...f.minimum },
    }));
  return { form, setForm, patch, built, problems, setCurrencies };
}

export type EntryFormState = ReturnType<typeof useEntryForm>;

export async function saveEntry(
  bookId: string,
  product: { id: string; name: string; sku: string },
  built: { steps: PricingAction[]; minLine: Money | null },
): Promise<{ draft: boolean }> {
  try {
    return await quotingFetch<{ draft: boolean }>(`price-book/books/${bookId}/products/${product.id}`, {
      method: "PUT",
      body: { productName: product.name, productSku: product.sku || null, steps: built.steps, minLine: built.minLine },
    });
  } catch (err) {
    throw new Error(
      err instanceof QuotingApiError && err.status === 400 && err.errors?.length
        ? `The entry was not saved. ${err.errors.map(describeEntryError).join(" ")}`
        : errorText(err),
    );
  }
}

export const isTiered = (model: Model) => model === "volume" || model === "graduated" || model === "block";

export function CurrencyFields({ state }: { state: EntryFormState }) {
  const { form, setCurrencies } = state;
  return (
    <Field label="Currencies this entry prices" hint="A deal in a currency the entry does not price keeps its HubSpot price.">
      <div className="flex flex-wrap gap-3">
        {CURRENCIES.map((c) => (
          <label key={c} className="flex items-center gap-1 text-sm">
            <input
              type="checkbox"
              data-testid={`entry-currency-${c}`}
              checked={form.currencies.includes(c)}
              onChange={(e) => setCurrencies(e.target.checked ? [...form.currencies, c] : form.currencies.filter((x) => x !== c))}
            />
            {c}
          </label>
        ))}
      </div>
    </Field>
  );
}

export function ModelField({ state }: { state: EntryFormState }) {
  const { form, patch } = state;
  return (
    <Field label="Price model">
      <Select value={form.model} onChange={(e) => patch({ model: e.target.value as Model })} data-testid="entry-model">
        {(Object.keys(MODEL_LABELS) as Model[]).map((m) => (
          <option key={m} value={m}>
            {MODEL_LABELS[m]}
          </option>
        ))}
      </Select>
    </Field>
  );
}

export function PriceFields({ state }: { state: EntryFormState }) {
  const { form, patch } = state;
  if (!isTiered(form.model)) {
    return (
      <AmountRow
        currencies={form.currencies}
        amounts={form.amounts}
        onChange={(amounts) => patch({ amounts })}
        label={form.model === "flat" ? "Line price" : "Unit price"}
      />
    );
  }
  const setTier = (i: number, t: Partial<TierForm>) => patch({ tiers: form.tiers.map((x, j) => (j === i ? { ...x, ...t } : x)) });
  return (
    <div className="space-y-2">
      <p className="text-xs text-foreground-secondary">Tiers, lowest first. Leave the last tier&apos;s upper bound empty so it covers every larger quantity.</p>
      {form.tiers.map((t, i) => (
        <div key={i} className="flex flex-wrap items-end gap-2 rounded border border-border bg-surface p-2">
          <label className="text-xs text-foreground-secondary">
            Up to (units)
            <Input type="number" min="1" data-testid="entry-tier-upto" value={t.upTo} placeholder="no limit" onChange={(e) => setTier(i, { upTo: e.target.value })} className="w-28" />
          </label>
          {form.model === "block" && (
            <label className="text-xs text-foreground-secondary">
              Block size
              <Input type="number" min="1" data-testid="entry-tier-block-size" value={t.blockSize} onChange={(e) => setTier(i, { blockSize: e.target.value })} className="w-24" />
            </label>
          )}
          <AmountRow
            currencies={form.currencies}
            amounts={t.amounts}
            onChange={(amounts) => setTier(i, { amounts })}
            label={form.model === "block" ? "Price per block" : "Unit price"}
          />
          <button type="button" className="text-xs text-danger underline" data-testid="entry-remove-tier" onClick={() => patch({ tiers: form.tiers.filter((_, j) => j !== i) })}>
            Remove tier
          </button>
        </div>
      ))}
      <button
        type="button"
        className="text-xs font-medium text-accent underline"
        data-testid="entry-add-tier"
        onClick={() => patch({ tiers: [...form.tiers, { upTo: "", amounts: emptyAmounts(form.currencies), blockSize: form.model === "block" ? "1" : "" }] })}
      >
        Add a tier
      </button>
    </div>
  );
}

export function DiscountFields({ state }: { state: EntryFormState }) {
  const { form, patch } = state;
  const setDiscount = (i: number, d: Partial<DiscountForm>) => patch({ discounts: form.discounts.map((x, j) => (j === i ? { ...x, ...d } : x)) });
  return (
    <div className="space-y-2">
      <p className="text-xs text-foreground-secondary">Discounts applied after the price, in order.</p>
      {form.discounts.map((d, i) => (
        <div key={i} className="flex flex-wrap items-end gap-2 rounded border border-border bg-surface p-2">
          <Select data-testid="entry-discount-kind" value={d.kind} onChange={(e) => setDiscount(i, { kind: e.target.value as "percent" | "amount" })}>
            <option value="percent">Percent off</option>
            <option value="amount">Amount off the line</option>
          </Select>
          {d.kind === "percent" ? (
            <label className="text-xs text-foreground-secondary">
              Percent
              <Input type="number" min="0" max="100" step="0.01" data-testid="entry-discount-percent" value={d.percent} onChange={(e) => setDiscount(i, { percent: e.target.value })} className="w-24" />
            </label>
          ) : (
            <AmountRow currencies={form.currencies} amounts={d.amounts} onChange={(amounts) => setDiscount(i, { amounts })} label="Off" />
          )}
          <button type="button" className="text-xs text-danger underline" data-testid="entry-remove-discount" onClick={() => patch({ discounts: form.discounts.filter((_, j) => j !== i) })}>
            Remove discount
          </button>
        </div>
      ))}
      <button
        type="button"
        className="text-xs font-medium text-accent underline"
        data-testid="entry-add-discount"
        onClick={() => patch({ discounts: [...form.discounts, { kind: "percent", percent: "", amounts: emptyAmounts(form.currencies) }] })}
      >
        Add a discount
      </button>
    </div>
  );
}

export function MinimumField({ state }: { state: EntryFormState }) {
  const { form, patch } = state;
  return (
    <Field label="Product minimum (optional)" hint="A floor on the final line amount, applied after deal rules.">
      <AmountRow currencies={form.currencies} amounts={form.minimum} onChange={(minimum) => patch({ minimum })} label="Minimum" />
    </Field>
  );
}

export function EntrySample({ state, product, currency }: { state: EntryFormState; product: { id: string; name: string }; currency: string }) {
  const { form, built, problems } = state;
  const [sampleQty, setSampleQty] = useState("10");
  const [chosenCcy, setSampleCcy] = useState(currency);
  const sampleCcy = form.currencies.includes(chosenCcy) ? chosenCcy : (form.currencies[0] ?? chosenCcy);
  const sample = useMemo(() => {
    if (problems.length) return null;
    const qty = Number(sampleQty);
    const result = bookListAmount({ productId: product.id, name: product.name, steps: built.steps, minLine: built.minLine, version: 1 } as PriceBookEntry, qty, sampleCcy);
    return { result, qty };
  }, [built, problems, sampleQty, sampleCcy, product]);
  return (
    <div className="rounded border border-border bg-surface p-3 text-sm" data-testid="entry-sample">
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs text-foreground-secondary">
          Sample quantity
          <Input type="number" min="0" data-testid="entry-sample-qty" value={sampleQty} onChange={(e) => setSampleQty(e.target.value)} className="w-24" />
        </label>
        <Select data-testid="entry-sample-currency" value={sampleCcy} onChange={(e) => setSampleCcy(e.target.value)}>
          {form.currencies.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </Select>
      </div>
      {problems.length > 0 ? (
        <ul className="mt-2 list-disc pl-5 text-xs text-danger" data-testid="entry-errors">
          {problems.map((e, i) => (
            <li key={i}>{e}</li>
          ))}
        </ul>
      ) : sample?.result.ignored === "currency" ? (
        <p className="mt-2 text-xs text-foreground-muted">
          This entry has no {sampleCcy} amount everywhere it needs one, so a {sampleCcy} deal keeps its HubSpot price.
        </p>
      ) : sample?.result.ignored === "quantity" ? (
        <p className="mt-2 text-xs text-foreground-muted">A quantity of zero gets no price book amount.</p>
      ) : sample ? (
        <p className="mt-2 text-foreground" data-testid="entry-sample-text">
          {`${sample.qty} units list at ${money(sample.result.amount, sampleCcy)} (${money(sample.result.amount / sample.qty, sampleCcy)} each) before deal rules.`}
          {built.minLine?.[sampleCcy] !== undefined &&
            (sample.result.amount < built.minLine[sampleCcy]
              ? ` That is below the ${money(built.minLine[sampleCcy], sampleCcy)} product minimum, so the line is raised to ${money(built.minLine[sampleCcy], sampleCcy)}.`
              : ` The ${money(built.minLine[sampleCcy], sampleCcy)} product minimum applies only if deal rules bring the line below it.`)}
        </p>
      ) : null}
    </div>
  );
}
