/* eslint-disable @typescript-eslint/no-explicit-any -- loosely typed core; public signatures are typed in ./types */
/**
 * Quote-section rules engine — pure JS, zero dependencies.
 * Runs identically in HubSpot serverless functions, the app card preview, and node --test.
 *
 * A rule document is either a bare rule node or a versioned envelope
 * { "schemaVersion": 1, "rule": { ... } } (see schema.json):
 *   Combinators: { "op": "ALL"|"ANY", "children": [...] } and { "op": "NOT", "child": {...} }
 *   Property leaves (source "deal" | "company" | "contact" | "quote"):
 *     EQ / NEQ / IN / GT / GTE / LT / LTE / HAS / CONTAINS
 *   Line-item leaves:
 *     HAS_SKU / SKU_PREFIX / HAS_RECURRING / TOTAL_GT / COUNT_GT / PRODUCT_ID_IN
 *
 * Context shape:
 *   {
 *     deal:      { <property>: value, ... },
 *     company:   { <property>: value, ... },
 *     contact:   { <property>: value, ... },   // optional
 *     quote:     { <property>: value, ... },   // optional
 *     lineItems: [{ sku, name, productId, amount, quantity, recurringBillingPeriod }, ...]
 *   }
 */

import type {
  EvaluateResult,
  RuleContext,
  RuleDocument,
  SectionInput,
  SectionResult,
  ValidateResult,
} from './types';

export const SCHEMA_VERSION = 1;

export const PROPERTY_OPS = new Set(['EQ', 'NEQ', 'IN', 'GT', 'GTE', 'LT', 'LTE', 'HAS', 'CONTAINS']);
export const LINE_ITEM_OPS = new Set(['HAS_SKU', 'SKU_PREFIX', 'HAS_RECURRING', 'TOTAL_GT', 'COUNT_GT', 'PRODUCT_ID_IN']);
export const COMBINATORS = new Set(['ALL', 'ANY', 'NOT']);
export const SOURCES = new Set(['deal', 'company', 'contact', 'quote']);

function toNumber(value: any) {
  if (value === null || value === undefined || value === '') return NaN;
  return Number(value);
}

// A document is the versioned envelope iff it has a schemaVersion key;
// anything else is treated as a bare rule node (assumed current version).
function unwrapRule(doc: any) {
  if (doc && typeof doc === 'object' && !Array.isArray(doc) && 'schemaVersion' in doc) {
    if (doc.schemaVersion !== SCHEMA_VERSION) {
      throw new Error(`Unsupported schemaVersion ${JSON.stringify(doc.schemaVersion)} (expected ${SCHEMA_VERSION})`);
    }
    return doc.rule;
  }
  return doc;
}

function isMissing(value: any) {
  return value === null || value === undefined;
}

function evaluatePropertyLeaf(node: any, context: any) {
  const source = node.source || 'deal';
  const record = context[source] || {};
  const actual = record[node.property];
  switch (node.op) {
    // A missing property never matches EQ/IN, and never matches NEQ either:
    // absence is not evidence of inequality, so all three fail closed rather
    // than comparing against the string "undefined".
    case 'EQ':
      return !isMissing(actual) && String(actual) === String(node.value);
    case 'NEQ':
      return !isMissing(actual) && String(actual) !== String(node.value);
    case 'IN':
      return !isMissing(actual) && (node.value || []).map(String).includes(String(actual));
    case 'GT':
      return toNumber(actual) > toNumber(node.value);
    case 'GTE':
      return toNumber(actual) >= toNumber(node.value);
    case 'LT':
      return toNumber(actual) < toNumber(node.value);
    case 'LTE':
      return toNumber(actual) <= toNumber(node.value);
    case 'HAS':
      return actual !== null && actual !== undefined && actual !== '';
    case 'CONTAINS':
      return !isMissing(actual) && String(actual).toLowerCase().includes(String(node.value).toLowerCase());
    default:
      throw new Error(`Unknown property op: ${node.op}`);
  }
}

function evaluateLineItemLeaf(node: any, context: any) {
  const items = context.lineItems || [];
  switch (node.op) {
    case 'HAS_SKU':
      return items.some((item: any) => !isMissing(item.sku) && String(item.sku) === String(node.sku));
    case 'SKU_PREFIX':
      return items.some((item: any) => typeof item.sku === 'string' && item.sku.startsWith(node.prefix));
    case 'HAS_RECURRING':
      return items.some((item: any) => Boolean(item.recurringBillingPeriod));
    case 'TOTAL_GT':
      return items.reduce((sum: any, item: any) => sum + (toNumber(item.amount) || 0), 0) > toNumber(node.value);
    case 'COUNT_GT':
      return items.length > toNumber(node.value);
    case 'PRODUCT_ID_IN': {
      const ids = (node.value || []).map(String);
      return items.some((item: any) => item.productId !== null && item.productId !== undefined && ids.includes(String(item.productId)));
    }
    default:
      throw new Error(`Unknown line-item op: ${node.op}`);
  }
}

function describeLeaf(node: any) {
  if (PROPERTY_OPS.has(node.op)) {
    const target = `${node.source || 'deal'}.${node.property}`;
    if (node.op === 'HAS') return `HAS(${target})`;
    return `${node.op}(${target}, ${JSON.stringify(node.value)})`;
  }
  if (node.op === 'HAS_SKU') return `HAS_SKU(${node.sku})`;
  if (node.op === 'SKU_PREFIX') return `SKU_PREFIX(${node.prefix})`;
  if (node.op === 'HAS_RECURRING') return 'HAS_RECURRING()';
  return `${node.op}(${JSON.stringify(node.value)})`;
}

function evaluateNode(node: any, context: any, trace: any): boolean {
  if (!node || typeof node !== 'object' || !node.op) {
    throw new Error('Rule node must be an object with an "op" field');
  }
  if (node.op === 'ALL' || node.op === 'ANY') {
    const children = node.children || [];
    if (children.length === 0) throw new Error(`${node.op} requires non-empty "children"`);
    const results = children.map((child: any) => evaluateNode(child, context, trace));
    const matched = node.op === 'ALL' ? results.every(Boolean) : results.some(Boolean);
    return matched;
  }
  if (node.op === 'NOT') {
    if (!node.child) throw new Error('NOT requires a "child"');
    return !evaluateNode(node.child, context, trace);
  }
  let matched;
  if (PROPERTY_OPS.has(node.op)) {
    matched = evaluatePropertyLeaf(node, context);
  } else if (LINE_ITEM_OPS.has(node.op)) {
    matched = evaluateLineItemLeaf(node, context);
  } else {
    throw new Error(`Unknown op: ${node.op}`);
  }
  trace.push(`${describeLeaf(node)} => ${matched}`);
  return matched;
}

/**
 * Evaluate a rule document (bare node or versioned envelope) against a context.
 * Returns { matched: boolean, trace: string[] } — trace lists each leaf with its result,
 * so the app card and dry-run preview can show WHY a section fired.
 * Throws on malformed input; run validate() first (evaluateSections does).
 */
export function evaluate(doc: RuleDocument, context: RuleContext, trace: string[] = []): EvaluateResult {
  const matched = evaluateNode(unwrapRule(doc), context, trace);
  return { matched, trace };
}

function typeName(value: any) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function validateNode(node: any, path: any, errors: any) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    errors.push(`${path}: rule node must be an object, got ${typeName(node)}`);
    return;
  }
  const op = node.op;
  if (typeof op !== 'string' || !op) {
    errors.push(`${path}: missing required field "op"`);
    return;
  }
  if (op === 'ALL' || op === 'ANY') {
    if (!Array.isArray(node.children)) {
      errors.push(`${path}: ${op} requires a "children" array`);
    } else if (node.children.length === 0) {
      errors.push(`${path}: ${op} requires non-empty "children"`);
    } else {
      node.children.forEach((child: any, i: any) => validateNode(child, `${path}.children[${i}]`, errors));
    }
    return;
  }
  if (op === 'NOT') {
    if (node.child === undefined) {
      errors.push(`${path}: NOT requires a "child"`);
    } else {
      validateNode(node.child, `${path}.child`, errors);
    }
    return;
  }
  if (PROPERTY_OPS.has(op)) {
    if (typeof node.property !== 'string' || !node.property) {
      errors.push(`${path}: ${op} requires a non-empty "property" string`);
    }
    if (node.source !== undefined && !SOURCES.has(node.source)) {
      errors.push(`${path}: unknown source "${node.source}" (expected deal, company, contact, or quote)`);
    }
    if (op === 'IN' && !Array.isArray(node.value)) {
      errors.push(`${path}: IN requires a "value" array`);
    }
    if (['EQ', 'NEQ', 'CONTAINS'].includes(op) && (node.value === undefined || node.value === null || node.value === '')) {
      errors.push(`${path}: ${op} requires a non-empty "value"`);
    }
    if (['GT', 'GTE', 'LT', 'LTE'].includes(op) && Number.isNaN(toNumber(node.value))) {
      errors.push(`${path}: ${op} requires a numeric "value"`);
    }
    return;
  }
  if (LINE_ITEM_OPS.has(op)) {
    if (op === 'HAS_SKU' && (typeof node.sku !== 'string' || !node.sku)) {
      errors.push(`${path}: HAS_SKU requires a non-empty "sku" string`);
    }
    if (op === 'SKU_PREFIX' && (typeof node.prefix !== 'string' || !node.prefix)) {
      errors.push(`${path}: SKU_PREFIX requires a non-empty "prefix" string`);
    }
    if ((op === 'TOTAL_GT' || op === 'COUNT_GT') && typeof node.value !== 'number') {
      errors.push(`${path}: ${op} requires a numeric "value"`);
    }
    if (op === 'PRODUCT_ID_IN' && (!Array.isArray(node.value) || node.value.length === 0)) {
      errors.push(`${path}: PRODUCT_ID_IN requires a non-empty "value" array of product ids`);
    }
    return;
  }
  errors.push(`${path}: unknown op "${op}"`);
}

/**
 * Structural validation of a rule document. Accepts a bare node, a versioned
 * envelope, or a JSON string of either. Returns { valid, errors: string[] }.
 */
export function validate(doc: unknown): ValidateResult {
  const errors = [];
  let parsed: any = doc;
  if (typeof doc === 'string') {
    try {
      parsed = JSON.parse(doc);
    } catch (err) {
      return { valid: false, errors: [`rule: unparseable JSON string (${(err as Error).message})`] };
    }
  }
  let root = parsed;
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && 'schemaVersion' in parsed) {
    if (parsed.schemaVersion !== SCHEMA_VERSION) {
      errors.push(`rule: unsupported schemaVersion ${JSON.stringify(parsed.schemaVersion)} (expected ${SCHEMA_VERSION})`);
    }
    root = parsed.rule;
    if (root === undefined) {
      errors.push('rule: versioned document requires a "rule" node');
      return { valid: false, errors };
    }
  }
  validateNode(root, 'rule', errors);
  return { valid: errors.length === 0, errors };
}

/**
 * Evaluate a section library against a context.
 * sections: [{ section_id, name, rule_json (object|string|null), default_on, active, sort_order }]
 * Build-time selection: sections with active=false are excluded entirely;
 * a section with no rule falls back to its default_on flag.
 *
 * Fails closed: a section whose rule is invalid or whose evaluation throws comes
 * back { matched: false, error: "<message>", trace } — never a thrown exception —
 * so the UI can surface the broken rule without blocking the rest of the quote.
 */
export function evaluateSections(sections: SectionInput[], context: RuleContext): SectionResult[] {
  return sections
    .filter((section: any) => section.active !== false)
    .sort((a: any, b: any) => (a.sort_order || 0) - (b.sort_order || 0))
    .map((section: any) => {
      const base = { sectionId: section.section_id, name: section.name };
      try {
        const raw = section.rule_json;
        const hasRule = raw !== null && raw !== undefined && !(typeof raw === 'string' && !raw.trim());
        if (!hasRule) {
          return { ...base, matched: Boolean(section.default_on), trace: ['no rule => default_on'] };
        }
        const { valid, errors } = validate(raw);
        if (!valid) {
          return { ...base, matched: false, error: errors.join('; '), trace: [] };
        }
        const doc = typeof raw === 'string' ? JSON.parse(raw) : raw;
        const { matched, trace } = evaluate(doc, context, []);
        return { ...base, matched, trace };
      } catch (err) {
        return { ...base, matched: false, error: (err as Error).message, trace: [] };
      }
    });
}

