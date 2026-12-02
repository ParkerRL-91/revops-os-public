/**
 * Loads the price book a pricing run needs: the org's books, the active entries
 * for the products on the deal, chosen per product by book condition and priority, and the stored
 * terms of the deal's lines. Returns null while pricing is off. With pricing on and the price book
 * off it returns no entries but the stored terms, so a rule's price action still carries a pushed
 * line's multi-year uplift. Every query is org scoped.
 */
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { quotingLineTerms, quotingPriceBooks, quotingProductPrices } from "@/lib/db/quoting-schema";
import { getQuotingCapabilities } from "./capabilities";
import { selectBookEntries, type PriceBookContext, type PriceBookDef, type PriceBookEntry } from "./price-book";
import type { Money, PricingAction } from "./rules/types";

export function toPriceBookEntry(row: { productId: string; productName: string; steps: unknown; minLine: unknown; version: number }): PriceBookEntry {
  return {
    productId: row.productId,
    name: row.productName,
    steps: row.steps as PricingAction[],
    minLine: (row.minLine as Money | null) ?? null,
    version: row.version,
  };
}

export const entryKey = (bookId: string, productId: string) => `${bookId}:${productId}`;

export async function loadPriceBooks(orgId: string): Promise<PriceBookDef[]> {
  const rows = await db.select().from(quotingPriceBooks).where(eq(quotingPriceBooks.orgId, orgId));
  return rows.map((b) => ({ id: b.id, name: b.name, when: b.when ?? null, priority: b.priority }));
}

const termsByLine = (rows: Array<{ lineItemId: string; upliftPercent: string; yearIndex: number }>) =>
  new Map(rows.map((t) => [t.lineItemId, { percent: Number(t.upliftPercent), year: t.yearIndex }]));

function loadLineTerms(orgId: string, lines: string[]) {
  return lines.length === 0
    ? Promise.resolve([])
    : db.select().from(quotingLineTerms).where(and(eq(quotingLineTerms.orgId, orgId), inArray(quotingLineTerms.lineItemId, lines)));
}

/**
 * `override` prices with a candidate entry (or none, for null) in one book for one product, keyed by
 * `entryKey(bookId, productId)`, without saving it, as the impact preview does.
 */
export async function loadPriceBookContext(
  orgId: string,
  productIds: string[],
  lineItemIds: string[],
  scope: { deal: Record<string, unknown>; company: Record<string, unknown> },
  override?: Map<string, PriceBookEntry | null>
): Promise<PriceBookContext | null> {
  const { pricingEnabled, priceBookEnabled } = await getQuotingCapabilities(orgId);
  if (!pricingEnabled) return null;
  const lines = [...new Set(lineItemIds.filter(Boolean))];
  if (!priceBookEnabled) return { entries: new Map(), terms: termsByLine(await loadLineTerms(orgId, lines)) };
  const products = [...new Set(productIds.filter(Boolean))];
  const [books, rows, terms] = await Promise.all([
    loadPriceBooks(orgId),
    products.length === 0
      ? Promise.resolve([])
      : db
          .select()
          .from(quotingProductPrices)
          .where(and(eq(quotingProductPrices.orgId, orgId), eq(quotingProductPrices.active, true), inArray(quotingProductPrices.productId, products))),
    loadLineTerms(orgId, lines),
  ]);
  const byKey = new Map(rows.map((row) => [entryKey(row.bookId, row.productId), { bookId: row.bookId, entry: toPriceBookEntry(row) }]));
  for (const [key, entry] of override ?? []) {
    if (entry) byKey.set(key, { bookId: key.slice(0, key.indexOf(":")), entry });
    else byKey.delete(key);
  }
  return {
    entries: selectBookEntries(books, [...byKey.values()], scope),
    terms: termsByLine(terms),
  };
}
