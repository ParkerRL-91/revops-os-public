export interface RuleNode {
  op: string;
  children?: RuleNode[];
  child?: RuleNode;
  source?: "deal" | "company" | "contact" | "quote";
  property?: string;
  value?: unknown;
  prefix?: string;
  sku?: string;
}

export interface RuleEnvelope {
  schemaVersion: number;
  rule: RuleNode;
}

export type RuleDocument = RuleNode | RuleEnvelope;

export interface LineItem {
  sku?: string;
  name?: string;
  productId?: string | number;
  amount?: number | string;
  quantity?: number | string;
  recurringBillingPeriod?: string | null;
  /** The line's term in months and billing start (YYYY-MM-DD), when the context carries them. */
  termMonths?: number | null;
  startDate?: string | null;
}

export interface RuleContext {
  deal?: Record<string, unknown>;
  company?: Record<string, unknown>;
  contact?: Record<string, unknown>;
  quote?: Record<string, unknown>;
  lineItems?: LineItem[];
}

export interface EvaluateResult {
  matched: boolean;
  trace: string[];
}

export interface ValidateResult {
  valid: boolean;
  errors: string[];
}

export interface SectionInput {
  section_id: string;
  name: string;
  rule_json?: RuleDocument | string | null;
  default_on?: boolean;
  active?: boolean;
  sort_order?: number;
  [key: string]: unknown;
}

export interface SectionResult {
  sectionId: string;
  name: string;
  matched: boolean;
  trace: string[];
  error?: string;
}

/** A pricing rule as fed to evaluatePricing: the document plus scheduling metadata. */
export interface PricingRuleInput extends Partial<PricingRule> {
  id?: string | number;
  rule_id?: string | number;
  name?: string;
  /** Ascending: lower runs first. Defaults to 0. */
  priority?: number;
  /** false excludes the rule entirely. */
  active?: boolean;
  /** The pricing document, if not carried inline on this object. */
  rule_json?: PricingRule | string;
}

export interface PricingLineItem {
  lineItemId?: string | number;
  id?: string | number;
  sku?: string;
  name?: string;
  productId?: string | number;
  quantity?: number;
  /** List unit price (dollars) before this engine. */
  listUnitPrice?: number;
  /**
   * Exact list line total (dollars), used instead of listUnitPrice x quantity when present.
   * A price book tier total such as 60 users = 57,940.00 has no whole-cent unit price.
   */
  listLineAmount?: number;
  /**
   * A per-line floor (dollars) applied with the line minimums, after discounts: the price
   * book's product minimum, set only on lines the price book priced. `floorName` labels its trace.
   */
  floorAmount?: number;
  floorName?: string;
  floorRuleId?: string;
  /**
   * A multi-year uplift. Applied only when a price action prices the line: the list price
   * of an uplifted line already carries it.
   */
  uplift?: { percent: number; year: number };
  unitPrice?: number;
  amount?: number;
  recurringBillingPeriod?: string | null;
}

export interface PricingContext {
  deal?: { currency?: string; [key: string]: unknown };
  company?: Record<string, unknown>;
  contact?: Record<string, unknown>;
  quote?: Record<string, unknown>;
  currency?: string;
  lineItems?: PricingLineItem[];
}

export interface AppliedRule {
  ruleId: string;
  name: string;
  trace: string[];
}

export interface PricingResultLine {
  lineItemId: string | number;
  sku?: string;
  name?: string;
  quantity: number;
  listUnitPrice: number;
  computedUnitPrice: number;
  computedAmount: number;
  discountPercent: number;
  appliedRules: AppliedRule[];
}

export interface PricingTotals {
  list: number;
  computed: number;
  discountAmount: number;
  discountPercent: number;
  recurringByPeriod: Record<string, number>;
}

export interface PricingResult {
  lines: PricingResultLine[];
  totals: PricingTotals;
  unmatchedLines: Array<string | number>;
  errors: Array<{ ruleId: string; message: string }>;
}



export interface ValidateBodyResult {
  valid: boolean;
  errors: string[];
}

/**
 * A currency-keyed monetary value, e.g. { USD: 95.0, GBP: 78.0 }. Keys are
 * 3-letter ISO 4217 codes. A currency with no entry is "not configured"; the
 * evaluator fails closed when a deal's currency is absent.
 */
export type Money = Record<string, number>;

/** Which line items a pricing action applies to. Exactly one key is present. */
export type AppliesTo =
  | { all: true }
  | { productIds: Array<string | number> }
  | { skus: string[] }
  | { skuPrefix: string };

export interface FlatAction {
  type: "flat";
  flatPrice: Money;
}

export interface PerUnitAction {
  type: "perUnit";
  unitPrice: Money;
}

export type TierMode = "graduated" | "volume" | "block";

export interface PricingTier {
  /** Inclusive upper bound of the bracket; null only on the last (unbounded) tier. */
  upTo: number | null;
  unitPrice?: Money;
  flatPrice?: Money;
  blockSize?: number;
}

export interface TieredAction {
  type: "tiered";
  mode: TierMode;
  tiers: PricingTier[];
}

export interface DiscountAction {
  type: "discount";
  /** Currency-neutral, 0–100. Exactly one of percent or amount is present. */
  percent?: number;
  amount?: Money;
}

export interface MinimumAction {
  type: "minimum";
  amount: Money;
  scope: "line" | "total";
}

export type PricingAction =
  | FlatAction
  | PerUnitAction
  | TieredAction
  | DiscountAction
  | MinimumAction;

export interface PricingRule {
  schemaVersion: number;
  /** null to always apply, or a section-rule node reusing the RuleNode grammar. */
  when: RuleNode | null;
  appliesTo: AppliesTo;
  action: PricingAction;
}
