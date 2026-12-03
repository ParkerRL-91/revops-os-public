/**
 * Shared helpers for the deep pricing suite: rule and line builders, a seeded generator, and the
 * checked-evaluation helpers `priceChecked` / `evaluateChecked`.
 *
 * There is NO independent reference implementation here (the older JS engine was removed), so these
 * helpers prove nothing about correctness: that comes from each test's hand-computed expectations
 * and invariants. What each helper does prove, on every call, is exactly this:
 *   1. No input mutation: the rules/node and the context are snapshotted with structuredClone
 *      BEFORE the engine runs, the engine is then called on the ORIGINAL objects, and afterwards the
 *      originals must still be deep-equal (toStrictEqual) to the snapshots.
 *   2. Determinism: a second call on fresh clones of the snapshots must return a result equal to
 *      the first.
 * Both are asserted inside the helper (vitest `expect`), which returns the first call's result.
 */
import { expect } from "vitest";
import { evaluatePricing } from "../rules/pricing";
import { evaluate } from "../rules/evaluate";
import type { PricingResult, PricingRuleInput } from "../rules/types";

/**
 * Prices `ctx` with `rules` on the original objects, asserting the inputs are left unchanged and
 * that a re-run on fresh copies gives an equal result. Returns the result for the caller's
 * independent checks.
 */
export function priceChecked(rules: PricingRuleInput[], ctx: PricingCtx): PricingResult {
  const rulesBefore = structuredClone(rules);
  const ctxBefore = structuredClone(ctx);
  const result = evaluatePricing(rules, ctx as never);
  expect(rules, "evaluatePricing mutated its rules").toStrictEqual(rulesBefore);
  expect(ctx, "evaluatePricing mutated its context").toStrictEqual(ctxBefore);
  const rerun = evaluatePricing(structuredClone(rulesBefore), structuredClone(ctxBefore) as never);
  expect(rerun, "evaluatePricing is not deterministic").toEqual(result);
  return result;
}

/**
 * Evaluates a condition node on the original objects, asserting the result is a boolean, the
 * inputs are left unchanged, and a re-run on fresh copies gives the same match and trace.
 */
export function evaluateChecked(node: unknown, ctx: unknown): boolean {
  const nodeBefore = structuredClone(node);
  const ctxBefore = structuredClone(ctx);
  const { matched, trace } = evaluate(node as never, ctx as never, []);
  expect(typeof matched, "evaluate must return a boolean match").toBe("boolean");
  expect(node, "evaluate mutated its rule node").toStrictEqual(nodeBefore);
  expect(ctx, "evaluate mutated its context").toStrictEqual(ctxBefore);
  const rerun = evaluate(structuredClone(nodeBefore) as never, structuredClone(ctxBefore) as never, []);
  expect(rerun, "evaluate is not deterministic").toEqual({ matched, trace });
  return matched;
}

// ── Builders ──────────────────────────────────────────────────────────────────

export type Money = Record<string, number>;

export interface PricingLine {
  lineItemId: string;
  sku: string;
  name?: string;
  productId?: string;
  quantity: number;
  listUnitPrice: number;
  recurringBillingPeriod?: string | null;
  amount?: number;
}

export interface PricingCtx {
  deal: Record<string, unknown>;
  company: Record<string, unknown>;
  lineItems: PricingLine[];
}

export function line(id: string, sku: string, quantity: number, listUnitPrice: number, extra: Partial<PricingLine> = {}): PricingLine {
  return { lineItemId: id, sku, name: sku, productId: `p-${sku}`, quantity, listUnitPrice, recurringBillingPeriod: null, ...extra };
}

export function ctxOf(currency: string, lineItems: PricingLine[], deal: Record<string, unknown> = {}): PricingCtx {
  return { deal: { currency, ...deal }, company: {}, lineItems };
}

export function rule(id: string, priority: number, appliesTo: Record<string, unknown>, action: Record<string, unknown>, when: unknown = null): PricingRuleInput {
  return { id, name: id, priority, active: true, rule_json: { schemaVersion: 1, when, appliesTo, action } as never };
}

/** Line amounts in integer cents, keyed by line id. */
export function centsById(result: PricingResult): Record<string, number> {
  return Object.fromEntries(result.lines.map((l) => [String(l.lineItemId), Math.round(l.computedAmount * 100)]));
}

export const toCents = (n: number): number => Math.round(n * 100);

/** Every ordering of `items` (Heap's algorithm, iterative). */
export function permutations<T>(items: T[]): T[][] {
  const a = [...items];
  const out: T[][] = [a.slice()];
  const c = new Array(a.length).fill(0);
  let i = 0;
  while (i < a.length) {
    if (c[i] < i) {
      const j = i % 2 === 0 ? 0 : c[i];
      [a[j], a[i]] = [a[i], a[j]];
      out.push(a.slice());
      c[i] += 1;
      i = 0;
    } else {
      c[i] = 0;
      i += 1;
    }
  }
  return out;
}

// ── Fake HubSpot deals (shared by the Postgres suites) ──

export interface FakeLine {
  id: string;
  sku: string;
  price: number;
  quantity: number;
  /** HubSpot's amount; price x quantity unless a HubSpot-side discount is set. */
  amount?: number;
  period?: string | null;
  /** HubSpot's hs_discount_percentage and flat per-unit `discount`; they lower HubSpot's amount. */
  discountPercent?: number;
  discountPerUnit?: number;
  /** optional HubSpot fields a pushed line carries; absent ones keep the older fake values. */
  name?: string;
  productId?: string;
  startDate?: string | null;
  currency?: string;
  /** `hs_recurring_billing_period` (e.g. P36M). */
  billingPeriod?: string | null;
  /** Forces the line's hs_tcv, to simulate HubSpot disagreeing with the quote. */
  hsTcvOverride?: number;
}

// Periods per year by HubSpot frequency, written out independently of term.ts.
const FAKE_PPY: Record<string, number> = { weekly: 52, biweekly: 26, monthly: 12, quarterly: 4, per_six_months: 2, annually: 1, per_two_years: 0.5, per_three_years: 1 / 3 };

/**
 * HubSpot's calculated line figures for a fake line: hs_tcv = amount x periods in the term,
 * hs_acv = amount x periods per year for a term of a year or more (else hs_tcv), hs_arr = amount x
 * periods per year; a one-time line counts its amount once. Term from P{n}M, else 12 months.
 */
export function hubspotTermFiguresOf(l: FakeLine): { hs_tcv: number; hs_acv: number; hs_arr: number } {
  const amount = hubspotAmountOf(l);
  const ppy = l.period ? FAKE_PPY[l.period] : undefined;
  if (!ppy) return { hs_tcv: l.hsTcvOverride ?? amount, hs_acv: amount, hs_arr: 0 };
  const months = Number(/^P(\d+)M$/.exec(l.billingPeriod ?? "")?.[1] ?? 12);
  const r = (n: number) => Math.round(n * 100) / 100;
  const tcv = r((amount * months * ppy) / 12);
  return { hs_tcv: l.hsTcvOverride ?? tcv, hs_acv: months >= 12 ? r(amount * ppy) : tcv, hs_arr: r(amount * ppy) };
}

/** HubSpot's amount for a fake line, written out independently of the code under test. */
export function hubspotAmountOf(l: FakeLine): number {
  if (l.amount !== undefined) return l.amount;
  const gross = l.price * l.quantity;
  const net = gross - (gross * (l.discountPercent ?? 0)) / 100 - (l.discountPerUnit ?? 0) * l.quantity;
  return Math.round(Math.max(net, 0) * 100) / 100;
}

export interface FakeDeal {
  owner: string;
  name: string;
  currency: string;
  lines: FakeLine[];
  props?: Record<string, string>;
  /** The deal carries HubSpot's derived amount and hs_tcv / hs_acv (sums of its lines). */
  deriveTotals?: boolean;
}

export function lines(prefix: string, specs: Array<[string, number, number, number?]>): FakeLine[] {
  return specs.map(([sku, price, quantity, amount], i) => ({ id: `${prefix}-${i + 1}`, sku, price, quantity, amount }));
}

/** A pricing-rule document scoped to one deal, so scenarios sharing an org never price each other's deals. */
export function dealRule(dealId: string, appliesTo: unknown, action: unknown) {
  return { schemaVersion: 1, when: { op: "EQ", source: "deal", property: "hs_object_id", value: dealId }, appliesTo, action };
}

// ── Seeded generator ─────────────────────────────────────────────────────────

/** mulberry32: a small deterministic PRNG so a failing fuzz case reproduces from its seed. */
export function seeded(seed: number) {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)],
    chance: (p: number) => next() < p,
    /** A money value with 0 to 3 decimals, so sub-cent rates are exercised. */
    money: (max: number) => Math.round(next() * max * 1000) / 1000,
  };
}
