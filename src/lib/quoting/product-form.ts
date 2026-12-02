/**
 * Creating a HubSpot product from Quoting settings. Pure and client-safe: the form runs
 * `validateNewProduct` before it submits, and the route runs it again on the body. The HubSpot
 * properties follow the read rules in `products.ts`, so the product reads back exactly as written:
 * the price goes to `hs_price_<currency>` where the portal defines it, else `price`.
 */

/** HubSpot's `recurringbillingfrequency` options. An absent frequency is a one-time product. */
export const BILLING_FREQUENCIES = [
  "weekly",
  "biweekly",
  "monthly",
  "quarterly",
  "per_six_months",
  "annually",
  "per_two_years",
  "per_three_years",
  "per_four_years",
  "per_five_years",
] as const;
export type BillingFrequency = (typeof BILLING_FREQUENCIES)[number];

export const BILLING_FREQUENCY_LABELS: Record<BillingFrequency, string> = {
  weekly: "Weekly",
  biweekly: "Every two weeks",
  monthly: "Monthly",
  quarterly: "Quarterly",
  per_six_months: "Every six months",
  annually: "Annually",
  per_two_years: "Every two years",
  per_three_years: "Every three years",
  per_four_years: "Every four years",
  per_five_years: "Every five years",
};

const FREQUENCY_ALIASES: Record<string, BillingFrequency | null> = {
  one_time: null,
  onetime: null,
  once: null,
  none: null,
  week: "weekly",
  biweek: "biweekly",
  bi_weekly: "biweekly",
  fortnightly: "biweekly",
  month: "monthly",
  quarter: "quarterly",
  semi_annually: "per_six_months",
  semiannually: "per_six_months",
  semi_annual: "per_six_months",
  six_months: "per_six_months",
  every_six_months: "per_six_months",
  annual: "annually",
  yearly: "annually",
  year: "annually",
  every_two_years: "per_two_years",
  every_three_years: "per_three_years",
  every_four_years: "per_four_years",
  every_five_years: "per_five_years",
};

export const MAX_NAME = 255;
export const MAX_SKU = 100;
export const MAX_DESCRIPTION = 2000;
export const MAX_TERM_MONTHS = 120;
const MAX_PRICE = 1_000_000_000;
const CURRENCY = /^[A-Z]{3}$/;

export interface NewProduct {
  name: string;
  sku: string | null;
  unitPrice: number;
  /** The currency the price is in; null writes the portal's `price` property. */
  currency: string | null;
  description: string | null;
  billingFrequency: BillingFrequency | null;
  /** The subscription term in months (`hs_recurring_billing_period` P<n>M); only with a frequency. */
  termMonths: number | null;
}

export type NewProductField = "name" | "sku" | "unitPrice" | "currency" | "description" | "billingFrequency" | "termMonths";

export type NewProductResult =
  | { ok: true; product: NewProduct }
  | { ok: false; fieldErrors: Partial<Record<NewProductField, string>> };

/**
 * A HubSpot frequency from a value or a label ("Annually", "yearly", "per six months").
 * `null` is a one-time product; `undefined` is a value that names no frequency.
 */
export function normalizeBillingFrequency(raw: unknown): BillingFrequency | null | undefined {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") return undefined;
  const key = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (key === "") return null;
  if ((BILLING_FREQUENCIES as readonly string[]).includes(key)) return key as BillingFrequency;
  return key in FREQUENCY_ALIASES ? FREQUENCY_ALIASES[key] : undefined;
}

function optionalText(raw: unknown): string | null | undefined {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") return undefined;
  const t = raw.trim();
  return t === "" ? null : t;
}

function parsePrice(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== "string" || raw.trim() === "") return null;
  const t = raw.trim().replace(/,/g, "");
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
  return Number(t);
}

/** Validates and normalizes a create body. Every problem is reported, one message per field. */
export function validateNewProduct(raw: unknown): NewProductResult {
  const body = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const errors: Partial<Record<NewProductField, string>> = {};

  const name = optionalText(body.name);
  if (!name) errors.name = "Enter the product name.";
  else if (name.length > MAX_NAME) errors.name = `The name can be at most ${MAX_NAME} characters.`;

  const sku = optionalText(body.sku);
  if (sku === undefined) errors.sku = "The SKU must be text.";
  else if (sku && sku.length > MAX_SKU) errors.sku = `The SKU can be at most ${MAX_SKU} characters.`;

  const unitPrice = parsePrice(body.unitPrice);
  if (unitPrice === null) errors.unitPrice = "Enter the unit price as a number, for example 1200 or 99.50.";
  else if (unitPrice < 0) errors.unitPrice = "The unit price cannot be negative.";
  else if (unitPrice > MAX_PRICE) errors.unitPrice = "The unit price is too large.";
  else if (Math.abs(Math.round(unitPrice * 100) - unitPrice * 100) > 1e-6) {
    // HubSpot stores prices to the cent; a sub-cent price would be stored rounded (decision 10).
    errors.unitPrice = "Use at most two decimal places.";
  }

  const currencyRaw = optionalText(body.currency);
  const currency = typeof currencyRaw === "string" ? currencyRaw.toUpperCase() : currencyRaw;
  if (currency === undefined || (currency !== null && !CURRENCY.test(currency))) {
    errors.currency = "The currency must be a three-letter code such as USD or EUR.";
  }

  const description = optionalText(body.description);
  if (description === undefined) errors.description = "The description must be text.";
  else if (description && description.length > MAX_DESCRIPTION) errors.description = `The description can be at most ${MAX_DESCRIPTION} characters.`;

  const billingFrequency = normalizeBillingFrequency(body.billingFrequency);
  if (billingFrequency === undefined) {
    errors.billingFrequency = `Choose a billing frequency: ${BILLING_FREQUENCIES.join(", ")}, or leave it empty for a one-time product.`;
  }

  let termMonths: number | null = null;
  const termRaw = body.termMonths;
  if (termRaw !== null && termRaw !== undefined && termRaw !== "") {
    const n = typeof termRaw === "number" ? termRaw : typeof termRaw === "string" ? Number(termRaw.trim()) : NaN;
    if (!Number.isInteger(n) || n < 1 || n > MAX_TERM_MONTHS) errors.termMonths = `The term must be a whole number of months from 1 to ${MAX_TERM_MONTHS}.`;
    else if (!billingFrequency) errors.termMonths = "A term needs a billing frequency. Choose one, or clear the term.";
    else termMonths = n;
  }

  if (Object.keys(errors).length > 0) return { ok: false, fieldErrors: errors };
  return {
    ok: true,
    product: {
      name: name as string,
      sku: sku ?? null,
      unitPrice: unitPrice as number,
      currency: currency ?? null,
      description: description ?? null,
      billingFrequency: billingFrequency ?? null,
      termMonths,
    },
  };
}

/** The HubSpot properties for `POST /crm/v3/objects/products`, with the price on `priceProperty`. */
export function productCreateProperties(product: NewProduct, priceProperty: string): Record<string, string> {
  const properties: Record<string, string> = {
    name: product.name,
    [priceProperty]: product.unitPrice.toFixed(2),
  };
  if (product.sku) properties.hs_sku = product.sku;
  if (product.description) properties.description = product.description;
  if (product.billingFrequency) {
    properties.recurringbillingfrequency = product.billingFrequency;
    if (product.termMonths) properties.hs_recurring_billing_period = `P${product.termMonths}M`;
  }
  return properties;
}

/** The first product already using `sku`, ignoring case and surrounding spaces; null when it is free. */
export function findSkuConflict<T extends { sku: string }>(sku: string | null, catalog: readonly T[]): T | null {
  const want = sku?.trim().toLowerCase();
  if (!want) return null;
  return catalog.find((p) => p.sku.trim().toLowerCase() === want) ?? null;
}

/** The created product added to a loaded catalog in name order (as `listCatalog` sorts), replacing any entry with its id. */
export function withCreatedProduct<T extends { id: string; name: string }>(catalog: readonly T[], created: T): T[] {
  return [...catalog.filter((p) => p.id !== created.id), created].sort((a, b) => a.name.localeCompare(b.name));
}
