import { emptyForm, type PricingForm } from "./pricing-form";

// Starter rules for the pricing editor. Money amounts are left blank on purpose: a template must never
// be saveable with prices nobody chose, and the editor will not save until each amount is entered.

export interface PricingTemplate {
  id: string;
  name: string;
  summary: string;
  fillIn: string;
  description: string;
  priority: number;
  form: () => PricingForm;
}

const json = (node: unknown) => JSON.stringify(node, null, 2);

export const PRICING_TEMPLATES: PricingTemplate[] = [
  {
    id: "volume-discount",
    name: "Volume discount on large deals",
    summary: "Takes 10% off every line when the line items on a deal add up to more than 50,000 in the deal's currency.",
    fillIn: "Adjust the percent and the threshold in the condition to match your discount policy.",
    description: "10% off every line when line items total more than 50,000.",
    priority: 200,
    form: () => ({ ...emptyForm("discount-percent"), percent: "10", when: json({ op: "TOTAL_GT", value: 50000 }) }),
  },
  {
    id: "regional-eur",
    name: "Regional pricing (EUR)",
    summary: "Sets a per-unit EUR price for a product family on deals whose currency is EUR, so those quotes do not depend on a converted USD price.",
    fillIn: "Enter the SKU prefix of the product family and its EUR unit price.",
    description: "EUR unit price for EUR deals.",
    priority: 100,
    form: () => ({
      ...emptyForm("perUnit"),
      appliesKey: "skuPrefix",
      money: [{ currency: "EUR", amount: "" }],
      when: json({ op: "EQ", source: "deal", property: "deal_currency_code", value: "EUR" }),
    }),
  },
  {
    id: "minimum-contract-value",
    name: "Minimum contract value",
    summary: "Raises the deal total to a floor when the priced line items come in lower, spreading the top-up across the lines.",
    fillIn: "Enter the minimum for each currency you sell in.",
    description: "Minimum contract value across all line items.",
    priority: 300,
    form: () => ({ ...emptyForm("minimum-total"), money: [{ currency: "USD", amount: "" }] }),
  },
  {
    id: "per-seat-tiers",
    name: "Per-seat graduated tiers",
    summary: "Prices seat licenses in graduated tiers of 1 to 10, 11 to 50 and 51 and above, so each seat keeps the rate of its own tier.",
    fillIn: "Enter the SKU prefix of the seat licenses and the unit price for each tier.",
    description: "Graduated seat pricing in three tiers.",
    priority: 100,
    form: () => ({
      ...emptyForm("tiered-graduated"),
      appliesKey: "skuPrefix",
      tiers: [
        { upTo: "10", money: [{ currency: "USD", amount: "" }], blockSize: "" },
        { upTo: "50", money: [{ currency: "USD", amount: "" }], blockSize: "" },
        { upTo: "", money: [{ currency: "USD", amount: "" }], blockSize: "" },
      ],
    }),
  },
];
