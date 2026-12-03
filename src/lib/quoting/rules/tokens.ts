/* eslint-disable @typescript-eslint/no-explicit-any -- loosely typed core; public signatures are typed in ./types */
/**
 * Token substitution + derived quote variables.
 * Section bodies in HubDB may contain {{tokens}} resolved at build time,
 * e.g. "This agreement runs from {{term_start}} to {{term_end}} ({{term_months}} months)."
 */

import type { RuleContext, ValidateBodyResult } from './types';
import { contractTerm, frequencyAdverb, lineTerm, normalizeFrequency, termTotals, type TermLineInput } from '../term';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function parseDate(value: any) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatDate(date: any) {
  return date.toISOString().slice(0, 10);
}

/**
 * Format an amount in the deal currency, e.g. 42000 + "GBP" => "£42,000.00".
 * en-US locale base, so USD (the default) renders as "$42,000.00".
 */
// Currency codes come from CRM data and may be garbage; never throw — fall
// back to the unformatted number with the raw code appended.
export function formatCurrency(amount: number, currencyCode?: string): string {
  const code = currencyCode || 'USD';
  if (/^[A-Za-z]{3}$/.test(code)) {
    try {
      return new Intl.NumberFormat('en-US', { style: 'currency', currency: code }).format(amount);
    } catch {
      // fall through to the unformatted fallback
    }
  }
  return `${amount} ${code}`;
}

/**
 * Derive quote variables from the deal context. Term language comes from the
 * custom deal properties contract_start_date / contract_end_date.
 */
export function computeVariables(context: RuleContext): Record<string, string | number | boolean> {
  const deal = context.deal || {};
  const start = parseDate(deal.contract_start_date);
  const end = parseDate(deal.contract_end_date);
  const variables: Record<string, any> = {
    deal_name: deal.dealname || '',
    currency: deal.deal_currency_code || 'USD',
    is_renewal: deal.dealtype === 'Existing Business',
  };
  if (start) variables.term_start = formatDate(start);
  if (end) variables.term_end = formatDate(end);
  if (start && end && end > start) {
    variables.term_months = Math.round((end.getTime() - start.getTime()) / (MS_PER_DAY * 30.44));
    variables.is_multi_year = variables.term_months > 12;
  }
  if (Array.isArray(context.lineItems)) {
    // Totals follow each line's term (term.ts); total_amount_formatted is the TCV.
    const lines: TermLineInput[] = context.lineItems.map((item: any) => ({
      amount: Number(item.amount) || 0,
      frequency: item.recurringBillingPeriod,
      termMonths: item.termMonths ?? null,
      startDate: item.startDate ?? null,
    }));
    const totals = termTotals(lines);
    variables.total_amount_formatted = formatCurrency(totals.tcv, variables.currency);
    variables.tcv_formatted = formatCurrency(totals.tcv, variables.currency);
    variables.acv_formatted = formatCurrency(totals.acv, variables.currency);
    variables.arr_formatted = formatCurrency(totals.arr, variables.currency);
    variables.one_time_formatted = formatCurrency(totals.oneTime, variables.currency);
    // The dominant billing frequency: the one carrying the most recurring annual value (then the most lines).
    const byFrequency = new Map<string, { cents: number; lines: number }>();
    for (const line of lines) {
      const f = normalizeFrequency(line.frequency);
      if (!f) continue;
      const entry = byFrequency.get(f) ?? { cents: 0, lines: 0 };
      entry.cents += Math.abs(lineTerm(line).annualCents);
      entry.lines += 1;
      byFrequency.set(f, entry);
    }
    const dominant = [...byFrequency.entries()].sort((a, b) => b[1].cents - a[1].cents || b[1].lines - a[1].lines)[0]?.[0];
    variables.billing_frequency = frequencyAdverb(dominant) ?? 'annually';
    // Deal dates win when both are set; otherwise the term comes from the recurring lines.
    if (!(start && end && end > start)) {
      const term = contractTerm(lines);
      if (term) {
        variables.term_start = term.start;
        variables.term_end = term.end;
        variables.term_months = term.months;
        variables.is_multi_year = term.months > 12;
      }
    }
  }
  return variables;
}

/**
 * The full set of variable names computeVariables() may emit. Admin-defined
 * variables (QuotingVariable) may not use any of these names — a computed variable
 * always wins a collision at render time, so allowing an admin duplicate would
 * silently shadow it. The admin CRUD rejects these names at save with this list.
 */
export const RESERVED_VARIABLE_NAMES = [
  'deal_name',
  'currency',
  'is_renewal',
  'term_start',
  'term_end',
  'term_months',
  'is_multi_year',
  'total_amount_formatted',
  'tcv_formatted',
  'acv_formatted',
  'arr_formatted',
  'one_time_formatted',
  'billing_frequency',
];

// ── Inline {{token}} substitution ────────────────────────────────────────────

const TOKEN_RE = /\{\{\s*(\w+(?:\.\w+)?)\s*\}\}/g;

/**
 * Builds the value renderer shared by the escaped and unescaped paths. `escape`
 * is applied to every interpolated scalar; pass the identity for the raw path
 * and escapeHtml for the customer-facing HTML path. Objects/null/undefined blank
 * out rather than leaking "[object Object]" or "undefined" into a quote.
 */
export function makeRenderValue(escape: (value: string) => string): (value: unknown) => string {
  return (value: any) => {
    if (value === null || value === undefined || typeof value === 'object') return '';
    return escape(String(value));
  };
}

// Replaces {{token}} placeholders in a single text run. Variables win over
// {{scope.property}} context lookups; unknown tokens blank out.
function substituteInline(text: any, variables: any, context: any, renderValue: any) {
  return String(text).replace(TOKEN_RE, (_, token) => {
    if (Object.prototype.hasOwnProperty.call(variables, token)) {
      return renderValue(variables[token]);
    }
    const [scope, property] = token.split('.');
    if (property && context[scope] && context[scope][property] !== undefined && context[scope][property] !== null) {
      return renderValue(context[scope][property]);
    }
    return '';
  });
}

// ── Conditional blocks: {{#if expr}}…{{else}}…{{/if}} ─────────────────────────
//
// `expr` is either a bare variable name (truthiness of a computed or admin
// variable) or a context path deal.x / company.x / contact.x (truthy = present
// and non-empty), each with an optional leading "!" negation. Blocks may nest
// exactly one level deep. Parsing/validation and rendering are shared between the
// raw path (substituteTokens) and the escaped path (render.ts) so the two never
// disagree about which branch a quote takes.

const MARKER_RE = /\{\{\s*(#if|else|\/if)\b([^}]*)\}\}/g;
const VAR_EXPR_RE = /^[a-z0-9_]+$/;
const PATH_SCOPES = new Set(['deal', 'company', 'contact']);
const MAX_NESTING = 2; // an {{#if}} inside an {{#if}}; a third level is rejected.

function locate(src: any, index: any) {
  const before = src.slice(0, index);
  const newline = before.lastIndexOf('\n');
  return { line: before.split('\n').length, col: index - newline };
}

function positioned(src: any, index: any, message: any) {
  const { line, col } = locate(src, index);
  return `line ${line}, col ${col}: ${message}`;
}

/** Parses a conditional expression body into a descriptor, or returns an error string. */
function parseExpr(raw: any) {
  const trimmed = raw.trim();
  if (!trimmed) return { error: 'empty {{#if}} expression' };
  const negated = trimmed.startsWith('!');
  const inner = (negated ? trimmed.slice(1) : trimmed).trim();
  if (!inner) return { error: 'empty {{#if}} expression after "!"' };
  if (inner.includes('.')) {
    const [scope, property, ...rest] = inner.split('.');
    if (rest.length || !PATH_SCOPES.has(scope) || !/^[a-zA-Z0-9_]+$/.test(property || '')) {
      return {
        error: `unknown expression "${inner}" — use a variable name or deal./company./contact.<property>`,
      };
    }
    return { negated, kind: 'path', scope, prop: property };
  }
  if (!VAR_EXPR_RE.test(inner)) {
    return {
      error: `unknown expression "${inner}" — use a variable name or deal./company./contact.<property>`,
    };
  }
  return { negated, kind: 'var', name: inner };
}

/**
 * Tokenizes conditional markers and builds a one-level-deep tree of text and
 * if-nodes. Returns { ast, errors }; a non-empty errors array (each with a
 * line/col hint) means the body is invalid — callers must not render it.
 */
function parseTemplate(body: any) {
  const src = String(body);
  const errors: any[] = [];
  const root: any[] = [];
  const stack: any[] = [{ node: null, children: root }];
  const target = () => {
    const top = stack[stack.length - 1];
    if (!top.node) return top.children;
    return top.branch === 'else' ? top.node.else : top.node.then;
  };

  let lastIndex = 0;
  let match;
  MARKER_RE.lastIndex = 0;
  while ((match = MARKER_RE.exec(src)) !== null) {
    const [full, kind, rest] = match;
    const start = match.index;
    if (start > lastIndex) target().push({ type: 'text', value: src.slice(lastIndex, start) });
    lastIndex = start + full.length;

    if (kind === '#if') {
      if (stack.length - 1 >= MAX_NESTING) {
        errors.push(positioned(src, start, 'conditionals can nest at most one level deep'));
      }
      const parsed = parseExpr(rest);
      if (parsed.error) errors.push(positioned(src, start, parsed.error));
      const node = {
        type: 'if',
        negated: parsed.negated || false,
        kind: parsed.kind || 'var',
        name: parsed.name,
        scope: parsed.scope,
        prop: parsed.prop,
        then: [],
        else: null,
        start,
      };
      target().push(node);
      stack.push({ node, branch: 'then' });
    } else if (kind === 'else') {
      if (rest.trim()) errors.push(positioned(src, start, '{{else}} does not take an expression'));
      const top = stack[stack.length - 1];
      if (!top.node) {
        errors.push(positioned(src, start, '{{else}} outside of an {{#if}} block'));
      } else if (top.node.else !== null) {
        errors.push(positioned(src, start, 'duplicate {{else}} in one {{#if}} block'));
      } else {
        top.node.else = [];
        top.branch = 'else';
      }
    } else {
      if (rest.trim()) errors.push(positioned(src, start, '{{/if}} does not take an expression'));
      if (stack.length === 1) {
        errors.push(positioned(src, start, '{{/if}} without a matching {{#if}}'));
      } else {
        stack.pop();
      }
    }
  }
  if (lastIndex < src.length) target().push({ type: 'text', value: src.slice(lastIndex) });

  while (stack.length > 1) {
    const { node } = stack.pop();
    errors.push(positioned(src, node.start, '{{#if}} is missing its {{/if}}'));
  }
  return { ast: root, errors };
}

// A bare variable name is truthy by its own value; treat the string forms
// "false"/"0"/"" (whitespace-trimmed) as falsy so admin string variables can act
// as boolean flags, and 0 / NaN numbers as falsy.
function truthyVariable(value: any) {
  if (value === null || value === undefined) return false;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0 && !Number.isNaN(value);
  const text = String(value).trim().toLowerCase();
  return text !== '' && text !== 'false' && text !== '0';
}

// A context path is truthy when the property is present, non-empty, and not a
// false-ish string. HubSpot serializes an unchecked checkbox as the STRING
// "false", which is non-empty — so {{#if deal.some_checkbox}}
// used to show its clause on deals where the box was unchecked. For a contract
// document that is a clause appearing on a quote it does not apply to. Matches
// truthyVariable above, which already treated "false"/"0" this way.
function presentValue(value: any) {
  if (value === null || value === undefined) return false;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0 && !Number.isNaN(value);
  const text = String(value).trim().toLowerCase();
  return text !== '' && text !== 'false' && text !== '0';
}

function evalNode(node: any, variables: any, context: any) {
  let result;
  if (node.kind === 'path') {
    const record = context[node.scope];
    result = presentValue(record ? record[node.prop] : undefined);
  } else {
    result = truthyVariable(variables[node.name]);
  }
  return node.negated ? !result : result;
}

function renderNodes(nodes: any, variables: any, context: any, renderValue: any) {
  let out = '';
  for (const node of nodes) {
    if (node.type === 'text') {
      out += substituteInline(node.value, variables, context, renderValue);
    } else {
      const branch = evalNode(node, variables, context) ? node.then : node.else || [];
      out += renderNodes(branch, variables, context, renderValue);
    }
  }
  return out;
}

/**
 * Resolves conditional blocks and {{token}} placeholders in one pass. `renderValue`
 * (from makeRenderValue) controls escaping. Throws on an invalid body so callers
 * fail closed — a body must be run through validateBody() at save time. The output
 * never contains {{#if}}/{{else}}/{{/if}} markers.
 */
export function renderTemplate(
  body: string,
  variables: Record<string, unknown>,
  context: RuleContext | undefined,
  renderValue: (value: unknown) => string
): string {
  const { ast, errors } = parseTemplate(body);
  if (errors.length) throw new Error(`Invalid conditional block: ${errors[0]}`);
  return renderNodes(ast, variables, context || {}, renderValue);
}

/**
 * Validates the conditional-block syntax of a section body without rendering it.
 * Returns { valid, errors } where each error carries a line/col hint. Used by the
 * section-save path to reject malformed bodies with a field-level 400.
 */
export function validateBody(body: string | null | undefined): ValidateBodyResult {
  const { errors } = parseTemplate(body ?? '');
  return { valid: errors.length === 0, errors };
}

/**
 * Replace {{token}} placeholders and resolve {{#if}} blocks in body text. Unknown
 * tokens resolve to the empty string rather than leaking braces into a
 * customer-facing quote. Tokens may also address context directly:
 * {{deal.dealname}}, {{company.name}}.
 */
export function substituteTokens(body: string, variables: Record<string, unknown>, context: RuleContext = {}): string {
  return renderTemplate(body, variables, context, makeRenderValue((value: any) => value));
}

