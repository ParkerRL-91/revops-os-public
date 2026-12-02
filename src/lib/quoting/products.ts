/**
 * The HubSpot product library for the quote builder. Read live so a new line is always
 * priced from the catalog as HubSpot holds it now. A product's list price in the deal currency is
 * `hs_price_<currency>` when the portal defines that property (multi-currency portals), otherwise
 * `price`. A product with no price in the deal currency cannot be staged: no other currency's
 * price is used in its place.
 */
import { roundMoney } from "./pricing-math";
import type { CatalogEntry } from "./staged-lines";

export interface CatalogProduct extends CatalogEntry {
  /** Why the product cannot be added in this currency; null when it can. */
  unavailableReason: string | null;
}

type Props = Record<string, string | null | undefined>;

export interface ProductReader {
  getObjects(
    objectType: string,
    options: { limit?: number; after?: string; properties?: string[] }
  ): Promise<{ results: Array<{ id: string; properties: Props }>; paging?: { next?: { after: string } } }>;
  getProperties(objectType: string): Promise<{ results: Array<{ name: string }> }>;
  batchReadObjects(objectType: string, ids: string[], properties: string[]): Promise<Array<{ id: string; properties: Props }>>;
}

const BASE_PROPERTIES = ["name", "hs_sku", "price", "recurringbillingfrequency", "hs_recurring_billing_period"];
const MAX_PAGES = 20;
const CURRENCY = /^[A-Z]{3}$/;

export class CatalogTooLargeError extends Error {}

/** The price property for `currency`: `hs_price_<ccy>` where the portal defines it, else `price`. */
export async function priceProperty(reader: ProductReader, currency: string): Promise<string> {
  if (!CURRENCY.test(currency)) throw new Error(`Invalid currency code: ${currency}`);
  const perCurrency = `hs_price_${currency.toLowerCase()}`;
  const { results } = await reader.getProperties("products");
  return results.some((p) => p.name === perCurrency) ? perCurrency : "price";
}

/** Pure: a HubSpot product as a catalog entry priced in `currency` from `priceProp`. */
export function toCatalogProduct(product: { id: string; properties: Props }, currency: string, priceProp: string): CatalogProduct {
  const p = product.properties;
  const raw = p[priceProp];
  const n = raw === null || raw === undefined || String(raw).trim() === "" ? NaN : Number(raw);
  const listPrice = Number.isFinite(n) && n >= 0 ? roundMoney(n) : null;
  return {
    id: product.id,
    name: (p.name ?? "").trim() || `Product ${product.id}`,
    sku: (p.hs_sku ?? "").trim(),
    listPrice,
    recurringBillingFrequency: p.recurringbillingfrequency || null,
    billingPeriod: p.hs_recurring_billing_period || null,
    unavailableReason: listPrice === null ? `This product has no price in ${currency} in HubSpot.` : null,
  };
}

/** Every product in the library, sorted by name. Refuses rather than truncates past 2,000 products. */
export async function listCatalog(reader: ProductReader, currency: string): Promise<CatalogProduct[]> {
  const priceProp = await priceProperty(reader, currency);
  const properties = [...new Set([...BASE_PROPERTIES, priceProp])];
  const products: CatalogProduct[] = [];
  let after: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await reader.getObjects("products", { limit: 100, after, properties });
    products.push(...res.results.map((r) => toCatalogProduct(r, currency, priceProp)));
    after = res.paging?.next?.after;
    if (!after) return products.sort((a, b) => a.name.localeCompare(b.name));
  }
  throw new CatalogTooLargeError(`The product library has more than ${MAX_PAGES * 100} products, more than the picker can list.`);
}

/** The catalog entries for `ids`, read by id. Products HubSpot no longer has are absent. */
export async function readCatalog(reader: ProductReader, currency: string, ids: string[]): Promise<Map<string, CatalogProduct>> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return new Map();
  const priceProp = await priceProperty(reader, currency);
  const rows = await reader.batchReadObjects("products", unique, [...new Set([...BASE_PROPERTIES, priceProp])]);
  return new Map(rows.map((r) => [r.id, toCatalogProduct(r, currency, priceProp)]));
}
