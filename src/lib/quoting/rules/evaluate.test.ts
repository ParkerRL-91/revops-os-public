/* eslint-disable @typescript-eslint/no-explicit-any -- loosely typed core; public signatures are typed in ./types */

import { test } from 'vitest';
import assert from 'node:assert/strict';
import { evaluate, evaluateSections, validate } from './evaluate';
import { computeVariables, substituteTokens, formatCurrency } from './tokens';
import seed from './seed-sections.json';

// Fixture matrix — four fictional deals.

const ukDeal = {
  deal: {
    dealname: 'Acme Ltd — Premium',
    deal_currency_code: 'GBP',
    dealtype: 'New Business',
    contract_start_date: '2026-09-01',
    contract_end_date: '2029-08-31',
    contains_custom_development: 'false',
  },
  company: { name: 'Acme Ltd', country: 'United Kingdom' },
  lineItems: [
    { sku: 'Seat-Prem-100', name: 'Premium license', productId: '2001', amount: 42000, quantity: 1, recurringBillingPeriod: 'P12M' },
    { sku: 'SRV-Onboarding', name: 'Onboarding services', productId: '3001', amount: 5000, quantity: 1, recurringBillingPeriod: null },
  ],
};

const renewalDeal = {
  deal: {
    dealname: 'Globex — renewal',
    deal_currency_code: 'AUD',
    dealtype: 'Existing Business',
    contract_start_date: '2026-10-01',
    contract_end_date: '2027-09-30',
    contains_custom_development: 'false',
  },
  company: { name: 'Globex Corporation', country: 'Australia' },
  lineItems: [
    { sku: 'Seat-Pro-200', name: 'Professional license', productId: '2002', amount: 28000, quantity: 1, recurringBillingPeriod: 'P12M' },
    { sku: 'Seat-Addon-10', name: 'Add-on module', productId: '2003', amount: 9000, quantity: 1, recurringBillingPeriod: 'P12M' },
  ],
};

const usDeal = {
  deal: {
    dealname: 'Initech — Standard',
    deal_currency_code: 'USD',
    dealtype: 'New Business',
    contract_start_date: '2026-08-01',
    contract_end_date: '2027-07-31',
    contains_custom_development: 'false',
  },
  company: { name: 'Initech', country: 'United States' },
  lineItems: [
    { sku: 'Seat-Std-50', name: 'Standard license', productId: '2004', amount: 15000, quantity: 1, recurringBillingPeriod: 'P12M' },
  ],
};

const customDevDeal = {
  deal: {
    dealname: 'Umbrella Corp — custom build',
    deal_currency_code: 'AUD',
    dealtype: 'New Business',
    contains_custom_development: 'true',
  },
  company: { name: 'Umbrella Corp', country: 'Australia' },
  lineItems: [
    { sku: 'Seat-Basic-25', name: 'Basic license', productId: '2005', amount: 12000, quantity: 1, recurringBillingPeriod: 'P12M' },
    { sku: 'SRV-CustomDev', name: 'Custom development services', productId: '3002', amount: 30000, quantity: 1, recurringBillingPeriod: null },
  ],
};

function selectedIds(context: any) {
  return evaluateSections(seed.sections as any, context)
    .filter((r) => r.matched)
    .map((r) => r.sectionId);
}

// Boilerplate that carries no rule of its own and is default-on, so it is
// selected for every deal. Listed once; each fixture below then reads as the
// rule-driven sections plus this.
const ALWAYS = [
  'taxes',
  'support-sla-summary',
  'confidentiality-summary',
  'warranty-liability-summary',
  'ip-ownership',
  'data-protection',
  'acceptance-signature',
];

test('fixture: UK premium deal (GBP, Seat-Prem + SRV, 36-month term)', () => {
  // Has a services line and a 36-month term, so both conditional clauses fire.
  assert.deepEqual(selectedIds(ukDeal), [
    'quote-validity',
    'contract-term',
    'services-delivery',
    'multi-year-schedule',
    'payment-invoicing',
    ...ALWAYS,
  ]);
});

test('fixture: Australian renewal (AUD, Seat-Pro + Seat-Addon, 12-month term)', () => {
  // No services line, so services-delivery stays off.
  assert.deepEqual(selectedIds(renewalDeal), [
    'quote-validity',
    'contract-term',
    'multi-year-schedule',
    'payment-invoicing',
    ...ALWAYS,
  ]);
});

test('fixture: US standard deal (USD, Seat-Std, 12-month term)', () => {
  assert.deepEqual(selectedIds(usDeal), [
    'quote-validity',
    'contract-term',
    'multi-year-schedule',
    'payment-invoicing',
    ...ALWAYS,
  ]);
});

test('fixture: custom-development deal (AUD, contains_custom_development, Seat-Basic + SRV)', () => {
  // Services line present but a 12-month term, so multi-year-schedule stays off
  // — the pair that proves the two rules are independent.
  assert.deepEqual(selectedIds(customDevDeal), [
    'quote-validity',
    'contract-term',
    'services-delivery',
    'payment-invoicing',
    ...ALWAYS,
  ]);
});

test('property EQ / NEQ match on deal properties', () => {
  assert.equal(evaluate({ op: 'EQ', property: 'deal_currency_code', value: 'GBP' }, ukDeal).matched, true);
  assert.equal(evaluate({ op: 'NEQ', property: 'deal_currency_code', value: 'GBP' }, ukDeal).matched, false);
});

test('IN coerces to strings', () => {
  assert.equal(evaluate({ op: 'IN', property: 'deal_currency_code', value: ['AUD', 'GBP'] }, ukDeal).matched, true);
  assert.equal(evaluate({ op: 'IN', property: 'deal_currency_code', value: ['USD', 'EUR'] }, ukDeal).matched, false);
});

test('numeric comparisons handle string values from the CRM API', () => {
  const context = { deal: { number_of_seats: '12' }, lineItems: [] };
  assert.equal(evaluate({ op: 'GT', property: 'number_of_seats', value: 10 }, context).matched, true);
  assert.equal(evaluate({ op: 'LTE', property: 'number_of_seats', value: 11 }, context).matched, false);
});

test('HAS treats empty string as missing; NOT(HAS) expresses absence', () => {
  const context = { deal: { funding_status: '', pricing_confirmed: 'yes' }, lineItems: [] };
  assert.equal(evaluate({ op: 'HAS', property: 'funding_status' }, context).matched, false);
  assert.equal(evaluate({ op: 'HAS', property: 'pricing_confirmed' }, context).matched, true);
  assert.equal(evaluate({ op: 'NOT', child: { op: 'HAS', property: 'funding_status' } }, context).matched, true);
});

test('contact and quote sources are valid; missing sources evaluate against an empty object', () => {
  const context = { deal: {}, contact: { email: 'jane@acme.example.com' }, lineItems: [] };
  assert.equal(evaluate({ op: 'CONTAINS', source: 'contact', property: 'email', value: 'example.com' }, context).matched, true);
  assert.equal(evaluate({ op: 'HAS', source: 'quote', property: 'hs_title' }, context).matched, false);
  assert.equal(evaluate({ op: 'EQ', source: 'quote', property: 'hs_title', value: 'x' }, context).matched, false);
});

test('company source leaves read the company record', () => {
  assert.equal(evaluate({ op: 'CONTAINS', source: 'company', property: 'name', value: 'acme' }, ukDeal).matched, true);
});

test('line-item ops: HAS_SKU, SKU_PREFIX, HAS_RECURRING, TOTAL_GT, COUNT_GT', () => {
  assert.equal(evaluate({ op: 'HAS_SKU', sku: 'SRV-Onboarding' }, ukDeal).matched, true);
  assert.equal(evaluate({ op: 'SKU_PREFIX', prefix: 'Seat-Prem-' }, ukDeal).matched, true);
  assert.equal(evaluate({ op: 'SKU_PREFIX', prefix: 'Seat-Pro-' }, ukDeal).matched, false);
  assert.equal(evaluate({ op: 'HAS_RECURRING' }, ukDeal).matched, true);
  assert.equal(evaluate({ op: 'TOTAL_GT', value: 40000 }, ukDeal).matched, true);
  assert.equal(evaluate({ op: 'COUNT_GT', value: 1 }, ukDeal).matched, true);
  assert.equal(evaluate({ op: 'COUNT_GT', value: 2 }, ukDeal).matched, false);
});

test('PRODUCT_ID_IN matches any line item whose productId is in the list', () => {
  assert.equal(evaluate({ op: 'PRODUCT_ID_IN', value: ['2001', '9999'] }, ukDeal).matched, true);
  assert.equal(evaluate({ op: 'PRODUCT_ID_IN', value: [2001] }, ukDeal).matched, true);
  assert.equal(evaluate({ op: 'PRODUCT_ID_IN', value: ['9999'] }, ukDeal).matched, false);
  assert.equal(evaluate({ op: 'PRODUCT_ID_IN', value: ['2001'] }, { deal: {}, lineItems: [] }).matched, false);
});

test('ALL / ANY / NOT combinators nest', () => {
  const rule = {
    op: 'ALL',
    children: [
      { op: 'ANY', children: [{ op: 'SKU_PREFIX', prefix: 'Seat-Prem-' }, { op: 'SKU_PREFIX', prefix: 'Seat-Pro-' }] },
      { op: 'NOT', child: { op: 'EQ', property: 'dealtype', value: 'Existing Business' } },
    ],
  };
  assert.equal(evaluate(rule, ukDeal).matched, true);
  assert.equal(evaluate(rule, renewalDeal).matched, false);
});

test('evaluate accepts the versioned envelope and the bare node', () => {
  const node = { op: 'EQ', property: 'deal_currency_code', value: 'GBP' };
  assert.equal(evaluate(node, ukDeal).matched, true);
  assert.equal(evaluate({ schemaVersion: 1, rule: node }, ukDeal).matched, true);
});

test('trace records every leaf with its result', () => {
  const { trace } = evaluate(
    { op: 'ANY', children: [{ op: 'SKU_PREFIX', prefix: 'Seat-Prem-' }, { op: 'EQ', property: 'deal_currency_code', value: 'GBP' }] },
    ukDeal
  );
  assert.equal(trace.length, 2);
  assert.match(trace[0], /SKU_PREFIX\(Seat-Prem-\) => true/);
  assert.match(trace[1], /EQ\(deal\.deal_currency_code, "GBP"\) => true/);
});

test('invalid nodes throw from evaluate (validate guards it upstream)', () => {
  assert.throws(() => evaluate({ op: 'BOGUS' }, ukDeal), /Unknown op/);
  assert.throws(() => evaluate({ op: 'ALL', children: [] }, ukDeal), /non-empty/);
  assert.throws(() => evaluate(null as any, ukDeal), /object/);
});

test('validate accepts well-formed rules in both document forms', () => {
  const node = {
    op: 'ALL',
    children: [
      { op: 'HAS', source: 'deal', property: 'contract_end_date' },
      { op: 'PRODUCT_ID_IN', value: ['2001'] },
    ],
  };
  assert.deepEqual(validate(node), { valid: true, errors: [] });
  assert.deepEqual(validate({ schemaVersion: 1, rule: node }), { valid: true, errors: [] });
  assert.deepEqual(validate(JSON.stringify(node)), { valid: true, errors: [] });
});

test('validate catches malformed rules with specific errors', () => {
  assert.match(validate({ op: 'AND', children: [{ op: 'HAS', property: 'x' }] }).errors[0], /unknown op "AND"/);
  assert.match(validate({ op: 'ALL', children: [] }).errors[0], /non-empty/);
  assert.match(validate({ op: 'NOT' }).errors[0], /requires a "child"/);
  assert.match(validate({ op: 'EQ', value: 'x' }).errors[0], /"property"/);
  assert.match(validate({ op: 'EQ', property: 'x' }).errors[0], /non-empty "value"/);
  assert.match(validate({ op: 'EQ', property: 'x', value: null }).errors[0], /non-empty "value"/);
  assert.match(validate({ op: 'CONTAINS', property: 'x', value: '' }).errors[0], /non-empty "value"/);
  assert.match(validate({ op: 'GT', property: 'x', value: 'lots' }).errors[0], /numeric "value"/);
  assert.match(validate({ op: 'LTE', property: 'x', value: null }).errors[0], /numeric "value"/);
  assert.deepEqual(validate({ op: 'GTE', property: 'x', value: '12' }), { valid: true, errors: [] });
  assert.match(validate({ op: 'IN', property: 'x', value: 'not-an-array' }).errors[0], /array/);
  assert.match(validate({ op: 'EQ', source: 'ticket', property: 'x', value: 1 }).errors[0], /unknown source/);
  assert.match(validate({ op: 'HAS_SKU' }).errors[0], /"sku"/);
  assert.match(validate({ op: 'PRODUCT_ID_IN', value: [] }).errors[0], /non-empty "value" array/);
  assert.match(validate({ op: 'TOTAL_GT', value: 'lots' }).errors[0], /numeric/);
  assert.match(validate('{"op":').errors[0], /unparseable JSON/);
  assert.match(validate({ children: [] }).errors[0], /"op"/);
  assert.match(validate({ schemaVersion: 2, rule: { op: 'HAS', property: 'x' } }).errors[0], /schemaVersion/);
  // Nested errors carry a path to the broken node.
  const nested = validate({ op: 'ALL', children: [{ op: 'HAS', property: 'x' }, { op: 'NOPE' }] });
  assert.equal(nested.valid, false);
  assert.match(nested.errors[0], /children\[1\].*unknown op "NOPE"/);
});

test('missing properties fail closed: EQ, NEQ, IN, CONTAINS all return false', () => {
  const context = { deal: {}, lineItems: [] };
  assert.equal(evaluate({ op: 'EQ', property: 'missing', value: 'undefined' }, context).matched, false);
  assert.equal(evaluate({ op: 'NEQ', property: 'missing', value: 'anything' }, context).matched, false);
  assert.equal(evaluate({ op: 'IN', property: 'missing', value: ['undefined', 'x'] }, context).matched, false);
  assert.equal(evaluate({ op: 'CONTAINS', property: 'missing', value: '' }, context).matched, false);
});

test('numeric comparisons against a missing property fail closed', () => {
  const context = { deal: {}, lineItems: [] };
  assert.equal(evaluate({ op: 'GT', property: 'missing', value: 0 }, context).matched, false);
  assert.equal(evaluate({ op: 'LT', property: 'missing', value: 1000000 }, context).matched, false);
});

test('TOTAL_GT skips non-numeric amounts; PRODUCT_ID_IN skips items without productId', () => {
  const items = { deal: {}, lineItems: [{ sku: 'X', amount: 'call for pricing' }, { sku: 'Y', amount: 100 }] };
  assert.equal(evaluate({ op: 'TOTAL_GT', value: 99 }, items).matched, true);
  assert.equal(evaluate({ op: 'TOTAL_GT', value: 100 }, items).matched, false);
  const noIds = { deal: {}, lineItems: [{ sku: 'X', amount: 100 }] };
  assert.equal(evaluate({ op: 'PRODUCT_ID_IN', value: ['2001'] }, noIds).matched, false);
});

test('unsupported schemaVersion: evaluate throws, validate flags it', () => {
  const doc = { schemaVersion: 99, rule: { op: 'HAS', property: 'x' } };
  assert.throws(() => evaluate(doc, ukDeal), /schemaVersion/);
  const result = validate(doc);
  assert.equal(result.valid, false);
  assert.match(result.errors[0], /schemaVersion/);
});

test('evaluateSections fails closed on a broken rule instead of throwing', () => {
  const sections = [
    { section_id: 'good', name: 'Good', active: true, sort_order: 1, rule_json: { op: 'EQ', property: 'deal_currency_code', value: 'GBP' } },
    { section_id: 'bad-op', name: 'Bad op', active: true, sort_order: 2, rule_json: { op: 'BOGUS' } },
    { section_id: 'bad-json', name: 'Bad JSON', active: true, sort_order: 3, rule_json: '{"op": "EQ",' },
  ];
  const results = evaluateSections(sections, ukDeal);
  assert.equal(results.length, 3);
  assert.equal(results[0].matched, true);
  assert.equal(results[0].error, undefined);
  assert.equal(results[1].matched, false);
  assert.match(results[1].error as string, /unknown op "BOGUS"/);
  assert.equal(results[2].matched, false);
  assert.match(results[2].error as string, /unparseable JSON/);
});

test('inactive sections are excluded; rule_json accepts JSON strings (HubDB text column)', () => {
  const sections = [
    { section_id: 'off', name: 'Off', active: false, rule_json: null, default_on: true },
    { section_id: 'stringy', name: 'Stringy', active: true, rule_json: '{"op":"EQ","property":"deal_currency_code","value":"GBP"}' },
    { section_id: 'versioned', name: 'Versioned', active: true, rule_json: '{"schemaVersion":1,"rule":{"op":"SKU_PREFIX","prefix":"SRV-"}}' },
  ];
  const results = evaluateSections(sections, ukDeal);
  assert.deepEqual(results.map((r) => [r.sectionId, r.matched]), [['stringy', true], ['versioned', true]]);
});

test('formatCurrency renders GBP, AUD, USD, and EUR amounts (en-US base)', () => {
  assert.equal(formatCurrency(42000, 'GBP'), '£42,000.00');
  assert.equal(formatCurrency(28000, 'AUD'), 'A$28,000.00');
  assert.equal(formatCurrency(15000, 'USD'), '$15,000.00');
  assert.equal(formatCurrency(9999.5, 'EUR'), '€9,999.50');
});

test('formatCurrency never throws on malformed currency codes from CRM data', () => {
  assert.equal(formatCurrency(42000, 'POUNDS'), '42000 POUNDS');
  assert.equal(formatCurrency(42000, '£'), '42000 £');
  // Unknown but well-formed ISO codes format without throwing (Intl uses NBSP).
  assert.equal(formatCurrency(42000, 'XZQ'), 'XZQ 42,000.00');
  assert.equal(formatCurrency(500, undefined), '$500.00');
});

test('computeVariables derives term dates, months, renewal, multi-year, and formatted total', () => {
  const vars = computeVariables(ukDeal);
  assert.equal(vars.term_start, '2026-09-01');
  assert.equal(vars.term_end, '2029-08-31');
  assert.equal(vars.term_months, 36);
  assert.equal(vars.is_multi_year, true);
  assert.equal(vars.currency, 'GBP');
  assert.equal(vars.total_amount_formatted, '£47,000.00');
  assert.equal(computeVariables(renewalDeal).is_renewal, true);
  assert.equal(computeVariables(renewalDeal).total_amount_formatted, 'A$37,000.00');
  assert.equal(computeVariables({ deal: { deal_currency_code: 'USD' } }).total_amount_formatted, undefined);
});

test('substituteTokens resolves variables, context paths, and blanks unknown tokens', () => {
  const vars = computeVariables(ukDeal);
  const body = 'Term {{term_start}}–{{term_end}} for {{deal.dealname}} ({{ currency }}), total {{total_amount_formatted}}.{{unknown_token}}';
  const rendered = substituteTokens(body, vars, ukDeal);
  assert.equal(rendered, "Term 2026-09-01–2029-08-31 for Acme Ltd — Premium (GBP), total £47,000.00.");
});

test('substituteTokens blanks object-valued tokens instead of rendering [object Object]', () => {
  const context = { deal: { nested: { a: 1 } } };
  assert.equal(substituteTokens('x{{deal.nested}}y', {}, context), 'xy');
  assert.equal(substituteTokens('x{{obj_var}}y', { obj_var: { a: 1 } }, context), 'xy');
});
