/**
 * Property-based fuzz: seeded random rule sets (every action, tier mode, selector, currency
 * mix and nested condition) over random line items. There is no reference engine to compare
 * against, so each case is checked against invariants read off rules/pricing.ts (see checkEngine),
 * plus priceChecked's no-mutation and determinism checks, an ordering check, and the money boundary
 * (priceDeal + the rendered line items). A failure names its seed, so
 * `FUZZ_SEED=<seed> npx vitest run src/lib/quoting/deep/fuzz.test.ts` reproduces it alone.
 */
import { describe, expect, it } from "vitest";
import { evaluate } from "../rules/evaluate";
import { evaluatePricing } from "../rules/pricing";
import { applyPricingToLineItems, priceDeal, type DealPricingInput } from "../pricing";
import type { PricingResult, PricingRuleInput } from "../rules/types";
import type { QuotingLineItem } from "../types";
import { ctxOf, line, priceChecked, rule, seeded, toCents, type PricingCtx, type PricingLine } from "./support";

const CURRENCIES = ["USD", "GBP", "AUD", "EUR"] as const;
const SKUS = ["Seat-Pro-100", "Seat-Pro-USER", "Seat-Basic", "SRV-IMPL", "SRV-TRAIN", "HOST", "ADDON-X", "seat-lower"];
const PERIODS = [null, null, "annually", "monthly", "quarterly"];
const CASES = 1500;

type Gen = ReturnType<typeof seeded>;

function money(g: Gen, max: number, positive: boolean): Record<string, number> {
  const out: Record<string, number> = {};
  for (const c of CURRENCIES) if (g.chance(0.75)) out[c] = positive ? Math.max(0.01, g.money(max)) : g.money(max);
  if (Object.keys(out).length === 0) out[g.pick(CURRENCIES)] = positive ? Math.max(0.01, g.money(max)) : g.money(max);
  return out;
}

function selector(g: Gen): Record<string, unknown> {
  switch (g.int(0, 3)) {
    case 0:
      return { all: true };
    case 1:
      return { productIds: Array.from({ length: g.int(1, 3) }, () => `p-${g.pick(SKUS)}`) };
    case 2:
      return { skus: Array.from({ length: g.int(1, 3) }, () => g.pick(SKUS)) };
    default:
      return { skuPrefix: g.pick(["Seat-", "Seat-Pro", "SRV-", "H", "seat"]) };
  }
}

function tiers(g: Gen, block: boolean) {
  const n = g.int(1, 4);
  let bound = 0;
  return Array.from({ length: n }, (_, i) => {
    bound += g.int(1, 50);
    const upTo = i === n - 1 ? null : bound;
    return block ? { upTo, flatPrice: money(g, 2000, false), blockSize: g.int(1, 25) } : { upTo, unitPrice: money(g, 300, false) };
  });
}

function action(g: Gen): Record<string, unknown> {
  switch (g.int(0, 7)) {
    case 0:
      return { type: "flat", flatPrice: money(g, 20000, false) };
    case 1:
      return { type: "perUnit", unitPrice: money(g, 500, false) };
    case 2:
      return { type: "tiered", mode: "graduated", tiers: tiers(g, false) };
    case 3:
      return { type: "tiered", mode: "volume", tiers: tiers(g, false) };
    case 4:
      return { type: "tiered", mode: "block", tiers: tiers(g, true) };
    case 5:
      return { type: "discount", percent: g.pick([0, 5, 10, 12.5, 33.3, 50, 99.9, 100]) };
    case 6:
      return { type: "discount", amount: money(g, 2000, true) };
    default:
      return { type: "minimum", scope: g.chance(0.5) ? "line" : "total", amount: money(g, 30000, true) };
  }
}

function leaf(g: Gen): Record<string, unknown> {
  switch (g.int(0, 6)) {
    case 0:
      return { op: "EQ", source: "deal", property: "dealtype", value: g.pick(["newbusiness", "renewal"]) };
    case 1:
      return { op: g.pick(["GT", "GTE", "LT", "LTE"]), source: "deal", property: "amount", value: g.int(0, 100000) };
    case 2:
      return { op: "CONTAINS", source: "deal", property: "closedate", value: g.pick(["2026", "2026-03"]) };
    case 3:
      return { op: "HAS", source: "deal", property: "pricing_confirmed" };
    case 4:
      return { op: "SKU_PREFIX", prefix: g.pick(["Seat-", "SRV-"]) };
    case 5:
      return { op: "HAS_RECURRING" };
    default:
      return { op: "TOTAL_GT", value: g.int(0, 50000) };
  }
}

function condition(g: Gen, depth = 0): Record<string, unknown> {
  if (depth >= 2 || g.chance(0.45)) return g.chance(0.2) ? { op: "NOT", child: leaf(g) } : leaf(g);
  const node = { op: g.pick(["ALL", "ANY"]), children: Array.from({ length: g.int(1, 3) }, () => condition(g, depth + 1)) };
  return g.chance(0.2) ? { op: "NOT", child: node } : node;
}

function makeCase(seed: number): { rules: PricingRuleInput[]; ctx: PricingCtx; currency: string } {
  const g = seeded(seed);
  const currency = g.chance(0.1) ? "JPY" : g.pick(CURRENCIES);
  const lineItems: PricingLine[] = Array.from({ length: g.int(1, g.chance(0.15) ? 60 : 8) }, (_, i) => {
    const sku = g.pick(SKUS);
    const quantity = g.chance(0.05) ? 0 : g.chance(0.1) ? g.int(1, 20) + 0.5 : g.chance(0.05) ? g.int(1000, 1_000_000) : g.int(1, 120);
    return line(`L${i}`, sku, quantity, g.money(3000), { recurringBillingPeriod: g.pick(PERIODS) });
  });
  const rules = Array.from({ length: g.int(1, 8) }, (_, i) => {
    const r = rule(`r${i}`, g.int(0, 5), selector(g), action(g), g.chance(0.35) ? condition(g) : null);
    if (g.chance(0.1)) r.active = false;
    return r;
  });
  const deal = {
    dealtype: g.pick(["newbusiness", "renewal", undefined]),
    amount: g.chance(0.8) ? String(g.int(0, 100000)) : undefined,
    closedate: g.pick(["2026-03-31", "2027-01-15T10:00:00Z", undefined]),
    pricing_confirmed: g.pick(["true", "false", "", undefined]),
  };
  return { rules, ctx: ctxOf(currency, lineItems, deal), currency };
}

const firstSeed = Number(process.env.FUZZ_SEED ?? 0) || 0;
const seeds = process.env.FUZZ_SEED ? [firstSeed] : Array.from({ length: CASES }, (_, i) => 0x5eed + i);

/** The rules whose `when` matches this deal, in evaluation order. */
function firing(rules: PricingRuleInput[], ctx: PricingCtx) {
  return rules
    .map((r, index) => ({ r, index, doc: r.rule_json as unknown as { when: unknown; appliesTo: Record<string, unknown>; action: Record<string, unknown> } }))
    .filter(({ r, doc }) => r.active !== false && (doc.when === null || evaluate(doc.when as never, ctx as never, []).matched))
    .sort((a, b) => (a.r.priority ?? 0) - (b.r.priority ?? 0) || a.index - b.index);
}

function applies(appliesTo: Record<string, unknown>, li: PricingLine): boolean {
  if (appliesTo.all === true) return true;
  if (Array.isArray(appliesTo.productIds)) return appliesTo.productIds.map(String).includes(String(li.productId));
  if (Array.isArray(appliesTo.skus)) return appliesTo.skus.map(String).includes(String(li.sku));
  return typeof li.sku === "string" && li.sku.startsWith(String(appliesTo.skuPrefix));
}

const pctOff = (list: number, computed: number) => (list <= 0 ? 0 : Math.round(((list - computed) / list) * 100 * 100 + Number.EPSILON) / 100);

/** The engine returns integerCents / 100, so re-deriving the integer and dividing again reproduces the exact double. */
const isWholeCents = (dollars: number) => Number.isFinite(dollars) && Math.round(dollars * 100) / 100 === dollars;
/** pricing.ts roundHalfUp(listUnitCents x qty), the list line in cents (no listLineAmount in the fuzz). */
const listCentsOf = (li: PricingLine) => Math.floor(Math.floor(li.listUnitPrice * 100 + 0.5 + 1e-9) * li.quantity + 0.5 + 1e-9);

/**
 * Engine invariants, each read off rules/pricing.ts evaluatePricing:
 *   - every generated rule is valid (validatePricingRule), so errors is empty;
 *   - money is integer cents throughout (rule 5) -> every line amount and total is finite whole cents;
 *   - computedUnitPrice = computedCents / qty / 100, or 0 when qty is 0;
 *   - discountPercent per line is pctOff(list line cents, computed cents);
 *   - non-negative: validation forbids negative prices, percent is 0..100, an amount discount is
 *     Math.max(0, ...), and minimums only raise -> no amount is ever negative;
 *   - totals are the cent sums of their lines (minimum(total) adds exactly the apportioned shortfall);
 *   - a line no firing rule applies to is unmatched and untouched at list;
 *   - a line with an applicable percent discount or a currency-configured amount discount / minimum
 *     is matched (each sets matchedLine / _matched);
 *   - a line whose only applicable rules are discounts never ends above list: percent scales by
 *     (100 - p)/100 <= 1, amount subtracts, and the single half-up round of x <= integer list is <= list;
 *   - a quantity-0 line contributes 0: list is 0 x unit, perUnit/graduated/volume give rate x 0 and
 *     block ceil(0 / size) = 0 blocks. Engine-documented exceptions, excluded here: a flat price is
 *     "fixed, regardless of quantity"; minimum(line) floors any line; minimum(total) apportions its
 *     remainder onto the LAST line of its group (and splits equally when every weight is 0);
 *   - configured line floors and total floors are met.
 */
function checkEngine(seed: number, rules: PricingRuleInput[], ctx: PricingCtx, currency: string, result: PricingResult) {
  const at = `seed ${seed}`;
  const counts = { zeroQty: 0, discountOnly: 0, untouched: 0 };
  expect(result.errors, at).toEqual([]);
  expect(result.lines).toHaveLength(ctx.lineItems.length);
  for (const v of [result.totals.list, result.totals.computed, result.totals.discountAmount, ...Object.values(result.totals.recurringByPeriod)]) {
    expect(isWholeCents(v), `${at} total ${v} is whole cents`).toBe(true);
  }
  const fired = firing(rules, ctx);
  result.lines.forEach((l, i) => {
    const li = ctx.lineItems[i];
    const lat = `${at} line ${li.lineItemId}`;
    expect(l.lineItemId, lat).toBe(li.lineItemId);
    expect(isWholeCents(l.computedAmount), `${lat} amount ${l.computedAmount} is whole cents`).toBe(true);
    const cents = toCents(l.computedAmount);
    const list = listCentsOf(li);
    if (li.quantity > 0) expect(l.computedUnitPrice, lat).toBeCloseTo(cents / li.quantity / 100, 9);
    else expect(l.computedUnitPrice, lat).toBe(0);
    expect(l.discountPercent, lat).toBe(pctOff(list, cents));

    const mine = fired.filter(({ doc }) => applies(doc.appliesTo, li));
    const configured = (m: unknown) => typeof (m as Record<string, number> | undefined)?.[currency] === "number";
    if (mine.length === 0) {
      counts.untouched += 1;
      expect(result.unmatchedLines, `${lat} no rule applies`).toContain(li.lineItemId);
      expect(cents, `${lat} untouched`).toBe(list);
    }
    const forcesMatch = mine.some(({ doc }) =>
      (doc.action.type === "discount" && (doc.action.percent !== undefined || configured(doc.action.amount))) ||
      (doc.action.type === "minimum" && configured(doc.action.amount))
    );
    if (forcesMatch) expect(result.unmatchedLines, `${lat} matched`).not.toContain(li.lineItemId);
    if (mine.length > 0 && mine.every(({ doc }) => doc.action.type === "discount")) {
      counts.discountOnly += 1;
      expect(cents, `${lat} discounts never raise a line`).toBeLessThanOrEqual(list);
    }
    if (li.quantity === 0 && !mine.some(({ doc }) => doc.action.type === "flat" || doc.action.type === "minimum")) {
      counts.zeroQty += 1;
      expect(cents, `${lat} quantity 0`).toBe(0);
    }
  });
  // Non-negative.
  expect(result.totals.computed, at).toBeGreaterThanOrEqual(0);
  for (const l of result.lines) expect(l.computedAmount, `${at} ${l.lineItemId}`).toBeGreaterThanOrEqual(0);
  // Totals are the cent sums of their lines; the discount figures follow from them.
  const listCents = ctx.lineItems.reduce((s, li) => s + listCentsOf(li), 0);
  const computedCents = result.lines.reduce((s, l) => s + toCents(l.computedAmount), 0);
  expect(toCents(result.totals.list), at).toBe(listCents);
  expect(toCents(result.totals.computed), at).toBe(computedCents);
  expect(toCents(result.totals.discountAmount), at).toBe(listCents - computedCents);
  expect(result.totals.discountPercent, at).toBe(pctOff(listCents, computedCents));
  const recurring = Object.values(result.totals.recurringByPeriod).reduce((s, v) => s + toCents(v), 0);
  const recurringLines = result.lines.filter((_, i) => ctx.lineItems[i].recurringBillingPeriod).reduce((s, l) => s + toCents(l.computedAmount), 0);
  expect(recurring, at).toBe(recurringLines);
  // An unmatched line is untouched.
  for (const id of result.unmatchedLines) {
    const i = result.lines.findIndex((l) => l.lineItemId === id);
    const li = ctx.lineItems[i];
    expect(toCents(result.lines[i].computedAmount), `${at} unmatched ${id}`).toBe(listCentsOf(li));
  }
  // Minimums are respected: every configured line floor on its lines, every configured total floor on its group.
  for (const { r, doc } of firing(rules, ctx)) {
    if (doc.action.type !== "minimum") continue;
    const floor = (doc.action.amount as Record<string, number>)[currency];
    if (floor === undefined) continue;
    const idx = ctx.lineItems.map((li, i) => (applies(doc.appliesTo, li) ? i : -1)).filter((i) => i >= 0);
    if (doc.action.scope === "line") {
      for (const i of idx) expect(toCents(result.lines[i].computedAmount), `${at} line floor ${r.id} on ${i}`).toBeGreaterThanOrEqual(Math.round(floor * 100));
    } else if (idx.length > 0) {
      const group = idx.reduce((s, i) => s + toCents(result.lines[i].computedAmount), 0);
      expect(group, `${at} total floor ${r.id}`).toBeGreaterThanOrEqual(Math.round(floor * 100));
    }
  }
  return counts;
}

function boundary(seed: number, rules: PricingRuleInput[], ctx: PricingCtx, currency: string) {
  const at = `seed ${seed} (money boundary)`;
  const items: QuotingLineItem[] = ctx.lineItems.map((li) => ({
    id: li.lineItemId,
    sku: li.sku,
    name: li.sku,
    productId: li.productId ?? "",
    price: li.listUnitPrice,
    quantity: li.quantity,
    amount: Math.round(li.listUnitPrice * li.quantity * 100) / 100,
    recurringBillingPeriod: li.recurringBillingPeriod ?? null,
  }));
  const input: DealPricingInput = {
    currency,
    deal: ctx.deal,
    company: {},
    lineItems: ctx.lineItems.map((li) => ({ ...li, name: li.sku, productId: li.productId ?? "", recurringBillingPeriod: li.recurringBillingPeriod ?? null })),
    currentPriceById: new Map(ctx.lineItems.map((li) => [li.lineItemId, li.listUnitPrice])),
    currentAmountById: new Map(items.map((i) => [i.id!, i.amount])),
  };
  const pricing = priceDeal("D", input, rules, []);
  const quoted = applyPricingToLineItems(items, pricing);
  // The preview total is the document total, line by line.
  expect(toCents(pricing.totals.computed), at).toBe(quoted.reduce((s, q) => s + toCents(q.amount), 0));
  quoted.forEach((q, i) => expect(toCents(q.amount), `${at} line ${i}`).toBe(toCents(pricing.lines[i].computedAmount)));
  for (const l of pricing.lines) expect(Math.round(l.computedUnitPrice * 100) / 100, at).toBe(l.computedUnitPrice);
  // Minimums survive rounding on every line reprice can write (a positive quantity).
  for (const { r, doc } of firing(rules, ctx)) {
    if (doc.action.type !== "minimum") continue;
    const floor = (doc.action.amount as Record<string, number>)[currency];
    if (floor === undefined) continue;
    const idx = ctx.lineItems.map((li, i) => (applies(doc.appliesTo, li) && li.quantity > 0 ? i : -1)).filter((i) => i >= 0);
    if (doc.action.scope === "line") {
      for (const i of idx) expect(toCents(quoted[i].amount), `${at} line floor ${r.id} on ${i}`).toBeGreaterThanOrEqual(Math.round(floor * 100));
    } else if (idx.length > 0 && idx.length === ctx.lineItems.filter((li) => applies(doc.appliesTo, li)).length) {
      const group = idx.reduce((s, i) => s + toCents(quoted[i].amount), 0);
      expect(group, `${at} total floor ${r.id}`).toBeGreaterThanOrEqual(Math.round(floor * 100));
    }
  }
}

describe(`pricing fuzz (${seeds.length} seeded cases)`, () => {
  it("is deterministic, and holds every engine and money-boundary invariant", () => {
    let lines = 0;
    let rulesSeen = 0;
    let zeroQtyChecked = 0;
    let discountOnlyChecked = 0;
    let untouchedChecked = 0;
    for (const seed of seeds) {
      const { rules, ctx, currency } = makeCase(seed);
      // priceChecked asserts the inputs are not mutated and a re-run on fresh copies is equal.
      const result = priceChecked(rules, ctx);
      // With distinct priorities, the order rules are listed in does not matter.
      const distinct = rules.map((r, i) => ({ ...r, priority: i }));
      expect(evaluatePricing([...distinct].reverse(), ctx as never), `seed ${seed} order`).toEqual(evaluatePricing(distinct, ctx as never));
      const c = checkEngine(seed, rules, ctx, currency, result);
      zeroQtyChecked += c.zeroQty;
      discountOnlyChecked += c.discountOnly;
      untouchedChecked += c.untouched;
      boundary(seed, rules, ctx, currency);
      lines += ctx.lineItems.length;
      rulesSeen += rules.length;
    }
    if (!process.env.FUZZ_SEED) {
      expect(lines).toBeGreaterThan(5000);
      expect(rulesSeen).toBeGreaterThan(5000);
      // The conditional invariants below must actually be exercised, not vacuously true.
      expect(zeroQtyChecked).toBeGreaterThan(50);
      expect(discountOnlyChecked).toBeGreaterThan(200);
      expect(untouchedChecked).toBeGreaterThan(200);
    }
  });
});
