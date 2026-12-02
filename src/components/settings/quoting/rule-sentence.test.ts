import { describe, expect, it } from "vitest";
import type { PricingRule } from "@/lib/quoting/rules/types";
import { buildFieldCatalog } from "./condition-model";
import { describeCondition, describePricingRule, describeSectionRule, formatAmount, formatMoney } from "./rule-sentence";

const catalog = buildFieldCatalog({
  deals: [
    { name: "deal_currency_code", label: "Deal currency", type: "enumeration" },
    { name: "amount", label: "Amount", type: "number" },
    { name: "pricing_confirmed", label: "Pricing confirmed", type: "boolean" },
    { name: "closedate", label: "Close date", type: "date" },
  ],
  companies: [{ name: "country", label: "Country", type: "string" }],
});

const rule = (action: unknown, appliesTo: unknown = { all: true }, when: unknown = null) => ({ schemaVersion: 1, when, appliesTo, action }) as PricingRule;

describe("money formatting", () => {
  it("formats one currency plainly and several with their codes", () => {
    expect(formatAmount(1400, "USD")).toBe("$1,400");
    expect(formatAmount(9.5, "GBP")).toBe("£9.50");
    expect(formatMoney({ USD: 120 })).toBe("$120");
    expect(formatMoney({ USD: 120, GBP: 95 })).toBe("$120 in USD or £95 in GBP");
    expect(formatMoney({})).toBe("(not entered yet)");
    expect(formatAmount(5, "ZZZZ")).toBe("5 ZZZZ");
  });
});

describe("condition sentences", () => {
  it("reads rows with labels, plain-English operators and formatted values", () => {
    expect(describeCondition({ op: "EQ", source: "deal", property: "deal_currency_code", value: "GBP" }, catalog)).toBe("Deal currency is GBP");
    expect(describeCondition({ op: "GTE", source: "deal", property: "amount", value: 50000 }, catalog)).toBe("Amount is at least 50,000");
    expect(describeCondition({ op: "NOT", child: { op: "IN", source: "deal", property: "deal_currency_code", value: ["GBP", "EUR", "AUD"] } }, catalog)).toBe(
      "Deal currency is none of GBP, EUR or AUD"
    );
    expect(describeCondition({ op: "EQ", source: "deal", property: "pricing_confirmed", value: "true" }, catalog)).toBe("Pricing confirmed is Yes");
    expect(describeCondition({ op: "CONTAINS", source: "deal", property: "closedate", value: "2026-03-31" }, catalog)).toBe("Close date is on 2026-03-31");
    expect(describeCondition({ op: "HAS_RECURRING" }, catalog)).toBe("Recurring line items are on the deal");
    expect(describeCondition({ op: "SKU_PREFIX", prefix: "Seat-" }, catalog)).toBe("Line item SKUs include one starting with Seat-");
    expect(describeCondition({ op: "EQ", source: "deal", property: "amount", value: "" }, catalog)).toBe("Amount is exactly (not entered yet)");
    const numericEq = { op: "ALL", children: [{ op: "GTE", source: "deal", property: "amount", value: 5000 }, { op: "LTE", source: "deal", property: "amount", value: 5000 }] };
    expect(describeCondition(numericEq, catalog)).toBe("Amount equals 5,000");
    const numericNeq = { op: "ANY", children: [{ op: "GT", source: "deal", property: "amount", value: 5000 }, { op: "LT", source: "deal", property: "amount", value: 5000 }] };
    expect(describeCondition(numericNeq, catalog)).toBe("Amount does not equal 5,000");
  });

  it("joins groups with and/or and brackets nested groups", () => {
    const node = {
      op: "ALL",
      children: [
        { op: "EQ", source: "deal", property: "deal_currency_code", value: "GBP" },
        { op: "ANY", children: [{ op: "TOTAL_GT", value: 50000 }, { op: "NOT", child: { op: "HAS", source: "company", property: "country" } }] },
      ],
    };
    expect(describeCondition(node, catalog)).toBe("Deal currency is GBP and (Total of line item amounts is greater than 50,000 or Country is empty)");
    expect(describeCondition({ op: "NOT", child: { op: "ALL", children: [node.children[0], node.children[0]] } }, catalog)).toBe(
      "it is not true that (Deal currency is GBP and Deal currency is GBP)"
    );
  });

  it("says when a condition is held in JSON instead of guessing", () => {
    expect(describeCondition({ op: "NOT", child: { op: "NOT", child: { op: "HAS_RECURRING" } } }, catalog)).toBe("a condition written in JSON");
  });
});

describe("pricing rule sentences", () => {
  it("describes every action type with its numbers", () => {
    expect(describePricingRule(rule({ type: "flat", flatPrice: { USD: 20000 } }), catalog)).toBe(
      "All line items are each charged a flat $20,000 per line, whatever the quantity, on every deal. Deals in a currency other than USD are skipped by this rule."
    );
    expect(describePricingRule(rule({ type: "perUnit", unitPrice: { USD: 120, GBP: 95 } }, { skuPrefix: "Seat-" }), catalog)).toBe(
      "Line items whose SKU starts with Seat- are charged $120 in USD or £95 in GBP per unit, on every deal. Deals in a currency other than GBP or USD are skipped by this rule."
    );
    const tiers = [
      { upTo: 100, unitPrice: { USD: 10 } },
      { upTo: null, unitPrice: { USD: 8 } },
    ];
    expect(describePricingRule(rule({ type: "tiered", mode: "graduated", tiers }), catalog)).toContain(
      "graduated tiers, where each unit costs the rate of its own tier: 1 to 100 units at $10 each; 101 and above units at $8 each"
    );
    expect(describePricingRule(rule({ type: "tiered", mode: "volume", tiers }), catalog)).toContain("every unit costs the rate of the tier the line's quantity falls in");
    expect(describePricingRule(rule({ type: "tiered", mode: "block", tiers: [{ upTo: null, flatPrice: { USD: 4500 }, blockSize: 250 }] }), catalog)).toContain(
      "are charged $4,500 per block of 250 units, and a part block is charged in full"
    );
    expect(describePricingRule(rule({ type: "discount", percent: 15 }, { skus: ["A", "B"] }), catalog)).toBe(
      "Line items with SKU A or B get 15% off the price set by earlier rules, on every deal."
    );
    expect(describePricingRule(rule({ type: "discount", amount: { GBP: 2000 } }, { productIds: ["2001"] }), catalog)).toContain(
      "Line items for product id 2001 each get £2,000 off the line price set by earlier rules"
    );
    expect(describePricingRule(rule({ type: "minimum", scope: "line", amount: { USD: 500 } }), catalog)).toContain("are each raised to at least $500 when a line prices lower");
    expect(describePricingRule(rule({ type: "minimum", scope: "total", amount: { USD: 12000 } }), catalog)).toContain(
      "are raised together to at least $12,000 when their combined price is lower"
    );
  });

  it("adds the condition and updates as the draft changes", () => {
    const when = { op: "EQ", source: "deal", property: "deal_currency_code", value: "GBP" };
    expect(describePricingRule(rule({ type: "discount", percent: 10 }, { all: true }, when), catalog)).toBe(
      "All line items get 10% off the price set by earlier rules, but only on deals where Deal currency is GBP."
    );
    expect(describePricingRule(rule({ type: "discount", percent: 12 }, { all: true }, when), catalog)).toContain("12% off");
    expect(describePricingRule(rule({ type: "perUnit", unitPrice: {} }), catalog)).toContain("charged (not entered yet) per unit");
    expect(describePricingRule(rule({ type: "discount", percent: 5 }, { all: true }, { op: "NOT", child: { op: "NOT", child: { op: "HAS_RECURRING" } } }), catalog)).toBe(
      "All line items get 5% off the price set by earlier rules, but only on deals that match a condition written in JSON."
    );
  });
});

describe("section rule sentences", () => {
  it("covers no rule on or off by default, and a rule", () => {
    expect(describeSectionRule(null, true, catalog)).toMatch(/starts in every new quote/);
    expect(describeSectionRule(null, false, catalog)).toMatch(/only when a rep or the template adds it/);
    expect(describeSectionRule({ op: "SKU_PREFIX", prefix: "SRV-" }, false, catalog)).toBe(
      "Quoting adds this section to a quote automatically when Line item SKUs include one starting with SRV-."
    );
  });
});
