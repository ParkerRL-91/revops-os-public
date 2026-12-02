/* eslint-disable @typescript-eslint/no-explicit-any -- loosely typed core; public signatures are typed in ./types */

import { test } from 'vitest';
import assert from 'node:assert/strict';
import { validatePricingRule, evaluatePricing, CURRENCY_NOT_CONFIGURED } from './pricing';

// Implements every case in pricing-validation-spec.md. The evaluator tests
// reuse these same cases; keep the two in lockstep with pricing-validation-spec.md.

function envelope(overrides?: any): any {
  return {
    schemaVersion: 1,
    when: null,
    appliesTo: { all: true },
    action: { type: 'discount', percent: 10 },
    ...overrides,
  };
}

function assertValid(doc: any) {
  assert.deepEqual(validatePricingRule(doc), { valid: true, errors: [] });
}

function assertError(doc: any, pattern: any) {
  const result = validatePricingRule(doc);
  assert.equal(result.valid, false);
  assert.ok(
    result.errors.some((e) => pattern.test(e)),
    `expected an error matching ${pattern}, got ${JSON.stringify(result.errors)}`
  );
}

// -- Valid cases -------------------------------------------------------------

test('V1 flat with multi-currency flatPrice', () => {
  assertValid(envelope({ action: { type: 'flat', flatPrice: { USD: 20000, GBP: 16000 } } }));
});

test('V2 perUnit with skuPrefix selector', () => {
  assertValid(envelope({ appliesTo: { skuPrefix: 'Seat-' }, action: { type: 'perUnit', unitPrice: { USD: 120, GBP: 95 } } }));
});

test('V3 tiered graduated, three tiers', () => {
  assertValid(envelope({
    action: {
      type: 'tiered', mode: 'graduated',
      tiers: [
        { upTo: 100, unitPrice: { USD: 95, GBP: 78 } },
        { upTo: 500, unitPrice: { USD: 78, GBP: 64 } },
        { upTo: null, unitPrice: { USD: 62, GBP: 50 } },
      ],
    },
  }));
});

test('V4 tiered volume, two tiers', () => {
  assertValid(envelope({
    action: {
      type: 'tiered', mode: 'volume',
      tiers: [
        { upTo: 50, unitPrice: { USD: 200 } },
        { upTo: null, unitPrice: { USD: 150 } },
      ],
    },
  }));
});

test('V5 tiered block, single tier', () => {
  assertValid(envelope({
    action: { type: 'tiered', mode: 'block', tiers: [{ upTo: null, flatPrice: { USD: 4500, GBP: 3600 }, blockSize: 250 }] },
  }));
});

test('V6 discount percent', () => {
  assertValid(envelope({ action: { type: 'discount', percent: 15 } }));
});

test('V7 discount amount', () => {
  assertValid(envelope({ action: { type: 'discount', amount: { USD: 2500, GBP: 2000 } } }));
});

test('V8 minimum total', () => {
  assertValid(envelope({ action: { type: 'minimum', amount: { USD: 12000, GBP: 9600 }, scope: 'total' } }));
});

test('V9 when is a real condition node', () => {
  assertValid(envelope({ when: { op: 'SKU_PREFIX', prefix: 'Seat-' }, action: { type: 'discount', percent: 10 } }));
});

test('V10 price of exactly 0 is allowed', () => {
  assertValid(envelope({ action: { type: 'flat', flatPrice: { USD: 0 } } }));
});

test('V11 single-currency Money is allowed', () => {
  assertValid(envelope({ action: { type: 'perUnit', unitPrice: { USD: 120 } } }));
});

test('V12 accepts a JSON string of a valid document', () => {
  assertValid(JSON.stringify(envelope({ action: { type: 'discount', percent: 20 } })));
});

// -- Invalid cases -----------------------------------------------------------

test('E1 missing schemaVersion', () => {
  const doc = envelope();
  delete doc.schemaVersion;
  assertError(doc, /requires a "schemaVersion"/);
});

test('E2 unsupported schemaVersion', () => {
  assertError(envelope({ schemaVersion: 2 }), /unsupported schemaVersion 2/);
});

test('E3 when omitted', () => {
  const doc = envelope();
  delete doc.when;
  assertError(doc, /requires a "when"/);
});

test('E4 when has an unknown node op', () => {
  assertError(envelope({ when: { op: 'AND', children: [{ op: 'HAS', property: 'x' }] } }), /when: unknown op "AND"/);
});

test('E5 when has an empty combinator', () => {
  assertError(envelope({ when: { op: 'ALL', children: [] } }), /when: ALL requires non-empty/);
});

test('E6 appliesTo omitted', () => {
  const doc = envelope();
  delete doc.appliesTo;
  assertError(doc, /requires an "appliesTo"/);
});

test('E7 appliesTo has no selector', () => {
  assertError(envelope({ appliesTo: {} }), /appliesTo: requires exactly one of/);
});

test('E8 appliesTo has two selectors', () => {
  assertError(envelope({ appliesTo: { all: true, skus: ['X'] } }), /appliesTo: requires exactly one of/);
});

test('E9 appliesTo.all not true', () => {
  assertError(envelope({ appliesTo: { all: false } }), /appliesTo\.all: must be true/);
});

test('E10 appliesTo.skus empty', () => {
  assertError(envelope({ appliesTo: { skus: [] } }), /appliesTo\.skus: must be a non-empty array/);
});

test('E11 appliesTo.skuPrefix empty', () => {
  assertError(envelope({ appliesTo: { skuPrefix: '' } }), /appliesTo\.skuPrefix: must be a non-empty string/);
});

test('E12 appliesTo.productIds empty', () => {
  assertError(envelope({ appliesTo: { productIds: [] } }), /appliesTo\.productIds: must be a non-empty array/);
});

test('E13 action omitted', () => {
  const doc = envelope();
  delete doc.action;
  assertError(doc, /requires an "action"/);
});

test('E14 unknown action type', () => {
  assertError(envelope({ action: { type: 'surcharge' } }), /action\.type: unknown type "surcharge"/);
});

test('E15 action missing type', () => {
  assertError(envelope({ action: {} }), /action: missing required field "type"/);
});

test('E16 flat missing flatPrice', () => {
  assertError(envelope({ action: { type: 'flat' } }), /action\.flatPrice: must be a currency-keyed object/);
});

test('E17 flat with scalar flatPrice', () => {
  assertError(envelope({ action: { type: 'flat', flatPrice: 20000 } }), /action\.flatPrice: must be a currency-keyed object/);
});

test('E18 flat with empty Money', () => {
  assertError(envelope({ action: { type: 'flat', flatPrice: {} } }), /action\.flatPrice: requires at least one currency entry/);
});

test('E19 flat with lowercase currency code', () => {
  assertError(envelope({ action: { type: 'flat', flatPrice: { usd: 100 } } }), /"usd" is not a 3-letter ISO currency code/);
});

test('E20 flat with non-numeric amount', () => {
  assertError(envelope({ action: { type: 'flat', flatPrice: { USD: 'free' } } }), /action\.flatPrice\.USD: must be a finite number/);
});

test('E21 flat with negative price', () => {
  assertError(envelope({ action: { type: 'flat', flatPrice: { USD: -5 } } }), /action\.flatPrice\.USD: must be 0 or greater/);
});

test('E22 perUnit missing unitPrice', () => {
  assertError(envelope({ action: { type: 'perUnit' } }), /action\.unitPrice: must be a currency-keyed object/);
});

test('E23 tiered with bogus mode', () => {
  assertError(envelope({ action: { type: 'tiered', mode: 'bogus', tiers: [{ upTo: null, unitPrice: { USD: 1 } }] } }), /action\.mode: tiered requires mode graduated, volume, or block/);
});

test('E24 tiered with empty tiers', () => {
  assertError(envelope({ action: { type: 'tiered', mode: 'graduated', tiers: [] } }), /action\.tiers: must be a non-empty array/);
});

test('E25 graduated tier missing unitPrice', () => {
  assertError(envelope({ action: { type: 'tiered', mode: 'graduated', tiers: [{ upTo: null }] } }), /action\.tiers\[0\]\.unitPrice: must be a currency-keyed object/);
});

test('E26 non-last tier upTo null', () => {
  assertError(envelope({ action: { type: 'tiered', mode: 'graduated', tiers: [{ upTo: null, unitPrice: { USD: 1 } }, { upTo: null, unitPrice: { USD: 2 } }] } }), /action\.tiers\[0\]\.upTo: must be a finite number \(only the last tier may be null\)/);
});

test('E27 last tier upTo not null', () => {
  assertError(envelope({ action: { type: 'tiered', mode: 'graduated', tiers: [{ upTo: 100, unitPrice: { USD: 1 } }, { upTo: 500, unitPrice: { USD: 2 } }] } }), /action\.tiers\[1\]\.upTo: last tier must be null/);
});

test('E28 upTo not strictly increasing', () => {
  assertError(envelope({ action: { type: 'tiered', mode: 'graduated', tiers: [{ upTo: 100, unitPrice: { USD: 1 } }, { upTo: 100, unitPrice: { USD: 2 } }, { upTo: null, unitPrice: { USD: 3 } }] } }), /action\.tiers\[1\]\.upTo: must be strictly greater than the previous tier/);
});

test('E29 block tier missing blockSize', () => {
  assertError(envelope({ action: { type: 'tiered', mode: 'block', tiers: [{ upTo: null, flatPrice: { USD: 4500 } }] } }), /action\.tiers\[0\]\.blockSize: block pricing requires a positive blockSize/);
});

test('E30 block tier blockSize zero', () => {
  assertError(envelope({ action: { type: 'tiered', mode: 'block', tiers: [{ upTo: null, flatPrice: { USD: 4500 }, blockSize: 0 }] } }), /action\.tiers\[0\]\.blockSize: block pricing requires a positive blockSize/);
});

test('E31 block tier missing flatPrice', () => {
  assertError(envelope({ action: { type: 'tiered', mode: 'block', tiers: [{ upTo: null, blockSize: 250 }] } }), /action\.tiers\[0\]\.flatPrice: must be a currency-keyed object/);
});

test('E32 discount with neither percent nor amount', () => {
  assertError(envelope({ action: { type: 'discount' } }), /discount requires exactly one of "percent" or "amount"/);
});

test('E33 discount with both percent and amount', () => {
  assertError(envelope({ action: { type: 'discount', percent: 10, amount: { USD: 5 } } }), /discount requires exactly one of "percent" or "amount"/);
});

test('E34 discount percent out of range', () => {
  assertError(envelope({ action: { type: 'discount', percent: 150 } }), /action\.percent: must be a number between 0 and 100/);
});

test('E35 discount amount not greater than 0', () => {
  assertError(envelope({ action: { type: 'discount', amount: { USD: 0 } } }), /action\.amount\.USD: must be greater than 0/);
});

test('E36 minimum missing scope', () => {
  assertError(envelope({ action: { type: 'minimum', amount: { USD: 12000 } } }), /action\.scope: minimum requires scope "line" or "total"/);
});

test('E37 minimum with bad scope', () => {
  assertError(envelope({ action: { type: 'minimum', amount: { USD: 12000 }, scope: 'deal' } }), /action\.scope: minimum requires scope "line" or "total"/);
});

test('E38 minimum amount not greater than 0', () => {
  assertError(envelope({ action: { type: 'minimum', amount: { USD: 0 }, scope: 'total' } }), /action\.amount\.USD: must be greater than 0/);
});

test('E39 unparseable JSON string', () => {
  assertError('{"schemaVersion":', /unparseable JSON/);
});

test('E40 non-object document', () => {
  assertError(42, /pricingRule: must be an object/);
});

test('multiple independent problems accumulate', () => {
  const doc = envelope({ action: { type: 'surcharge' } });
  delete doc.appliesTo;
  const result = validatePricingRule(doc);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((e) => /requires an "appliesTo"/.test(e)));
  assert.ok(result.errors.some((e) => /unknown type "surcharge"/.test(e)));
});

// ===========================================================================
// evaluatePricing — the evaluator
// ===========================================================================

function rule(props: any) {
  return { schemaVersion: 1, when: null, appliesTo: { all: true }, priority: 0, ...props };
}

function ctx(lineItems: any, currency = 'USD') {
  return { deal: { currency }, lineItems };
}

const GRAD_TIERS = [
  { upTo: 100, unitPrice: { USD: 95, GBP: 78 } },
  { upTo: 500, unitPrice: { USD: 78, GBP: 64 } },
  { upTo: null, unitPrice: { USD: 62, GBP: 50 } },
];

function findRule(line: any, ruleId: any) {
  return line.appliedRules.find((r: any) => r.ruleId === ruleId);
}
function traceText(line: any, ruleId: any) {
  return findRule(line, ruleId).trace.join(' | ');
}

// -- Action types ------------------------------------------------------------

test('flat action prices the matched line at the fixed price', () => {
  const r = evaluatePricing(
    [rule({ id: 'f', name: 'Flat', action: { type: 'flat', flatPrice: { USD: 20000 } } })],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: 5, listUnitPrice: 5000 }])
  );
  assert.equal(r.lines[0].computedAmount, 20000);
  assert.match(traceText(r.lines[0], 'f'), /flat: 20000\.00 \(fixed, regardless of quantity\)/);
});

test('perUnit action multiplies unit price by quantity', () => {
  const r = evaluatePricing(
    [rule({ id: 'u', name: 'PerUnit', action: { type: 'perUnit', unitPrice: { USD: 120 } } })],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: 10, listUnitPrice: 150 }])
  );
  assert.equal(r.lines[0].computedAmount, 1200);
  assert.equal(r.lines[0].computedUnitPrice, 120);
  assert.match(traceText(r.lines[0], 'u'), /perUnit: 10 @ 120\.00 = 1200\.00/);
});

test('discount percent reduces the line amount', () => {
  const r = evaluatePricing(
    [rule({ id: 'd', name: 'Disc', action: { type: 'discount', percent: 20 } })],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: 1, listUnitPrice: 100 }])
  );
  assert.equal(r.lines[0].computedAmount, 80);
  assert.equal(r.lines[0].discountPercent, 20);
});

test('discount amount subtracts a fixed sum, floored at zero', () => {
  const r = evaluatePricing(
    [rule({ id: 'd', name: 'Disc', action: { type: 'discount', amount: { USD: 250 } } })],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: 1, listUnitPrice: 100 }])
  );
  assert.equal(r.lines[0].computedAmount, 0);
});

test('minimum(line) floors a line below the minimum', () => {
  const r = evaluatePricing(
    [rule({ id: 'm', name: 'Floor', action: { type: 'minimum', amount: { USD: 50 }, scope: 'line' } })],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: 1, listUnitPrice: 10 }])
  );
  assert.equal(r.lines[0].computedAmount, 50);
  assert.match(traceText(r.lines[0], 'm'), /minimum\(line\) 50\.00: floored 10\.00 -> 50\.00/);
});

test('minimum(total) floors the summed group total after all lines', () => {
  const r = evaluatePricing(
    [rule({ id: 't', name: 'TotalFloor', action: { type: 'minimum', amount: { USD: 500 }, scope: 'total' } })],
    ctx([
      { lineItemId: 'L1', sku: 'A', quantity: 1, listUnitPrice: 100 },
      { lineItemId: 'L2', sku: 'B', quantity: 1, listUnitPrice: 100 },
    ])
  );
  assert.equal(r.totals.list, 200);
  assert.equal(r.totals.computed, 500);
  assert.deepEqual(r.unmatchedLines, []);
  // The floor is distributed ONTO the lines, not just added to the total. Left
  // on the total alone it reached nothing that writes or renders money: reprice
  // saw no drift and wrote nothing, and the PDF sums line amounts.
  assert.deepEqual(r.lines.map((l) => l.computedAmount), [250, 250]);
  assert.equal(r.lines.reduce((s, l) => s + l.computedAmount, 0), r.totals.computed);
  assert.match(traceText(r.lines[0], 't'), /minimum\(total\) 500\.00: group total 200\.00 -> 500\.00 \(\+150\.00 on this line\)/);
});

// -- Three tier modes at exact tier-edge quantities --------------------------

test('graduated worked example: 340 units = 28220.00, blended unit 83.00', () => {
  const r = evaluatePricing(
    [rule({ id: 'g', name: 'Graduated', action: { type: 'tiered', mode: 'graduated', tiers: GRAD_TIERS } })],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: 340, listUnitPrice: 100 }])
  );
  assert.equal(r.lines[0].computedAmount, 28220);
  assert.equal(r.lines[0].computedUnitPrice, 83);
  assert.match(traceText(r.lines[0], 'g'), /graduated \(340 units\): 100 @ 95\.00 \+ 240 @ 78\.00 = 28220\.00/);
  assert.match(traceText(r.lines[0], 'g'), /blended unit 83\.00/);
});

test('graduated at exact tier edges (100 and 500)', () => {
  const at100 = evaluatePricing(
    [rule({ id: 'g', name: 'G', action: { type: 'tiered', mode: 'graduated', tiers: GRAD_TIERS } })],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: 100, listUnitPrice: 100 }])
  );
  assert.equal(at100.lines[0].computedAmount, 9500); // 100 @ 95
  const at500 = evaluatePricing(
    [rule({ id: 'g', name: 'G', action: { type: 'tiered', mode: 'graduated', tiers: GRAD_TIERS } })],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: 500, listUnitPrice: 100 }])
  );
  assert.equal(at500.lines[0].computedAmount, 40700); // 100@95 + 400@78
});

test('volume worked example: 340 units lands in the 500 bracket = 26520.00', () => {
  const r = evaluatePricing(
    [rule({ id: 'v', name: 'Volume', action: { type: 'tiered', mode: 'volume', tiers: GRAD_TIERS } })],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: 340, listUnitPrice: 100 }])
  );
  assert.equal(r.lines[0].computedAmount, 26520);
  assert.match(traceText(r.lines[0], 'v'), /volume \(340 units\): 340 @ 78\.00 \(bracket up to 500\) = 26520\.00/);
});

test('volume at exact tier edges (100 and 500)', () => {
  const at100 = evaluatePricing(
    [rule({ id: 'v', name: 'V', action: { type: 'tiered', mode: 'volume', tiers: GRAD_TIERS } })],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: 100, listUnitPrice: 100 }])
  );
  assert.equal(at100.lines[0].computedAmount, 9500); // 100 @ 95 (upTo 100 bracket)
  const at500 = evaluatePricing(
    [rule({ id: 'v', name: 'V', action: { type: 'tiered', mode: 'volume', tiers: GRAD_TIERS } })],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: 500, listUnitPrice: 100 }])
  );
  assert.equal(at500.lines[0].computedAmount, 39000); // 500 @ 78 (upTo 500 bracket)
});

test('block worked example: qty 600 per 250 = 3 blocks = 13500.00, unit 22.50', () => {
  const r = evaluatePricing(
    [rule({ id: 'b', name: 'Block', action: { type: 'tiered', mode: 'block', tiers: [{ upTo: null, flatPrice: { USD: 4500 }, blockSize: 250 }] } })],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: 600, listUnitPrice: 100 }])
  );
  assert.equal(r.lines[0].computedAmount, 13500);
  assert.equal(r.lines[0].computedUnitPrice, 22.5);
  assert.match(traceText(r.lines[0], 'b'), /block \(600 units\): ceil\(600\/250\)=3 blocks @ 4500\.00 = 13500\.00/);
});

test('block at exact block-boundary quantities (250, 500)', () => {
  const b = (qty: any) => evaluatePricing(
    [rule({ id: 'b', name: 'B', action: { type: 'tiered', mode: 'block', tiers: [{ upTo: null, flatPrice: { USD: 4500 }, blockSize: 250 }] } })],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: qty, listUnitPrice: 100 }])
  ).lines[0].computedAmount;
  assert.equal(b(250), 4500); // exactly 1 block
  assert.equal(b(500), 9000); // exactly 2 blocks
});

test('single unbounded graduated tier prices every unit at that rate', () => {
  const r = evaluatePricing(
    [rule({ id: 'g', name: 'G', action: { type: 'tiered', mode: 'graduated', tiers: [{ upTo: null, unitPrice: { USD: 50 } }] } })],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: 7, listUnitPrice: 100 }])
  );
  assert.equal(r.lines[0].computedAmount, 350);
});

test('quantity 0 produces a zero line without dividing by zero', () => {
  const r = evaluatePricing(
    [rule({ id: 'g', name: 'G', action: { type: 'tiered', mode: 'graduated', tiers: GRAD_TIERS } })],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: 0, listUnitPrice: 100 }])
  );
  assert.equal(r.lines[0].computedAmount, 0);
  assert.equal(r.lines[0].computedUnitPrice, 0);
});

// -- Cent rounding (half-up) -------------------------------------------------

test('money conversion rounds half-up (0.125 -> 0.13)', () => {
  const r = evaluatePricing(
    [rule({ id: 'u', name: 'U', action: { type: 'perUnit', unitPrice: { USD: 0.125 } } })],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: 1, listUnitPrice: 1 }])
  );
  assert.equal(r.lines[0].computedAmount, 0.13);
});

test('line total rounds half-up after the discount stack (10.01 * 50% -> 5.01)', () => {
  const r = evaluatePricing(
    [
      rule({ id: 'u', name: 'U', priority: 1, action: { type: 'perUnit', unitPrice: { USD: 10.01 } } }),
      rule({ id: 'd', name: 'D', priority: 2, action: { type: 'discount', percent: 50 } }),
    ],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: 1, listUnitPrice: 20 }])
  );
  assert.equal(r.lines[0].computedAmount, 5.01); // 1001c * 0.5 = 500.5c -> 501c
});

// -- Worked example: graduated + stacking 15% discount -----------------------

test('graduated 340 + 15% discount = 23987.00, unit 70.55', () => {
  const r = evaluatePricing(
    [
      rule({ id: 'g', name: 'Graduated', priority: 1, action: { type: 'tiered', mode: 'graduated', tiers: GRAD_TIERS } }),
      rule({ id: 'd', name: 'Loyalty 15%', priority: 2, action: { type: 'discount', percent: 15 } }),
    ],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: 340, listUnitPrice: 100 }])
  );
  assert.equal(r.lines[0].computedAmount, 23987);
  assert.equal(r.lines[0].computedUnitPrice, 70.55);
  assert.match(traceText(r.lines[0], 'd'), /discount 15%: 28220\.00 -> 23987\.00/);
});

// -- Priority and stacking order ---------------------------------------------

test('first price action by priority wins; later price actions are skipped', () => {
  const r = evaluatePricing(
    [
      rule({ id: 'lo', name: 'Low priority', priority: 1, action: { type: 'perUnit', unitPrice: { USD: 100 } } }),
      rule({ id: 'hi', name: 'High priority', priority: 2, action: { type: 'perUnit', unitPrice: { USD: 80 } } }),
    ],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: 1, listUnitPrice: 120 }])
  );
  assert.equal(r.lines[0].computedAmount, 100); // priority-1 rule wins
  assert.match(traceText(r.lines[0], 'hi'), /price action skipped: line already priced by a higher-priority rule/);
});

test('discount stacking respects priority order (amount then percent differs from percent then amount)', () => {
  const amountFirst = evaluatePricing(
    [
      rule({ id: 'p', name: 'Base', priority: 1, action: { type: 'perUnit', unitPrice: { USD: 100 } } }),
      rule({ id: 'a', name: 'Amt', priority: 2, action: { type: 'discount', amount: { USD: 10 } } }),
      rule({ id: 'pct', name: 'Pct', priority: 3, action: { type: 'discount', percent: 10 } }),
    ],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: 1, listUnitPrice: 100 }])
  );
  assert.equal(amountFirst.lines[0].computedAmount, 81); // (100-10)*0.9

  const percentFirst = evaluatePricing(
    [
      rule({ id: 'p', name: 'Base', priority: 1, action: { type: 'perUnit', unitPrice: { USD: 100 } } }),
      rule({ id: 'pct', name: 'Pct', priority: 2, action: { type: 'discount', percent: 10 } }),
      rule({ id: 'a', name: 'Amt', priority: 3, action: { type: 'discount', amount: { USD: 10 } } }),
    ],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: 1, listUnitPrice: 100 }])
  );
  assert.equal(percentFirst.lines[0].computedAmount, 80); // 100*0.9 - 10
});

test('minimum(line) overrides a discounted line, applied last', () => {
  const r = evaluatePricing(
    [
      rule({ id: 'p', name: 'Base', priority: 1, action: { type: 'perUnit', unitPrice: { USD: 100 } } }),
      rule({ id: 'd', name: 'Deep discount', priority: 2, action: { type: 'discount', percent: 90 } }),
      rule({ id: 'm', name: 'Floor', priority: 3, action: { type: 'minimum', amount: { USD: 50 }, scope: 'line' } }),
    ],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: 1, listUnitPrice: 100 }])
  );
  assert.equal(r.lines[0].computedAmount, 50); // 100 -> 10 (discount) -> 50 (floor)
  assert.match(traceText(r.lines[0], 'm'), /floored 10\.00 -> 50\.00/);
});

// -- Fail-closed broken rules ------------------------------------------------

test('a broken rule fails closed and leaves other rules applying', () => {
  const r = evaluatePricing(
    [
      rule({ id: 'bad', name: 'Broken', priority: 1, action: { type: 'surcharge' } }),
      rule({ id: 'ok', name: 'Good', priority: 2, action: { type: 'discount', percent: 25 } }),
    ],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: 1, listUnitPrice: 100 }])
  );
  assert.equal(r.errors.length, 1);
  assert.equal(r.errors[0].ruleId, 'bad');
  assert.match(r.errors[0].message, /unknown type "surcharge"/);
  assert.equal(r.lines[0].computedAmount, 75); // the good discount still applied
});

// -- Unmatched lines ---------------------------------------------------------

test('a line no rule targets is left untouched and reported unmatched', () => {
  const r = evaluatePricing(
    [rule({ id: 'x', name: 'SkuX only', appliesTo: { skus: ['X'] }, action: { type: 'discount', percent: 50 } })],
    ctx([
      { lineItemId: 'L1', sku: 'X', quantity: 1, listUnitPrice: 100 },
      { lineItemId: 'L2', sku: 'Y', quantity: 2, listUnitPrice: 100 },
    ])
  );
  assert.deepEqual(r.unmatchedLines, ['L2']);
  assert.equal(r.lines[1].computedAmount, 200); // untouched: 2 @ list 100
  assert.equal(r.lines[1].computedUnitPrice, 100);
  assert.equal(r.lines[1].appliedRules.length, 0);
  // Totals still count the unmatched line.
  assert.equal(r.totals.list, 300);
  assert.equal(r.totals.computed, 250); // L1 discounted to 50 + L2 untouched 200
});

// -- Currency (fail closed on missing key) -----------------------------------

test('a rule with no entry for the deal currency leaves the line unmatched (no crash, no borrowed number)', () => {
  const r = evaluatePricing(
    [rule({ id: 'g', name: 'Graduated', action: { type: 'tiered', mode: 'graduated', tiers: GRAD_TIERS } })],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: 340, listUnitPrice: 100 }], 'EUR')
  );
  assert.deepEqual(r.unmatchedLines, ['L1']);
  assert.equal(r.lines[0].computedAmount, 34000); // list, untouched (100 * 340)
  assert.match(traceText(r.lines[0], 'g'), /currency_not_configured: no EUR price configured/);
});

test('the deal currency selects the right Money key (GBP graduated)', () => {
  const r = evaluatePricing(
    [rule({ id: 'g', name: 'Graduated', action: { type: 'tiered', mode: 'graduated', tiers: GRAD_TIERS } })],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: 340, listUnitPrice: 100 }], 'GBP')
  );
  // 100*78 + 240*64 = 7800 + 15360 = 23160
  assert.equal(r.lines[0].computedAmount, 23160);
});

// -- Totals, recurring, determinism ------------------------------------------

test('totals and recurringByPeriod aggregate correctly', () => {
  const r = evaluatePricing(
    [rule({ id: 'd', name: 'Disc', action: { type: 'discount', percent: 10 } })],
    ctx([
      { lineItemId: 'L1', sku: 'A', quantity: 1, listUnitPrice: 1000, recurringBillingPeriod: 'monthly' },
      { lineItemId: 'L2', sku: 'B', quantity: 2, listUnitPrice: 500, recurringBillingPeriod: 'monthly' },
      { lineItemId: 'L3', sku: 'C', quantity: 1, listUnitPrice: 2000 },
    ])
  );
  assert.equal(r.totals.list, 4000); // 1000 + 1000 + 2000
  assert.equal(r.totals.computed, 3600); // all -10%
  assert.equal(r.totals.discountAmount, 400);
  assert.equal(r.totals.discountPercent, 10);
  assert.equal(r.totals.recurringByPeriod.monthly, 1800); // (900 + 900)
  assert.equal(r.totals.recurringByPeriod.annually, undefined);
});

test('two runs over identical inputs produce byte-identical output', () => {
  const rules = [
    rule({ id: 'g', name: 'Graduated', priority: 1, action: { type: 'tiered', mode: 'graduated', tiers: GRAD_TIERS } }),
    rule({ id: 'd', name: 'Disc', priority: 2, action: { type: 'discount', percent: 15 } }),
    rule({ id: 'm', name: 'Floor', priority: 3, action: { type: 'minimum', amount: { USD: 1000 }, scope: 'line' } }),
  ];
  const context = ctx([
    { lineItemId: 'L1', sku: 'A', quantity: 340, listUnitPrice: 100 },
    { lineItemId: 'L2', sku: 'B', quantity: 7, listUnitPrice: 50 },
  ]);
  const a = JSON.stringify(evaluatePricing(rules, context));
  const b = JSON.stringify(evaluatePricing(rules, context));
  assert.equal(a, b);
});

test('when conditions gate a rule via the delegated evaluate() grammar', () => {
  const rules = [rule({ id: 'ent', name: 'Enterprise', when: { op: 'EQ', source: 'deal', property: 'tier', value: 'enterprise' }, action: { type: 'discount', percent: 20 } })];
  const applied = evaluatePricing(rules, { deal: { currency: 'USD', tier: 'enterprise' }, lineItems: [{ lineItemId: 'L1', sku: 'A', quantity: 1, listUnitPrice: 100 }] });
  assert.equal(applied.lines[0].computedAmount, 80);
  assert.match(traceText(applied.lines[0], 'ent'), /when: EQ\(deal\.tier/);

  const notApplied = evaluatePricing(rules, { deal: { currency: 'USD', tier: 'smb' }, lineItems: [{ lineItemId: 'L1', sku: 'A', quantity: 1, listUnitPrice: 100 }] });
  assert.deepEqual(notApplied.unmatchedLines, ['L1']);
  assert.equal(notApplied.lines[0].computedAmount, 100);
});

test('inactive rules are excluded entirely', () => {
  const r = evaluatePricing(
    [rule({ id: 'd', name: 'Disc', active: false, action: { type: 'discount', percent: 50 } })],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: 1, listUnitPrice: 100 }])
  );
  assert.deepEqual(r.unmatchedLines, ['L1']);
  assert.equal(r.lines[0].computedAmount, 100);
});

// ===========================================================================
// multi-currency: named fail-closed contract + currency semantics
// ===========================================================================

// The stable trace-reason token is exported as a named constant, not a prose
// string, so cards/popups and tests key off one identifier.
test('CURRENCY_NOT_CONFIGURED is the exported token used in fail-closed traces', () => {
  assert.equal(CURRENCY_NOT_CONFIGURED, 'currency_not_configured');
  const r = evaluatePricing(
    [rule({ id: 'g', name: 'Graduated', action: { type: 'tiered', mode: 'graduated', tiers: GRAD_TIERS } })],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: 340, listUnitPrice: 100 }], 'EUR')
  );
  assert.deepEqual(r.unmatchedLines, ['L1']);
  const line = r.lines[0];
  assert.ok(
    findRule(line, 'g').trace.some((t: any) => t.startsWith(`${CURRENCY_NOT_CONFIGURED}:`)),
    'a declined-for-currency trace line must begin with the CURRENCY_NOT_CONFIGURED token'
  );
});

// The SAME rule, priced from its own per-currency entries in two currencies.
test('same graduated rule prices from its own currency entries: USD 28220, GBP 23160', () => {
  const gradRule = rule({ id: 'g', name: 'Graduated', action: { type: 'tiered', mode: 'graduated', tiers: GRAD_TIERS } });
  const line = { lineItemId: 'L1', sku: 'A', quantity: 340, listUnitPrice: 100 };

  const usd = evaluatePricing([gradRule], ctx([line], 'USD'));
  assert.equal(usd.lines[0].computedAmount, 28220); // 100@95 + 240@78
  assert.deepEqual(usd.unmatchedLines, []);

  const gbp = evaluatePricing([gradRule], ctx([line], 'GBP'));
  assert.equal(gbp.lines[0].computedAmount, 23160); // 100@78 + 240@64
  assert.deepEqual(gbp.unmatchedLines, []);
});

// discount.percent carries no Money — it applies for any deal currency.
test('discount.percent is currency-neutral: identical result in USD and GBP', () => {
  const pctRule = rule({ id: 'd', name: 'Loyalty', action: { type: 'discount', percent: 20 } });
  const line = { lineItemId: 'L1', sku: 'A', quantity: 1, listUnitPrice: 100 };

  const usd = evaluatePricing([pctRule], ctx([line], 'USD'));
  const gbp = evaluatePricing([pctRule], ctx([line], 'GBP'));
  assert.equal(usd.lines[0].computedAmount, 80);
  assert.equal(gbp.lines[0].computedAmount, 80); // percent applies even with no GBP Money anywhere
  assert.deepEqual(gbp.unmatchedLines, []);
});

// discount.amount is currency-scoped: a missing deal-currency key fails that
// action closed; it never borrows the USD number.
test('discount.amount is currency-scoped: missing GBP key fails closed, never borrows USD', () => {
  const r = evaluatePricing(
    [
      rule({ id: 'p', name: 'Base', priority: 1, action: { type: 'perUnit', unitPrice: { USD: 100, GBP: 80 } } }),
      rule({ id: 'a', name: 'Amt', priority: 2, action: { type: 'discount', amount: { USD: 10 } } }),
    ],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: 1, listUnitPrice: 200 }], 'GBP')
  );
  assert.equal(r.lines[0].computedAmount, 80); // base 80 GBP; discount declined (not 70)
  assert.ok(findRule(r.lines[0], 'a').trace.some((t: any) => t.startsWith(`${CURRENCY_NOT_CONFIGURED}:`)));
});

// minimum.amount is currency-scoped the same way.
test('minimum.amount is currency-scoped: missing GBP key fails closed, never borrows USD', () => {
  const r = evaluatePricing(
    [
      rule({ id: 'p', name: 'Base', priority: 1, action: { type: 'perUnit', unitPrice: { USD: 100, GBP: 80 } } }),
      rule({ id: 'm', name: 'Floor', priority: 2, action: { type: 'minimum', amount: { USD: 200 }, scope: 'line' } }),
    ],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: 1, listUnitPrice: 200 }], 'GBP')
  );
  assert.equal(r.lines[0].computedAmount, 80); // base 80 GBP; floor declined (not 200)
  assert.ok(findRule(r.lines[0], 'm').trace.some((t: any) => t.startsWith(`${CURRENCY_NOT_CONFIGURED}:`)));
});

// minimum.amount floors from its own currency entry when configured.
test('minimum.amount floors from the GBP entry when that key is present', () => {
  const r = evaluatePricing(
    [
      rule({ id: 'p', name: 'Base', priority: 1, action: { type: 'perUnit', unitPrice: { USD: 100, GBP: 80 } } }),
      rule({ id: 'm', name: 'Floor', priority: 2, action: { type: 'minimum', amount: { USD: 200, GBP: 150 }, scope: 'line' } }),
    ],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: 1, listUnitPrice: 200 }], 'GBP')
  );
  assert.equal(r.lines[0].computedAmount, 150); // floored to the GBP minimum
  assert.match(traceText(r.lines[0], 'm'), /minimum\(line\) 150\.00: floored 80\.00 -> 150\.00/);
});

// -- Rounding precision and stacked floors -----------------------------------

test('perUnit keeps a sub-cent rate: only the line total is rounded', () => {
  // The rate used to be rounded to whole cents BEFORE the multiply, so $0.004
  // became 0 and 100,000 units priced at $0.00 — which repriceDeal then wrote
  // back to HubSpot. Determinism rule 5 says the line total is what rounds.
  const r = evaluatePricing(
    [rule({ id: 'm', name: 'Metered', action: { type: 'perUnit', unitPrice: { USD: 0.004 } } })],
    ctx([{ lineItemId: 'L1', sku: 'M', quantity: 100000, listUnitPrice: 1 }])
  );
  assert.equal(r.lines[0].computedAmount, 400);
  assert.match(traceText(r.lines[0], 'm'), /perUnit: 100000 @ 0\.004 = 400\.00/);
});

test('perUnit rounds the line total half-up, not the rate', () => {
  const r = evaluatePricing(
    [rule({ id: 'u', name: 'U', action: { type: 'perUnit', unitPrice: { USD: 0.005 } } })],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: 3, listUnitPrice: 1 }])
  );
  // 0.005 * 3 = 0.015 -> 1.5 cents -> 2 cents
  assert.equal(r.lines[0].computedAmount, 0.02);
});

test('graduated tiers round once overall, not once per band', () => {
  const r = evaluatePricing(
    [rule({
      id: 'g', name: 'Grad',
      action: { type: 'tiered', mode: 'graduated', tiers: [
        { upTo: 3, unitPrice: { USD: 0.004 } },
        { upTo: null, unitPrice: { USD: 0.004 } },
      ] },
    })],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: 6, listUnitPrice: 1 }])
  );
  assert.equal(r.lines[0].computedAmount, 0.02); // 6 * 0.004 = 0.024 -> 2 cents
});

test('volume tiers keep a sub-cent bracket rate', () => {
  const r = evaluatePricing(
    [rule({
      id: 'v', name: 'Vol',
      action: { type: 'tiered', mode: 'volume', tiers: [
        { upTo: 10, unitPrice: { USD: 1 } },
        { upTo: null, unitPrice: { USD: 0.004 } },
      ] },
    })],
    ctx([{ lineItemId: 'L1', sku: 'A', quantity: 100000, listUnitPrice: 1 }])
  );
  assert.equal(r.lines[0].computedAmount, 400);
});

test('two minimum(total) floors take the highest, they do not stack', () => {
  // Each floor used to add its own full shortfall, so $500 and $600 over $200
  // of lines billed $900. A floor is "at least X": the binding one is the
  // highest, and the top-up happens once.
  const lines = [
    { lineItemId: 'L1', sku: 'A', quantity: 1, listUnitPrice: 100 },
    { lineItemId: 'L2', sku: 'B', quantity: 1, listUnitPrice: 100 },
  ];
  const min = (id: any, amount: any, priority: any) =>
    rule({ id, name: id, priority, action: { type: 'minimum', amount: { USD: amount }, scope: 'total' } });

  const ascending = evaluatePricing([min('m5', 500, 1), min('m6', 600, 2)], ctx(lines));
  assert.equal(ascending.totals.computed, 600);

  // Order must not change the answer.
  const descending = evaluatePricing([min('m6', 600, 1), min('m5', 500, 2)], ctx(lines));
  assert.equal(descending.totals.computed, 600);

  // And the trace must agree with the total it produced.
  assert.match(traceText(ascending.lines[0], 'm6'), /group total 500\.00 -> 600\.00 \(\+50\.00 on this line\)/);
  assert.match(traceText(descending.lines[0], 'm5'), /group total 600\.00 already above floor/);

  // Whichever order, the lines carry the floor and sum to the total.
  for (const r of [ascending, descending]) {
    assert.deepEqual(r.lines.map((l) => l.computedAmount), [300, 300]);
    assert.equal(r.lines.reduce((s, l) => s + l.computedAmount, 0), r.totals.computed);
  }
});

test('minimum(total) splits an odd shortfall to the cent, with no dust', () => {
  const r = evaluatePricing(
    [rule({ id: 't', name: 'Floor', action: { type: 'minimum', amount: { USD: 100.01 }, scope: 'total' } })],
    ctx([
      { lineItemId: 'L1', sku: 'A', quantity: 1, listUnitPrice: 10 },
      { lineItemId: 'L2', sku: 'B', quantity: 1, listUnitPrice: 10 },
      { lineItemId: 'L3', sku: 'C', quantity: 1, listUnitPrice: 10 },
    ])
  );
  assert.equal(r.totals.computed, 100.01);
  assert.equal(r.lines.reduce((s, l) => s + Math.round(l.computedAmount * 100), 0), 10001);
});

test('minimum(total) tops up lines that are all free by splitting equally', () => {
  const r = evaluatePricing(
    [
      rule({ id: 'z', name: 'Free', priority: 1, action: { type: 'flat', flatPrice: { USD: 0 } } }),
      rule({ id: 't', name: 'Floor', priority: 2, action: { type: 'minimum', amount: { USD: 90 }, scope: 'total' } }),
    ],
    ctx([
      { lineItemId: 'L1', sku: 'A', quantity: 1, listUnitPrice: 10 },
      { lineItemId: 'L2', sku: 'B', quantity: 1, listUnitPrice: 10 },
    ])
  );
  assert.equal(r.totals.computed, 90);
  assert.deepEqual(r.lines.map((l) => l.computedAmount), [45, 45]);
});

test('a single minimum(total) still floors the quote total', () => {
  const r = evaluatePricing(
    [rule({ id: 'm', name: 'Min', action: { type: 'minimum', amount: { USD: 600 }, scope: 'total' } })],
    ctx([
      { lineItemId: 'L1', sku: 'A', quantity: 1, listUnitPrice: 100 },
      { lineItemId: 'L2', sku: 'B', quantity: 1, listUnitPrice: 100 },
    ])
  );
  assert.equal(r.totals.computed, 600);
});
