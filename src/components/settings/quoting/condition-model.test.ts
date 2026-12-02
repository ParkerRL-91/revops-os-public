import { describe, expect, it } from "vitest";
import { evaluate, validate } from "@/lib/quoting/rules/evaluate";
import { DEAL_PROPERTIES } from "@/lib/quoting/context-properties";
import {
  addAt,
  blankRow,
  buildFieldCatalog,
  conditionFromJson,
  conditionFromText,
  conditionToJson,
  conditionToText,
  fieldForRow,
  newGroup,
  newRow,
  OPERATORS,
  operatorChoicesFor,
  operatorForRow,
  removeAt,
  rowValue,
  withOperator,
  withValue,
  type CondItem,
  type CondRow,
  type FieldDef,
} from "./condition-model";

const PROPERTY_LEAVES = [
  { op: "EQ", source: "deal", property: "deal_currency_code", value: "GBP" },
  { op: "EQ", property: "amount", value: 50000 },
  { op: "EQ", source: "deal", property: "hs_object_id", value: "1001" },
  { op: "NEQ", source: "company", property: "country", value: "Germany" },
  { op: "IN", source: "deal", property: "dealtype", value: ["newbusiness", "renewal"] },
  { op: "IN", source: "deal", property: "number_of_seats", value: [1, 2] },
  { op: "GT", source: "deal", property: "amount", value: 10000 },
  { op: "GTE", source: "deal", property: "amount", value: "25000" },
  { op: "LT", source: "deal", property: "number_of_seats", value: 5 },
  { op: "LTE", source: "deal", property: "number_of_seats", value: 10 },
  { op: "HAS", source: "deal", property: "contract_start_date" },
  { op: "CONTAINS", source: "company", property: "name", value: "acme" },
  { op: "EQ", source: "deal", property: "pricing_confirmed", value: true },
];
const LINE_ITEM_LEAVES = [
  { op: "HAS_SKU", sku: "Seat-Adv" },
  { op: "SKU_PREFIX", prefix: "SRV-" },
  { op: "HAS_RECURRING" },
  { op: "TOTAL_GT", value: 50000 },
  { op: "COUNT_GT", value: 3 },
  { op: "PRODUCT_ID_IN", value: ["2001", 2002] },
];
const LEAVES = [...PROPERTY_LEAVES, ...LINE_ITEM_LEAVES];

const SHAPES: Array<[string, unknown]> = [
  ...LEAVES.map((leaf) => [`leaf ${leaf.op}`, leaf] as [string, unknown]),
  ...LEAVES.map((leaf) => [`NOT ${leaf.op}`, { op: "NOT", child: leaf }] as [string, unknown]),
  ["ALL of two", { op: "ALL", children: [LEAVES[0], LEAVES[6]] }],
  ["ANY of three", { op: "ANY", children: [LEAVES[0], LEAVES[13], LEAVES[17]] }],
  ["single-child ALL", { op: "ALL", children: [LEAVES[1]] }],
  ["empty ALL (incomplete draft)", { op: "ALL", children: [] }],
  ["NOT around a group", { op: "NOT", child: { op: "ANY", children: [LEAVES[0], LEAVES[3]] } }],
  [
    "nested groups three deep",
    {
      op: "ALL",
      children: [
        { op: "HAS", source: "deal", property: "contract_start_date" },
        { op: "ANY", children: [{ op: "NOT", child: { op: "ALL", children: [LEAVES[4], LEAVES[13]] } }, { op: "NOT", child: LEAVES[14] }] },
      ],
    },
  ],
  ["incomplete leaf", { op: "EQ", source: "deal", property: "", value: "" }],
  ["leaf with a contact source", { op: "EQ", source: "contact", property: "email", value: "a@example.com" }],
];

describe("condition builder round-trip", () => {
  it.each(SHAPES)("JSON -> state -> JSON is the identity: %s", (_name, json) => {
    const parsed = conditionFromJson(json);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(conditionToJson(parsed.state)).toEqual(json);
  });

  it.each(SHAPES)("state -> JSON -> state is the identity: %s", (_name, json) => {
    const first = conditionFromJson(json);
    if (!first.ok) throw new Error(first.reason);
    const again = conditionFromJson(conditionToJson(first.state));
    expect(again).toEqual(first);
  });

  it("round-trips the text form, including the versioned envelope sections may store", () => {
    for (const [, json] of SHAPES) {
      const text = JSON.stringify(json);
      const parsed = conditionFromText(text);
      if (!parsed.ok) throw new Error(parsed.reason);
      expect(JSON.parse(conditionToText(parsed.state, parsed.envelope))).toEqual(json);
      const env = conditionFromText(JSON.stringify({ schemaVersion: 1, rule: json }));
      if (!env.ok) throw new Error(env.reason);
      expect(env.envelope).toBe(true);
      expect(JSON.parse(conditionToText(env.state, env.envelope))).toEqual({ schemaVersion: 1, rule: json });
    }
    expect(conditionFromText("  ")).toEqual({ ok: true, state: null, envelope: false });
    expect(conditionToText(null)).toBe("");
  });

  it("evaluates a round-tripped condition exactly like the original", () => {
    const context = { deal: { deal_currency_code: "GBP", amount: "60000", dealtype: "renewal" }, company: { country: "UK", name: "Acme Corp" }, lineItems: [{ sku: "SRV-1", amount: 60000 }] };
    for (const [, json] of SHAPES) {
      if (!validate(json).valid) continue;
      const parsed = conditionFromJson(json);
      if (!parsed.ok) throw new Error(parsed.reason);
      expect(evaluate(conditionToJson(parsed.state)!, context).matched).toBe(evaluate(json as never, context).matched);
    }
  });
});

describe("shapes that stay in JSON", () => {
  it.each([
    ["double negation", { op: "NOT", child: { op: "NOT", child: LEAVES[0] } }, /NOT inside NOT/],
    ["unknown op", { op: "AND", children: [] }, /does not know/],
    ["extra keys on a group", { op: "ALL", children: [LEAVES[0]], label: "x" }, /fields the builder does not know/],
    ["NOT without a child", { op: "NOT" }, /no condition inside/],
    ["object value", { op: "EQ", property: "amount", value: { a: 1 } }, /value the builder cannot show/],
    ["non-object", 42, /not a condition object/],
  ])("%s", (_name, json, reason) => {
    const parsed = conditionFromJson(json);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.reason).toMatch(reason);
  });

  it("explains unparseable text and an unknown envelope version", () => {
    expect(conditionFromText("{")).toMatchObject({ ok: false, reason: expect.stringMatching(/does not parse/) });
    expect(conditionFromText(JSON.stringify({ schemaVersion: 2, rule: LEAVES[0] }))).toMatchObject({ ok: false });
  });
});

const SCHEMA = {
  deals: [
    { name: "deal_currency_code", label: "Currency", type: "enumeration" },
    { name: "amount", label: "Amount", type: "number" },
    { name: "closedate", label: "Close date", type: "date" },
    { name: "pricing_confirmed", label: "Pricing confirmed", type: "boolean" },
    { name: "dealname", label: "Deal name", type: "string" },
    { name: "region_tier", label: "Region tier", type: "enumeration" },
  ],
  companies: [
    { name: "country", label: "Country/Region", type: "string" },
    { name: "industry", label: "Industry", type: "enumeration" },
  ],
};
const catalog = buildFieldCatalog(SCHEMA);
const field = (key: string) => catalog.find((f) => f.key === key)!;

describe("field catalog", () => {
  it("lists every synced deal and company property, labeled from the org schema, plus line-item fields", () => {
    const deal = catalog.filter((f) => f.source === "deal").map((f) => f.property);
    expect(deal.sort()).toEqual([...DEAL_PROPERTIES, "hs_object_id", "pricing_confirmed", "region_tier"].sort());
    expect(field("deal.region_tier")).toMatchObject({ label: "Region tier", kind: "enumeration" });
    expect(field("company.industry")).toMatchObject({ label: "Industry", kind: "enumeration" });
    expect(new Set(catalog.map((f) => f.key)).size).toBe(catalog.length);
    expect(field("deal.deal_currency_code")).toMatchObject({ label: "Currency", kind: "enumeration" });
    expect(field("company.country")).toMatchObject({ label: "Country/Region", kind: "string" });
    expect(catalog.filter((f) => f.source === "lineItems").map((f) => f.kind)).toEqual(["li-sku", "li-product", "li-recurring", "li-total", "li-count"]);
  });

  it("falls back to internal names typed as text when the schema did not load", () => {
    const bare = buildFieldCatalog(null);
    expect(bare.find((f) => f.key === "deal.amount")).toMatchObject({ label: "amount", kind: "string" });
  });

  it("loads a stored property the schema does not list instead of warning it never matches, and still flags a contact source", () => {
    const row = (leaf: Record<string, unknown>): CondRow => ({ kind: "row", negated: false, leaf });
    const unlisted = fieldForRow(row({ op: "EQ", source: "deal", property: "unlisted_prop", value: "x" }), catalog);
    expect(unlisted?.key).toBe("deal.unlisted_prop");
    expect(unlisted?.problem).toBeUndefined();
    expect(fieldForRow(row({ op: "EQ", source: "contact", property: "email", value: "x" }), catalog)?.problem).toMatch(/cannot be saved/);
    expect(fieldForRow(row({ op: "EQ", property: "amount", value: 1 }), catalog)?.key).toBe("deal.amount");
    expect(fieldForRow(blankRow(), catalog)).toBeNull();
  });
});

describe("operators by property type", () => {
  it("offers only type-valid operators with plain-English labels", () => {
    const labels = (kind: keyof typeof OPERATORS) => OPERATORS[kind].map((c) => c.label);
    expect(labels("number")).toContain("is at least");
    expect(labels("number")).not.toContain("contains");
    expect(labels("enumeration")).toEqual(["is", "is not", "is any of", "is none of", "has any value", "is empty"]);
    expect(labels("date")).not.toContain("is greater than");
    for (const list of Object.values(OPERATORS)) for (const c of list) expect(c.label).not.toMatch(/^[A-Z_]+$/);
  });

  it("writes the grammar for each choice, with negated choices as NOT", () => {
    const amount = newRow(field("deal.amount"));
    const gte = withValue(withOperator(amount, field("deal.amount"), "GTE"), field("deal.amount"), "50000");
    expect(conditionToJson(gte)).toEqual({ op: "GTE", source: "deal", property: "amount", value: 50000 });

    const cur = field("deal.deal_currency_code");
    const noneOf = withValue(withOperator(newRow(cur), cur, "not:IN"), cur, ["GBP", "EUR"]);
    expect(conditionToJson(noneOf)).toEqual({ op: "NOT", child: { op: "IN", source: "deal", property: "deal_currency_code", value: ["GBP", "EUR"] } });

    const close = field("deal.closedate");
    const on = withValue(newRow(close), close, "2026-03-31");
    expect(conditionToJson(on)).toEqual({ op: "CONTAINS", source: "deal", property: "closedate", value: "2026-03-31" });
    expect(evaluate(conditionToJson(on)!, { deal: { closedate: "2026-03-31T16:00:00Z" } }).matched).toBe(true);

    const empty = withOperator(newRow(close), close, "not:HAS");
    expect(conditionToJson(empty)).toEqual({ op: "NOT", child: { op: "HAS", source: "deal", property: "closedate" } });

    const sku = field("lineItems.sku");
    const prefix = withValue(withOperator(newRow(sku), sku, "SKU_PREFIX"), sku, "Seat-");
    expect(conditionToJson(prefix)).toEqual({ op: "SKU_PREFIX", prefix: "Seat-" });
    const total = field("lineItems.total");
    expect(conditionToJson(withValue(newRow(total), total, "1000"))).toEqual({ op: "TOTAL_GT", value: 1000 });
    const product = field("lineItems.product");
    expect(conditionToJson(withValue(newRow(product), product, "2001, 2002"))).toEqual({ op: "PRODUCT_ID_IN", value: ["2001", "2002"] });
  });

  it("keeps a value when the new operator takes the same input, and clears it otherwise", () => {
    const amount = field("deal.amount");
    const gt = withValue(withOperator(newRow(amount), amount, "GT"), amount, "10");
    expect(rowValue(withOperator(gt, amount, "LTE"))).toBe("10");
    expect(conditionToJson(withOperator(gt, amount, "HAS"))).toEqual({ op: "HAS", source: "deal", property: "amount" });
  });

  it("shows a stored combination the list lacks with a generic label instead of dropping it", () => {
    const row: CondRow = { kind: "row", negated: true, leaf: { op: "GT", source: "deal", property: "amount", value: 5 } };
    const amount = field("deal.amount");
    expect(operatorForRow(row, amount.kind).label).toBe('does not meet "is greater than"');
    expect(operatorChoicesFor(row, amount.kind).map((c) => c.key)).toContain("not:GT");
  });
});

describe("tree edits", () => {
  const cur: FieldDef = field("deal.deal_currency_code");
  it("adds rows and nested groups, wrapping a single root row in an AND group", () => {
    let root: CondItem | null = addAt(null, [], newRow(cur));
    expect(root.kind).toBe("row");
    root = addAt(root, [], newRow(field("deal.amount")));
    expect(root).toMatchObject({ kind: "group", join: "ALL", items: [{ kind: "row" }, { kind: "row" }] });
    root = addAt(root, [], newGroup("ANY"));
    root = addAt(root, [2], newRow(field("lineItems.recurring")));
    const json = conditionToJson(root) as { children: Array<{ op: string; children?: unknown[] }> };
    expect(json.children[2].op).toBe("ANY");
    expect(json.children[2].children).toHaveLength(2);
  });

  it("removes rows, drops a group left empty, and returns no condition when the root empties", () => {
    const root: CondItem = { kind: "group", join: "ALL", negated: false, items: [newRow(cur), { kind: "group", join: "ANY", negated: false, items: [newRow(cur)] }] };
    const withoutNested = removeAt(root, [1, 0]);
    expect(withoutNested).toMatchObject({ kind: "group", items: [{ kind: "row" }] });
    expect(removeAt(withoutNested!, [0])).toBeNull();
    expect(removeAt(newRow(cur), [])).toBeNull();
  });
});

describe("numeric equals and does not equal", () => {
  const amount = buildFieldCatalog({ deals: [{ name: "amount", label: "Amount", type: "number" }] }).find((f) => f.key === "deal.amount")!;
  const eq = { op: "ALL", children: [{ op: "GTE", source: "deal", property: "amount", value: 5000 }, { op: "LTE", source: "deal", property: "amount", value: 5000 }] };
  const neq = { op: "ANY", children: [{ op: "GT", source: "deal", property: "amount", value: 5000 }, { op: "LT", source: "deal", property: "amount", value: 5000 }] };

  it("writes a number equals as GTE and LTE and a does-not-equal as GT or LT, never as text EQ", () => {
    const row = (key: string) => withValue(withOperator(newRow(amount), amount, key), amount, "5000");
    expect(conditionToJson(row("num:EQ"))).toEqual(eq);
    expect(conditionToJson(row("num:NEQ"))).toEqual(neq);
  });

  it("reads the stored pair back as one row and writes the same JSON again", () => {
    for (const json of [eq, neq, { op: "NOT", child: eq }]) {
      const parsed = conditionFromJson(json);
      expect(parsed.ok && parsed.state?.kind).toBe("row");
      expect(conditionToJson((parsed as { state: CondItem }).state)).toEqual(json);
    }
  });

  it("keeps a similar group that is not a numeric pair as a group", () => {
    const other = { op: "ALL", children: [{ op: "GTE", source: "deal", property: "amount", value: 5000 }, { op: "LTE", source: "deal", property: "amount", value: 6000 }] };
    expect(conditionFromJson(other)).toMatchObject({ ok: true, state: { kind: "group" } });
  });

  it("keeps an unfinished value as a plain EQ so validation still flags it", () => {
    const row = withOperator(newRow(amount), amount, "num:EQ");
    expect(conditionToJson(row)).toMatchObject({ op: "EQ", value: "" });
  });
});
