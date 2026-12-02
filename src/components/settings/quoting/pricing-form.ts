import type { PricingRule } from "@/lib/quoting/rules/types";

export const ACTION_KEYS = [
  "flat",
  "perUnit",
  "tiered-graduated",
  "tiered-volume",
  "tiered-block",
  "discount-percent",
  "discount-amount",
  "minimum-line",
  "minimum-total",
] as const;
export type ActionKey = (typeof ACTION_KEYS)[number];

export const APPLIES_KEYS = ["all", "productIds", "skus", "skuPrefix"] as const;
export type AppliesKey = (typeof APPLIES_KEYS)[number];

export interface Guidance {
  label: string;
  /** What the option does. */
  guidance: string;
  /** When an admin should pick it. */
  when: string;
  /** A worked example with numbers; pricing-form.test.ts checks each number against the engine. */
  example: string;
}

export const ACTION_GUIDANCE: Record<ActionKey, Guidance> = {
  flat: {
    label: "Flat price",
    guidance:
      "Charges one fixed price per matched line, whatever the quantity. Enter the price for each currency you sell in; a deal whose currency has no entry is not priced by this rule.",
    when: "Use it for a platform fee or a fixed-scope service that costs the same however many units the rep enters.",
    example: "A flat price of $20,000 prices a platform line at $20,000 whether its quantity is 1 or 5.",
  },
  perUnit: {
    label: "Per unit",
    guidance:
      "Charges the same price for every unit on each matched line, so a line of 10 units costs ten times the unit price. Enter the unit price for each currency.",
    when: "Use it for seat or user licenses that cost the same per seat at any volume.",
    example: "At $120 per unit, a line of 25 seats is priced at $3,000.",
  },
  "tiered-graduated": {
    label: "Tiered, graduated",
    guidance:
      "Prices each unit at the bracket it falls into and sums the brackets, which gives a blended rate. With brackets up to 100 and up to 500, unit 101 is priced at the second bracket and unit 100 stays at the first.",
    when: "Use it when early units should keep their higher rate as a customer grows, so adding one unit never lowers the total.",
    example: "Units 1 to 100 at $10 and 101 and above at $8 price 150 units at $1,400, which is 100 x $10 plus 50 x $8.",
  },
  "tiered-volume": {
    label: "Tiered, volume",
    guidance:
      "Prices every unit at the single bracket the total quantity lands in. A quantity of 120 against brackets up to 100 and up to 500 prices all 120 units at the second bracket.",
    when: "Use it for volume pricing where crossing a threshold lowers the rate on every unit, not only the units above it.",
    example: "Units 1 to 100 at $10 and 101 and above at $8 price 150 units at $1,200, because all 150 units take the $8 rate.",
  },
  "tiered-block": {
    label: "Tiered, block",
    guidance:
      "Charges a flat price per block of units and rounds a partial block up. With a block size of 250 and a price of 4,500, a quantity of 300 costs two blocks.",
    when: "Use it for packs of records, credits or users that are sold in fixed bundles.",
    example: "Blocks of 250 units at $4,500 price 300 units at $9,000, because 300 units need two blocks.",
  },
  "discount-percent": {
    label: "Discount, percent",
    guidance:
      "Reduces the price produced by earlier rules by a percentage from 0 to 100. Percent discounts do not depend on currency. Give the rule a higher priority number than the price rules it reduces.",
    when: "Use it for a volume, multi-year or partner discount that scales with the price.",
    example: "A 15% discount on a line priced at $10,000 by an earlier rule brings the line to $8,500.",
  },
  "discount-amount": {
    label: "Discount, fixed amount",
    guidance:
      "Takes a fixed amount off the price produced by earlier rules, per currency. The amount must be greater than zero. Give the rule a higher priority number than the price rules it reduces.",
    when: "Use it for a fixed credit such as a migration allowance; it comes off every matched line, so match a single SKU when the credit is once per deal.",
    example: "A $2,500 discount on a line priced at $10,000 brings the line to $7,500, and a line priced under $2,500 stops at $0.",
  },
  "minimum-line": {
    label: "Minimum, per line",
    guidance:
      "Raises any matched line whose computed price is below the amount up to that amount, so no single line falls under the floor.",
    when: "Use it to stop a service or license line from being sold below its cost after discounts.",
    example: "A $500 per-line minimum raises a line priced at $300 to $500 and leaves a line priced at $800 unchanged.",
  },
  "minimum-total": {
    label: "Minimum, deal total",
    guidance:
      "Raises the deal total to the amount when the computed total is lower. Use it for a minimum contract value rather than a per-line floor.",
    when: "Use it for a minimum contract value; the top-up is spread over the matched lines in proportion to their price, so the HubSpot line items add up to the floor.",
    example: "A $12,000 minimum raises lines of $6,000 and $3,000 to $8,000 and $4,000, so the deal totals $12,000.",
  },
};

export const APPLIES_GUIDANCE: Record<AppliesKey, Guidance & { placeholder: string }> = {
  all: {
    label: "Every line item",
    guidance: "The rule prices every line item on the deal. Use it for deal-wide discounts and minimums.",
    when: "Use it for deal-wide discounts and minimum contract values.",
    example: "A 10% discount on every line of a deal with $30,000 and $10,000 lines takes the deal from $40,000 to $36,000.",
    placeholder: "",
  },
  productIds: {
    label: "Specific product ids",
    guidance: "The rule prices only line items whose HubSpot product id is in the list. Separate ids with commas.",
    when: "Use it when a product's SKU changes over time but its HubSpot product record stays the same.",
    example: "Product ids 2001, 2002 price the two license products and leave a training line at its list price.",
    placeholder: "2001, 2002",
  },
  skus: {
    label: "Specific SKUs",
    guidance: "The rule prices only line items whose SKU exactly matches one in the list. Separate SKUs with commas.",
    when: "Use it to price a short, fixed list of products.",
    example: "SKUs Seat-Adv, Seat-Ent price those two SKUs only; Seat-Adv-EU is not matched because a SKU must match exactly.",
    placeholder: "Seat-Adv, Seat-Ent",
  },
  skuPrefix: {
    label: "SKUs matching a prefix",
    guidance: "The rule prices every line item whose SKU starts with the prefix, which covers a product family without listing each SKU.",
    when: "Use it for a product family that gains new SKUs over time.",
    example: "The prefix Seat- matches Seat-Adv and Seat-Ent-EU but not Svc-Seat-Setup.",
    placeholder: "Seat-Prem-",
  },
};

export interface MoneyRow {
  currency: string;
  amount: string;
}
export interface TierRow {
  upTo: string;
  money: MoneyRow[];
  blockSize: string;
}
export interface PricingForm {
  actionKey: ActionKey;
  appliesKey: AppliesKey;
  appliesValue: string;
  money: MoneyRow[];
  percent: string;
  tiers: TierRow[];
  when: string;
}

const blankMoney = (): MoneyRow[] => [{ currency: "USD", amount: "" }];
const tierCount = (key: ActionKey) => (key === "tiered-block" ? 1 : key.startsWith("tiered") ? 2 : 0);

export function emptyForm(actionKey: ActionKey): PricingForm {
  return {
    actionKey,
    appliesKey: "all",
    appliesValue: "",
    money: blankMoney(),
    percent: "",
    tiers: Array.from({ length: tierCount(actionKey) }, () => ({ upTo: "", money: blankMoney(), blockSize: "" })),
    when: "",
  };
}

const CURRENCY_RE = /^[A-Z]{3}$/;

function moneyToObject(rows: MoneyRow[], label: string, min: "zero" | "positive", errors: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  if (rows.length === 0) errors.push(`${label}: add at least one currency.`);
  for (const row of rows) {
    const code = row.currency.trim();
    if (!CURRENCY_RE.test(code)) {
      errors.push(`${label}: "${code}" is not a 3-letter uppercase currency code such as USD.`);
      continue;
    }
    const amount = row.amount.trim() === "" ? NaN : Number(row.amount);
    if (!Number.isFinite(amount)) errors.push(`${label}: enter an amount for ${code}.`);
    else if (min === "positive" && amount <= 0) errors.push(`${label}: the ${code} amount must be greater than 0.`);
    else if (min === "zero" && amount < 0) errors.push(`${label}: the ${code} amount must be 0 or greater.`);
    else out[code] = amount;
  }
  return out;
}

function splitList(text: string): string[] {
  return text.split(",").map((s) => s.trim()).filter(Boolean);
}

export function buildDocument(form: PricingForm): { doc: PricingRule; errors: string[] } {
  const errors: string[] = [];
  let appliesTo: PricingRule["appliesTo"] = { all: true };
  if (form.appliesKey !== "all" && form.appliesValue.trim() === "") errors.push(`Applies to: enter ${APPLIES_GUIDANCE[form.appliesKey].label.toLowerCase()}.`);
  if (form.appliesKey === "productIds") appliesTo = { productIds: splitList(form.appliesValue) };
  else if (form.appliesKey === "skus") appliesTo = { skus: splitList(form.appliesValue) };
  else if (form.appliesKey === "skuPrefix") appliesTo = { skuPrefix: form.appliesValue.trim() };

  let when: PricingRule["when"] = null;
  if (form.when.trim() !== "") {
    try {
      when = JSON.parse(form.when);
    } catch (err) {
      errors.push(`Condition is not valid JSON: ${(err as Error).message}`);
    }
  }

  let action: PricingRule["action"];
  switch (form.actionKey) {
    case "flat":
      action = { type: "flat", flatPrice: moneyToObject(form.money, "Flat price", "zero", errors) };
      break;
    case "perUnit":
      action = { type: "perUnit", unitPrice: moneyToObject(form.money, "Unit price", "zero", errors) };
      break;
    case "discount-percent": {
      const percent = form.percent.trim() === "" ? NaN : Number(form.percent);
      if (!Number.isFinite(percent) || percent < 0 || percent > 100) errors.push("Discount percent must be a number between 0 and 100.");
      action = { type: "discount", percent };
      break;
    }
    case "discount-amount":
      action = { type: "discount", amount: moneyToObject(form.money, "Discount amount", "positive", errors) };
      break;
    case "minimum-line":
    case "minimum-total":
      action = { type: "minimum", amount: moneyToObject(form.money, "Minimum amount", "positive", errors), scope: form.actionKey === "minimum-line" ? "line" : "total" };
      break;
    default: {
      const mode = form.actionKey === "tiered-graduated" ? "graduated" : form.actionKey === "tiered-volume" ? "volume" : "block";
      const tiers = form.tiers.map((tier, i) => {
        const last = i === form.tiers.length - 1;
        const label = `Tier ${i + 1}`;
        let upTo: number | null = null;
        if (!last) {
          upTo = tier.upTo.trim() === "" ? NaN : Number(tier.upTo);
          const previous = form.tiers[i - 1] ? Number(form.tiers[i - 1].upTo) : -Infinity;
          if (!Number.isFinite(upTo)) errors.push(`${label}: enter the quantity this tier runs up to.`);
          else if (upTo <= previous) errors.push(`${label}: the upper quantity must be greater than the previous tier.`);
        }
        const prices = moneyToObject(tier.money, `${label} price`, "zero", errors);
        if (mode === "block") {
          const blockSize = tier.blockSize.trim() === "" ? NaN : Number(tier.blockSize);
          if (!Number.isFinite(blockSize) || blockSize <= 0) errors.push(`${label}: enter a block size greater than 0.`);
          return { upTo, flatPrice: prices, blockSize };
        }
        return { upTo, unitPrice: prices };
      });
      action = { type: "tiered", mode, tiers };
    }
  }
  return { doc: { schemaVersion: 1, when, appliesTo, action }, errors };
}

function rowsOf(money: unknown): MoneyRow[] {
  const entries = money && typeof money === "object" ? Object.entries(money as Record<string, number>) : [];
  return entries.length ? entries.map(([currency, amount]) => ({ currency, amount: String(amount) })) : blankMoney();
}

function sameJson(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameJson(v, b[i]));
  if (a && b && typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a).sort();
    const kb = Object.keys(b).sort();
    return sameJson(ka, kb) && ka.every((k) => sameJson((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return Object.is(a, b);
}

// Product ids are compared as text by the engine, so a stored numeric id is the same rule as its string form.
function withTextProductIds(doc: unknown): unknown {
  const d = doc as { appliesTo?: { productIds?: unknown } };
  if (!d || typeof d !== "object" || !d.appliesTo || !Array.isArray(d.appliesTo.productIds)) return doc;
  return { ...d, appliesTo: { ...d.appliesTo, productIds: d.appliesTo.productIds.map(String) } };
}

function readForm(doc: Partial<PricingRule>): PricingForm | null {
  if (!doc.action || !doc.appliesTo || !("when" in doc)) return null;
  const a = doc.action as unknown as Record<string, unknown>;
  let actionKey: ActionKey | null = null;
  if (a.type === "flat" || a.type === "perUnit") actionKey = a.type;
  else if (a.type === "tiered" && (a.mode === "graduated" || a.mode === "volume" || a.mode === "block")) actionKey = `tiered-${a.mode}`;
  else if (a.type === "discount") actionKey = a.percent !== undefined ? "discount-percent" : "discount-amount";
  else if (a.type === "minimum" && (a.scope === "line" || a.scope === "total")) actionKey = `minimum-${a.scope}`;
  if (!actionKey) return null;

  const form = emptyForm(actionKey);
  const ap = doc.appliesTo as Record<string, unknown>;
  if (Array.isArray(ap.productIds)) Object.assign(form, { appliesKey: "productIds", appliesValue: ap.productIds.join(", ") });
  else if (Array.isArray(ap.skus)) Object.assign(form, { appliesKey: "skus", appliesValue: ap.skus.join(", ") });
  else if (typeof ap.skuPrefix === "string") Object.assign(form, { appliesKey: "skuPrefix", appliesValue: ap.skuPrefix });
  form.when = doc.when ? JSON.stringify(doc.when, null, 2) : "";
  form.money = rowsOf(a.flatPrice ?? a.unitPrice ?? a.amount);
  if (typeof a.percent === "number") form.percent = String(a.percent);
  if (Array.isArray(a.tiers)) {
    form.tiers = (a.tiers as Array<Record<string, unknown>>).map((t) => ({
      upTo: t.upTo === null || t.upTo === undefined ? "" : String(t.upTo),
      money: rowsOf(t.unitPrice ?? t.flatPrice),
      blockSize: t.blockSize === undefined ? "" : String(t.blockSize),
    }));
  }
  return form;
}

/**
 * The guided form for a stored document, or null when the form cannot show it without changing it
 * (an unknown action, a missing or extra field, a value the form would rewrite). The editor then
 * edits the whole document as JSON, so opening and saving a rule never alters it silently.
 */
export function parseDocument(raw: unknown): PricingForm | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const form = readForm(raw as Partial<PricingRule>);
  if (!form) return null;
  return sameJson(withTextProductIds(buildDocument(form).doc), withTextProductIds(raw)) ? form : null;
}
