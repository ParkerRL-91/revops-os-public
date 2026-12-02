/**
 * Product price book, pure core. A price book entry gives a HubSpot
 * product its default pricing model: one price step (flat, per unit, or volume, graduated or block
 * tiers), optional discount steps, and an optional product minimum that floors the final line
 * amount after deal rules (applied by the pricing integration, not here).
 *
 * The steps are evaluated by the engine itself (`evaluatePricing` over one synthetic line), so there
 * is exactly one implementation of every pricing model. Client-safe: the admin editor's sample
 * calculator runs this same code in the browser.
 */
import { evaluate, validate as validateCondition } from "./rules/evaluate";
import { evaluatePricing, validatePricingRule } from "./rules/pricing";
import type { Money, PricingAction, PricingRuleInput } from "./rules/types";

export interface PriceBookEntry {
  productId: string;
  name: string;
  steps: PricingAction[];
  /** Product minimum per currency: a floor on the final line amount, after deal rules. */
  minLine: Money | null;
  version: number;
}

export interface EntryError {
  field: string;
  message: string;
}

const PRICE_TYPES = new Set(["flat", "perUnit", "tiered"]);
const CURRENCY = /^[A-Z]{3}$/;

const isCents = (n: number) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-9;

/** Every Money object an entry uses, with a field path for messages. */
function moneyOf(steps: PricingAction[], minLine: Money | null): Array<{ field: string; money: Money }> {
  const found: Array<{ field: string; money: Money }> = [];
  steps.forEach((step, i) => {
    const at = `steps[${i}]`;
    if (step.type === "flat") found.push({ field: `${at}.flatPrice`, money: step.flatPrice });
    if (step.type === "perUnit") found.push({ field: `${at}.unitPrice`, money: step.unitPrice });
    if (step.type === "tiered") {
      step.tiers.forEach((tier, t) => {
        if (tier.unitPrice) found.push({ field: `${at}.tiers[${t}].unitPrice`, money: tier.unitPrice });
        if (tier.flatPrice) found.push({ field: `${at}.tiers[${t}].flatPrice`, money: tier.flatPrice });
      });
    }
    if (step.type === "discount" && step.amount) found.push({ field: `${at}.amount`, money: step.amount });
  });
  if (minLine) found.push({ field: "minLine", money: minLine });
  return found;
}

const asRule = (productId: string, name: string, step: PricingAction, i: number): PricingRuleInput => ({
  id: `book:${productId}:${i}`,
  name,
  priority: i,
  active: true,
  rule_json: { schemaVersion: 1, when: null, appliesTo: { all: true }, action: step } as PricingRuleInput["rule_json"],
});

/**
 * Validates an entry. Exactly one price step, first; then only discount steps (a discount-only entry
 * would discount the current HubSpot price again on every reprice). Every step must pass the
 * engine's own rule validation. No sub-cent amounts, because HubSpot stores a cents unit price and
 * would hold 0.00 for a rate like 0.004.
 */
export function validateEntry(steps: unknown, minLine: unknown): EntryError[] {
  const errors: EntryError[] = [];
  if (!Array.isArray(steps) || steps.length === 0) return [{ field: "steps", message: "Add a price model (flat fee, per unit or tiers) as the first step." }];
  steps.forEach((raw, i) => {
    const step = raw as PricingAction;
    const field = `steps[${i}]`;
    if (!step || typeof step !== "object" || typeof (step as { type?: unknown }).type !== "string") {
      errors.push({ field, message: "Each step needs a type." });
      return;
    }
    if (i === 0 && !PRICE_TYPES.has(step.type)) errors.push({ field, message: "The first step must be a price model: flat fee, per unit or tiers." });
    if (i > 0 && step.type !== "discount") {
      errors.push({
        field,
        message: PRICE_TYPES.has(step.type) ? "An entry has exactly one price model." : "Only discounts can follow the price model; set the minimum as the product minimum.",
      });
    }
    const result = validatePricingRule({ schemaVersion: 1, when: null, appliesTo: { all: true }, action: step });
    if (!result.valid) for (const message of result.errors) errors.push({ field, message: message.replace(/^action\.?/, "") || message });
  });
  if (minLine !== null && minLine !== undefined) {
    if (typeof minLine !== "object" || Array.isArray(minLine) || Object.keys(minLine as object).length === 0) {
      errors.push({ field: "minLine", message: "The product minimum needs an amount for at least one currency, or none at all." });
    } else {
      for (const [code, amount] of Object.entries(minLine as Record<string, unknown>)) {
        if (!CURRENCY.test(code)) errors.push({ field: `minLine.${code}`, message: `"${code}" is not a three-letter currency code.` });
        if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) errors.push({ field: `minLine.${code}`, message: "The minimum must be zero or more." });
      }
    }
  }
  if (errors.length === 0) {
    for (const { field, money } of moneyOf(steps as PricingAction[], (minLine as Money) ?? null)) {
      for (const [code, amount] of Object.entries(money)) {
        if (!isCents(amount)) errors.push({ field: `${field}.${code}`, message: `${amount} has more than two decimal places; HubSpot stores prices in whole cents.` });
      }
    }
  }
  return errors;
}

export interface BookAmount {
  /** The list line amount, exact (not rounded through a unit price). */
  amount: number;
  trace: string[];
  /** Why the entry did not apply: the deal currency is missing somewhere in it, or quantity is not positive. */
  ignored: "currency" | "quantity" | null;
}

/** Whether every amount in the entry, including the product minimum, has a price in `currency`. */
export function entryPricesCurrency(entry: Pick<PriceBookEntry, "steps" | "minLine">, currency: string): boolean {
  return moneyOf(entry.steps, entry.minLine).every(({ money }) => typeof money[currency] === "number");
}

/** For each ticked currency, the amount fields that have no value in it (empty when every amount does). */
export function missingCurrencyFields(entry: Pick<PriceBookEntry, "steps" | "minLine">, currencies: string[]): Array<{ currency: string; fields: string[] }> {
  const all = moneyOf(entry.steps, entry.minLine);
  return currencies
    .map((currency) => ({ currency, fields: all.filter(({ money }) => typeof money[currency] !== "number").map(({ field }) => field) }))
    .filter((m) => m.fields.length > 0);
}

/**
 * The entry's list amount for `qty` units in `currency`. All or nothing: if any amount in the entry
 * lacks the currency, the entry is ignored for that line (never a partial book, never a conversion).
 */
export function bookListAmount(entry: PriceBookEntry, qty: number, currency: string): BookAmount {
  if (!(qty > 0)) return { amount: 0, trace: [], ignored: "quantity" };
  const ccy = currency.toUpperCase();
  if (!entryPricesCurrency(entry, ccy)) return { amount: 0, trace: [], ignored: "currency" };
  const result = evaluatePricing(
    entry.steps.map((step, i) => asRule(entry.productId, entry.name, step, i)),
    { currency: ccy, lineItems: [{ lineItemId: "book", quantity: qty, listUnitPrice: 0 }] }
  );
  if (result.errors.length > 0) throw new Error(`Price book entry for ${entry.name} is invalid: ${result.errors.map((e) => e.message).join("; ")}`);
  const line = result.lines[0];
  return { amount: line.computedAmount, trace: line.appliedRules.flatMap((rule) => rule.trace), ignored: null };
}

const roundCents = (n: number) => Math.floor(n * 100 + 0.5 + 1e-9) / 100;

/**
 * The list line and unit for a book amount, with an optional multi-year uplift. Without uplift the
 * line is the exact book amount. With uplift the unit is rounded to cents first and the line is
 * unit x quantity, so the engine's value equals what HubSpot computes from the unit it stores.
 */
export function bookListLine(amount: number, qty: number, uplift: { percent: number; year: number } | null): { listLineAmount: number; listUnitPrice: number } {
  if (!(qty > 0)) return { listLineAmount: 0, listUnitPrice: 0 };
  if (!uplift || uplift.year === 0 || uplift.percent === 0) return { listLineAmount: amount, listUnitPrice: amount / qty };
  const unit = roundCents((amount / qty) * Math.pow(1 + uplift.percent / 100, uplift.year));
  return { listLineAmount: roundCents(unit * qty), listUnitPrice: unit };
}

export interface PriceBookContext {
  /** Active entries by HubSpot product id. */
  entries: Map<string, PriceBookEntry>;
  /** Stored multi-year terms by HubSpot line item id. */
  terms: Map<string, { percent: number; year: number }>;
}

export interface BookedLine {
  listLineAmount: number;
  listUnitPrice: number;
  bookTrace: { ruleId: string; name: string; trace: string[] };
  floorAmount: number | null;
  floorName: string;
  floorRuleId: string;
  bookName: string;
  bookVersion: number;
}

/**
 * How the price book prices one line, or why it does not: no entry, quantity not positive (no note),
 * or the entry lacks the deal currency (note "currency": the line keeps today's list basis).
 * The uplift applies only here, so stored terms never touch a line the book does not price.
 */
export function priceLineByBook(
  entry: PriceBookEntry | undefined,
  qty: number,
  currency: string,
  uplift: { percent: number; year: number } | null
): { booked: BookedLine | null; note: "currency" | null } {
  if (!entry) return { booked: null, note: null };
  const ccy = currency.toUpperCase();
  const result = bookListAmount(entry, qty, ccy);
  if (result.ignored === "currency") return { booked: null, note: "currency" };
  if (result.ignored === "quantity") return { booked: null, note: null };
  const line = bookListLine(result.amount, qty, uplift);
  const trace = [...result.trace];
  if (uplift && uplift.year > 0 && uplift.percent > 0) {
    trace.push(`uplift ${uplift.percent}% for year ${uplift.year + 1}: unit ${line.listUnitPrice.toFixed(2)} x ${qty} = ${line.listLineAmount.toFixed(2)}`);
  }
  const floor = entry.minLine?.[ccy];
  return {
    booked: {
      listLineAmount: line.listLineAmount,
      listUnitPrice: line.listUnitPrice,
      bookTrace: { ruleId: `book:${entry.productId}`, name: `Price book: ${entry.name}`, trace },
      floorAmount: typeof floor === "number" ? floor : null,
      floorName: `Price book minimum: ${entry.name}`,
      floorRuleId: `book-min:${entry.productId}`,
      bookName: entry.name,
      bookVersion: entry.version,
    },
    note: null,
  };
}

/** A named price book : `when` is a pricing-rule condition, null for every deal. */
export interface PriceBookDef {
  id: string;
  name: string;
  when: unknown | null;
  priority: number;
}

const UNPOPULATED = /"source"\s*:\s*"(contact|quote)"/;

/** Validates a book's condition with the rules grammar; contact and quote sources are never populated in pricing. */
export function validateBookCondition(when: unknown): EntryError[] {
  if (when === null || when === undefined) return [];
  const result = validateCondition(when);
  const errors: EntryError[] = result.valid ? [] : result.errors.map((message: string) => ({ field: "when", message }));
  if (UNPOPULATED.test(JSON.stringify(when))) errors.push({ field: "when", message: "Conditions can read the deal and the company only." });
  return errors;
}

export function bookMatches(book: Pick<PriceBookDef, "when">, scope: { deal: Record<string, unknown>; company: Record<string, unknown> }): boolean {
  if (book.when === null || book.when === undefined) return true;
  return evaluate(book.when as never, { deal: scope.deal, company: scope.company }).matched;
}

const checkingOrder = (a: Pick<PriceBookDef, "name" | "priority">, b: Pick<PriceBookDef, "name" | "priority">) => a.priority - b.priority || a.name.localeCompare(b.name);

/**
 * The books a condition-less book takes precedence over: every other book checked after it in
 * `selectBookEntries` order. A book with a condition shadows nothing. `id: null` is a book not yet saved.
 */
export function shadowedBooks<B extends Pick<PriceBookDef, "id" | "name" | "when" | "priority">>(
  books: B[],
  book: Pick<PriceBookDef, "name" | "when" | "priority"> & { id: string | null }
): B[] {
  if (book.when !== null && book.when !== undefined) return [];
  return books.filter((b) => b.id !== book.id && checkingOrder(book, b) < 0).sort(checkingOrder);
}

export function shadowSentence(shadowed: Array<Pick<PriceBookDef, "name">>): string | null {
  if (shadowed.length === 0) return null;
  const names = shadowed.map((b) => b.name);
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `This book has no condition and is checked before ${list}, so it prices every deal for the products it has entries for.`;
}

/**
 * For each product, the entry of the highest-priority book (lowest number, then name) whose condition
 * matches the deal and that has an active entry for the product. The entry's name carries its book's
 * name, so the line trace says which book priced it.
 */
export function selectBookEntries(
  books: PriceBookDef[],
  rows: Array<{ bookId: string; entry: PriceBookEntry }>,
  scope: { deal: Record<string, unknown>; company: Record<string, unknown> }
): Map<string, PriceBookEntry> {
  const ordered = [...books].sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));
  const selected = new Map<string, PriceBookEntry>();
  for (const book of ordered) {
    if (!bookMatches(book, scope)) continue;
    for (const row of rows) {
      if (row.bookId !== book.id || selected.has(row.entry.productId)) continue;
      selected.set(row.entry.productId, { ...row.entry, name: `${book.name} – ${row.entry.name}` });
    }
  }
  return selected;
}
