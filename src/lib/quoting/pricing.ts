/**
 * Pricing orchestration on the quoting_pricing_* tables.
 * The pure evaluator is rules/pricing.ts; this layer loads the
 * org's active rules, builds the deal context through an injected HubSpot reader, annotates drift
 * and pinned overrides, and for reprice writes line-item prices back through the injected client.
 * Every query is org_id scoped. The deal amount is never written (HubSpot derives it).
 */
import { createHash } from "node:crypto";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { quotingPriceOverrides, quotingPricingRules, quotingPricingRuns } from "@/lib/db/quoting-schema";
import { logAuditEvent } from "@/lib/audit";
import { assertPricingEnabled, getQuotingCapabilities } from "./capabilities";
import { listSections } from "./content";
import { fetchLiveDealContext, ruleReferencedProperties, type DealContext, type DealContextReader, type RuleProperties } from "./context";
import { evaluatePricing, validatePricingRule } from "./rules/pricing";
import type { PricingResultLine, PricingRuleInput, PricingTotals } from "./rules/types";
import type { QuotingLineItem } from "./types";
import { hubspotLineAmount, roundMoney } from "./pricing-math";
import { priceLineByBook, type PriceBookContext, type PriceBookEntry } from "./price-book";
import { loadPriceBookContext, loadPriceBooks } from "./price-book-store";
import { upliftOf } from "./staged-lines";

export { hubspotLineAmount, roundMoney };

export interface PricingHubSpot extends DealContextReader {
  batchUpdateLineItems(inputs: { id: string; properties: Record<string, string> }[]): Promise<unknown>;
}

export interface DealPricingLine extends PricingResultLine {
  currentUnitPrice: number;
  drift: boolean;
  overridden: boolean;
  overrideId?: string;
  overrideReason?: string;
  overrideCurrency?: string;
  enginePrice?: number;
  overrideDelta?: number | null;
  currencyMismatch?: boolean;
  /** The price book entry that set this line's list price. */
  bookName?: string;
  /** "currency": the product has an entry but it has no price in the deal currency, so it was not used. */
  bookNote?: "currency";
  /** A book line whose HubSpot price was edited away from the last price the app wrote. */
  manualEdit?: { hubspotPrice: number; writtenPrice: number };
  /**
   * A flat-priced line HubSpot cannot hold to the cent: it stores unit x quantity, so a
   * flat 100.00 on 3 units is held as 33.33 x 3 = 99.99.
   */
  flatRounding?: { flatAmount: number; engineAmount: number; heldAmount: number };
}

export interface DealPricing {
  dealId: string;
  currency: string;
  lines: DealPricingLine[];
  totals: PricingTotals;
  unmatchedLines: Array<string | number>;
  errors: Array<{ ruleId: string; message: string }>;
  hasDrift: boolean;
  inputHash: string;
}

export interface RepriceSummary {
  runId: string;
  status: "NOOP" | "WRITTEN";
  dealId: string;
  trigger: string;
  writtenCount: number;
  writtenAt: string | null;
  pricing: DealPricing;
}

export interface PinningOverride {
  id: string;
  lineItemId: string;
  overridePrice: number;
  currency: string;
  reason: string;
}

export interface DealPricingInput {
  currency: string;
  deal: Record<string, unknown>;
  company: Record<string, string>;
  lineItems: Array<{
    lineItemId: string;
    sku: string;
    name: string;
    productId: string;
    quantity: number;
    listUnitPrice: number;
    recurringBillingPeriod: string | null;
    /** HubSpot's line discount (percentage and flat per unit), which HubSpot applies on top of the price. */
    discountPercent?: number;
    discountPerUnit?: number;
    /** Price book: the exact list line total, the book's trace, and its product minimum. */
    listLineAmount?: number;
    floorAmount?: number;
    floorName?: string;
    floorRuleId?: string;
    bookTrace?: { ruleId: string; name: string; trace: string[] };
    bookName?: string;
    bookVersion?: number;
    bookNote?: "currency";
    manualEdit?: { hubspotPrice: number; writtenPrice: number };
    /** The multi-year uplift a rule's price action must carry: staged, or the line's stored terms. */
    uplift?: { percent: number; year: number };
  }>;
  currentPriceById: Map<string, number>;
  /** HubSpot's line amount (it can carry a HubSpot-side discount); price x quantity when absent. */
  currentAmountById?: Map<string, number>;
}


// Cents-exact comparison so binary-float unit prices do not produce phantom drift.
export const pricesDiffer = (a: number, b: number): boolean => Math.round(a * 100) !== Math.round(b * 100);

export function computeInputHash(context: DealPricingInput, rules: PricingRuleInput[]): string {
  const payload = {
    currency: context.currency,
    deal: context.deal,
    company: context.company,
    lineItems: context.lineItems.map((li) => ({
      id: li.lineItemId,
      sku: li.sku,
      productId: li.productId,
      quantity: li.quantity,
      price: context.currentPriceById.get(li.lineItemId) ?? null,
      discountPercent: li.discountPercent ?? null,
      discountPerUnit: li.discountPerUnit ?? null,
      listLineAmount: li.listLineAmount ?? null,
      floorAmount: li.floorAmount ?? null,
      bookVersion: li.bookVersion ?? null,
      ...(li.uplift ? { uplift: li.uplift } : {}),
    })),
    rules: rules.map((r) => ({ id: r.id, priority: r.priority, rule: r.rule_json })),
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

const FLAT_TRACE = /^flat: ([\d.]+) \(fixed/;

// The evaluator's trace for a line a minimum lifted (its format is locked by the evaluator tests).
const FLOORED_TRACE = /^minimum\(line\) [^:]+: floored |^minimum\(total\) .* \(\+[\d.]+ on this line\)$/;

/**
 * The cents unit price reprice writes for an engine line. HubSpot holds price x quantity, so the
 * engine amount / quantity is rounded half-up, except on a line a minimum lifted: there it is
 * rounded up, so the line (and a floored group) never lands under the minimum it was lifted to.
 */
export function unitPriceAtCents(line: Pick<PricingResultLine, "quantity" | "computedAmount" | "appliedRules">): number {
  if (!(line.quantity > 0)) return 0;
  const cents = Math.round(line.computedAmount * 100) / line.quantity;
  const floored = line.appliedRules.some((rule) => rule.trace.some((entry) => FLOORED_TRACE.test(entry)));
  return (floored ? Math.ceil(cents - 1e-9) : Math.round(cents)) / 100;
}

/**
 * Whether the quote sells a line at the engine's price rather than at HubSpot's values: a pin in
 * the deal currency, or a line reprice writes (drift on a positive quantity). Every other line is
 * sold at what HubSpot holds, including any HubSpot-side discount.
 */
export function quotesEnginePrice(line: Pick<DealPricingLine, "overridden" | "currencyMismatch" | "drift" | "quantity">): boolean {
  return line.overridden ? !line.currencyMismatch : line.drift && line.quantity > 0;
}

const pctOff = (listCents: number, cents: number): number =>
  listCents <= 0 ? 0 : Math.round(((listCents - cents) / listCents) * 10000 + Number.EPSILON) / 100;

/**
 * Pure: evaluate `rules` over the context and annotate drift and pins. A pinned line's computed
 * price IS the override price; reprice never writes it. The evaluator
 * returns unit prices as amount / quantity, unrounded; this is the money boundary, so
 * every unit price leaving here is in cents and every line amount and total is what the quote
 * sells: the engine price times the quantity on a line the quote reprices or pins, HubSpot's
 * amount on every other line. The preview, the stored run, the document and the deal amount after
 * reprice therefore agree to the cent.
 */
export function priceDeal(
  dealId: string,
  context: DealPricingInput,
  rules: PricingRuleInput[],
  overrides: PinningOverride[]
): DealPricing {
  // TOTAL_GT sums `amount`: the list line amount, before any rule applies.
  const lineItems = context.lineItems.map((li) => ({ ...li, amount: li.listLineAmount ?? roundMoney(li.quantity * li.listUnitPrice) }));
  const result = evaluatePricing(rules, { deal: context.deal, company: context.company, lineItems });
  const overrideByLine = new Map(overrides.map((o) => [o.lineItemId, o]));

  let hasDrift = false;
  const lines: DealPricingLine[] = result.lines.map((evaluated, index) => {
    const input = context.lineItems[index];
    const book = input?.bookTrace
      ? { appliedRules: [input.bookTrace, ...evaluated.appliedRules], bookName: input.bookName }
      : {};
    const line = {
      ...evaluated,
      ...book,
      ...(input?.bookNote ? { bookNote: input.bookNote } : {}),
      ...(input?.manualEdit ? { manualEdit: input.manualEdit } : {}),
    };
    const id = String(line.lineItemId);
    const currentUnitPrice = context.currentPriceById.get(id) ?? 0;
    const lineDiscount = context.lineItems.find((li) => li.lineItemId === id) ?? {};
    const currentAmount = context.currentAmountById?.get(id) ?? hubspotLineAmount(currentUnitPrice, line.quantity, lineDiscount);
    const enginePrice = unitPriceAtCents(line);
    const override = overrideByLine.get(id);
    let priced: DealPricingLine;
    if (override) {
      const overridePrice = roundMoney(override.overridePrice);
      const currencyMismatch = override.currency.toUpperCase() !== context.currency.toUpperCase();
      priced = {
        ...line,
        computedUnitPrice: overridePrice,
        currentUnitPrice,
        drift: pricesDiffer(overridePrice, currentUnitPrice),
        overridden: true,
        overrideId: override.id,
        overrideReason: override.reason,
        overrideCurrency: override.currency,
        enginePrice,
        // No FX is applied to a cross-currency pin, so it stays out of the deal-currency figures.
        overrideDelta: currencyMismatch ? null : roundMoney(overridePrice - enginePrice),
        currencyMismatch,
      };
    } else {
      priced = { ...line, computedUnitPrice: enginePrice, currentUnitPrice, drift: pricesDiffer(enginePrice, currentUnitPrice), overridden: false };
      const heldCents = Math.round(enginePrice * 100 * line.quantity);
      const engineCents = Math.round(evaluated.computedAmount * 100);
      const flat = line.appliedRules.flatMap((rule) => rule.trace).map((entry) => FLAT_TRACE.exec(entry)).find(Boolean);
      if (flat && heldCents !== engineCents) {
        priced.flatRounding = { flatAmount: Number(flat[1]), engineAmount: engineCents / 100, heldAmount: heldCents / 100 };
      }
    }
    if (priced.drift) hasDrift = true;
    const amount = quotesEnginePrice(priced) ? hubspotLineAmount(priced.computedUnitPrice, line.quantity, lineDiscount) : currentAmount;
    return {
      ...priced,
      computedAmount: amount,
      discountPercent: pctOff(Math.round(line.listUnitPrice * line.quantity * 100), Math.round(amount * 100)),
    };
  });

  const listCents = Math.round(result.totals.list * 100);
  const computedCents = lines.reduce((sum, line) => sum + Math.round(line.computedAmount * 100), 0);
  const recurringCents: Record<string, number> = {};
  lines.forEach((line, i) => {
    const period = context.lineItems[i]?.recurringBillingPeriod;
    if (period) recurringCents[period] = (recurringCents[period] ?? 0) + Math.round(line.computedAmount * 100);
  });

  return {
    dealId,
    currency: context.currency,
    lines,
    totals: {
      list: listCents / 100,
      computed: computedCents / 100,
      discountAmount: (listCents - computedCents) / 100,
      discountPercent: pctOff(listCents, computedCents),
      recurringByPeriod: Object.fromEntries(Object.entries(recurringCents).map(([period, cents]) => [period, cents / 100])),
    },
    // A line the price book priced is matched even when no deal rule touches it.
    unmatchedLines: result.unmatchedLines.filter((id) => !context.lineItems.some((li) => li.lineItemId === String(id) && li.bookTrace)),
    errors: result.errors,
    hasDrift,
    inputHash: computeInputHash(context, rules),
  };
}

/**
 * The line-item writes a reprice owes HubSpot. Pinned lines are never included; quantity must be
 * positive (the evaluator hard-codes a 0 price for a non-positive quantity); prices are already in
 * cents (priceDeal), so a quantity-independent flat action never writes "3.3333333333".
 */
export function selectPriceUpdates(pricing: DealPricing): { id: string; properties: Record<string, string> }[] {
  return pricing.lines
    .filter((line) => line.drift && !line.overridden && line.quantity > 0)
    .map((line) => ({ id: String(line.lineItemId), properties: { price: String(roundMoney(line.computedUnitPrice)) } }));
}

// ── Loading ───────────────────────────────────────────────────────────────────

type RuleRow = typeof quotingPricingRules.$inferSelect;

export async function loadActiveRules(orgId: string): Promise<RuleRow[]> {
  return db
    .select()
    .from(quotingPricingRules)
    .where(and(eq(quotingPricingRules.orgId, orgId), eq(quotingPricingRules.active, true)))
    .orderBy(asc(quotingPricingRules.priority), asc(quotingPricingRules.createdAt));
}

export const toRuleInput = (row: RuleRow): PricingRuleInput => ({
  id: row.id,
  name: row.name,
  priority: row.priority,
  active: row.active,
  rule_json: row.ruleJson as PricingRuleInput["rule_json"],
});

/**
 * The deal and company properties the org's active section and pricing rules read (plus any
 * unsaved draft rules), for fetchLiveDealContext. Every live path loads the same list, so a rule
 * evaluates the same way in the builder, evaluation, assembly, preview, reprice and export.
 */
export async function loadRuleReferencedProperties(orgId: string, extraRuleDocs: unknown[] = []): Promise<RuleProperties> {
  const [sections, rules, books] = await Promise.all([listSections(orgId, { activeOnly: true }), loadActiveRules(orgId), loadPriceBooks(orgId)]);
  // Price book conditions read deal and company properties too.
  return ruleReferencedProperties([...sections.map((s) => s.ruleJson), ...rules.map((r) => r.ruleJson), ...books.map((b) => b.when), ...extraRuleDocs]);
}

/** PENDING and APPROVED overrides pin a line; REJECTED and EXPIRED do not. Newest wins per line. */
export async function loadPinningOverrides(orgId: string, dealId: string): Promise<PinningOverride[]> {
  const rows = await db
    .select()
    .from(quotingPriceOverrides)
    .where(
      and(
        eq(quotingPriceOverrides.orgId, orgId),
        eq(quotingPriceOverrides.dealId, dealId),
        inArray(quotingPriceOverrides.status, ["PENDING", "APPROVED"])
      )
    )
    .orderBy(asc(quotingPriceOverrides.createdAt));
  return rows.map((o) => ({
    id: o.id,
    lineItemId: o.lineItemId,
    overridePrice: Number(o.overridePrice),
    currency: o.currency,
    reason: o.reason,
  }));
}

/**
 * Unit price each line was priced FROM on the last WRITTEN or PARTIAL run. A discount-only ruleset
 * would otherwise compound (100 -> 90 -> 81) because the engine base is the line's current price;
 * when a line still sits at exactly the price this app last wrote, the baseline is what that run
 * priced from. A human edit in HubSpot changes the price and becomes the new baseline. A PARTIAL
 * run contributes only lines HubSpot actually holds at the written price: lines in written chunks
 * and lines that did not drift. Drifted lines in failed or unattempted chunks still sit at their
 * original price and fall back to it.
 */
export async function lastWrittenBaseline(orgId: string, dealId: string): Promise<Map<string, number>> {
  const baseline = new Map<string, number>();
  const [run] = await db
    .select({ status: quotingPricingRuns.status, resultJson: quotingPricingRuns.resultJson })
    .from(quotingPricingRuns)
    .where(
      and(
        eq(quotingPricingRuns.orgId, orgId),
        eq(quotingPricingRuns.dealId, dealId),
        inArray(quotingPricingRuns.status, ["WRITTEN", "PARTIAL"])
      )
    )
    .orderBy(desc(quotingPricingRuns.createdAt))
    .limit(1);
  const json = run?.resultJson as { lines?: unknown; writeChunks?: unknown } | null | undefined;
  if (!Array.isArray(json?.lines)) return baseline;
  const partial = run?.status === "PARTIAL";
  const writtenIds = new Set<string>();
  if (partial && Array.isArray(json?.writeChunks)) {
    for (const raw of json.writeChunks) {
      const chunk = raw as { status?: unknown; lineItemIds?: unknown };
      if (chunk.status !== "written" || !Array.isArray(chunk.lineItemIds)) continue;
      for (const id of chunk.lineItemIds) writtenIds.add(String(id));
    }
  }
  for (const raw of json.lines) {
    const line = raw as { lineItemId?: unknown; listUnitPrice?: unknown; computedUnitPrice?: unknown; overridden?: unknown; drift?: unknown };
    if (line.overridden === true || line.lineItemId == null) continue;
    if (typeof line.listUnitPrice !== "number" || typeof line.computedUnitPrice !== "number") continue;
    const id = String(line.lineItemId);
    if (partial && !writtenIds.has(id) && line.drift !== false) continue;
    // Older runs hold the unrounded price; HubSpot holds what reprice wrote.
    baseline.set(`${id}@${roundMoney(line.computedUnitPrice)}`, line.listUnitPrice);
  }
  return baseline;
}

export async function buildDealPricingInput(
  orgId: string,
  dealId: string,
  ctx: DealContext,
  bookOverride?: Map<string, PriceBookEntry | null>,
  extraBaseline?: Map<string, number>
): Promise<DealPricingInput> {
  const book = await loadPriceBookContext(
    orgId,
    ctx.lineItems.map((li) => li.productId),
    ctx.lineItems.flatMap((li) => (li.id ? [li.id] : [])),
    { deal: ctx.deal, company: ctx.company },
    bookOverride
  );
  const written = await lastWrittenBaseline(orgId, dealId);
  for (const [key, list] of extraBaseline ?? []) written.set(key, list);
  return pricingInputFromContext(ctx, written, book);
}

/** Pure: the pricing input for a deal context, given the last written run's baseline (see lastWrittenBaseline). */
export function pricingInputFromContext(ctx: DealContext, writtenFrom: Map<string, number>, book: PriceBookContext | null = null): DealPricingInput {
  const currency = (ctx.deal.deal_currency_code || "USD").toUpperCase();
  // The price each line held after the last written run, from the baseline keys (`${id}@${price}`).
  const writtenPrice = new Map<string, number>();
  for (const key of writtenFrom.keys()) {
    const at = key.lastIndexOf("@");
    writtenPrice.set(key.slice(0, at), Number(key.slice(at + 1)));
  }
  const currentPriceById = new Map<string, number>();
  const currentAmountById = new Map<string, number>();
  const lineItems = ctx.lineItems.map((li, index) => {
    const id = li.id ?? "";
    const raw = ctx.rawLineItems?.[index];
    const discountPercent = Number(raw?.hs_discount_percentage) || 0;
    const discountPerUnit = Number(raw?.discount) || 0;
    const price = li.price ?? 0;
    currentPriceById.set(id, price);
    currentAmountById.set(id, li.amount);
    const base = {
      lineItemId: id,
      sku: li.sku,
      name: li.name,
      productId: li.productId,
      quantity: li.quantity,
      listUnitPrice: writtenFrom.get(`${id}@${price}`) ?? price,
      recurringBillingPeriod: li.recurringBillingPeriod,
      ...(discountPercent > 0 ? { discountPercent } : {}),
      ...(discountPerUnit > 0 ? { discountPerUnit } : {}),
      ...upliftOf(book?.terms.get(id) ?? null),
    };
    if (!book) return base;
    const { booked, note } = priceLineByBook(book.entries.get(li.productId), li.quantity, currency, book.terms.get(id) ?? null);
    if (!booked) return note ? { ...base, bookNote: note } : base;
    const written = writtenPrice.get(id);
    return {
      ...base,
      // The book is the baseline for its lines, so the last written run is not consulted.
      listUnitPrice: booked.listUnitPrice,
      listLineAmount: booked.listLineAmount,
      bookTrace: booked.bookTrace,
      bookName: booked.bookName,
      bookVersion: booked.bookVersion,
      ...(booked.floorAmount !== null ? { floorAmount: booked.floorAmount, floorName: booked.floorName, floorRuleId: booked.floorRuleId } : {}),
      ...(written !== undefined && pricesDiffer(written, price) ? { manualEdit: { hubspotPrice: price, writtenPrice: written } } : {}),
    };
  });
  return { currency, deal: { ...ctx.deal, currency }, company: ctx.company, lineItems, currentPriceById, currentAmountById };
}

// ── Compute (read-only) ───────────────────────────────────────────────────────

/** Evaluate against an already-loaded deal context (synced or live). Never writes. */
export async function computeDealPricingFromContext(
  orgId: string,
  dealId: string,
  ctx: DealContext,
  options: { rulesOverride?: PricingRuleInput[]; bookOverride?: Map<string, PriceBookEntry | null>; extraBaseline?: Map<string, number> } = {}
): Promise<DealPricing> {
  await assertPricingEnabled(orgId);
  const input = await buildDealPricingInput(orgId, dealId, ctx, options.bookOverride, options.extraBaseline);
  const rules = options.rulesOverride ?? (await loadActiveRules(orgId)).map(toRuleInput);
  return priceDeal(dealId, input, rules, await loadPinningOverrides(orgId, dealId));
}

/** Live preview with drift: reads the deal from HubSpot, never writes. */
export async function computeDealPricing(
  orgId: string,
  reader: DealContextReader,
  dealId: string,
  options: { rulesOverride?: PricingRuleInput[]; bookOverride?: Map<string, PriceBookEntry | null> } = {}
): Promise<DealPricing> {
  await assertPricingEnabled(orgId);
  const ruleProperties = await loadRuleReferencedProperties(orgId, (options.rulesOverride ?? []).map((rule) => rule.rule_json));
  return computeDealPricingFromContext(orgId, dealId, await fetchLiveDealContext(reader, dealId, [], ruleProperties), options);
}

// ── Priced rendering ─────────────────────────────────────────────────────────

/**
 * Line items as the quote sells them: a pinned line, or a line reprice
 * writes, at the cents unit price and the amount priceDeal computed for it, which is what HubSpot
 * holds after the reprice. Every other line keeps its HubSpot values (including any HubSpot-side
 * discount), and a cross-currency pin keeps its HubSpot price and amount (no FX is applied) and is tagged
 * with `currencyMismatchPin` so the renderers can say it is not applied.
 */
export function applyPricingToLineItems(lineItems: QuotingLineItem[], pricing: DealPricing): QuotingLineItem[] {
  const byId = new Map(pricing.lines.map((line) => [String(line.lineItemId), line]));
  return lineItems.map((item) => {
    const line = byId.get(item.id ?? "");
    if (!line) return item;
    if (line.currencyMismatch && line.overrideCurrency) {
      return { ...item, currencyMismatchPin: { unitPrice: line.computedUnitPrice, currency: line.overrideCurrency } };
    }
    if (!quotesEnginePrice(line)) return item;
    return { ...item, price: line.computedUnitPrice, amount: line.computedAmount };
  });
}

/**
 * The deal context every quote surface renders, totals and hashes: the live context with pricing
 * applied when the org's pricing capability is on, unchanged otherwise. Never writes.
 */
export async function pricedDealContext(orgId: string, dealId: string, ctx: DealContext): Promise<DealContext> {
  if (!(await getQuotingCapabilities(orgId)).pricingEnabled) return ctx;
  const pricing = await computeDealPricingFromContext(orgId, dealId, ctx);
  return { ...ctx, lineItems: applyPricingToLineItems(ctx.lineItems, pricing) };
}

// ── Reprice (writes) ──────────────────────────────────────────────────────────

const HUBSPOT_BATCH_LIMIT = 100;

export interface WriteChunk {
  index: number;
  status: "written" | "failed";
  lineItemIds: string[];
  error?: string;
}

async function recordRun(
  orgId: string,
  dealId: string,
  trigger: string,
  pricing: DealPricing,
  status: "NOOP" | "WRITTEN" | "FAILED" | "PARTIAL",
  extra: { writtenAt?: Date; error?: string; writeChunks?: WriteChunk[] } = {}
): Promise<string> {
  const [run] = await db
    .insert(quotingPricingRuns)
    .values({
      orgId,
      dealId,
      trigger,
      inputHash: pricing.inputHash,
      resultJson: extra.writeChunks ? { ...pricing, writeChunks: extra.writeChunks } : pricing,
      status,
      writtenAt: extra.writtenAt ?? null,
      error: extra.error ?? null,
    })
    .returning({ id: quotingPricingRuns.id });
  return run.id;
}

/**
 * Compute and, when prices drift, write line-item prices to HubSpot and record a WRITTEN run.
 * Nothing writable (no drift, or drift only on pinned lines) records a NOOP and sends zero
 * writes: the echo-loop breaker for webhook-triggered runs. Writes go in chunks of 100 with per-chunk state in result_json.writeChunks. A failure records FAILED
 * (nothing written) or PARTIAL (earlier chunks written) and rethrows. The deal amount is deliberately never written.
 */
export async function repriceDeal(
  orgId: string,
  client: PricingHubSpot,
  dealId: string,
  trigger: string
): Promise<RepriceSummary> {
  const pricing = await computeDealPricing(orgId, client, dealId);
  const updates = selectPriceUpdates(pricing);

  if (updates.length === 0) {
    const runId = await recordRun(orgId, dealId, trigger, pricing, "NOOP");
    return { runId, status: "NOOP", dealId, trigger, writtenCount: 0, writtenAt: null, pricing };
  }

  const writeChunks: WriteChunk[] = [];
  for (let start = 0; start < updates.length; start += HUBSPOT_BATCH_LIMIT) {
    const chunk = updates.slice(start, start + HUBSPOT_BATCH_LIMIT);
    const index = writeChunks.length + 1;
    const lineItemIds = chunk.map((u) => u.id);
    try {
      await client.batchUpdateLineItems(chunk);
      writeChunks.push({ index, status: "written", lineItemIds });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      writeChunks.push({ index, status: "failed", lineItemIds, error: message });
      const written = writeChunks.filter((c) => c.status === "written");
      try {
        if (written.length === 0) {
          await recordRun(orgId, dealId, trigger, pricing, "FAILED", { error: message, writeChunks });
        } else {
          const writtenCount = written.reduce((n, c) => n + c.lineItemIds.length, 0);
          await recordRun(orgId, dealId, trigger, pricing, "PARTIAL", {
            writtenAt: new Date(),
            writeChunks,
            error: `Chunk ${index} failed after chunk(s) ${written.map((c) => c.index).join(", ")} were written (${writtenCount} of ${updates.length} lines): ${message}`,
          });
        }
      } catch (recordErr) {
        console.error(`[quoting pricing] could not record the failed reprice run for deal ${dealId}`, recordErr);
      }
      throw err;
    }
  }
  const writtenAt = new Date();
  const runId = await recordRun(orgId, dealId, trigger, pricing, "WRITTEN", { writtenAt, writeChunks });
  return { runId, status: "WRITTEN", dealId, trigger, writtenCount: updates.length, writtenAt: writtenAt.toISOString(), pricing };
}

// ── Rule validation + CRUD (admin) ────────────────────────────────────────────

export type FieldErrors = Record<string, string[]>;

export interface NormalizedPricingRuleInput {
  name: string;
  description: string | null;
  active: boolean;
  priority: number;
  ruleJson: unknown;
}

/**
 * Sources the rules grammar accepts but the pricing context never populates. A condition on one
 * can never be true, and negating it would price every line, so such a rule is refused at save.
 */
const UNPOPULATED_SOURCES = new Set(["contact", "quote"]);

export function unpopulatedSourcesIn(node: unknown, found = new Set<string>()): Set<string> {
  if (!node || typeof node !== "object") return found;
  if (Array.isArray(node)) {
    for (const child of node) unpopulatedSourcesIn(child, found);
    return found;
  }
  const record = node as Record<string, unknown>;
  if (typeof record.source === "string" && UNPOPULATED_SOURCES.has(record.source)) found.add(record.source);
  for (const value of Object.values(record)) unpopulatedSourcesIn(value, found);
  return found;
}

export function validatePricingRuleInput(body: unknown): { value?: NormalizedPricingRuleInput; errors: FieldErrors } {
  const errors: FieldErrors = {};
  const input = (body ?? {}) as Record<string, unknown>;
  const push = (field: string, message: string) => {
    (errors[field] ??= []).push(message);
  };

  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name) push("name", "Name is required.");
  const description =
    typeof input.description === "string" && input.description.trim() !== "" ? input.description.trim() : null;
  const active = input.active === undefined ? true : Boolean(input.active);

  const priorityRaw = input.priority;
  const priority =
    typeof priorityRaw === "number"
      ? priorityRaw
      : typeof priorityRaw === "string" && priorityRaw.trim() !== ""
        ? Number(priorityRaw)
        : NaN;
  if (!Number.isFinite(priority) || !Number.isInteger(priority)) push("priority", "Priority must be a whole number.");

  let ruleJson: unknown = null;
  const rawRule = input.ruleJson;
  if (rawRule === null || rawRule === undefined || (typeof rawRule === "string" && rawRule.trim() === "")) {
    push("ruleJson", "A pricing rule document is required.");
  } else {
    let parsed: unknown = rawRule;
    if (typeof rawRule === "string") {
      try {
        parsed = JSON.parse(rawRule);
      } catch (parseErr) {
        push("ruleJson", `Rule is not valid JSON: ${(parseErr as Error).message}`);
      }
    }
    if (!errors.ruleJson) {
      const result = validatePricingRule(parsed);
      if (!result.valid) {
        for (const message of result.errors) push("ruleJson", message);
      } else {
        const unpopulated = [...unpopulatedSourcesIn(parsed)].sort();
        if (unpopulated.length) {
          push(
            "ruleJson",
            `This rule reads ${unpopulated.map((s) => `"${s}"`).join(" and ")}, which is not loaded when pricing a deal. Use a deal, company or line-item condition instead.`
          );
        } else {
          ruleJson = parsed;
        }
      }
    }
  }

  if (Object.keys(errors).length) return { errors };
  return { value: { name, description, active, priority, ruleJson }, errors };
}

export function toRuleSummary(row: RuleRow) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    active: row.active,
    priority: row.priority,
    isBuiltin: row.isBuiltin,
    ruleJson: (row.ruleJson ?? null) as Record<string, unknown> | null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listPricingRules(orgId: string): Promise<RuleRow[]> {
  await assertPricingEnabled(orgId);
  return db
    .select()
    .from(quotingPricingRules)
    .where(eq(quotingPricingRules.orgId, orgId))
    .orderBy(asc(quotingPricingRules.priority), asc(quotingPricingRules.createdAt));
}

export async function createPricingRule(args: {
  orgId: string;
  userId: string;
  input: NormalizedPricingRuleInput;
}): Promise<RuleRow> {
  await assertPricingEnabled(args.orgId);
  const [row] = await db
    .insert(quotingPricingRules)
    .values({ orgId: args.orgId, ...args.input })
    .returning();
  await logAuditEvent({
    orgId: args.orgId,
    userId: args.userId,
    action: "quoting.pricing_rule.create",
    entityType: "quoting_pricing_rule",
    entityId: row.id,
    changes: { name: { after: row.name }, priority: { after: row.priority } },
  });
  return row;
}

export async function updatePricingRule(args: {
  orgId: string;
  userId: string;
  id: string;
  input: NormalizedPricingRuleInput;
}): Promise<RuleRow | null> {
  await assertPricingEnabled(args.orgId);
  const [row] = await db
    .update(quotingPricingRules)
    .set({ ...args.input, updatedAt: new Date() })
    .where(and(eq(quotingPricingRules.id, args.id), eq(quotingPricingRules.orgId, args.orgId)))
    .returning();
  if (!row) return null;
  await logAuditEvent({
    orgId: args.orgId,
    userId: args.userId,
    action: "quoting.pricing_rule.update",
    entityType: "quoting_pricing_rule",
    entityId: row.id,
  });
  return row;
}

export type DeleteRuleResult = "deleted" | "not_found" | "builtin";

export async function deletePricingRule(args: { orgId: string; userId: string; id: string }): Promise<DeleteRuleResult> {
  await assertPricingEnabled(args.orgId);
  const [existing] = await db
    .select({ isBuiltin: quotingPricingRules.isBuiltin })
    .from(quotingPricingRules)
    .where(and(eq(quotingPricingRules.id, args.id), eq(quotingPricingRules.orgId, args.orgId)));
  if (!existing) return "not_found";
  if (existing.isBuiltin) return "builtin";
  await db
    .delete(quotingPricingRules)
    .where(and(eq(quotingPricingRules.id, args.id), eq(quotingPricingRules.orgId, args.orgId)));
  await logAuditEvent({
    orgId: args.orgId,
    userId: args.userId,
    action: "quoting.pricing_rule.delete",
    entityType: "quoting_pricing_rule",
    entityId: args.id,
  });
  return "deleted";
}
