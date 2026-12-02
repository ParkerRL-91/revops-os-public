/**
 * Pushes a quote's staged lines to its HubSpot deal. Under the deal lock:
 * refuse while any quote on the deal is awaiting approval or approved, refuse when HubSpot changed
 * since staging, create new lines one at a time with the deal association (each created id is
 * saved to the draft at once, so a retry never recreates a line), update changed lines, archive
 * removed ones and expire their overrides, reprice through repriceDeal, then read every line back
 * through batch/read and compare it with the plan. The synced rows are written through so the
 * board and deal search agree at once. The deal amount is never written.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { crmAssociations, crmObjects } from "@/lib/db/schema";
import { quotingLineTerms, quotingPriceOverrides, quotingQuoteBuilds, quotingQuotes } from "@/lib/db/quoting-schema";
import { hasRole } from "@/lib/auth/roles";
import { getQuotingCapabilities } from "./capabilities";
import { fetchLiveDealContext, type DealContext } from "./context";
import { dealLockKey } from "./deal-lock";
import { pricesDiffer, repriceDeal, selectPriceUpdates, type PricingHubSpot, type RepriceSummary } from "./pricing";
import { priceLineByBook, type PriceBookContext } from "./price-book";
import { loadPriceBookContext } from "./price-book-store";
import { roundMoney } from "./pricing-math";
import { readCatalog, type CatalogProduct, type ProductReader } from "./products";
import { stagedFromLive, upliftedListPrice, type StagedLine } from "./staged-lines";

export interface LivePushLine {
  id: string;
  name: string;
  quantity: number;
  price: number;
  startDate: string | null;
}

export interface PushConflict {
  hubspotId: string;
  name: string;
  reason: "deleted_in_hubspot" | "changed_in_hubspot" | "added_in_hubspot";
}

export interface PlannedCreate {
  key: string;
  name: string;
  listPrice: number;
  uplift: StagedLine["uplift"];
  quantity: number;
  startDate: string | null;
  properties: Record<string, string>;
}

export interface PushPlan {
  creates: PlannedCreate[];
  updates: Array<{ key: string; hubspotId: string; name: string; properties: Record<string, string> }>;
  archives: Array<{ key: string; hubspotId: string; name: string }>;
  /** Live lines the push keeps, with the quantity and start date they must hold afterward. */
  expected: Map<string, { quantity: number; startDate: string | null }>;
  conflicts: PushConflict[];
  problems: Array<{ key: string; message: string }>;
}

const day = (value: string | null | undefined): string | null => (value ? String(value).slice(0, 10) : null);

export function livePushLines(ctx: Pick<DealContext, "lineItems" | "rawLineItems">): LivePushLine[] {
  return ctx.lineItems.flatMap((item, i) =>
    item.id
      ? [{ id: item.id, name: item.name, quantity: item.quantity, price: item.price ?? 0, startDate: day(ctx.rawLineItems?.[i]?.hs_recurring_billing_start_date) }]
      : []
  );
}

/** HubSpot properties for a new line: the catalog facts, the staged quantity and start date, in the deal currency. */
export function createProperties(line: StagedLine, product: CatalogProduct, listPrice: number, currency: string): Record<string, string> {
  const properties: Record<string, string> = {
    name: line.name || product.name,
    quantity: String(line.quantity),
    price: String(listPrice),
    hs_product_id: product.id,
    hs_line_item_currency_code: currency,
  };
  if (product.sku) properties.hs_sku = product.sku;
  if (product.recurringBillingFrequency) {
    properties.recurringbillingfrequency = product.recurringBillingFrequency;
    if (product.billingPeriod) properties.hs_recurring_billing_period = product.billingPeriod;
    if (line.startDate) properties.hs_recurring_billing_start_date = line.startDate;
  }
  return properties;
}

/** Pure: what the push must do, or why it must not. */
export function planLinePush(
  staged: StagedLine[],
  live: LivePushLine[],
  catalog: Map<string, CatalogProduct>,
  currency: string,
  book: PriceBookContext | null = null
): PushPlan {
  const liveById = new Map(live.map((l) => [l.id, l]));
  const stagedIds = new Set(staged.flatMap((l) => (l.hubspotId ? [l.hubspotId] : [])));
  const plan: PushPlan = { creates: [], updates: [], archives: [], expected: new Map(), conflicts: [], problems: [] };

  for (const line of live) {
    if (!stagedIds.has(line.id)) plan.conflicts.push({ hubspotId: line.id, name: line.name, reason: "added_in_hubspot" });
  }

  for (const line of staged) {
    if (line.hubspotId) {
      const current = liveById.get(line.hubspotId);
      if (!current) {
        if (!line.removed) plan.conflicts.push({ hubspotId: line.hubspotId, name: line.name, reason: "deleted_in_hubspot" });
        continue;
      }
      // Only the fields the push writes count. A price edit in HubSpot is not a conflict: the reprice
      // reads the live price. A line already at its staged value (a retry after a partial failure)
      // is not a conflict either.
      const b = line.baseline;
      const target = line.removed ? b : { quantity: line.quantity, startDate: line.startDate };
      const movedQuantity = b !== null && b.quantity !== current.quantity && target?.quantity !== current.quantity;
      const movedStart = b !== null && b.startDate !== current.startDate && target?.startDate !== current.startDate;
      if (movedQuantity || movedStart) {
        plan.conflicts.push({ hubspotId: line.hubspotId, name: line.name || current.name, reason: "changed_in_hubspot" });
        continue;
      }
      if (line.removed) {
        plan.archives.push({ key: line.key, hubspotId: line.hubspotId, name: line.name || current.name });
        continue;
      }
      const properties: Record<string, string> = {};
      if (line.quantity !== current.quantity) properties.quantity = String(line.quantity);
      if (line.startDate !== current.startDate) properties.hs_recurring_billing_start_date = line.startDate ?? "";
      if (Object.keys(properties).length > 0) plan.updates.push({ key: line.key, hubspotId: line.hubspotId, name: line.name || current.name, properties });
      plan.expected.set(line.hubspotId, { quantity: line.quantity, startDate: line.startDate });
      continue;
    }
    const product = catalog.get(line.productId);
    if (!product) {
      plan.problems.push({ key: line.key, message: `${line.name || "A product"} is no longer in the HubSpot product library.` });
      continue;
    }
    // A price book line is created at the book's cents unit price, uplift included, even when HubSpot
    // has no price in the deal currency; the reprice then finds no drift.
    const { booked } = priceLineByBook(book?.entries.get(product.id), line.quantity, currency, line.uplift);
    if (!booked && product.listPrice === null) {
      plan.problems.push({ key: line.key, message: `${product.name} has no price in ${currency}.` });
      continue;
    }
    const listPrice = booked ? roundMoney(booked.listUnitPrice) : upliftedListPrice(product.listPrice as number, line.uplift);
    const properties = createProperties(line, product, listPrice, currency);
    plan.creates.push({
      key: line.key,
      name: properties.name,
      listPrice,
      uplift: line.uplift,
      quantity: line.quantity,
      startDate: properties.hs_recurring_billing_start_date ?? null,
      properties,
    });
  }
  return plan;
}

export interface PushMismatch {
  hubspotId: string;
  name: string;
  field: "missing" | "still_present" | "quantity" | "price" | "start_date";
  expected: string;
  actual: string;
}

/** Pure: compare the lines HubSpot holds after the push with what the push meant to leave there. */
export function verifyPush(args: {
  after: LivePushLine[];
  expected: Map<string, { quantity: number; startDate: string | null; price: number }>;
  archivedIds: string[];
}): PushMismatch[] {
  const byId = new Map(args.after.map((l) => [l.id, l]));
  const mismatches: PushMismatch[] = [];
  for (const [id, want] of args.expected) {
    const got = byId.get(id);
    if (!got) {
      mismatches.push({ hubspotId: id, name: id, field: "missing", expected: "on the deal", actual: "not on the deal" });
      continue;
    }
    if (got.quantity !== want.quantity) mismatches.push({ hubspotId: id, name: got.name, field: "quantity", expected: String(want.quantity), actual: String(got.quantity) });
    if (pricesDiffer(got.price, want.price)) mismatches.push({ hubspotId: id, name: got.name, field: "price", expected: want.price.toFixed(2), actual: got.price.toFixed(2) });
    if (got.startDate !== want.startDate) mismatches.push({ hubspotId: id, name: got.name, field: "start_date", expected: want.startDate ?? "none", actual: got.startDate ?? "none" });
  }
  for (const id of args.archivedIds) {
    const got = byId.get(id);
    if (got) mismatches.push({ hubspotId: id, name: got.name, field: "still_present", expected: "archived", actual: "on the deal" });
  }
  return mismatches;
}

/** Pure: the price each kept or created line must hold after the push and its reprice. */
export function expectedPrices(
  beforeReprice: Map<string, number>,
  reprice: Pick<RepriceSummary, "pricing"> | null
): Map<string, number> {
  const prices = new Map(beforeReprice);
  if (!reprice) return prices;
  for (const update of selectPriceUpdates(reprice.pricing)) prices.set(update.id, Number(update.properties.price));
  return prices;
}

// ── Orchestration ────────────────────────────────────────────────────────────

export interface PushHubSpot extends PricingHubSpot, ProductReader {
  createLineItemOnDeal(dealId: string, properties: Record<string, string>): Promise<{ id: string }>;
  batchArchiveLineItems(ids: string[]): Promise<void>;
}

export interface PushCaller {
  userId: string;
  role: string | null | undefined;
  hubspotOwnerId: string | null;
}

export type PushOutcome =
  | { status: "nothing_staged" }
  | { status: "forbidden"; reason: string }
  | { status: "blocked_by_approval"; quotes: Array<{ quoteId: string | null; name: string; state: string; buildId: string }> }
  | { status: "conflict"; conflicts: PushConflict[] }
  | { status: "invalid"; problems: Array<{ key: string; message: string }> }
  | {
      status: "pushed" | "verify_failed";
      dealId: string;
      created: PlannedCreate[];
      updated: number;
      archived: number;
      runId: string | null;
      repriceStatus: "NOOP" | "WRITTEN" | "SKIPPED";
      mismatches: PushMismatch[];
      lines: StagedLine[];
    };

export class LinePushFailedError extends Error {
  constructor(
    readonly completed: { created: number; createTotal: number; updated: boolean; archived: boolean; repriced: boolean },
    readonly cause: unknown
  ) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = "LinePushFailedError";
  }
}

const READ_BACK_LINE_PROPERTIES = ["hs_recurring_billing_period", "hs_term_in_months", "hs_line_item_currency_code"];

async function saveLineTerms(orgId: string, dealId: string, lineItemId: string, uplift: { percent: number; year: number }): Promise<void> {
  // Outside the lock transaction, like saveStagedLines: it must survive a later step's failure.
  await db
    .insert(quotingLineTerms)
    .values({ orgId, dealId, lineItemId, upliftPercent: uplift.percent.toFixed(2), yearIndex: uplift.year, source: "push" })
    .onConflictDoUpdate({
      target: [quotingLineTerms.orgId, quotingLineTerms.lineItemId],
      set: { upliftPercent: uplift.percent.toFixed(2), yearIndex: uplift.year, dealId, source: "push", updatedAt: new Date() },
    });
}

async function saveStagedLines(orgId: string, quoteId: string, lines: StagedLine[]): Promise<void> {
  // Outside the lock transaction on purpose: progress must survive a later step's failure.
  await db
    .update(quotingQuotes)
    .set({ payload: sql`jsonb_set(coalesce(${quotingQuotes.payload}, '{}'::jsonb), '{lines}', ${JSON.stringify(lines)}::jsonb)`, updatedAt: new Date() })
    .where(and(eq(quotingQuotes.orgId, orgId), eq(quotingQuotes.id, quoteId)));
}

/** The deal's line items as the synced rows hold them, merged so sync-only properties survive. */
async function writeThrough(orgId: string, dealId: string, ctx: DealContext, archivedIds: string[]): Promise<void> {
  const now = new Date();
  for (const [i, item] of ctx.lineItems.entries()) {
    if (!item.id) continue;
    const properties = Object.fromEntries(
      Object.entries({ ...ctx.rawLineItems[i], hs_object_id: item.id }).filter(([, v]) => v !== null && v !== undefined)
    );
    await db
      .insert(crmObjects)
      .values({ orgId, objectType: "line_items", hubspotId: item.id, properties, lastModifiedAt: now })
      .onConflictDoUpdate({
        target: [crmObjects.orgId, crmObjects.objectType, crmObjects.hubspotId],
        set: { properties: sql`${crmObjects.properties} || excluded.properties`, lastModifiedAt: now },
      });
    await db
      .insert(crmAssociations)
      .values({ orgId, fromObjectType: "deals", fromObjectId: dealId, toObjectType: "line_items", toObjectId: item.id, associationTypeId: 19, syncedAt: now })
      .onConflictDoNothing();
  }
  if (archivedIds.length === 0) return;
  await db
    .delete(crmAssociations)
    .where(and(eq(crmAssociations.orgId, orgId), eq(crmAssociations.toObjectType, "line_items"), inArray(crmAssociations.toObjectId, archivedIds)));
  await db
    .delete(crmAssociations)
    .where(and(eq(crmAssociations.orgId, orgId), eq(crmAssociations.fromObjectType, "line_items"), inArray(crmAssociations.fromObjectId, archivedIds)));
  await db
    .delete(crmObjects)
    .where(and(eq(crmObjects.orgId, orgId), eq(crmObjects.objectType, "line_items"), inArray(crmObjects.hubspotId, archivedIds)));
}

export async function pushStagedLines(args: {
  orgId: string;
  caller: PushCaller;
  quote: { id: string; dealId: string; createdByUserId: string | null; payload: unknown };
  client: PushHubSpot;
}): Promise<PushOutcome> {
  const { orgId, caller, quote, client } = args;
  const dealId = quote.dealId;
  const staged = ((quote.payload ?? {}) as { lines?: StagedLine[] }).lines;
  if (!staged) return { status: "nothing_staged" };

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${dealLockKey(orgId, dealId)}))`);

    const before = await fetchLiveDealContext(client, dealId, READ_BACK_LINE_PROPERTIES);
    const dealOwner = before.deal.hubspot_owner_id ?? null;
    const mayPush =
      hasRole(caller.role, "manager") || quote.createdByUserId === caller.userId || (dealOwner !== null && dealOwner === caller.hubspotOwnerId);
    if (!mayPush) {
      return { status: "forbidden" as const, reason: "Only the deal owner, the quote's creator, a manager or an admin can push lines to this deal." };
    }

    const gated = await tx
      .select({ buildId: quotingQuoteBuilds.id, quoteId: quotingQuoteBuilds.quoteId, title: quotingQuoteBuilds.title, quoteName: quotingQuotes.name, state: quotingQuoteBuilds.approvalState })
      .from(quotingQuoteBuilds)
      .leftJoin(quotingQuotes, eq(quotingQuotes.id, quotingQuoteBuilds.quoteId))
      .where(
        and(
          eq(quotingQuoteBuilds.orgId, orgId),
          eq(quotingQuoteBuilds.dealId, dealId),
          inArray(quotingQuoteBuilds.approvalState, ["PENDING_APPROVAL", "APPROVED"])
        )
      );
    if (gated.length > 0) {
      return {
        status: "blocked_by_approval" as const,
        quotes: gated.map((g) => ({ quoteId: g.quoteId, name: g.quoteName || g.title || "Untitled quote", state: g.state, buildId: g.buildId })),
      };
    }

    const currency = (before.deal.deal_currency_code || "USD").toUpperCase();
    const live = livePushLines(before);
    const catalog = await readCatalog(client, currency, staged.filter((l) => !l.hubspotId).map((l) => l.productId));
    const book = await loadPriceBookContext(orgId, staged.filter((l) => !l.hubspotId).map((l) => l.productId), [], { deal: before.deal, company: before.company });
    const plan = planLinePush(staged, live, catalog, currency, book);
    if (plan.conflicts.length > 0) return { status: "conflict" as const, conflicts: plan.conflicts };
    if (plan.problems.length > 0) return { status: "invalid" as const, problems: plan.problems };

    const completed = { created: 0, createTotal: plan.creates.length, updated: false, archived: false, repriced: false };
    let working = staged.map((l) => ({ ...l }));
    const priceBefore = new Map(live.map((l) => [l.id, l.price]));
    const expected = new Map<string, { quantity: number; startDate: string | null }>(plan.expected);
    let reprice: RepriceSummary | null = null;
    try {
      for (const create of plan.creates) {
        const { id } = await client.createLineItemOnDeal(dealId, create.properties);
        working = working.map((l) =>
          l.key === create.key
            ? { ...l, hubspotId: id, uplift: null, baseline: { quantity: create.quantity, price: create.listPrice, startDate: create.startDate } }
            : l
        );
        await saveStagedLines(orgId, quote.id, working);
        priceBefore.set(id, create.listPrice);
        expected.set(id, { quantity: create.quantity, startDate: create.startDate });
        completed.created++;
        // The staged line drops its uplift once it is live, so the year and uplift are kept here, before
        // any reprice can price the line without them. A failed write stops the push.
        if (create.uplift) await saveLineTerms(orgId, dealId, id, create.uplift);
      }
      for (let i = 0; i < plan.updates.length; i += 100) {
        await client.batchUpdateLineItems(plan.updates.slice(i, i + 100).map((u) => ({ id: u.hubspotId, properties: u.properties })));
      }
      completed.updated = true;
      const archivedIds = plan.archives.map((a) => a.hubspotId);
      for (let i = 0; i < archivedIds.length; i += 100) await client.batchArchiveLineItems(archivedIds.slice(i, i + 100));
      if (archivedIds.length > 0) {
        // Outside the lock transaction: HubSpot has archived the lines, so the expiry must not roll back.
        await db
          .update(quotingPriceOverrides)
          .set({ status: "EXPIRED", resolvedAt: new Date() })
          .where(
            and(
              eq(quotingPriceOverrides.orgId, orgId),
              eq(quotingPriceOverrides.dealId, dealId),
              inArray(quotingPriceOverrides.lineItemId, archivedIds),
              inArray(quotingPriceOverrides.status, ["PENDING", "APPROVED"])
            )
          );
      }
      completed.archived = true;
      if ((await getQuotingCapabilities(orgId)).pricingEnabled) reprice = await repriceDeal(orgId, client, dealId, "push");
      completed.repriced = true;

      const after = await fetchLiveDealContext(client, dealId, READ_BACK_LINE_PROPERTIES);
      const prices = expectedPrices(priceBefore, reprice);
      const mismatches = verifyPush({
        after: livePushLines(after),
        expected: new Map([...expected].map(([id, e]) => [id, { ...e, price: prices.get(id) ?? 0 }])),
        archivedIds,
      });
      await writeThrough(orgId, dealId, after, archivedIds);
      const lines = mismatches.length === 0 ? stagedFromLive(after) : working.filter((l) => !(l.removed && archivedIds.includes(l.hubspotId ?? "")));
      await saveStagedLines(orgId, quote.id, lines);
      return {
        status: mismatches.length === 0 ? ("pushed" as const) : ("verify_failed" as const),
        dealId,
        created: plan.creates,
        updated: plan.updates.length,
        archived: archivedIds.length,
        runId: reprice?.runId ?? null,
        repriceStatus: reprice ? reprice.status : ("SKIPPED" as const),
        mismatches,
        lines,
      };
    } catch (err) {
      throw new LinePushFailedError(completed, err);
    }
  });
}
