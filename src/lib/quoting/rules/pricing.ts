/* eslint-disable @typescript-eslint/no-explicit-any -- loosely typed core; public signatures are typed in ./types */
/**
 * Pricing-rule validation — pure TypeScript, zero dependencies.
 * Companion to evaluate.ts: that file validates + evaluates section rules; this
 * file validates pricing-rule documents (see pricing-schema.json). Price
 * COMPUTATION (evaluatePricing, below) builds on validatePricingRule.
 *
 * A pricing-rule document is the versioned envelope
 *   { schemaVersion: 1, when, appliesTo, action }:
 *     when      — null (always applies) or a section-rule node (grammar shared
 *                 with evaluate.ts; validation delegates to validate()).
 *     appliesTo — exactly one selector: { all:true } | { productIds } | { skus } | { skuPrefix }.
 *     action    — exactly one of: flat, perUnit, tiered (graduated|volume|block),
 *                 discount (percent XOR amount), minimum (line|total).
 *
 * Multi-currency: every monetary value is a currency-keyed Money object,
 * e.g. { "USD": 95.00, "GBP": 78.00 }. discount.percent is the one currency-neutral
 * money field. A currency with no entry is representable as absent ("not configured");
 * the fail-closed-on-missing-currency behavior is the evaluator's, not the validator's.
 */

import { validate as validateRuleNode } from './evaluate';
import type { PricingContext, PricingResult, PricingRuleInput, ValidateResult } from './types';

export const SCHEMA_VERSION = 1;

export const ACTION_TYPES = new Set(['flat', 'perUnit', 'tiered', 'discount', 'minimum']);
export const TIER_MODES = new Set(['graduated', 'volume', 'block']);
const APPLIES_TO_KEYS = ['all', 'productIds', 'skus', 'skuPrefix'];
export const MINIMUM_SCOPES = new Set(['line', 'total']);
const CURRENCY_CODE = /^[A-Z]{3}$/;

// The single, stable trace-reason token for the multi-currency fail-closed
// guarantee (see evaluatePricing header). Every place a rule declines to price
// because the deal currency is absent emits a trace line beginning with this
// token, so cards/popups and tests can key off one constant, never a prose string.
export const CURRENCY_NOT_CONFIGURED = 'currency_not_configured';

// Format the fail-closed trace line for a given money kind ('price', 'discount',
// 'minimum'). Keeps the reason token and phrasing identical across every action.
function currencyNotConfiguredTrace(kind: any, currency: any) {
  return `${CURRENCY_NOT_CONFIGURED}: no ${currency} ${kind} configured; rule not applied`;
}

function isPlainObject(value: any) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

// A Money value is a non-empty object keyed by 3-letter ISO currency codes with
// finite numeric amounts. `positive` requires > 0 (discount/minimum amounts);
// otherwise >= 0 is allowed (a configured price may legitimately be zero).
function validateMoney(value: any, path: any, errors: any, { positive = false } = {}) {
  if (!isPlainObject(value)) {
    errors.push(`${path}: must be a currency-keyed object like { "USD": 95.0, "GBP": 78.0 }`);
    return;
  }
  const codes = Object.keys(value);
  if (codes.length === 0) {
    errors.push(`${path}: requires at least one currency entry`);
    return;
  }
  for (const code of codes) {
    if (!CURRENCY_CODE.test(code)) {
      errors.push(`${path}: "${code}" is not a 3-letter ISO currency code`);
      continue;
    }
    const amount = value[code];
    if (typeof amount !== 'number' || !Number.isFinite(amount)) {
      errors.push(`${path}.${code}: must be a finite number`);
    } else if (positive ? amount <= 0 : amount < 0) {
      errors.push(`${path}.${code}: must be ${positive ? 'greater than 0' : '0 or greater'}`);
    }
  }
}

function validateAppliesTo(appliesTo: any, errors: any) {
  if (!isPlainObject(appliesTo)) {
    errors.push('appliesTo: requires exactly one of all, productIds, skus, skuPrefix');
    return;
  }
  const keys = Object.keys(appliesTo);
  const known = keys.filter((k) => APPLIES_TO_KEYS.includes(k));
  if (known.length !== 1 || known.length !== keys.length) {
    errors.push('appliesTo: requires exactly one of all, productIds, skus, skuPrefix');
    return;
  }
  switch (known[0]) {
    case 'all':
      if (appliesTo.all !== true) errors.push('appliesTo.all: must be true');
      break;
    case 'productIds':
      if (!Array.isArray(appliesTo.productIds) || appliesTo.productIds.length === 0) {
        errors.push('appliesTo.productIds: must be a non-empty array');
      }
      break;
    case 'skus':
      if (!Array.isArray(appliesTo.skus) || appliesTo.skus.length === 0) {
        errors.push('appliesTo.skus: must be a non-empty array');
      }
      break;
    case 'skuPrefix':
      if (typeof appliesTo.skuPrefix !== 'string' || !appliesTo.skuPrefix) {
        errors.push('appliesTo.skuPrefix: must be a non-empty string');
      }
      break;
  }
}

function validateTiers(action: any, errors: any) {
  if (!TIER_MODES.has(action.mode)) {
    errors.push('action.mode: tiered requires mode graduated, volume, or block');
  }
  if (!Array.isArray(action.tiers) || action.tiers.length === 0) {
    errors.push('action.tiers: must be a non-empty array');
    return;
  }
  const isBlock = action.mode === 'block';
  let prevUpTo = -Infinity;
  action.tiers.forEach((tier: any, i: any) => {
    const p = `action.tiers[${i}]`;
    if (!isPlainObject(tier)) {
      errors.push(`${p}: must be an object`);
      return;
    }
    const isLast = i === action.tiers.length - 1;
    if (isLast) {
      if (tier.upTo !== null) errors.push(`${p}.upTo: last tier must be null (unbounded)`);
    } else if (typeof tier.upTo !== 'number' || !Number.isFinite(tier.upTo)) {
      errors.push(`${p}.upTo: must be a finite number (only the last tier may be null)`);
    } else if (tier.upTo <= prevUpTo) {
      errors.push(`${p}.upTo: must be strictly greater than the previous tier`);
    } else {
      prevUpTo = tier.upTo;
    }
    if (isBlock) {
      validateMoney(tier.flatPrice, `${p}.flatPrice`, errors);
      if (typeof tier.blockSize !== 'number' || !Number.isFinite(tier.blockSize) || tier.blockSize <= 0) {
        errors.push(`${p}.blockSize: block pricing requires a positive blockSize`);
      }
    } else {
      validateMoney(tier.unitPrice, `${p}.unitPrice`, errors);
    }
  });
}

function validateAction(action: any, errors: any) {
  if (!isPlainObject(action)) {
    errors.push('action: must be an object');
    return;
  }
  const type = action.type;
  if (typeof type !== 'string' || !type) {
    errors.push('action: missing required field "type"');
    return;
  }
  if (!ACTION_TYPES.has(type)) {
    errors.push(`action.type: unknown type "${type}"`);
    return;
  }
  switch (type) {
    case 'flat':
      validateMoney(action.flatPrice, 'action.flatPrice', errors);
      break;
    case 'perUnit':
      validateMoney(action.unitPrice, 'action.unitPrice', errors);
      break;
    case 'tiered':
      validateTiers(action, errors);
      break;
    case 'discount': {
      const hasPercent = action.percent !== undefined;
      const hasAmount = action.amount !== undefined;
      if (hasPercent === hasAmount) {
        errors.push('action: discount requires exactly one of "percent" or "amount"');
      } else if (hasPercent) {
        if (typeof action.percent !== 'number' || !Number.isFinite(action.percent) || action.percent < 0 || action.percent > 100) {
          errors.push('action.percent: must be a number between 0 and 100');
        }
      } else {
        validateMoney(action.amount, 'action.amount', errors, { positive: true });
      }
      break;
    }
    case 'minimum':
      validateMoney(action.amount, 'action.amount', errors, { positive: true });
      if (!MINIMUM_SCOPES.has(action.scope)) {
        errors.push('action.scope: minimum requires scope "line" or "total"');
      }
      break;
  }
}

import { evaluate } from './evaluate';

/**
 * Structural validation of a pricing-rule document. Accepts the object form or a
 * JSON string of it. Returns { valid, errors: string[] }; every error names the
 * failing field. Fails closed: any malformed part makes the whole rule invalid.
 */
export function validatePricingRule(doc: unknown): ValidateResult {
  const errors = [];
  let parsed: any = doc;
  if (typeof doc === 'string') {
    try {
      parsed = JSON.parse(doc);
    } catch (err) {
      return { valid: false, errors: [`pricingRule: unparseable JSON string (${(err as Error).message})`] };
    }
  }
  if (!isPlainObject(parsed)) {
    return { valid: false, errors: ['pricingRule: must be an object'] };
  }

  if (!('schemaVersion' in parsed)) {
    errors.push('pricingRule: requires a "schemaVersion"');
  } else if (parsed.schemaVersion !== SCHEMA_VERSION) {
    errors.push(`pricingRule: unsupported schemaVersion ${JSON.stringify(parsed.schemaVersion)} (expected ${SCHEMA_VERSION})`);
  }

  // `when`: null (always applies) or a section-rule node — delegate to the existing validator.
  if (parsed.when === undefined) {
    errors.push('pricingRule: requires a "when" (null to always apply, or a condition node)');
  } else if (parsed.when !== null) {
    const nodeResult = validateRuleNode(parsed.when);
    if (!nodeResult.valid) {
      for (const err of nodeResult.errors) errors.push(err.replace(/^rule/, 'when'));
    }
  }

  if (parsed.appliesTo === undefined) {
    errors.push('pricingRule: requires an "appliesTo"');
  } else {
    validateAppliesTo(parsed.appliesTo, errors);
  }

  if (parsed.action === undefined) {
    errors.push('pricingRule: requires an "action"');
  } else {
    validateAction(parsed.action, errors);
  }

  return { valid: errors.length === 0, errors };
}

// ---------------------------------------------------------------------------
// Pricing evaluator
// ---------------------------------------------------------------------------

/**
 * evaluatePricing(rules, context) — pure, deterministic price computation.
 *
 * Takes the active pricing rules plus a deal context and returns computed line
 * prices, quote totals, and a per-rule explanation trace. Sibling to
 * evaluateSections: no I/O, fails closed per rule, delegates `when` conditions
 * to evaluate() so the condition grammar is reused, never duplicated.
 *
 * Rule input shape (each may carry the pricing document inline, or under
 * `rule_json` as an object or JSON string):
 *   { id, name, priority, active, schemaVersion, when, appliesTo, action }
 *   - id       → appliedRules[].ruleId / errors[].ruleId (falls back to index)
 *   - priority → ascending; lower priority number runs first
 *   - active   → false excludes the rule entirely (like evaluateSections)
 *
 * Context shape (superset of evaluate()'s context):
 *   { deal: { currency, ... }, company, contact, quote,
 *     lineItems: [{ lineItemId, sku, name, productId, quantity,
 *                   listUnitPrice, recurringBillingPeriod }] }
 *   - deal.currency (default "USD") selects which key of each Money object is read.
 *
 * Determinism rules (each is tested in pricing.test.ts):
 *   1. Rules run in `priority` order (ascending; ties broken by input index).
 *   2. Per line, the FIRST matching price action (flat|perUnit|tiered) sets the
 *      base; later price actions are recorded in the trace as skipped.
 *   3. All matching `discount` actions then stack, in priority order — percent
 *      discounts multiply, amount discounts subtract (floored at 0).
 *   4. `minimum(line)` applies last per line; `minimum(total)` after all lines.
 *   5. Money is integer cents throughout; the line total is rounded half-up once
 *      after discounts, before the line floor.
 *
 * Currency fail-closed guarantee (a named, tested contract):
 *   deal.currency selects which key of each Money object is read. A matching
 *   rule whose action Money lacks that key is NOT applied — the engine never
 *   borrows another currency's number. The decline is recorded with the stable
 *   trace token CURRENCY_NOT_CONFIGURED ("currency_not_configured"); a line that
 *   no rule successfully prices stays UNMATCHED at list price. This holds per
 *   money field independently:
 *     - price actions (flat/perUnit/tiered): a missing key leaves the line's
 *       base at list and the line UNMATCHED.
 *     - discount.amount and minimum.amount are CURRENCY-SCOPED: a missing key
 *       makes that single action fail closed (the line keeps whatever earlier
 *       rules produced); the amount is never read from another currency.
 *     - discount.percent is CURRENCY-NEUTRAL: it carries no Money, so it applies
 *       for any deal currency (it scales whatever base is present).
 *   Every fail-closed trace line begins with the CURRENCY_NOT_CONFIGURED token,
 *   which downstream cards/popups key off. The engine stays pure;
 *   the UI decides how to surface the guardrail.
 *
 * flat: the v1 per-line interpretation assigns the fixed price to each matched
 * line as its line total (group-level distribution is deferred).
 *
 * Returns { lines, totals, unmatchedLines, errors } — see index/pricing .d.ts.
 * Two runs over identical inputs produce byte-identical output.
 */
export function evaluatePricing(rules: PricingRuleInput[], context: PricingContext): PricingResult {
  const ctx = context || {};
  const currency = String((ctx.deal && ctx.deal.currency) || ctx.currency || 'USD').toUpperCase();
  const errors: any[] = [];

  // Resolve firing rules once, in priority order, delegating `when` to evaluate().
  const firing: any[] = [];
  (Array.isArray(rules) ? rules : []).forEach((rule, index) => {
    const ruleId = rule && (rule.id != null ? rule.id : rule.rule_id) != null
      ? String(rule.id != null ? rule.id : rule.rule_id)
      : `rule[${index}]`;
    if (!rule || rule.active === false) return;
    const raw = rule.rule_json !== undefined ? rule.rule_json : rule;
    const { valid, errors: ruleErrors } = validatePricingRule(raw);
    if (!valid) {
      errors.push({ ruleId, message: ruleErrors.join('; ') });
      return;
    }
    let doc;
    let matched;
    let whenTrace: any[] = [];
    try {
      doc = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (doc.when === null || doc.when === undefined) {
        matched = true;
      } else {
        const res = evaluate(doc.when, ctx, []);
        matched = res.matched;
        whenTrace = res.trace.map((t) => `when: ${t}`);
      }
    } catch (err) {
      errors.push({ ruleId, message: (err as Error).message });
      return;
    }
    if (!matched) return;
    firing.push({
      ruleId,
      name: rule.name != null ? String(rule.name) : ruleId,
      priority: Number(rule.priority) || 0,
      index,
      appliesTo: doc.appliesTo,
      action: doc.action,
      whenTrace,
    });
  });
  firing.sort((a, b) => (a.priority - b.priority) || (a.index - b.index));

  const lines: any[] = [];
  const recurringByPeriodCents: Record<string, number> = {};
  let listTotalCents = 0;
  let computedTotalCents = 0;

  (ctx.lineItems || []).forEach((li: any, i: any) => {
    const lineItemId = li.lineItemId != null ? li.lineItemId : (li.id != null ? li.id : i);
    const quantity = li.quantity == null ? 1 : Number(li.quantity);
    const qty = Number.isFinite(quantity) ? quantity : 0;
    const listUnitCents = listUnitCentsOf(li);
    const listLineCents =
      typeof li.listLineAmount === 'number' && Number.isFinite(li.listLineAmount)
        ? centsOf(li.listLineAmount)
        : roundHalfUp(listUnitCents * qty);
    listTotalCents += listLineCents;

    const applicable = firing.filter((f) => appliesToLine(f.appliesTo, li));
    const appliedRules = [];
    let baseCents = listLineCents; // default when no price rule fires
    let priceApplied = false;
    let matchedLine = false;

    // Phase A — first resolvable price action sets the base; later ones skipped.
    for (const f of applicable) {
      if (!isPriceAction(f.action)) continue;
      const trace = f.whenTrace.slice();
      if (priceApplied) {
        trace.push('price action skipped: line already priced by a higher-priority rule');
        appliedRules.push({ ruleId: f.ruleId, name: f.name, trace });
        continue;
      }
      const priced = computePrice(f.action, qty, currency);
      if (priced === null) {
        trace.push(currencyNotConfiguredTrace('price', currency));
        appliedRules.push({ ruleId: f.ruleId, name: f.name, trace });
        continue;
      }
      baseCents = priced.cents;
      priceApplied = true;
      matchedLine = true;
      trace.push(...priced.trace);
      const uplifted = upliftCents(priced.cents, qty, li.uplift);
      if (uplifted) {
        baseCents = uplifted.cents;
        trace.push(uplifted.trace);
      }
      appliedRules.push({ ruleId: f.ruleId, name: f.name, trace });
    }

    // Phase B — discounts stack in priority order (percent multiplies, amount subtracts).
    let amount = baseCents; // float cents through the discount stack
    for (const f of applicable) {
      if (f.action.type !== 'discount') continue;
      const trace = f.whenTrace.slice();
      const before = amount;
      if (f.action.percent !== undefined) {
        amount = before * (100 - f.action.percent) / 100;
        matchedLine = true;
        trace.push(`discount ${f.action.percent}%: ${d(before)} -> ${d(roundHalfUp(amount))}`);
      } else {
        const off = resolveMoney(f.action.amount, currency);
        if (off === null) {
          trace.push(currencyNotConfiguredTrace('discount', currency));
          appliedRules.push({ ruleId: f.ruleId, name: f.name, trace });
          continue;
        }
        amount = Math.max(0, before - off);
        matchedLine = true;
        trace.push(`discount ${d(off)} off: ${d(before)} -> ${d(amount)}`);
      }
      appliedRules.push({ ruleId: f.ruleId, name: f.name, trace });
    }

    // Rule 5 — round half-up once after the discount stack.
    let computedCents = roundHalfUp(amount);

    // Phase C — minimum(line) floors last, per line.
    for (const f of applicable) {
      if (f.action.type !== 'minimum' || f.action.scope !== 'line') continue;
      const trace = f.whenTrace.slice();
      const floor = resolveMoney(f.action.amount, currency);
      if (floor === null) {
        trace.push(currencyNotConfiguredTrace('minimum', currency));
        appliedRules.push({ ruleId: f.ruleId, name: f.name, trace });
        continue;
      }
      if (computedCents < floor) {
        trace.push(`minimum(line) ${d(floor)}: floored ${d(computedCents)} -> ${d(floor)}`);
        computedCents = floor;
      } else {
        trace.push(`minimum(line) ${d(floor)}: ${d(computedCents)} already above floor`);
      }
      matchedLine = true;
      appliedRules.push({ ruleId: f.ruleId, name: f.name, trace });
    }

    // A per-line floor from the caller (the price book's product minimum), same phase and
    // trace format as minimum(line), so a binding floor is recognized downstream.
    if (typeof li.floorAmount === 'number' && Number.isFinite(li.floorAmount) && qty > 0) {
      const floor = centsOf(li.floorAmount);
      const trace = [];
      if (computedCents < floor) {
        trace.push(`minimum(line) ${d(floor)}: floored ${d(computedCents)} -> ${d(floor)}`);
        computedCents = floor;
      } else {
        trace.push(`minimum(line) ${d(floor)}: ${d(computedCents)} already above floor`);
      }
      matchedLine = true;
      appliedRules.push({ ruleId: li.floorRuleId != null ? String(li.floorRuleId) : 'product-minimum', name: li.floorName != null ? String(li.floorName) : 'Product minimum', trace });
    }

    if (!matchedLine) computedCents = listLineCents; // unmatched: untouched
    computedTotalCents += computedCents;

    if (li.recurringBillingPeriod) {
      const period = String(li.recurringBillingPeriod);
      recurringByPeriodCents[period] = (recurringByPeriodCents[period] || 0) + computedCents;
    }

    lines.push({
      lineItemId,
      sku: li.sku,
      name: li.name,
      quantity: qty,
      listUnitPrice: listUnitCents / 100,
      computedUnitPrice: qty > 0 ? computedCents / qty / 100 : 0,
      computedAmount: computedCents / 100,
      discountPercent: pctOff(listLineCents, computedCents),
      appliedRules,
      _matched: matchedLine,
      _listLineCents: listLineCents,
    });
  });

  // Phase D — minimum(total) floors the summed group total, after all lines.
  // A minimum(total) floor is DISTRIBUTED ACROSS ITS LINES, not merely added to
  // the quote total. The top-up used to live only in `totals.computed`, leaving
  // every line unchanged — so repriceDeal saw no drift, wrote nothing, and the
  // deal stayed under the floor in HubSpot, while the exported PDF (which sums
  // line amounts) showed the un-floored total too. The admin dry-run meanwhile
  // reported "200.00 -> 500.00", so the only place an order minimum took effect
  // was the preview claiming it worked.
  //
  // Because the top-up now lands on the lines, a second floor over the same
  // group re-reads it from them: the binding floor is simply the highest, the
  // group is topped up once, and the order the rules fire in does not matter.
  for (const f of firing) {
    if (f.action.type !== 'minimum' || f.action.scope !== 'total') continue;
    const applicableIdx = lines
      .map((line, idx) => (appliesToLine(f.appliesTo, (ctx.lineItems || [])[idx]) ? idx : -1))
      .filter((idx) => idx >= 0);
    const applicableLines = applicableIdx.map((idx) => lines[idx]);
    const floor = resolveMoney(f.action.amount, currency);

    const lineCents = applicableLines.map((l) => Math.round(l.computedAmount * 100));
    const groupCents = lineCents.reduce((sum, c) => sum + c, 0);
    const shortfall = floor === null ? 0 : Math.max(0, floor - groupCents);
    const shares = apportion(shortfall, lineCents);

    applicableLines.forEach((line, k) => {
      const trace = f.whenTrace.slice();
      if (floor === null) {
        trace.push(currencyNotConfiguredTrace('minimum', currency));
      } else if (shortfall > 0) {
        const nextCents = lineCents[k] + shares[k];
        line.computedAmount = nextCents / 100;
        line.computedUnitPrice = line.quantity > 0 ? nextCents / line.quantity / 100 : 0;
        line.discountPercent = pctOff(line._listLineCents, nextCents);
        // Keep the recurring split in step with the amounts it is summed from.
        const li = (ctx.lineItems || [])[applicableIdx[k]];
        const period = li && li.recurringBillingPeriod;
        if (period) {
          const key = String(period);
          recurringByPeriodCents[key] = (recurringByPeriodCents[key] || 0) + shares[k];
        }
        trace.push(`minimum(total) ${d(floor)}: group total ${d(groupCents)} -> ${d(floor)} (+${d(shares[k])} on this line)`);
      } else {
        trace.push(`minimum(total) ${d(floor)}: group total ${d(groupCents)} already above floor`);
      }
      if (floor !== null) line._matched = true;
      line.appliedRules.push({ ruleId: f.ruleId, name: f.name, trace });
    });

    if (floor !== null && applicableLines.length > 0 && shortfall > 0) {
      computedTotalCents += shortfall;
    }
  }

  const unmatchedLines = lines.filter((l) => !l._matched).map((l) => l.lineItemId);
  for (const line of lines) {
    delete line._matched;
    delete line._listLineCents;
  }

  const recurringByPeriod: Record<string, number> = {};
  for (const period of Object.keys(recurringByPeriodCents)) {
    recurringByPeriod[period] = recurringByPeriodCents[period] / 100;
  }

  return {
    lines,
    totals: {
      list: listTotalCents / 100,
      computed: computedTotalCents / 100,
      discountAmount: (listTotalCents - computedTotalCents) / 100,
      discountPercent: pctOff(listTotalCents, computedTotalCents),
      recurringByPeriod,
    },
    unmatchedLines,
    errors,
  };
}

// -- evaluator helpers -------------------------------------------------------

// Half-up rounding to an integer, guarded against binary-float underestimation
// (e.g. 0.1*3 landing at 0.2999…). Amounts here are always >= 0.
function roundHalfUp(n: any) {
  return Math.floor(n + 0.5 + 1e-9);
}

// Dollars → integer cents, half-up.
function centsOf(dollars: any) {
  return roundHalfUp(dollars * 100);
}

// Integer cents → fixed 2-decimal dollar string for trace readability.
function d(cents: any) {
  return (cents / 100).toFixed(2);
}

// Percentage reduction from list to computed, 2 dp; 0 when list is 0.
function pctOff(listCents: any, computedCents: any) {
  if (listCents <= 0) return 0;
  return Math.round(((listCents - computedCents) / listCents) * 100 * 100 + Number.EPSILON) / 100;
}

// A line's list unit price in cents: prefer listUnitPrice, then unitPrice, then
// amount/quantity, else 0.
function listUnitCentsOf(li: any) {
  if (typeof li.listUnitPrice === 'number' && Number.isFinite(li.listUnitPrice)) return centsOf(li.listUnitPrice);
  if (typeof li.unitPrice === 'number' && Number.isFinite(li.unitPrice)) return centsOf(li.unitPrice);
  const qty = li.quantity == null ? 1 : Number(li.quantity);
  if (typeof li.amount === 'number' && Number.isFinite(li.amount) && qty > 0) return centsOf(li.amount / qty);
  return 0;
}

// Read one currency key off a Money object; null when that currency is absent.
function resolveMoney(money: any, currency: any) {
  if (!isPlainObject(money)) return null;
  const amount = money[currency];
  return typeof amount === 'number' && Number.isFinite(amount) ? centsOf(amount) : null;
}

// A per-unit RATE in cents, NOT rounded. Rounding a rate before multiplying it
// by quantity contradicts determinism rule 5 ("the line total is rounded
// half-up once") and destroys sub-cent pricing: a metered rate of $0.004
// rounded to 0 cents priced 100,000 units at $0.00, and repriceDeal wrote that
// back to HubSpot. Only the resulting line total is rounded.
function resolveRate(money: any, currency: any) {
  if (!isPlainObject(money)) return null;
  const amount = money[currency];
  return typeof amount === 'number' && Number.isFinite(amount) ? amount * 100 : null;
}

// Fractional cents → dollars for trace readability. Keeps enough places to show
// a sub-cent rate instead of printing it as 0.00.
function dRate(cents: any) {
  const dollars = cents / 100;
  if (Number.isInteger(cents)) return dollars.toFixed(2);
  return String(Number(dollars.toFixed(6)));
}

function isPriceAction(action: any) {
  return action.type === 'flat' || action.type === 'perUnit' || action.type === 'tiered';
}

function appliesToLine(appliesTo: any, li: any) {
  if (!li || !isPlainObject(appliesTo)) return false;
  if (appliesTo.all === true) return true;
  if (Array.isArray(appliesTo.productIds)) return appliesTo.productIds.map(String).includes(String(li.productId));
  if (Array.isArray(appliesTo.skus)) return appliesTo.skus.map(String).includes(String(li.sku));
  if (typeof appliesTo.skuPrefix === 'string') return typeof li.sku === 'string' && li.sku.startsWith(appliesTo.skuPrefix);
  return false;
}

// Compute a price action's line total in integer cents, plus trace lines.
// Returns null when the deal currency is not configured on any needed Money.
function computePrice(action: any, qty: any, currency: any) {
  const trace = [];
  let total;
  if (action.type === 'flat') {
    const cents = resolveMoney(action.flatPrice, currency);
    if (cents === null) return null;
    total = cents;
    trace.push(`flat: ${d(total)} (fixed, regardless of quantity)`);
  } else if (action.type === 'perUnit') {
    const rate = resolveRate(action.unitPrice, currency);
    if (rate === null) return null;
    total = roundHalfUp(rate * qty);
    trace.push(`perUnit: ${qty} @ ${dRate(rate)} = ${d(total)}`);
  } else {
    // tiered
    const tiers = action.tiers;
    if (action.mode === 'graduated') {
      let prev = 0;
      total = 0;
      const parts = [];
      for (const tier of tiers) {
        const bound = tier.upTo === null ? Infinity : tier.upTo;
        const width = Math.max(0, Math.min(qty, bound) - prev);
        if (width > 0) {
          const rate = resolveRate(tier.unitPrice, currency);
          if (rate === null) return null;
          // Accumulate exact and round once below, so banding a quantity does
          // not add a rounding step per band.
          total += rate * width;
          parts.push(`${width} @ ${dRate(rate)}`);
        }
        prev = bound;
      }
      total = roundHalfUp(total);
      trace.push(`graduated (${qty} units): ${parts.length ? parts.join(' + ') : '0'} = ${d(total)}`);
    } else if (action.mode === 'volume') {
      const tier = pickBracket(tiers, qty);
      const rate = resolveRate(tier.unitPrice, currency);
      if (rate === null) return null;
      total = roundHalfUp(rate * qty);
      const label = tier.upTo === null ? 'unbounded' : `up to ${tier.upTo}`;
      trace.push(`volume (${qty} units): ${qty} @ ${dRate(rate)} (bracket ${label}) = ${d(total)}`);
    } else {
      // block
      const tier = pickBracket(tiers, qty);
      const rate = resolveMoney(tier.flatPrice, currency);
      if (rate === null) return null;
      const blocks = tier.blockSize > 0 ? Math.ceil(qty / tier.blockSize) : 0;
      total = blocks * rate;
      trace.push(`block (${qty} units): ceil(${qty}/${tier.blockSize})=${blocks} blocks @ ${d(rate)} = ${d(total)}`);
    }
  }
  if (qty > 0) trace.push(`blended unit ${d(total / qty)}`);
  return { cents: total, trace };
}

// The unit is rounded to cents before it is multiplied out, as price-book bookListLine does, so the
// line equals what HubSpot computes from the unit price it stores.
function upliftCents(cents: any, qty: any, uplift: any) {
  if (!uplift || !(uplift.year > 0) || !(uplift.percent > 0) || !(qty > 0)) return null;
  const unit = roundHalfUp((cents / qty) * Math.pow(1 + uplift.percent / 100, uplift.year));
  const line = roundHalfUp(unit * qty);
  return { cents: line, trace: `uplift ${uplift.percent}% for year ${uplift.year + 1}: unit ${d(unit)} x ${qty} = ${d(line)}` };
}

// Splits an integer-cent amount across weighted buckets, pro rata, with the
// remainder on the last bucket so the parts sum EXACTLY to the whole. Buckets
// that are all zero (every line free) split it equally.
function apportion(totalCents: any, weightCents: any) {
  const n = weightCents.length;
  const shares = new Array(n).fill(0);
  if (n === 0 || totalCents <= 0) return shares;
  const sum = weightCents.reduce((acc: any, c: any) => acc + c, 0);
  if (sum <= 0) {
    const each = Math.floor(totalCents / n);
    shares.fill(each);
    shares[n - 1] += totalCents - each * n;
    return shares;
  }
  let allocated = 0;
  for (let i = 0; i < n - 1; i++) {
    shares[i] = Math.floor((totalCents * weightCents[i]) / sum);
    allocated += shares[i];
  }
  shares[n - 1] = totalCents - allocated;
  return shares;
}

// The first tier whose upTo bound contains qty; the (unbounded) last tier otherwise.
function pickBracket(tiers: any, qty: any) {
  for (const tier of tiers) {
    if (tier.upTo === null || qty <= tier.upTo) return tier;
  }
  return tiers[tiers.length - 1];
}

