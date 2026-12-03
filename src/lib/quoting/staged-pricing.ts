/**
 * Prices a quote's staged lines the way the push will: live lines through the same
 * baseline reprice uses, new lines from the catalog in the deal currency, then the org's active
 * rules and pinning overrides through priceDeal. Never writes. With the pricing capability off,
 * every line is shown at the price HubSpot holds or the push will create it at, with no rules.
 */
import { getQuotingCapabilities } from "./capabilities";
import { fetchLiveDealContext, type DealContextReader } from "./context";
import {
  lastWrittenBaseline,
  loadActiveRules,
  loadPinningOverrides,
  loadRuleReferencedProperties,
  priceDeal,
  pricingInputFromContext,
  toRuleInput,
  type DealPricing,
  type DealPricingInput,
  type DealPricingLine,
} from "./pricing";
import { loadPriceBookContext } from "./price-book-store";
import { readCatalog, type ProductReader } from "./products";
import { stagedPricingInput, type StagedLine, type StagedPricingProblem } from "./staged-lines";
import type { AppliedRule } from "./rules/types";
import { lineTerm, termTotals, type TermTotals } from "./term";

export interface StagedLinePrice {
  key: string;
  listUnitPrice: number;
  unitPrice: number;
  amount: number;
  appliedRules: AppliedRule[];
  overridden: boolean;
  overrideReason: string | null;
  /** The price book entry that priced the line, or why an existing entry was not used. */
  bookName: string | null;
  bookNote: "currency" | null;
  /** A book line edited in HubSpot away from the price the app last wrote. */
  manualEdit: { hubspotPrice: number; writtenPrice: number } | null;
  /** The billing frequency (null: one-time), the term in months and the line's term value (amount x periods). */
  frequency?: string | null;
  termMonths?: number | null;
  termValue?: number;
}

export interface StagedPricingResult {
  currency: string;
  pricingEnabled: boolean;
  /** Active pricing rules in the org; 0 means every line pushes at catalog or HubSpot price. */
  activeRuleCount: number;
  lines: StagedLinePrice[];
  problems: StagedPricingProblem[];
  /** Information about a line that does not block the push, such as a flat price HubSpot cannot hold to the cent. */
  notices: StagedPricingProblem[];
  totals: { list: number; computed: number; discountAmount: number };
  /** ACV, TCV, ARR and one-time fees of the lines as they will push (term.ts). */
  termTotals?: TermTotals;
}

/**
 * Adds each line's frequency, term and term value, and the quote's term totals. The term is
 * the staged line's (12 for a year row), the frequency the pricing input's (HubSpot's or the catalog's).
 */
export function withTerms<T extends Omit<StagedPricingResult, "pricingEnabled" | "activeRuleCount">>(staged: StagedLine[], input: DealPricingInput, result: T): T {
  const stagedByKey = new Map(staged.map((l) => [l.key, l]));
  const frequencyById = new Map(input.lineItems.map((li) => [li.lineItemId, li.recurringBillingPeriod]));
  const lines = result.lines.map((line) => {
    const s = stagedByKey.get(line.key);
    const frequency = frequencyById.get(s?.hubspotId ?? line.key) ?? null;
    const t = lineTerm({ amount: line.amount, frequency, termMonths: s?.termMonths ?? null });
    return { ...line, frequency, termMonths: t.termMonths, termValue: t.termCents / 100 };
  });
  return { ...result, lines, termTotals: termTotals(lines.map((l) => ({ amount: l.amount, frequency: l.frequency, termMonths: l.termMonths }))) };
}

function flatRoundingMessage(line: DealPricingLine): string {
  const { flatAmount, engineAmount, heldAmount } = line.flatRounding!;
  const gap = Math.abs(Math.round((engineAmount - heldAmount) * 100)) / 100;
  const target = flatAmount === engineAmount ? `the ${engineAmount.toFixed(2)} flat price` : `the ${engineAmount.toFixed(2)} the rules set from the ${flatAmount.toFixed(2)} flat price`;
  return `HubSpot will hold ${heldAmount.toFixed(2)}, ${gap.toFixed(2)} ${heldAmount < engineAmount ? "under" : "over"} ${target}, because it stores a unit price of ${line.computedUnitPrice.toFixed(2)} times the quantity ${line.quantity}.`;
}

/** Pure: the per-staged-line view of a pricing (or of the input alone when pricing is off). */
export function summarizeStagedPricing(
  staged: StagedLine[],
  input: DealPricingInput,
  pricing: DealPricing | null,
  problems: StagedPricingProblem[]
): Omit<StagedPricingResult, "pricingEnabled" | "activeRuleCount"> {
  const keyOf = new Map(staged.map((line) => [line.hubspotId ?? line.key, line.key]));
  const cents = (n: number) => Math.round(n * 100);
  if (pricing) {
    return {
      currency: pricing.currency,
      lines: pricing.lines.map((line) => ({
        key: keyOf.get(String(line.lineItemId)) ?? String(line.lineItemId),
        listUnitPrice: line.listUnitPrice,
        unitPrice: line.computedUnitPrice,
        amount: line.computedAmount,
        appliedRules: line.appliedRules,
        overridden: line.overridden,
        overrideReason: line.overrideReason ?? null,
        bookName: line.bookName ?? null,
        bookNote: line.bookNote ?? null,
        manualEdit: line.manualEdit ?? null,
      })),
      problems,
      notices: pricing.lines.flatMap((line) => (line.flatRounding ? [{ key: keyOf.get(String(line.lineItemId)) ?? String(line.lineItemId), message: flatRoundingMessage(line) }] : [])),
      totals: { list: pricing.totals.list, computed: pricing.totals.computed, discountAmount: pricing.totals.discountAmount },
    };
  }
  let listCents = 0;
  let totalCents = 0;
  const lines = input.lineItems.map((li) => {
    const unitPrice = input.currentPriceById.get(li.lineItemId) ?? 0;
    const amount = input.currentAmountById?.get(li.lineItemId) ?? unitPrice * li.quantity;
    listCents += cents(unitPrice * li.quantity);
    totalCents += cents(amount);
    return {
      key: keyOf.get(li.lineItemId) ?? li.lineItemId,
      listUnitPrice: unitPrice,
      unitPrice,
      amount,
      appliedRules: [],
      overridden: false,
      overrideReason: null,
      bookName: null,
      bookNote: null,
      manualEdit: null,
    };
  });
  return {
    currency: input.currency,
    lines,
    problems,
    notices: [],
    totals: { list: listCents / 100, computed: totalCents / 100, discountAmount: (listCents - totalCents) / 100 },
  };
}

export async function priceStagedLines(
  orgId: string,
  reader: DealContextReader,
  products: ProductReader,
  dealId: string,
  staged: StagedLine[]
): Promise<StagedPricingResult> {
  const { pricingEnabled } = await getQuotingCapabilities(orgId);
  const ruleProperties = pricingEnabled ? await loadRuleReferencedProperties(orgId) : { deal: [], company: [] };
  const ctx = await fetchLiveDealContext(reader, dealId, [], ruleProperties);
  const book = pricingEnabled
    ? await loadPriceBookContext(
        orgId,
        [...ctx.lineItems.map((li) => li.productId), ...staged.map((line) => line.productId)],
        ctx.lineItems.flatMap((li) => (li.id ? [li.id] : [])),
        { deal: ctx.deal, company: ctx.company }
      )
    : null;
  const live = pricingInputFromContext(ctx, pricingEnabled ? await lastWrittenBaseline(orgId, dealId) : new Map(), book);
  const newProductIds = staged.filter((line) => !line.hubspotId).map((line) => line.productId);
  const catalog = await readCatalog(products, live.currency, newProductIds);
  const { input, problems } = stagedPricingInput(live, staged, catalog, book);
  if (!pricingEnabled) return { ...withTerms(staged, input, summarizeStagedPricing(staged, input, null, problems)), pricingEnabled, activeRuleCount: 0 };
  const rules = (await loadActiveRules(orgId)).map(toRuleInput);
  const pricing = priceDeal(dealId, input, rules, await loadPinningOverrides(orgId, dealId));
  return { ...withTerms(staged, input, summarizeStagedPricing(staged, input, pricing, problems)), pricingEnabled, activeRuleCount: rules.length };
}
