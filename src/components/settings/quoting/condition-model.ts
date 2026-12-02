import { COMPANY_PROPERTIES, CONDITION_DEAL_PROPERTIES } from "@/lib/quoting/context-properties";
import { LINE_ITEM_OPS, PROPERTY_OPS } from "@/lib/quoting/rules/evaluate";
import type { RuleNode } from "@/lib/quoting/rules/types";

// Builder state for the rule-condition grammar in src/lib/quoting/rules/evaluate.ts. The JSON stays
// the source of truth: a row keeps its leaf verbatim and NOT becomes a flag, so JSON -> state -> JSON
// is the identity for every shape conditionFromJson accepts.

export type Join = "ALL" | "ANY";
export interface CondRow {
  kind: "row";
  negated: boolean;
  leaf: Record<string, unknown>;
  /**
   * A numeric "equals" or "does not equal". The evaluator's EQ and NEQ compare text, so "5000.00" is
   * not "5000"; the row is stored as GTE and LTE (or GT and LT) on the same number, which compares
   * numerically. The leaf keeps EQ or NEQ so the UI edits it like any other row.
   */
  numeric?: boolean;
}
export interface CondGroup {
  kind: "group";
  join: Join;
  negated: boolean;
  items: CondItem[];
}
export type CondItem = CondRow | CondGroup;
export type ParseResult = { ok: true; state: CondItem | null } | { ok: false; reason: string };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const onlyKeys = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).every((k) => keys.includes(k));
const isScalar = (v: unknown) => typeof v === "string" || typeof v === "number" || typeof v === "boolean";

const NUMERIC_PAIRS: Record<string, { stored: "EQ" | "NEQ"; low: string; high: string }> = {
  ALL: { stored: "EQ", low: "GTE", high: "LTE" },
  ANY: { stored: "NEQ", low: "GT", high: "LT" },
};

/** The row behind ALL(GTE n, LTE n) or ANY(GT n, LT n) on one property, or null for any other group. */
function numericRowFrom(node: Record<string, unknown>): CondRow | null {
  const pair = typeof node.op === "string" ? NUMERIC_PAIRS[node.op] : undefined;
  if (!pair || !Array.isArray(node.children) || node.children.length !== 2) return null;
  const [a, b] = node.children;
  if (!isObject(a) || !isObject(b) || a.op !== pair.low || b.op !== pair.high) return null;
  const keys = ["op", "source", "property", "value"];
  if (!onlyKeys(a, keys) || !onlyKeys(b, keys)) return null;
  if (typeof a.value !== "number" || !Number.isFinite(a.value) || a.value !== b.value) return null;
  if (a.source !== b.source || typeof a.property !== "string" || a.property !== b.property) return null;
  return { kind: "row", negated: false, numeric: true, leaf: { ...a, op: pair.stored } };
}

function numericLeafToJson(leaf: Record<string, unknown>): RuleNode | null {
  const stored = leaf.op === "EQ" || leaf.op === "NEQ" ? leaf.op : null;
  if (!stored || typeof leaf.value !== "number" || !Number.isFinite(leaf.value)) return null;
  const pair = stored === "EQ" ? NUMERIC_PAIRS.ALL : NUMERIC_PAIRS.ANY;
  return { op: stored === "EQ" ? "ALL" : "ANY", children: [{ ...leaf, op: pair.low }, { ...leaf, op: pair.high }] } as RuleNode;
}

function parseItem(node: unknown, where: string): CondItem | string {
  if (!isObject(node)) return `${where} is not a condition object.`;
  const op = node.op;
  const numeric = numericRowFrom(node);
  if (numeric) return numeric;
  if (op === "ALL" || op === "ANY") {
    if (!onlyKeys(node, ["op", "children"])) return `${where} has fields the builder does not know.`;
    if (!Array.isArray(node.children)) return `${where} has no list of conditions.`;
    const items: CondItem[] = [];
    for (const [i, child] of node.children.entries()) {
      const parsed = parseItem(child, `Condition ${i + 1} of ${where.toLowerCase()}`);
      if (typeof parsed === "string") return parsed;
      items.push(parsed);
    }
    return { kind: "group", join: op, negated: false, items };
  }
  if (op === "NOT") {
    if (!onlyKeys(node, ["op", "child"])) return `${where} has fields the builder does not know.`;
    if (!isObject(node.child)) return `${where} is a NOT with no condition inside it.`;
    if (node.child.op === "NOT") return `${where} negates a negation (NOT inside NOT), which the builder cannot show.`;
    const inner = parseItem(node.child, where);
    if (typeof inner === "string") return inner;
    return { ...inner, negated: true };
  }
  if (typeof op === "string" && (PROPERTY_OPS.has(op) || LINE_ITEM_OPS.has(op))) {
    const value = node.value;
    const valueOk = value === undefined || isScalar(value) || (Array.isArray(value) && value.every((v) => typeof v === "string" || typeof v === "number"));
    if (!valueOk) return `${where} has a value the builder cannot show.`;
    return { kind: "row", negated: false, leaf: { ...node } };
  }
  return `${where} uses the condition type ${JSON.stringify(op)}, which the builder does not know.`;
}

/** Builder state for a stored condition, or the reason the condition must stay in JSON. */
export function conditionFromJson(node: unknown): ParseResult {
  if (node === null || node === undefined) return { ok: true, state: null };
  const parsed = parseItem(node, "The condition");
  return typeof parsed === "string" ? { ok: false, reason: parsed } : { ok: true, state: parsed };
}

export function conditionToJson(item: CondItem | null): RuleNode | null {
  if (item === null) return null;
  const base = (item.kind === "row" ? ((item.numeric && numericLeafToJson(item.leaf)) || { ...item.leaf }) : { op: item.join, children: item.items.map((c) => conditionToJson(c)!) }) as RuleNode;
  return item.negated ? { op: "NOT", child: base } : base;
}

export type TextParseResult = { ok: true; state: CondItem | null; envelope: boolean } | { ok: false; reason: string };

/**
 * Parses the editor's JSON text. Empty text is "no condition". A versioned envelope
 * { schemaVersion: 1, rule } is unwrapped and remembered so it is written back the same way.
 */
export function conditionFromText(text: string): TextParseResult {
  if (text.trim() === "") return { ok: true, state: null, envelope: false };
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (err) {
    return { ok: false, reason: `The JSON does not parse: ${(err as Error).message}` };
  }
  const envelope = isObject(json) && "schemaVersion" in json;
  if (envelope) {
    const env = json as Record<string, unknown>;
    if (env.schemaVersion !== 1 || !onlyKeys(env, ["schemaVersion", "rule"]) || !isObject(env.rule)) {
      return { ok: false, reason: "The condition is a versioned document the builder cannot show." };
    }
  }
  const parsed = conditionFromJson(envelope ? (json as Record<string, unknown>).rule : json);
  return parsed.ok ? { ...parsed, envelope } : parsed;
}

export function conditionToText(item: CondItem | null, envelope = false): string {
  const json = conditionToJson(item);
  if (json === null) return "";
  return JSON.stringify(envelope ? { schemaVersion: 1, rule: json } : json, null, 2);
}

// ── Fields and operators ──────────────────────────────────────────────────────

export type PropertyKind = "string" | "number" | "enumeration" | "boolean" | "date";
export type LineItemKind = "li-sku" | "li-product" | "li-recurring" | "li-total" | "li-count";
export type FieldKind = PropertyKind | LineItemKind;
export type FieldSource = "deal" | "company" | "lineItems";
export type ValueInput = "none" | "text" | "number" | "date" | "enum" | "enum-multi" | "list-text" | "boolean";

export interface FieldDef {
  key: string;
  source: FieldSource;
  property?: string;
  label: string;
  kind: FieldKind;
  /** Set when a stored condition names a property Quoting never loads; the condition cannot match. */
  problem?: string;
}

export interface OperatorChoice {
  key: string;
  label: string;
  op: string;
  negated: boolean;
  input: ValueInput;
  numeric: boolean;
}

const choice = (op: string, negated: boolean, label: string, input: ValueInput, numeric = false): OperatorChoice => ({
  key: `${numeric ? "num:" : ""}${negated ? "not:" : ""}${op}`,
  op,
  negated,
  label,
  input,
  numeric,
});

export const OPERATORS: Record<FieldKind, OperatorChoice[]> = {
  string: [
    choice("EQ", false, "is", "text"),
    choice("NEQ", false, "is not", "text"),
    choice("CONTAINS", false, "contains", "text"),
    choice("CONTAINS", true, "does not contain", "text"),
    choice("IN", false, "is any of", "list-text"),
    choice("IN", true, "is none of", "list-text"),
    choice("HAS", false, "has any value", "none"),
    choice("HAS", true, "is empty", "none"),
  ],
  number: [
    choice("EQ", false, "equals", "number", true),
    choice("NEQ", false, "does not equal", "number", true),
    choice("GT", false, "is greater than", "number"),
    choice("GTE", false, "is at least", "number"),
    choice("LT", false, "is less than", "number"),
    choice("LTE", false, "is at most", "number"),
    choice("HAS", false, "has any value", "none"),
    choice("HAS", true, "is empty", "none"),
  ],
  enumeration: [
    choice("EQ", false, "is", "enum"),
    choice("NEQ", false, "is not", "enum"),
    choice("IN", false, "is any of", "enum-multi"),
    choice("IN", true, "is none of", "enum-multi"),
    choice("HAS", false, "has any value", "none"),
    choice("HAS", true, "is empty", "none"),
  ],
  boolean: [choice("EQ", false, "is", "boolean"), choice("HAS", false, "has any value", "none"), choice("HAS", true, "is empty", "none")],
  // GT/LT compare numbers and HubSpot dates are text, so before/after would never match. CONTAINS on
  // the day matches both a date ("2026-03-31") and a date-time ("2026-03-31T09:00:00Z").
  date: [
    choice("CONTAINS", false, "is on", "date"),
    choice("CONTAINS", true, "is not on", "date"),
    choice("HAS", false, "has any value", "none"),
    choice("HAS", true, "is empty", "none"),
  ],
  "li-sku": [
    choice("HAS_SKU", false, "include", "text"),
    choice("HAS_SKU", true, "do not include", "text"),
    choice("SKU_PREFIX", false, "include one starting with", "text"),
    choice("SKU_PREFIX", true, "include none starting with", "text"),
  ],
  "li-product": [choice("PRODUCT_ID_IN", false, "include any of the product ids", "list-text"), choice("PRODUCT_ID_IN", true, "include none of the product ids", "list-text")],
  "li-recurring": [choice("HAS_RECURRING", false, "are on the deal", "none"), choice("HAS_RECURRING", true, "are not on the deal", "none")],
  "li-total": [choice("TOTAL_GT", false, "is greater than", "number"), choice("TOTAL_GT", true, "is at most", "number")],
  "li-count": [choice("COUNT_GT", false, "is greater than", "number"), choice("COUNT_GT", true, "is at most", "number")],
};

const GENERIC_LABEL: Record<string, string> = {
  EQ: "is exactly",
  NEQ: "is not",
  IN: "is any of",
  GT: "is greater than",
  GTE: "is at least",
  LT: "is less than",
  LTE: "is at most",
  HAS: "has any value",
  CONTAINS: "contains",
  HAS_SKU: "include",
  SKU_PREFIX: "include one starting with",
  HAS_RECURRING: "are on the deal",
  TOTAL_GT: "is greater than",
  COUNT_GT: "is greater than",
  PRODUCT_ID_IN: "include any of the product ids",
};

function genericInput(op: string): ValueInput {
  if (op === "HAS" || op === "HAS_RECURRING") return "none";
  if (op === "IN" || op === "PRODUCT_ID_IN") return "list-text";
  if (["GT", "GTE", "LT", "LTE", "TOTAL_GT", "COUNT_GT"].includes(op)) return "number";
  return "text";
}

export const LINE_ITEM_FIELDS: FieldDef[] = [
  { key: "lineItems.sku", source: "lineItems", label: "Line item SKUs", kind: "li-sku" },
  { key: "lineItems.product", source: "lineItems", label: "Line item products", kind: "li-product" },
  { key: "lineItems.recurring", source: "lineItems", label: "Recurring line items", kind: "li-recurring" },
  { key: "lineItems.total", source: "lineItems", label: "Total of line item amounts", kind: "li-total" },
  { key: "lineItems.count", source: "lineItems", label: "Number of line items", kind: "li-count" },
];

const LINE_ITEM_FIELD_BY_OP: Record<string, string> = {
  HAS_SKU: "lineItems.sku",
  SKU_PREFIX: "lineItems.sku",
  PRODUCT_ID_IN: "lineItems.product",
  HAS_RECURRING: "lineItems.recurring",
  TOTAL_GT: "lineItems.total",
  COUNT_GT: "lineItems.count",
};

export interface SchemaProperty {
  name: string;
  label: string;
  type: string;
}

function kindOf(type: string | undefined): PropertyKind {
  return type === "number" || type === "enumeration" || type === "boolean" || type === "date" ? type : "string";
}

function humanize(name: string): string {
  return name.replace(/^hs_/, "").replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

/**
 * The fields the builder offers: every deal and company property in the org's HubSpot property
 * list (a rule-read property is loaded into the quote context) plus the always-loaded
 * ones, labeled and typed from that list when it is available, and the line-item fields.
 */
export function buildFieldCatalog(schema: { deals?: SchemaProperty[]; companies?: SchemaProperty[] } | null): FieldDef[] {
  const fields = (source: "deal" | "company", loaded: string[], props: SchemaProperty[] | undefined): FieldDef[] =>
    [...new Set([...loaded, ...(props ?? []).map((p) => p.name)])]
      .map((name) => {
        const found = props?.find((p) => p.name === name);
        return { key: `${source}.${name}`, source, property: name, label: found?.label || (props ? humanize(name) : name), kind: kindOf(found?.type) };
      })
      .sort((a, b) => a.label.localeCompare(b.label));
  return [...fields("deal", CONDITION_DEAL_PROPERTIES, schema?.deals), ...fields("company", COMPANY_PROPERTIES, schema?.companies), ...LINE_ITEM_FIELDS];
}

export function fieldKeyOf(leaf: Record<string, unknown>): string {
  const op = String(leaf.op);
  if (LINE_ITEM_FIELD_BY_OP[op]) return LINE_ITEM_FIELD_BY_OP[op];
  return `${typeof leaf.source === "string" ? leaf.source : "deal"}.${typeof leaf.property === "string" ? leaf.property : ""}`;
}

/** The field a row reads, including a stand-in for a property the catalog does not list (flagged only for unloaded sources). */
export function fieldForRow(row: CondRow, catalog: FieldDef[]): FieldDef | null {
  const key = fieldKeyOf(row.leaf);
  const found = catalog.find((f) => f.key === key);
  if (found) return found;
  const property = typeof row.leaf.property === "string" ? row.leaf.property : "";
  if (!property) return null;
  const source = typeof row.leaf.source === "string" ? row.leaf.source : "deal";
  const problem =
    source === "contact" || source === "quote"
      ? `Quoting does not load ${source} data, so a ${source} condition can never match and the rule cannot be saved.`
      : undefined;
  return { key, source: source === "company" ? "company" : "deal", property, label: `${source}.${property}`, kind: "string", ...(problem ? { problem } : {}) };
}

/** The operator choice a row uses; a stored combination the field's list lacks gets a generic label. */
export function operatorForRow(row: CondRow, kind: FieldKind): OperatorChoice {
  const op = String(row.leaf.op);
  const numeric = row.numeric === true;
  const found = OPERATORS[kind].find((c) => c.op === op && c.negated === row.negated && c.numeric === numeric);
  if (found) return found;
  if (numeric) return choice(op, row.negated, `${op === "NEQ" ? "does not equal" : "equals"} (as a number)`, "number", true);
  const label = GENERIC_LABEL[op] ?? op;
  return choice(op, row.negated, row.negated ? `does not meet "${label}"` : label, genericInput(op));
}

export function operatorChoicesFor(row: CondRow, kind: FieldKind): OperatorChoice[] {
  const current = operatorForRow(row, kind);
  const list = OPERATORS[kind];
  return list.some((c) => c.key === current.key) ? list : [...list, current];
}

function valueKey(op: string): "sku" | "prefix" | "value" | null {
  if (op === "HAS_SKU") return "sku";
  if (op === "SKU_PREFIX") return "prefix";
  if (op === "HAS" || op === "HAS_RECURRING") return null;
  return "value";
}

function defaultValue(input: ValueInput): unknown {
  if (input === "none") return undefined;
  if (input === "list-text" || input === "enum-multi") return [];
  return "";
}

function makeLeaf(field: FieldDef, c: OperatorChoice, value: unknown): Record<string, unknown> {
  const leaf: Record<string, unknown> = { op: c.op };
  if (field.source !== "lineItems") {
    leaf.source = field.source;
    leaf.property = field.property;
  }
  const key = valueKey(c.op);
  if (key && value !== undefined) leaf[key] = value;
  return leaf;
}

/** The row's value as the UI edits it: a string, or a list of strings. */
export function rowValue(row: CondRow): string | string[] {
  const key = valueKey(String(row.leaf.op));
  const raw = key ? row.leaf[key] : undefined;
  if (Array.isArray(raw)) return raw.map(String);
  return raw === undefined || raw === null ? "" : String(raw);
}

/** A UI value converted to what the grammar stores for this input: numbers as numbers, lists as arrays. */
export function encodeValue(input: ValueInput, value: string | string[]): unknown {
  if (input === "none") return undefined;
  if (input === "list-text" || input === "enum-multi") {
    const parts = Array.isArray(value) ? value : value.split(",");
    return parts.map((p) => p.trim()).filter(Boolean);
  }
  const text = Array.isArray(value) ? value.join(",") : value;
  if (input === "number") {
    const n = text.trim() === "" ? NaN : Number(text);
    return Number.isFinite(n) ? n : text;
  }
  return text;
}

export function newRow(field: FieldDef): CondRow {
  const c = OPERATORS[field.kind][0];
  return { kind: "row", negated: c.negated, ...(c.numeric ? { numeric: true } : {}), leaf: makeLeaf(field, c, defaultValue(c.input)) };
}

export function blankRow(): CondRow {
  return { kind: "row", negated: false, leaf: { op: "EQ", source: "deal", property: "", value: "" } };
}

export function withOperator(row: CondRow, field: FieldDef, key: string): CondRow {
  const next = operatorChoicesFor(row, field.kind).find((c) => c.key === key);
  if (!next) return row;
  const current = operatorForRow(row, field.kind);
  const value = current.input === next.input ? encodeValue(next.input, rowValue(row)) : defaultValue(next.input);
  return { kind: "row", negated: next.negated, ...(next.numeric ? { numeric: true } : {}), leaf: makeLeaf(field, next, value) };
}

export function withValue(row: CondRow, field: FieldDef, value: string | string[]): CondRow {
  const c = operatorForRow(row, field.kind);
  const key = valueKey(c.op);
  if (!key) return row;
  return { ...row, leaf: { ...row.leaf, [key]: encodeValue(c.input, value) } };
}

// ── Tree edits by path (indices into nested group items; [] is the root) ─────

export type Path = number[];

export function itemAt(root: CondItem, path: Path): CondItem {
  return path.reduce<CondItem>((node, i) => (node as CondGroup).items[i], root);
}

export function replaceAt(root: CondItem, path: Path, next: CondItem): CondItem {
  if (path.length === 0) return next;
  const [head, ...rest] = path;
  const group = root as CondGroup;
  return { ...group, items: group.items.map((child, i) => (i === head ? replaceAt(child, rest, next) : child)) };
}

/** Removes the item; a group left empty is removed too, and an empty root means no condition. */
export function removeAt(root: CondItem, path: Path): CondItem | null {
  if (path.length === 0) return null;
  const parentPath = path.slice(0, -1);
  const parent = itemAt(root, parentPath) as CondGroup;
  const items = parent.items.filter((_, i) => i !== path[path.length - 1]);
  if (items.length === 0) return removeAt(root, parentPath);
  return replaceAt(root, parentPath, { ...parent, items });
}

/** Adds an item to the group at path; a row at the root is first wrapped in an AND group. */
export function addAt(root: CondItem | null, path: Path, item: CondItem): CondItem {
  if (root === null) return item;
  if (path.length === 0 && root.kind === "row") return { kind: "group", join: "ALL", negated: false, items: [root, item] };
  const group = itemAt(root, path) as CondGroup;
  return replaceAt(root, path, { ...group, items: [...group.items, item] });
}

export function newGroup(join: Join = "ANY"): CondGroup {
  return { kind: "group", join, negated: false, items: [blankRow()] };
}
