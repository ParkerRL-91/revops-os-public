import type { PricingRule, RuleNode } from "@/lib/quoting/rules/types";
import { conditionFromJson, fieldForRow, operatorForRow, rowValue, type CondItem, type FieldDef } from "./condition-model";

// Plain-English descriptions of rule documents, shown live as the admin edits.

const BLANK = "(not entered yet)";

/** "$1,400", or "1,400 XYZ" when the code is not a currency Intl knows. */
export function formatAmount(amount: number, currency: string): string {
  if (!Number.isFinite(amount)) return BLANK;
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${amount.toLocaleString("en-US")} ${currency}`;
  }
}

function moneyEntries(money: unknown): [string, number][] {
  if (!money || typeof money !== "object") return [];
  return Object.entries(money as Record<string, unknown>).filter((e): e is [string, number] => typeof e[1] === "number" && Number.isFinite(e[1]));
}

/** "$120" for one currency, "$120 in USD or £95 in GBP" for several. */
export function formatMoney(money: unknown): string {
  const entries = moneyEntries(money);
  if (entries.length === 0) return BLANK;
  if (entries.length === 1) return formatAmount(entries[0][1], entries[0][0]);
  return entries.map(([code, amount]) => `${formatAmount(amount, code)} in ${code}`).join(" or ");
}

const number = (n: number) => n.toLocaleString("en-US");

function quoteList(values: string[], joiner: "or" | "and"): string {
  if (values.length === 0) return BLANK;
  if (values.length === 1) return values[0];
  return `${values.slice(0, -1).join(", ")} ${joiner} ${values[values.length - 1]}`;
}

function describeItem(item: CondItem, catalog: FieldDef[], nested: boolean): string {
  if (item.kind === "group") {
    const parts = item.items.map((child) => describeItem(child, catalog, true));
    const body = parts.length === 0 ? "(no conditions yet)" : parts.join(item.join === "ALL" ? " and " : " or ");
    const wrapped = nested && parts.length > 1 ? `(${body})` : body;
    return item.negated ? `it is not true that ${parts.length > 1 ? `(${body})` : body}` : wrapped;
  }
  const field = fieldForRow(item, catalog);
  if (!field) return "(a condition with no field chosen yet)";
  const c = operatorForRow(item, field.kind);
  const value = rowValue(item);
  let text = "";
  if (c.input !== "none") {
    if (Array.isArray(value)) text = quoteList(value, "or");
    else if (value === "") text = BLANK;
    else if (c.input === "number" && Number.isFinite(Number(value))) text = number(Number(value));
    else text = value;
    if (c.input === "boolean") text = value === "true" ? "Yes" : value === "false" ? "No" : text;
  }
  return [field.label, c.label, text].filter(Boolean).join(" ");
}

/** The condition as a clause, e.g. "Deal currency is GBP and Amount is at least 50,000". */
export function describeCondition(node: unknown, catalog: FieldDef[]): string {
  const parsed = conditionFromJson(node);
  if (!parsed.ok) return "a condition written in JSON";
  if (parsed.state === null) return "";
  return describeItem(parsed.state, catalog, false);
}

function describeApplies(appliesTo: unknown): string {
  const a = (appliesTo ?? {}) as Record<string, unknown>;
  if (Array.isArray(a.productIds)) return `Line items for product id ${quoteList(a.productIds.map(String), "or")}`;
  if (Array.isArray(a.skus)) return `Line items with SKU ${quoteList(a.skus.map(String), "or")}`;
  if (typeof a.skuPrefix === "string") return `Line items whose SKU starts with ${a.skuPrefix || BLANK}`;
  return "All line items";
}

function tierRange(from: number, upTo: number | null): string {
  return upTo === null ? `${number(from)} and above` : `${number(from)} to ${number(upTo)}`;
}

function describeAction(action: Record<string, unknown>): string {
  switch (action.type) {
    case "flat":
      return `are each charged a flat ${formatMoney(action.flatPrice)} per line, whatever the quantity`;
    case "perUnit":
      return `are charged ${formatMoney(action.unitPrice)} per unit`;
    case "tiered": {
      const tiers = Array.isArray(action.tiers) ? (action.tiers as Array<Record<string, unknown>>) : [];
      let from = 1;
      const parts = tiers.map((t) => {
        const upTo = typeof t.upTo === "number" ? t.upTo : null;
        const range = tierRange(from, upTo);
        from = upTo === null ? from : upTo + 1;
        if (action.mode === "block") return `${range} units at ${formatMoney(t.flatPrice)} per block of ${typeof t.blockSize === "number" ? number(t.blockSize) : BLANK} units`;
        return `${range} units at ${formatMoney(t.unitPrice)} each`;
      });
      if (action.mode === "graduated") return `are priced in graduated tiers, where each unit costs the rate of its own tier: ${parts.join("; ")}`;
      if (action.mode === "volume") return `are priced by volume, where every unit costs the rate of the tier the line's quantity falls in: ${parts.join("; ")}`;
      if (tiers.length === 1) return `are charged ${parts[0].replace(/^1 and above units at /, "")}, and a part block is charged in full`;
      return `are charged by the block, and a part block is charged in full: ${parts.join("; ")}`;
    }
    case "discount":
      if (typeof action.percent === "number") return `get ${number(action.percent)}% off the price set by earlier rules`;
      return `each get ${formatMoney(action.amount)} off the line price set by earlier rules`;
    case "minimum":
      return action.scope === "total"
        ? `are raised together to at least ${formatMoney(action.amount)} when their combined price is lower`
        : `are each raised to at least ${formatMoney(action.amount)} when a line prices lower`;
    default:
      return "use an action the form does not describe";
  }
}

function currencies(action: Record<string, unknown>): string[] {
  const sources = action.type === "tiered" && Array.isArray(action.tiers) ? (action.tiers as Array<Record<string, unknown>>).flatMap((t) => [t.unitPrice, t.flatPrice]) : [action.flatPrice, action.unitPrice, action.amount];
  const codes = new Set<string>();
  for (const money of sources) for (const [code] of moneyEntries(money)) codes.add(code);
  return [...codes].sort();
}

/** What a pricing rule does, in one or two sentences. */
export function describePricingRule(doc: PricingRule, catalog: FieldDef[]): string {
  const action = (doc.action ?? {}) as unknown as Record<string, unknown>;
  const condition = doc.when ? describeCondition(doc.when, catalog) : "";
  const inJson = doc.when ? !conditionFromJson(doc.when).ok : false;
  const scope = inJson ? ", but only on deals that match a condition written in JSON" : condition ? `, but only on deals where ${condition}` : ", on every deal";
  let text = `${describeApplies(doc.appliesTo)} ${describeAction(action)}${scope}.`;
  const codes = currencies(action);
  if (codes.length > 0) text += ` Deals in a currency other than ${quoteList(codes, "or")} are skipped by this rule.`;
  return text;
}

/** When a section is included, in one sentence. */
export function describeSectionRule(node: RuleNode | null, defaultOn: boolean, catalog: FieldDef[]): string {
  if (node === null) {
    return defaultOn
      ? "This section has no rule and is on by default, so it starts in every new quote."
      : "This section has no rule and is off by default, so it appears only when a rep or the template adds it.";
  }
  return `Quoting adds this section to a quote automatically when ${describeCondition(node, catalog)}.`;
}
