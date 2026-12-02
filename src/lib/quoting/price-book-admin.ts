/**
 * Price book administration: saving entries (an active entry's edit waits as a
 * draft), the impact preview, token-bound activation, draft application and deactivation, and
 * multi-year terms entered by an admin. Every query is org scoped.
 *
 * The impact preview prices every open deal with the product twice (as stored, and with the
 * candidate) through the real pricing path, lists every quote awaiting approval or approved on those
 * deals (uncapped), lines that need multi-year terms before activation, and lines edited by hand in
 * HubSpot. A preview row is also the token: single use, 10 minutes, bound to the steps and version.
 */
import { createHash } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { client, db } from "@/lib/db";
import { quotingLineTerms, quotingPriceBookPreviews, quotingPriceBooks, quotingPricingRuns, quotingProductPrices } from "@/lib/db/quoting-schema";
import { getQuotingCapabilities } from "./capabilities";
import { fetchLiveDealContext, type DealContextReader } from "./context";
import { dealLockKey } from "./deal-lock";
import { validateBookCondition, validateEntry, type EntryError, type PriceBookEntry } from "./price-book";
import { entryKey, toPriceBookEntry } from "./price-book-store";
import { computeDealPricingFromContext, loadRuleReferencedProperties, type DealPricing } from "./pricing";
import type { Money, PricingAction } from "./rules/types";

export type PriceBookAction = "activate" | "apply_draft" | "deactivate";

/** Each write reports its audit event to the calling route, which logs it with the request. */
export interface AuditEvent {
  orgId: string;
  userId: string;
  action: string;
  entityType: string;
  entityId: string;
  changes?: Record<string, { before?: unknown; after?: unknown }>;
}
export type AuditSink = (event: AuditEvent) => Promise<void>;

const PRICING_FAILED = "This deal could not be priced from HubSpot. Run the preview again in a moment.";
const PREVIEW_FAILED = "The preview could not finish. Run it again in a moment.";
export const PREVIEW_TTL_MS = 10 * 60 * 1000;
export const MAX_PREVIEW_DEALS = 200;

type EntryRow = typeof quotingProductPrices.$inferSelect;

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

export function entryHash(steps: unknown, minLine: unknown): string {
  return createHash("sha256").update(stable({ steps, minLine: minLine ?? null })).digest("hex");
}

/** The steps an action would put in force: the saved steps, the draft, or none (deactivate). */
export function candidateOf(row: EntryRow, action: PriceBookAction): PriceBookEntry | null {
  if (action === "deactivate") return null;
  const steps = action === "apply_draft" ? row.draftSteps : row.steps;
  const minLine = action === "apply_draft" ? row.draftMinLine : row.minLine;
  return toPriceBookEntry({ ...row, steps, minLine, version: row.version });
}

function hashFor(row: EntryRow, action: PriceBookAction): string {
  return action === "apply_draft" ? entryHash(row.draftSteps, row.draftMinLine) : entryHash(row.steps, row.minLine);
}

type BookRow = typeof quotingPriceBooks.$inferSelect;

export async function listPriceBook(orgId: string): Promise<{ books: BookRow[]; entries: EntryRow[] }> {
  const [books, entries] = await Promise.all([
    db.select().from(quotingPriceBooks).where(eq(quotingPriceBooks.orgId, orgId)).orderBy(quotingPriceBooks.priority, quotingPriceBooks.name),
    db.select().from(quotingProductPrices).where(eq(quotingProductPrices.orgId, orgId)).orderBy(quotingProductPrices.productName),
  ]);
  return { books, entries };
}

async function findBook(orgId: string, bookId: string): Promise<BookRow | null> {
  const [row] = await db.select().from(quotingPriceBooks).where(and(eq(quotingPriceBooks.orgId, orgId), eq(quotingPriceBooks.id, bookId)));
  return row ?? null;
}

async function bookHasActiveEntry(orgId: string, bookId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: quotingProductPrices.id })
    .from(quotingProductPrices)
    .where(and(eq(quotingProductPrices.orgId, orgId), eq(quotingProductPrices.bookId, bookId), eq(quotingProductPrices.active, true)))
    .limit(1);
  return Boolean(row);
}

export type BookResult = { status: "invalid"; errors: EntryError[] } | { status: "not_found" | "has_active_entries" | "duplicate_name" } | { status: "saved"; book: BookRow };

/**
 * Creates a book, or changes one. A book's condition and priority decide which deals it prices, so
 * they can change only while the book has no active entry (deactivate its entries first).
 */
export async function savePriceBook(args: {
  orgId: string;
  userId: string;
  bookId?: string;
  name: string;
  description: string | null;
  when: unknown;
  priority: number;
  audit: AuditSink;
}): Promise<BookResult> {
  const errors = validateBookCondition(args.when ?? null);
  if (!args.name.trim()) errors.push({ field: "name", message: "A price book needs a name." });
  if (!Number.isInteger(args.priority) || args.priority < 0 || args.priority > 10000) errors.push({ field: "priority", message: "Priority must be a whole number from 0 to 10,000." });
  if (errors.length > 0) return { status: "invalid", errors };
  const [clash] = await db
    .select({ id: quotingPriceBooks.id })
    .from(quotingPriceBooks)
    .where(and(eq(quotingPriceBooks.orgId, args.orgId), eq(quotingPriceBooks.name, args.name.trim())));
  if (clash && clash.id !== args.bookId) return { status: "duplicate_name" };
  let book: BookRow;
  let before: BookRow | null = null;
  if (!args.bookId) {
    [book] = await db
      .insert(quotingPriceBooks)
      .values({ orgId: args.orgId, name: args.name.trim(), description: args.description, when: args.when ?? null, priority: args.priority, createdByUserId: args.userId, updatedByUserId: args.userId })
      .returning();
  } else {
    before = await findBook(args.orgId, args.bookId);
    if (!before) return { status: "not_found" };
    const routingChanged = stable(before.when ?? null) !== stable(args.when ?? null) || before.priority !== args.priority;
    if (routingChanged && (await bookHasActiveEntry(args.orgId, args.bookId))) return { status: "has_active_entries" };
    [book] = await db
      .update(quotingPriceBooks)
      .set({ name: args.name.trim(), description: args.description, when: args.when ?? null, priority: args.priority, updatedByUserId: args.userId, updatedAt: new Date() })
      .where(eq(quotingPriceBooks.id, args.bookId))
      .returning();
  }
  await args.audit({
    orgId: args.orgId,
    userId: args.userId,
    action: before ? "quoting.price_book.book_update" : "quoting.price_book.book_create",
    entityType: "quoting_price_book",
    entityId: book.id,
    changes: {
      name: { before: before?.name ?? null, after: book.name },
      when: { before: before?.when ?? null, after: book.when },
      priority: { before: before?.priority ?? null, after: book.priority },
    },
  });
  return { status: "saved", book };
}

export async function deletePriceBook(orgId: string, userId: string, bookId: string, audit: AuditSink): Promise<"not_found" | "has_active_entries" | "deleted"> {
  const book = await findBook(orgId, bookId);
  if (!book) return "not_found";
  if (await bookHasActiveEntry(orgId, bookId)) return "has_active_entries";
  await db.delete(quotingPriceBooks).where(and(eq(quotingPriceBooks.orgId, orgId), eq(quotingPriceBooks.id, bookId)));
  await audit({ orgId, userId, action: "quoting.price_book.book_delete", entityType: "quoting_price_book", entityId: bookId, changes: { name: { before: book.name } } });
  return "deleted";
}

async function findEntry(orgId: string, bookId: string, productId: string): Promise<EntryRow | null> {
  const [row] = await db
    .select()
    .from(quotingProductPrices)
    .where(and(eq(quotingProductPrices.orgId, orgId), eq(quotingProductPrices.bookId, bookId), eq(quotingProductPrices.productId, productId)));
  return row ?? null;
}

export type SaveResult = { status: "invalid"; errors: EntryError[] } | { status: "book_not_found" } | { status: "saved"; entry: EntryRow; draft: boolean };

/** Saves an inactive entry (new version), or stores an active entry's change as a draft. */
export async function savePriceBookEntry(args: {
  orgId: string;
  userId: string;
  bookId: string;
  productId: string;
  productName: string;
  productSku: string | null;
  steps: unknown;
  minLine: unknown;
  notes: string | null;
  audit: AuditSink;
}): Promise<SaveResult> {
  const errors = validateEntry(args.steps, args.minLine ?? null);
  if (errors.length > 0) return { status: "invalid", errors };
  const steps = args.steps as PricingAction[];
  const minLine = (args.minLine as Money | null) ?? null;
  if (!(await findBook(args.orgId, args.bookId))) return { status: "book_not_found" };
  const existing = await findEntry(args.orgId, args.bookId, args.productId);
  let entry: EntryRow;
  let draft = false;
  if (!existing) {
    [entry] = await db
      .insert(quotingProductPrices)
      .values({
        orgId: args.orgId,
        bookId: args.bookId,
        productId: args.productId,
        productName: args.productName,
        productSku: args.productSku,
        steps,
        minLine,
        notes: args.notes,
        createdByUserId: args.userId,
        updatedByUserId: args.userId,
      })
      .returning();
  } else if (existing.active) {
    draft = true;
    [entry] = await db
      .update(quotingProductPrices)
      .set({ draftSteps: steps, draftMinLine: minLine, draftByUserId: args.userId, draftAt: new Date(), notes: args.notes, updatedAt: new Date() })
      .where(eq(quotingProductPrices.id, existing.id))
      .returning();
  } else {
    [entry] = await db
      .update(quotingProductPrices)
      .set({
        productName: args.productName,
        productSku: args.productSku,
        steps,
        minLine,
        notes: args.notes,
        version: existing.version + 1,
        updatedByUserId: args.userId,
        updatedAt: new Date(),
      })
      .where(eq(quotingProductPrices.id, existing.id))
      .returning();
  }
  await args.audit({
    orgId: args.orgId,
    userId: args.userId,
    action: draft ? "quoting.price_book.draft" : existing ? "quoting.price_book.update" : "quoting.price_book.create",
    entityType: "quoting_product_price",
    entityId: entry.id,
    changes: {
      bookId: { after: args.bookId },
      productId: { after: args.productId },
      steps: { before: existing ? (draft ? existing.draftSteps : existing.steps) : null, after: steps },
      minLine: { before: existing ? (draft ? existing.draftMinLine : existing.minLine) : null, after: minLine },
    },
  });
  return { status: "saved", entry, draft };
}

export async function deletePriceBookEntry(orgId: string, userId: string, bookId: string, productId: string, audit: AuditSink): Promise<"not_found" | "active" | "deleted"> {
  const existing = await findEntry(orgId, bookId, productId);
  if (!existing) return "not_found";
  if (existing.active) return "active";
  await db.delete(quotingProductPrices).where(eq(quotingProductPrices.id, existing.id));
  await audit({ orgId, userId, action: "quoting.price_book.delete", entityType: "quoting_product_price", entityId: existing.id, changes: { productId: { before: productId } } });
  return "deleted";
}

export type StartResult =
  | { status: "started"; previewId: string }
  | { status: "not_found" | "no_draft" | "already_active" | "not_active" | "price_book_off" };

export async function startImpactPreview(args: { orgId: string; userId: string; bookId: string; productId: string; action: PriceBookAction }): Promise<StartResult> {
  if (!(await getQuotingCapabilities(args.orgId)).priceBookEnabled) return { status: "price_book_off" };
  const row = await findEntry(args.orgId, args.bookId, args.productId);
  if (!row) return { status: "not_found" };
  if (args.action === "activate" && row.active) return { status: "already_active" };
  if (args.action !== "activate" && !row.active) return { status: "not_active" };
  if (args.action === "apply_draft" && !row.draftSteps) return { status: "no_draft" };
  const [preview] = await db
    .insert(quotingPriceBookPreviews)
    .values({ orgId: args.orgId, bookId: args.bookId, productId: args.productId, action: args.action, stepsHash: hashFor(row, args.action), version: row.version, createdByUserId: args.userId })
    .returning({ id: quotingPriceBookPreviews.id });
  return { status: "started", previewId: preview.id };
}

export interface ImpactLine {
  lineItemId: string;
  name: string;
  quantity: number;
  /** The price HubSpot holds now. */
  hubspotPrice: number;
  before: number;
  after: number;
  /** The book's exact list unit for this line before the change (for the deactivation baseline). */
  listUnitBefore: number;
  /** HubSpot holds the line at 0 today and the next reprice would charge for it. */
  fromZero: boolean;
}

export const isFreeToday = (line: Pick<ImpactLine, "hubspotPrice" | "after">): boolean =>
  Math.round(line.hubspotPrice * 100) === 0 && Math.round(line.after * 100) !== 0;

export interface ImpactResult {
  dealsWithProduct: number;
  dealsPriced: number;
  dealsNotPriced: number;
  changes: Array<{ dealId: string; dealName: string; lines: ImpactLine[] }>;
  /** Changed lines that are free in HubSpot today (`fromZero`). */
  freeTodayCount: number;
  approvals: Array<{ dealId: string; dealName: string; quoteId: string | null; quoteName: string; state: string; buildId: string }>;
  termsNeeded: Array<{ dealId: string; dealName: string; lineItemId: string; name: string; startDate: string | null }>;
  manualEdits: Array<{ dealId: string; dealName: string; lineItemId: string; name: string; hubspotPrice: number; writtenPrice: number }>;
  errors: Array<{ dealId: string; message: string }>;
  /** Every line of the product on the priced deals, for the deactivation baseline. */
  productLines: Array<{ dealId: string; lineItemId: string; hubspotPrice: number; listUnitBefore: number }>;
}

/** Open (not closed) synced deals with at least one synced line of the product. */
async function openDealsWithProduct(orgId: string, productId: string): Promise<Array<{ dealId: string; dealName: string }>> {
  const rows = (await client.unsafe(
    `SELECT DISTINCT d.hubspot_id AS "dealId", COALESCE(d.properties->>'dealname', '') AS "dealName"
       FROM crm_objects d
       JOIN crm_associations a ON a.org_id = d.org_id AND a.from_object_type = 'deals' AND a.from_object_id = d.hubspot_id AND a.to_object_type = 'line_items'
       JOIN crm_objects li ON li.org_id = d.org_id AND li.object_type = 'line_items' AND li.hubspot_id = a.to_object_id
      WHERE d.org_id = $1 AND d.object_type = 'deals'
        AND COALESCE(d.properties->>'hs_is_closed', 'false') <> 'true'
        AND li.properties->>'hs_product_id' = $2
      ORDER BY 1`,
    [orgId, productId]
  )) as unknown as Array<{ dealId: string; dealName: string }>;
  return rows;
}

/** Every quote awaiting approval or approved on the given deals, straight from the database. */
async function gatedQuotes(orgId: string, dealIds: string[]): Promise<ImpactResult["approvals"]> {
  if (dealIds.length === 0) return [];
  const rows = (await client.unsafe(
    `SELECT b.deal_id AS "dealId", b.quote_id AS "quoteId", COALESCE(q.name, b.title, 'Untitled quote') AS "quoteName", b.approval_state AS "state", b.id AS "buildId"
       FROM quoting_quote_builds b LEFT JOIN quoting_quotes q ON q.id = b.quote_id
      WHERE b.org_id = $1 AND b.deal_id = ANY($2) AND b.approval_state IN ('PENDING_APPROVAL', 'APPROVED')
      ORDER BY b.deal_id`,
    [orgId, dealIds]
  )) as unknown as Array<Omit<ImpactResult["approvals"][number], "dealName">>;
  return rows.map((r) => ({ ...r, dealName: "" }));
}

const roundCents = (n: number) => Math.round(n * 100) / 100;

const YEAR_NAME = /[–-]\s*Year\s+\d+/i;

/** Pure: lines of the product that look like a multi-year set but have no stored terms. */
export function linesNeedingTerms(
  lines: Array<{ id: string; name: string; productId: string; startDate: string | null }>,
  productId: string,
  termed: Set<string>
): Array<{ lineItemId: string; name: string; startDate: string | null }> {
  const ofProduct = lines.filter((l) => l.productId === productId);
  const earliest = ofProduct.map((l) => l.startDate).filter((d): d is string => Boolean(d)).sort()[0];
  return ofProduct
    .filter((l) => !termed.has(l.id))
    .filter((l) => YEAR_NAME.test(l.name) || (l.startDate !== null && earliest !== undefined && l.startDate > earliest))
    .map((l) => ({ lineItemId: l.id, name: l.name, startDate: l.startDate }));
}

function productLinesOf(pricing: DealPricing, productId: string, productIdOf: Map<string, string>) {
  return pricing.lines.filter((l) => productIdOf.get(String(l.lineItemId)) === productId);
}

/** Runs a started preview to completion and stores the result on the preview row. */
export async function runImpactPreview(orgId: string, previewId: string, reader: DealContextReader): Promise<void> {
  const [preview] = await db
    .select()
    .from(quotingPriceBookPreviews)
    .where(and(eq(quotingPriceBookPreviews.orgId, orgId), eq(quotingPriceBookPreviews.id, previewId)));
  if (!preview || preview.status !== "RUNNING") return;
  try {
    const row = await findEntry(orgId, preview.bookId, preview.productId);
    if (!row) throw new Error("The price book entry no longer exists.");
    const action = preview.action as PriceBookAction;
    const candidate = candidateOf(row, action);
    const deals = await openDealsWithProduct(orgId, preview.productId);
    const nameOf = new Map(deals.map((d) => [d.dealId, d.dealName]));
    const priced = deals.slice(0, MAX_PREVIEW_DEALS);
    const result: ImpactResult = {
      dealsWithProduct: deals.length,
      dealsPriced: priced.length,
      dealsNotPriced: Math.max(0, deals.length - priced.length),
      changes: [],
      freeTodayCount: 0,
      approvals: (await gatedQuotes(orgId, deals.map((d) => d.dealId))).map((a) => ({ ...a, dealName: nameOf.get(a.dealId) ?? "" })),
      termsNeeded: [],
      manualEdits: [],
      errors: [],
      productLines: [],
    };
    const ruleProperties = await loadRuleReferencedProperties(orgId);
    for (const deal of priced) {
      try {
        const ctx = await fetchLiveDealContext(reader, deal.dealId, [], ruleProperties);
        const productIdOf = new Map(ctx.lineItems.map((li) => [li.id ?? "", li.productId]));
        const stored = await computeDealPricingFromContext(orgId, deal.dealId, ctx);
        const before = productLinesOf(stored, preview.productId, productIdOf);
        // Deactivation records a baseline mapping each line's HubSpot price back to its book list unit,
        // so the "after" pricing is computed with that same baseline.
        const extraBaseline =
          action === "deactivate" ? new Map(before.map((l) => [`${l.lineItemId}@${roundCents(l.currentUnitPrice)}`, l.listUnitPrice])) : undefined;
        const next = await computeDealPricingFromContext(orgId, deal.dealId, ctx, { bookOverride: new Map([[entryKey(preview.bookId, preview.productId), candidate]]), extraBaseline });
        const after = new Map(productLinesOf(next, preview.productId, productIdOf).map((l) => [String(l.lineItemId), l]));
        const changed: ImpactLine[] = [];
        for (const line of before) {
          const id = String(line.lineItemId);
          const later = after.get(id);
          const prices = { hubspotPrice: line.currentUnitPrice, after: later?.computedUnitPrice ?? line.computedUnitPrice };
          const entry: ImpactLine = {
            lineItemId: id,
            name: line.name ?? id,
            quantity: line.quantity,
            ...prices,
            before: line.computedUnitPrice,
            listUnitBefore: line.listUnitPrice,
            fromZero: isFreeToday(prices),
          };
          result.productLines.push({ dealId: deal.dealId, lineItemId: id, hubspotPrice: line.currentUnitPrice, listUnitBefore: line.listUnitPrice });
          // A change is anything the next reprice would write differently from what HubSpot holds now.
          if (Math.round(entry.after * 100) !== Math.round(entry.hubspotPrice * 100) || Math.round(entry.before * 100) !== Math.round(entry.after * 100)) {
            changed.push(entry);
            if (entry.fromZero) result.freeTodayCount += 1;
          }
          const edit = later?.manualEdit ?? line.manualEdit;
          if (edit) result.manualEdits.push({ dealId: deal.dealId, dealName: deal.dealName, lineItemId: id, name: entry.name, ...edit });
        }
        if (changed.length > 0) result.changes.push({ dealId: deal.dealId, dealName: deal.dealName, lines: changed });
        if (action === "activate") {
          const ids = ctx.lineItems.flatMap((li) => (li.id ? [li.id] : []));
          const termed = new Set(
            ids.length === 0
              ? []
              : (await db.select({ id: quotingLineTerms.lineItemId }).from(quotingLineTerms).where(and(eq(quotingLineTerms.orgId, orgId), inArray(quotingLineTerms.lineItemId, ids)))).map((t) => t.id)
          );
          const lines = ctx.lineItems.map((li, i) => ({
            id: li.id ?? "",
            name: li.name,
            productId: li.productId,
            startDate: ctx.rawLineItems[i]?.hs_recurring_billing_start_date ? String(ctx.rawLineItems[i]?.hs_recurring_billing_start_date).slice(0, 10) : null,
          }));
          for (const t of linesNeedingTerms(lines, preview.productId, termed)) result.termsNeeded.push({ dealId: deal.dealId, dealName: deal.dealName, ...t });
        }
      } catch (err) {
        // HubSpot's error text stays in the server log; the stored result carries a fixed message.
        console.error(`[quoting] price book preview could not price deal ${deal.dealId}`, err);
        result.errors.push({ dealId: deal.dealId, message: PRICING_FAILED });
      }
    }
    await db.update(quotingPriceBookPreviews).set({ status: "DONE", result }).where(eq(quotingPriceBookPreviews.id, previewId));
  } catch (err) {
    console.error(`[quoting] price book preview ${previewId} failed`, err);
    await db
      .update(quotingPriceBookPreviews)
      .set({ status: "FAILED", error: PREVIEW_FAILED })
      .where(eq(quotingPriceBookPreviews.id, previewId));
  }
}

export async function getPreview(orgId: string, previewId: string) {
  const [row] = await db
    .select()
    .from(quotingPriceBookPreviews)
    .where(and(eq(quotingPriceBookPreviews.orgId, orgId), eq(quotingPriceBookPreviews.id, previewId)));
  return row ?? null;
}

export type ApplyResult =
  | { status: "applied"; entry: EntryRow }
  | { status: "not_found" | "bad_token" | "expired" | "used" | "stale" | "not_ready" | "terms_needed" | "approvals_errors" | "price_book_off" };

/** Applies a previewed action. The token must be this product's, this action's, unused, under 10 minutes old, and match the current steps and version. */
export async function applyPriceBookAction(args: {
  orgId: string;
  userId: string;
  bookId: string;
  productId: string;
  action: PriceBookAction;
  token: string;
  audit: AuditSink;
  now?: Date;
}): Promise<ApplyResult> {
  if (!(await getQuotingCapabilities(args.orgId)).priceBookEnabled) return { status: "price_book_off" };
  const now = args.now ?? new Date();
  const preview = await getPreview(args.orgId, args.token);
  if (!preview || preview.bookId !== args.bookId || preview.productId !== args.productId || preview.action !== args.action) return { status: "bad_token" };
  if (preview.usedAt) return { status: "used" };
  if (now.getTime() - preview.createdAt.getTime() > PREVIEW_TTL_MS) return { status: "expired" };
  if (preview.status !== "DONE") return { status: "not_ready" };
  const row = await findEntry(args.orgId, args.bookId, args.productId);
  if (!row) return { status: "not_found" };
  if (preview.version !== row.version || preview.stepsHash !== hashFor(row, args.action)) return { status: "stale" };
  const result = preview.result as ImpactResult;
  if (args.action === "activate" && result.termsNeeded.length > 0) return { status: "terms_needed" };
  if (result.errors.length > 0) return { status: "approvals_errors" };

  const dealIds = [...new Set(result.productLines.map((l) => l.dealId))].sort();
  const applied = await db.transaction(async (tx) => {
    // Serialize with pushes: every affected deal's lock, in a fixed order.
    for (const dealId of dealIds) await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${dealLockKey(args.orgId, dealId)}))`);
    const [claimed] = await tx
      .update(quotingPriceBookPreviews)
      .set({ usedAt: now })
      .where(and(eq(quotingPriceBookPreviews.id, preview.id), sql`${quotingPriceBookPreviews.usedAt} IS NULL`))
      .returning({ id: quotingPriceBookPreviews.id });
    if (!claimed) return null;
    const set =
      args.action === "activate"
        ? { active: true }
        : args.action === "deactivate"
          ? { active: false, version: row.version + 1 }
          : { steps: row.draftSteps, minLine: row.draftMinLine, draftSteps: null, draftMinLine: null, draftByUserId: null, draftAt: null, version: row.version + 1 };
    const [entry] = await tx
      .update(quotingProductPrices)
      .set({ ...set, updatedByUserId: args.userId, updatedAt: now })
      .where(eq(quotingProductPrices.id, row.id))
      .returning();
    if (args.action === "deactivate") await recordDeactivationBaselines(tx, args.orgId, result.productLines, now);
    return entry;
  });
  if (!applied) return { status: "used" };
  await args.audit({
    orgId: args.orgId,
    userId: args.userId,
    action: `quoting.price_book.${args.action}`,
    entityType: "quoting_product_price",
    entityId: applied.id,
    changes: {
      bookId: { after: args.bookId },
      productId: { after: args.productId },
      previewId: { after: preview.id },
      dealsChanged: { after: result.changes.length },
      approvalsAffected: { after: result.approvals.length },
      ...(args.action === "apply_draft" ? { steps: { before: row.steps, after: row.draftSteps }, minLine: { before: row.minLine, after: row.draftMinLine } } : {}),
    },
  });
  return { status: "applied", entry: applied };
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Deactivation keeps prices where they are: each affected deal gets a run whose
 * baseline maps the price HubSpot holds back to the book's list unit, so the next reprice prices from
 * the same list. Lines of other products keep the baseline of the deal's latest written run.
 */
async function recordDeactivationBaselines(tx: Tx, orgId: string, lines: ImpactResult["productLines"], now: Date): Promise<void> {
  const byDeal = new Map<string, ImpactResult["productLines"]>();
  for (const line of lines) byDeal.set(line.dealId, [...(byDeal.get(line.dealId) ?? []), line]);
  for (const [dealId, productLines] of byDeal) {
    const [latest] = await tx
      .select({ resultJson: quotingPricingRuns.resultJson })
      .from(quotingPricingRuns)
      .where(and(eq(quotingPricingRuns.orgId, orgId), eq(quotingPricingRuns.dealId, dealId), inArray(quotingPricingRuns.status, ["WRITTEN", "PARTIAL"])))
      .orderBy(desc(quotingPricingRuns.createdAt))
      .limit(1);
    const replaced = new Set(productLines.map((l) => l.lineItemId));
    const kept = (((latest?.resultJson as { lines?: unknown[] } | null)?.lines ?? []) as Array<{ lineItemId?: unknown; drift?: unknown }>).filter(
      (l) => !replaced.has(String(l.lineItemId))
    );
    const baseline = productLines.map((l) => ({ lineItemId: l.lineItemId, listUnitPrice: l.listUnitBefore, computedUnitPrice: l.hubspotPrice, overridden: false, drift: false }));
    await tx.insert(quotingPricingRuns).values({
      orgId,
      dealId,
      trigger: "book_deactivate",
      inputHash: "book_deactivate",
      resultJson: { lines: [...kept, ...baseline] },
      status: "WRITTEN",
      writtenAt: now,
    });
  }
}

/** Saves admin-entered multi-year terms for lines the activation preview flagged. */
export async function savePriceBookTerms(args: {
  orgId: string;
  userId: string;
  terms: Array<{ lineItemId: string; dealId: string; upliftPercent: number; yearIndex: number }>;
  audit: AuditSink;
}): Promise<{ status: "invalid"; message: string } | { status: "saved"; count: number }> {
  for (const t of args.terms) {
    if (!/^\d{1,30}$/.test(t.lineItemId) || !/^\d{1,30}$/.test(t.dealId)) return { status: "invalid", message: "Line and deal ids must be HubSpot ids." };
    if (!(t.upliftPercent >= 0 && t.upliftPercent <= 25)) return { status: "invalid", message: "The uplift must be between 0% and 25%." };
    if (!Number.isInteger(t.yearIndex) || t.yearIndex < 0 || t.yearIndex > 9) return { status: "invalid", message: "The contract year must be between 1 and 10." };
  }
  for (const t of args.terms) {
    await db
      .insert(quotingLineTerms)
      .values({ orgId: args.orgId, lineItemId: t.lineItemId, dealId: t.dealId, upliftPercent: t.upliftPercent.toFixed(2), yearIndex: t.yearIndex, source: "admin" })
      .onConflictDoUpdate({
        target: [quotingLineTerms.orgId, quotingLineTerms.lineItemId],
        set: { upliftPercent: t.upliftPercent.toFixed(2), yearIndex: t.yearIndex, source: "admin", updatedAt: new Date() },
      });
  }
  await args.audit({
    orgId: args.orgId,
    userId: args.userId,
    action: "quoting.price_book.terms",
    entityType: "quoting_line_terms",
    entityId: args.terms[0]?.dealId ?? "none",
    changes: { terms: { after: args.terms } },
  });
  return { status: "saved", count: args.terms.length };
}
