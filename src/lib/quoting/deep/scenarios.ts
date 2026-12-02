/**
 * Money scenarios shared by the Postgres consistency suite (money.db.test.ts) and the
 * pure parity suite (parity.test.ts): each is a fake HubSpot deal plus pricing rules scoped to it.
 */
import { dealRule, lines, type FakeDeal } from "./support";

const doc = dealRule;

export interface Scenario {
  name: string;
  deal: FakeDeal;
  rules: Array<{ name: string; priority: number; ruleJson: unknown }>;
  pin?: { line: string; price: number; currency: string; approve: boolean };
  key?: string;
}

const SIXTY = Array.from({ length: 60 }, (_, i) => [`S-${i % 7}`, [19.99, 0.1, 33.33, 1234.56, 0.07, 9.95][i % 6], (i % 5) + 1] as [string, number, number]);

export function scenarios(): Array<[string, Scenario & { key: string }]> {
  const s: Scenario[] = [
    {
      name: "GBP graduated tiers over 35 units beside a HubSpot-discounted line",
      deal: { owner: "hs-1", name: "Graduated GBP", currency: "GBP", lines: lines("m1", [["SEAT-PRO", 750, 35], ["IMPL", 15999, 1, 7999.5], ["PLAT", 41250, 1]]) },
      rules: [
        { name: "graduated", priority: 10, ruleJson: doc("m1", { skus: ["SEAT-PRO"] }, { type: "tiered", mode: "graduated", tiers: [{ upTo: 25, unitPrice: { GBP: 750 } }, { upTo: null, unitPrice: { GBP: 690 } }] }) },
        { name: "amount off", priority: 20, ruleJson: doc("m1", { skus: ["PLAT"] }, { type: "discount", amount: { GBP: 1500 } }) },
      ],
    },
    {
      name: "USD stacking: graduated, volume and block tiers, percent and amount discounts, line and total minimums",
      deal: { owner: "hs-1", name: "Stacked", currency: "USD", lines: lines("m2", [["SEAT-G", 25, 30], ["SEAT-V", 25, 30], ["SEAT-B", 25, 12], ["ADDON", 100, 1], ["SVC", 33.33, 3]]) },
      rules: [
        { name: "g", priority: 1, ruleJson: doc("m2", { skus: ["SEAT-G"] }, { type: "tiered", mode: "graduated", tiers: [{ upTo: 10, unitPrice: { USD: 20 } }, { upTo: 25, unitPrice: { USD: 15 } }, { upTo: null, unitPrice: { USD: 10.005 } }] }) },
        { name: "v", priority: 2, ruleJson: doc("m2", { skus: ["SEAT-V"] }, { type: "tiered", mode: "volume", tiers: [{ upTo: 10, unitPrice: { USD: 20 } }, { upTo: null, unitPrice: { USD: 9.99 } }] }) },
        { name: "b", priority: 3, ruleJson: doc("m2", { skus: ["SEAT-B"] }, { type: "tiered", mode: "block", tiers: [{ upTo: 10, flatPrice: { USD: 100 }, blockSize: 5 }, { upTo: null, flatPrice: { USD: 180 }, blockSize: 10 }] }) },
        { name: "pct", priority: 4, ruleJson: doc("m2", { all: true }, { type: "discount", percent: 12.5 }) },
        { name: "amt", priority: 5, ruleJson: doc("m2", { all: true }, { type: "discount", amount: { USD: 40 } }) },
        { name: "lineMin", priority: 6, ruleJson: doc("m2", { skuPrefix: "SEAT-" }, { type: "minimum", scope: "line", amount: { USD: 250 } }) },
        { name: "totalMin", priority: 7, ruleJson: doc("m2", { all: true }, { type: "minimum", scope: "total", amount: { USD: 1500 } }) },
      ],
    },
    {
      name: "AUD block pricing and a line minimum on a quantity of 30",
      deal: { owner: "hs-1", name: "Australia", currency: "AUD", lines: lines("m3", [["USR", 5, 30], ["USR-B", 600, 12], ["PLAT", 9000, 1]]) },
      rules: [
        { name: "block", priority: 1, ruleJson: doc("m3", { skus: ["USR-B"] }, { type: "tiered", mode: "block", tiers: [{ upTo: null, flatPrice: { AUD: 600 }, blockSize: 5 }] }) },
        { name: "min", priority: 2, ruleJson: doc("m3", { skus: ["USR"] }, { type: "minimum", scope: "line", amount: { AUD: 250 } }) },
      ],
    },
    {
      name: "EUR approved pin beside a flat rule",
      deal: { owner: "hs-1", name: "Euro", currency: "EUR", lines: lines("m4", [["PLAT", 32500, 1], ["SEAT-BASIC", 8750, 1], ["HOST", 21250, 1]]) },
      rules: [{ name: "flat", priority: 1, ruleJson: doc("m4", { skus: ["SEAT-BASIC"] }, { type: "flat", flatPrice: { EUR: 7500 } }) }],
      pin: { line: "m4-1", price: 25000, currency: "EUR", approve: true },
    },
    {
      name: "a pending pin on a 3-unit line with a percent discount",
      deal: { owner: "hs-1", name: "Pending pin", currency: "USD", lines: lines("m5", [["Seat-A", 100, 3], ["Seat-B", 33.33, 7]]) },
      rules: [{ name: "pct", priority: 1, ruleJson: doc("m5", { all: true }, { type: "discount", percent: 17.5 }) }],
      pin: { line: "m5-1", price: 66.67, currency: "USD", approve: false },
    },
    {
      name: "a deal currency no rule configures (JPY) fails closed",
      deal: { owner: "hs-1", name: "Yen", currency: "JPY", lines: lines("m6", [["Seat-A", 1000, 3], ["SVC", 500, 1]]) },
      rules: [
        { name: "usd flat", priority: 1, ruleJson: doc("m6", { all: true }, { type: "flat", flatPrice: { USD: 1 } }) },
        { name: "pct", priority: 2, ruleJson: doc("m6", { all: true }, { type: "discount", percent: 10 }) },
      ],
    },
    {
      name: "60 lines with a percent discount and a total minimum",
      deal: { owner: "hs-1", name: "Sixty", currency: "USD", lines: lines("m7", SIXTY) },
      rules: [
        { name: "pct", priority: 1, ruleJson: doc("m7", { all: true }, { type: "discount", percent: 3.3 }) },
        { name: "floor", priority: 2, ruleJson: doc("m7", { all: true }, { type: "minimum", scope: "total", amount: { USD: 25000.01 } }) },
      ],
    },
    {
      name: "60 untouched lines (no rule) whose float sum drifts",
      deal: { owner: "hs-1", name: "Untouched", currency: "USD", lines: lines("m8", Array.from({ length: 60 }, (_, i) => [`U-${i}`, [19.99, 0.1, 33.33, 1234.56][i % 4], 1] as [string, number, number])) },
      rules: [],
    },
    {
      name: "a flat rule on a quantity-0 line",
      deal: { owner: "hs-1", name: "Zero", currency: "USD", lines: lines("m9", [["Seat-A", 10, 0], ["Seat-B", 10, 1]]) },
      rules: [{ name: "flat", priority: 1, ruleJson: doc("m9", { all: true }, { type: "flat", flatPrice: { USD: 500 } }) }],
    },
    {
      name: "HubSpot line discounts: a repriced percent-discounted line, a repriced per-unit-discounted line and an untouched discounted line",
      deal: {
        owner: "hs-1",
        name: "Discounted",
        currency: "USD",
        lines: [
          { id: "m10-1", sku: "HD-P", price: 100, quantity: 3, discountPercent: 10 },
          { id: "m10-2", sku: "HD-F", price: 50, quantity: 4, discountPerUnit: 5 },
          { id: "m10-3", sku: "HD-U", price: 20, quantity: 5, discountPercent: 25 },
        ],
      },
      rules: [
        { name: "p", priority: 1, ruleJson: doc("m10", { skus: ["HD-P"] }, { type: "perUnit", unitPrice: { USD: 80 } }) },
        { name: "f", priority: 2, ruleJson: doc("m10", { skus: ["HD-F"] }, { type: "perUnit", unitPrice: { USD: 40 } }) },
      ],
    },
    {
      name: "an approved pin on a percent-discounted HubSpot line",
      deal: { owner: "hs-1", name: "Discounted pin", currency: "USD", lines: [{ id: "m11-1", sku: "HD-PIN", price: 200, quantity: 2, discountPercent: 10 }, { id: "m11-2", sku: "PLAIN", price: 75, quantity: 2 }] },
      rules: [],
      pin: { line: "m11-1", price: 150, currency: "USD", approve: true },
    },
  ];
  // Deal ids m1..m11 follow the list order; each scenario's rules are scoped to its own deal.
  return s.map((sc, i) => [sc.name, { ...sc, key: `m${i + 1}` }]);
}

