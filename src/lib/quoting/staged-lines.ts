/**
 * Staged quote lines: the line items a rep builds in the quote draft before
 * pushing them to the HubSpot deal. Pure, so the client, the pricing route and the push share it.
 * A staged line either mirrors a live HubSpot line (hubspotId set, with the values it had when it
 * was staged as `baseline`) or is new (hubspotId null, priced from the catalog). List prices are
 * never stored here: the server re-derives them from the catalog on every request.
 */
import type { DealContext } from "./context";
import { hubspotLineAmount, roundMoney } from "./pricing-math";
import { priceLineByBook, type BookedLine, type PriceBookContext } from "./price-book";
import type { DealPricingInput } from "./pricing";
import { groupYearLines, MAX_TERM_MONTHS, parsePeriodMonths, yearName } from "./term";

export const MAX_STAGED_LINES = 200;
export const MAX_YEARS = 10;
export const MAX_UPLIFT_PERCENT = 25;

export interface StagedLine {
  key: string;
  hubspotId: string | null;
  productId: string;
  sku: string;
  name: string;
  quantity: number;
  startDate: string | null;
  /** New lines only: the yearly uplift applied `year` times to the catalog price. */
  uplift: { percent: number; year: number } | null;
  /** Live lines only: HubSpot's values when the line was staged, to detect a change made in HubSpot since. */
  baseline: { quantity: number; price: number; startDate: string | null; termMonths?: number | null; discountPercent?: number | null } | null;
  /**
   * Live lines only: the rep removed it, so the push archives it. Kept rather than dropped so a live
   * line missing from the staged set can only mean it was added in HubSpot after staging.
   */
  removed: boolean;
  /**
   * All optional so drafts saved before it still load. A recurring line's term in months
   * (12 for each year of a group); null or absent: HubSpot's term for a live line, the product's
   * billing period (else 12) for a new one.
   */
  termMonths?: number | null;
  /** The term line this row is one year of ("Edit each year"); rows sharing it are years 1..N by start date. */
  group?: string | null;
  /** The line's discount: a percentage, or a flat amount per unit. Null or absent keeps HubSpot's (live) or none (new). */
  discountPercent?: number | null;
  discountPerUnit?: number | null;
  /** New year rows split from a live line: the push creates them from that line's list price, not the catalog. */
  splitFrom?: string | null;
  /** The billing frequency, for display only (the push re-reads it from HubSpot or the catalog). Null: one-time. */
  frequency?: string | null;
}

/** The catalog facts a new line is priced and created from (see products.ts). */
export interface CatalogEntry {
  id: string;
  name: string;
  sku: string;
  listPrice: number | null;
  recurringBillingFrequency: string | null;
  billingPeriod: string | null;
}

const KEY = /^[A-Za-z0-9_-]{1,40}$/;
const HUBSPOT_ID = /^\d{1,30}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function isRealDay(value: string): boolean {
  if (!DAY.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const text = (value: unknown, max: number): string => (typeof value === "string" ? value.trim().slice(0, max) : "");
const finite = (value: unknown): number | null => {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** Coerces an untrusted `lines` value from a draft payload. Invalid lines are dropped; keys are unique. */
export function normalizeStagedLines(raw: unknown): StagedLine[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const lines: StagedLine[] = [];
  for (const item of raw.slice(0, MAX_STAGED_LINES)) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const key = typeof r.key === "string" && KEY.test(r.key) ? r.key : null;
    if (!key || seen.has(key)) continue;
    const hubspotId = typeof r.hubspotId === "string" && HUBSPOT_ID.test(r.hubspotId) ? r.hubspotId : null;
    const productId = typeof r.productId === "string" && HUBSPOT_ID.test(r.productId) ? r.productId : "";
    if (!hubspotId && !productId) continue;
    const quantity = finite(r.quantity);
    if (quantity === null || quantity < 0 || quantity > 10_000_000) continue;
    const startDate = typeof r.startDate === "string" && isRealDay(r.startDate) ? r.startDate : null;

    let uplift: StagedLine["uplift"] = null;
    const u = r.uplift as Record<string, unknown> | null | undefined;
    if (!hubspotId && u && typeof u === "object") {
      const percent = finite(u.percent);
      const year = finite(u.year);
      if (percent !== null && year !== null && percent >= 0 && percent <= MAX_UPLIFT_PERCENT && Number.isInteger(year) && year >= 0 && year < MAX_YEARS) {
        uplift = { percent: Math.round(percent * 100) / 100, year };
      }
    }

    let baseline: StagedLine["baseline"] = null;
    const b = r.baseline as Record<string, unknown> | null | undefined;
    if (hubspotId && b && typeof b === "object") {
      const bq = finite(b.quantity);
      const bp = finite(b.price);
      if (bq !== null && bp !== null) {
        const bt = finite(b.termMonths);
        const bd = finite(b.discountPercent);
        baseline = {
          quantity: bq,
          price: bp,
          startDate: typeof b.startDate === "string" && isRealDay(b.startDate) ? b.startDate : null,
          ...(bt !== null ? { termMonths: bt } : {}),
          ...(bd !== null ? { discountPercent: bd } : {}),
        };
      }
    }

    const termMonths = finite(r.termMonths);
    const discountPercent = finite(r.discountPercent);
    const discountPerUnit = finite(r.discountPerUnit);
    const group = typeof r.group === "string" && KEY.test(r.group) ? r.group : null;
    const splitFrom = !hubspotId && typeof r.splitFrom === "string" && HUBSPOT_ID.test(r.splitFrom) ? r.splitFrom : null;

    seen.add(key);
    lines.push({
      ...(termMonths !== null && Number.isInteger(termMonths) && termMonths >= 1 && termMonths <= MAX_TERM_MONTHS ? { termMonths } : {}),
      ...(group ? { group } : {}),
      ...(discountPercent !== null && discountPercent >= 0 && discountPercent <= 100 ? { discountPercent: Math.round(discountPercent * 100) / 100 } : {}),
      ...(discountPerUnit !== null && discountPerUnit >= 0 && discountPerUnit <= 1e9 ? { discountPerUnit: Math.round(discountPerUnit * 100) / 100 } : {}),
      ...(splitFrom ? { splitFrom } : {}),
      ...(typeof r.frequency === "string" && r.frequency.trim() ? { frequency: text(r.frequency, 40) } : {}),
      removed: hubspotId !== null && r.removed === true,
      key,
      hubspotId,
      productId,
      sku: text(r.sku, 100),
      name: text(r.name, 255),
      quantity: Math.round(quantity * 10_000) / 10_000,
      startDate,
      uplift,
      baseline,
    });
  }
  return lines;
}

/**
 * The deal's live lines as staged lines, each carrying its HubSpot values as the baseline. Each
 * recurring line carries its term; "<product> – Year k" lines a year apart become the rows of one
 * term line (term.ts groupYearLines), 12 months each.
 */
export function stagedFromLive(ctx: Pick<DealContext, "lineItems" | "rawLineItems">): StagedLine[] {
  const years = groupYearLines(
    ctx.lineItems.flatMap((item, index) =>
      item.id
        ? [{ id: item.id, productId: item.productId, name: item.name, startDate: ctx.rawLineItems?.[index]?.hs_recurring_billing_start_date ?? null, frequency: item.recurringBillingPeriod }]
        : []
    )
  );
  return ctx.lineItems.flatMap((item, index) => {
    if (!item.id) return [];
    const raw = ctx.rawLineItems?.[index] ?? {};
    const start = raw.hs_recurring_billing_start_date ? String(raw.hs_recurring_billing_start_date).slice(0, 10) : null;
    const startDate = start && isRealDay(start) ? start : null;
    const price = item.price ?? 0;
    const member = years.get(item.id);
    const recurring = Boolean(item.recurringBillingPeriod);
    const discountPercent = Number(raw.hs_discount_percentage) || 0;
    const discountPerUnit = Number(raw.discount) || 0;
    return [
      {
        key: `hs_${item.id}`,
        hubspotId: item.id,
        productId: item.productId,
        sku: item.sku,
        name: item.name,
        quantity: item.quantity,
        startDate,
        uplift: null,
        baseline: {
          quantity: item.quantity,
          price,
          startDate,
          ...(recurring ? { termMonths: member ? 12 : (item.termMonths ?? 12) } : {}),
          ...(discountPercent > 0 ? { discountPercent } : {}),
        },
        removed: false,
        ...(recurring ? { frequency: item.recurringBillingPeriod } : {}),
        ...(recurring ? { termMonths: member ? 12 : (item.termMonths ?? 12) } : {}),
        ...(member ? { group: member.group } : {}),
        ...(discountPercent > 0 ? { discountPercent } : {}),
        ...(discountPerUnit > 0 ? { discountPerUnit } : {}),
      },
    ];
  });
}

/** Catalog price times (1 + uplift)^year, in cents. */
export function upliftedListPrice(catalogPrice: number, uplift: StagedLine["uplift"]): number {
  if (!uplift || uplift.year === 0 || uplift.percent === 0) return roundMoney(catalogPrice);
  return roundMoney(catalogPrice * Math.pow(1 + uplift.percent / 100, uplift.year));
}

/** The `uplift` field for a pricing input line: absent in Year 1 or at 0%, so those lines are unchanged. */
export function upliftOf(uplift: { percent: number; year: number } | null): { uplift?: { percent: number; year: number } } {
  return uplift && uplift.year > 0 && uplift.percent > 0 ? { uplift } : {};
}

/** `day` plus `years` calendar years; 29 February lands on 28 February in a non-leap year. */
export function addYears(day: string, years: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const target = y + years;
  const lastDay = new Date(Date.UTC(target, m, 0)).getUTCDate();
  return `${String(target).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(Math.min(d, lastDay)).padStart(2, "0")}`;
}

export class StagedLineInputError extends Error {}

/**
 * A product over `years` contract years: with no uplift, ONE line whose term is the whole
 * contract ("Same every year"); with an uplift, one row per year a year apart, named
 * "<product> – Year k", uplift applied k-1 times, grouped as one term line of 12-month years.
 */
export function multiYearLines(args: {
  product: Pick<CatalogEntry, "id" | "name" | "sku"> & Partial<Pick<CatalogEntry, "recurringBillingFrequency" | "billingPeriod">>;
  years: number;
  startDate: string;
  upliftPercent: number;
  quantity: number;
  newKey: () => string;
}): StagedLine[] {
  const { product, years, startDate, upliftPercent, quantity } = args;
  if (!Number.isInteger(years) || years < 1 || years > MAX_YEARS) throw new StagedLineInputError(`Choose between 1 and ${MAX_YEARS} years.`);
  if (!isRealDay(startDate)) throw new StagedLineInputError("Choose a valid start date.");
  if (!(upliftPercent >= 0 && upliftPercent <= MAX_UPLIFT_PERCENT)) throw new StagedLineInputError(`The uplift must be between 0% and ${MAX_UPLIFT_PERCENT}%.`);
  if (!(quantity > 0)) throw new StagedLineInputError("The quantity must be greater than zero.");
  const frequency = product.recurringBillingFrequency ?? null;
  const base = { hubspotId: null, productId: product.id, sku: product.sku, quantity, baseline: null, removed: false, ...(frequency ? { frequency } : {}) };
  if (years === 1 || upliftPercent === 0) {
    // One contract year keeps the product's own billing period (else 12 months); several identical years are one line.
    const termMonths = years === 1 ? (parsePeriodMonths(product.billingPeriod) ?? 12) : 12 * years;
    // A product known to be one-time (frequency null) has no term.
    return [{ ...base, key: args.newKey(), name: product.name, startDate, uplift: { percent: upliftPercent, year: 0 }, ...(product.recurringBillingFrequency === null ? {} : { termMonths }) }];
  }
  const group = args.newKey();
  return Array.from({ length: years }, (_, year) => ({
    ...base,
    key: args.newKey(),
    name: yearName(product.name, year + 1),
    startDate: addYears(startDate, year),
    uplift: { percent: upliftPercent, year },
    termMonths: 12,
    group,
  }));
}

/** The pricing-input fields a price book line carries. */
export function bookedFields(booked: BookedLine) {
  return {
    listUnitPrice: booked.listUnitPrice,
    listLineAmount: booked.listLineAmount,
    bookTrace: booked.bookTrace,
    bookName: booked.bookName,
    bookVersion: booked.bookVersion,
    ...(booked.floorAmount !== null ? { floorAmount: booked.floorAmount, floorName: booked.floorName, floorRuleId: booked.floorRuleId } : {}),
  };
}

/** Stable sort by start date, undated last, the order assembleDealContext gives live lines. */
export function orderByStartDate<T extends { startDate: string | null }>(lines: T[]): T[] {
  const startOf = (line: T) => line.startDate ?? "￿";
  return [...lines].sort((a, b) => startOf(a).localeCompare(startOf(b)));
}

/**
 * The HubSpot line discount a staged line will hold: its own percentage or per-unit amount
 * where set, else the live line's. Only positive values are returned, as the pricing input carries them.
 */
export function stagedDiscount(
  line: Pick<StagedLine, "discountPercent" | "discountPerUnit">,
  live: { discountPercent?: number; discountPerUnit?: number } = {}
): { discountPercent?: number; discountPerUnit?: number } {
  const percent = line.discountPercent ?? live.discountPercent ?? 0;
  const perUnit = line.discountPerUnit ?? live.discountPerUnit ?? 0;
  return { ...(percent > 0 ? { discountPercent: percent } : {}), ...(perUnit > 0 ? { discountPerUnit: perUnit } : {}) };
}

export interface StagedPricingProblem {
  key: string;
  message: string;
}

/**
 * The pricing input for the staged lines: a live line keeps the live input's list price, current
 * price and HubSpot discount with the staged quantity; a new line is listed and currently priced at
 * its catalog price (with uplift), because the push creates it at that price before repricing. A
 * line that cannot be priced is left out and reported. Lines are ordered as the live deal will
 * order them after the push, so order-sensitive rules evaluate the same way.
 */
export function stagedPricingInput(
  live: DealPricingInput,
  staged: StagedLine[],
  catalog: Map<string, CatalogEntry>,
  book: PriceBookContext | null = null
): { input: DealPricingInput; problems: StagedPricingProblem[] } {
  const liveById = new Map(live.lineItems.map((li) => [li.lineItemId, li]));
  const problems: StagedPricingProblem[] = [];
  const currentPriceById = new Map<string, number>();
  const currentAmountById = new Map<string, number>();
  const lineItems: DealPricingInput["lineItems"] = [];

  for (const line of orderByStartDate(staged)) {
    if (line.removed) continue;
    if (line.hubspotId) {
      const liveLine = liveById.get(line.hubspotId);
      if (!liveLine) {
        problems.push({ key: line.key, message: `${line.name || "This line"} is no longer on the deal in HubSpot.` });
        continue;
      }
      const price = live.currentPriceById.get(line.hubspotId) ?? 0;
      const liveAmount = live.currentAmountById?.get(line.hubspotId);
      const discount = stagedDiscount(line, liveLine);
      const sameDiscount = (discount.discountPercent ?? 0) === (liveLine.discountPercent ?? 0) && (discount.discountPerUnit ?? 0) === (liveLine.discountPerUnit ?? 0);
      const amount =
        line.quantity === liveLine.quantity && sameDiscount && liveAmount !== undefined ? liveAmount : hubspotLineAmount(price, line.quantity, discount);
      const liveNoDiscount = { ...liveLine };
      delete liveNoDiscount.discountPercent;
      delete liveNoDiscount.discountPerUnit;
      // A book line is re-priced by the book at the staged quantity, never left at
      // the live quantity's book amount.
      const entry = book?.entries.get(liveLine.productId);
      if (entry) {
        const { listLineAmount: _l, floorAmount: _f, floorName: _n, floorRuleId: _r, bookTrace: _t, bookName: _b, bookVersion: _v, bookNote: _c, ...plain } = liveNoDiscount;
        const { booked, note } = priceLineByBook(entry, line.quantity, live.currency, book?.terms.get(line.hubspotId) ?? null);
        lineItems.push({ ...plain, ...discount, quantity: line.quantity, ...(booked ? bookedFields(booked) : note ? { bookNote: note } : {}) });
      } else {
        lineItems.push({ ...liveNoDiscount, ...discount, quantity: line.quantity });
      }
      currentPriceById.set(line.hubspotId, price);
      currentAmountById.set(line.hubspotId, amount);
      continue;
    }
    const product = catalog.get(line.productId);
    if (!product) {
      problems.push({ key: line.key, message: `${line.name || "This product"} is no longer in the HubSpot product library.` });
      continue;
    }
    const { booked, note } = priceLineByBook(book?.entries.get(product.id), line.quantity, live.currency, line.uplift);
    const discount = stagedDiscount(line);
    if (booked) {
      // Created at the book's cents unit price, so the post-push reprice finds no drift:
      // a book price is enough even when HubSpot has no price in the deal currency.
      const createPrice = roundMoney(booked.listUnitPrice);
      lineItems.push({
        lineItemId: line.key,
        sku: product.sku,
        name: line.name || product.name,
        productId: product.id,
        quantity: line.quantity,
        recurringBillingPeriod: product.recurringBillingFrequency,
        ...discount,
        ...bookedFields(booked),
        ...upliftOf(line.uplift),
      });
      currentPriceById.set(line.key, createPrice);
      currentAmountById.set(line.key, hubspotLineAmount(createPrice, line.quantity, discount));
      continue;
    }
    // A year split from a live line starts from that line's list price, so an unchanged
    // year prices exactly like the year it was split from.
    const source = line.splitFrom ? liveById.get(line.splitFrom) : undefined;
    if (source) {
      const list = upliftedListPrice(source.listUnitPrice, line.uplift);
      lineItems.push({
        lineItemId: line.key,
        sku: product.sku,
        name: line.name || product.name,
        productId: product.id,
        quantity: line.quantity,
        listUnitPrice: list,
        recurringBillingPeriod: product.recurringBillingFrequency,
        ...discount,
        ...upliftOf(line.uplift),
      });
      currentPriceById.set(line.key, list);
      currentAmountById.set(line.key, hubspotLineAmount(list, line.quantity, discount));
      continue;
    }
    if (product.listPrice === null) {
      problems.push({ key: line.key, message: `${product.name} has no price in ${live.currency}.` });
      continue;
    }
    const list = upliftedListPrice(product.listPrice, line.uplift);
    lineItems.push({
      lineItemId: line.key,
      sku: product.sku,
      name: line.name || product.name,
      productId: product.id,
      quantity: line.quantity,
      listUnitPrice: list,
      recurringBillingPeriod: product.recurringBillingFrequency,
      ...discount,
      ...(note ? { bookNote: note } : {}),
      ...upliftOf(line.uplift),
    });
    currentPriceById.set(line.key, list);
    currentAmountById.set(line.key, hubspotLineAmount(list, line.quantity, discount));
  }

  return { input: { ...live, lineItems, currentPriceById, currentAmountById }, problems };
}
