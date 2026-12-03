// ─── Model Field Definitions ────────────────────────────────────

export const MODEL_FIELDS = {
  // Deal-level (required)
  deal_amount: { label: "Deal Amount", objectType: "deals", required: true, defaultProperty: "amount" },
  deal_arr: { label: "Annual Recurring Revenue", objectType: "deals", required: true, defaultProperty: "hs_arr" },
  close_date: { label: "Close Date", objectType: "deals", required: true, defaultProperty: "closedate" },
  deal_stage: { label: "Deal Stage", objectType: "deals", required: true, defaultProperty: "dealstage" },
  pipeline: { label: "Pipeline", objectType: "deals", required: true, defaultProperty: "pipeline" },

  // Deal-level (optional)
  deal_probability: { label: "Deal Probability", objectType: "deals", required: false, defaultProperty: "hs_deal_stage_probability" },
  deal_type: { label: "Deal Type", objectType: "deals", required: false, defaultProperty: "hs_deal_type" },
  deal_mrr: { label: "Monthly Recurring Revenue", objectType: "deals", required: false, defaultProperty: "hs_mrr" },
  market_segment: { label: "Market / Segment", objectType: "deals", required: false, defaultProperty: "" },
  deal_owner: { label: "Deal Owner", objectType: "deals", required: false, defaultProperty: "hubspot_owner_id" },
  deal_is_closed_won: { label: "Is Closed Won", objectType: "deals", required: false, defaultProperty: "hs_is_closed_won" },
  deal_is_closed: { label: "Is Closed", objectType: "deals", required: false, defaultProperty: "hs_is_closed" },
  // The contract renewal date, asked by guided metrics; no HubSpot default.
  renewal_date: { label: "Renewal Date", objectType: "deals", required: false, defaultProperty: "" },

  // Line item-level
  product_type: { label: "Product Type (Software/Service)", objectType: "line_items", required: false, defaultProperty: "" },
  billing_terms: { label: "Billing Terms", objectType: "line_items", required: false, defaultProperty: "hs_recurring_billing_period" },
  billing_start_date: { label: "Billing Start Date", objectType: "line_items", required: false, defaultProperty: "" },
  annual_contract_value: { label: "Annual Contract Value", objectType: "line_items", required: false, defaultProperty: "amount" },
  total_contract_value: { label: "Total Contract Value", objectType: "line_items", required: false, defaultProperty: "amount" },
  line_item_name: { label: "Line Item Name", objectType: "line_items", required: false, defaultProperty: "name" },
  line_item_price: { label: "Line Item Price", objectType: "line_items", required: false, defaultProperty: "price" },
  line_item_quantity: { label: "Quantity", objectType: "line_items", required: false, defaultProperty: "quantity" },

  // Company-level
  company_name: { label: "Company Name", objectType: "companies", required: false, defaultProperty: "name" },
} as const;

export type ModelFieldKey = keyof typeof MODEL_FIELDS;

export const MODEL_FIELD_KEYS = Object.keys(MODEL_FIELDS) as ModelFieldKey[];

export const REQUIRED_MODEL_FIELDS = MODEL_FIELD_KEYS.filter(
  (k) => MODEL_FIELDS[k].required
);

// ─── Field Mapping Categories (for UI grouping) ────────────────

export const FIELD_CATEGORIES = {
  "Deal Properties": ["deal_amount", "deal_arr", "deal_mrr", "close_date", "deal_stage", "pipeline", "deal_probability", "deal_type", "deal_owner", "deal_is_closed_won", "deal_is_closed", "market_segment", "renewal_date"],
  "Line Item Properties": ["product_type", "billing_terms", "billing_start_date", "annual_contract_value", "total_contract_value", "line_item_name", "line_item_price", "line_item_quantity"],
  "Company Properties": ["company_name"],
} as const;

// ─── Resolved Data Types ────────────────────────────────────────

export interface ForecastDeal {
  hubspotId: string;
  dealAmount: number;      // TCV in native currency (hs amount)
  dealAmountHomeCurrency: number;   // TCV in the HubSpot portal's home currency (hs_closed_amount_in_home_currency)
  exchangeRate: number;    // home-currency units per native unit (dealAmountHomeCurrency / dealAmount); 1.0 when deal currency == home currency
  dealARR: number;         // ACV in native currency (hs_arr — HubSpot-normalized annual value)
  dealMRR: number;
  closeDate: string | null; // ISO date
  dealStage: string;
  pipeline: string;
  dealProbability: number;
  dealType: string;
  marketSegment: string;
  dealOwner: string;
  isClosedWon: boolean;
  isClosed: boolean;
  companyName: string;
  lineItems: ForecastLineItem[];
}

export interface ForecastLineItem {
  hubspotId: string;
  name: string;
  productType: string; // "software" | "service" | ""
  billingTerms: string;
  billingStartDate: string | null;
  annualContractValue: number;
  totalContractValue: number;
  price: number;
  quantity: number;
}

// ─── Computation Output Types ───────────────────────────────────

export interface MonthlyOutput {
  month: string; // "2026-01"
  segment: string;
  // Revenue
  revenueSoftware: number;
  revenueServices: number;
  revenueContracted: number;
  revenuePipeline: number;
  revenueForecasted: number;
  revenueTotal: number;
  // ARR
  arrContracted: number;
  arrPipelineNew: number;
  arrPipelineCumulative: number;
  arrForecasted: number;
  arrNrrChange: number;
  arrTotal: number;
  // Bookings — layer split mirrors revenue*/arr*/cash* so Live mode can
  // exclude the Forecasted layer: contracted + pipeline + forecasted = total
  bookingsSoftware: number;
  bookingsServices: number;
  bookingsContracted: number;
  bookingsPipeline: number;
  bookingsForecasted: number;
  bookingsTotal: number;
  // Bookings by type/revenue-category — additive dimensions.
  // Keyed by bookingsConfig type id / revenueCategoriesConfig
  // category key; each value sums to bookingsTotal across all keys present
  // in a given cell. Optional and defaulted to `{}` in emptyOutput so stored
  // forecast_scenario_snapshots without this dimension deserialize cleanly
  // and render exactly as before (no type breakdown).
  bookingsByType?: Record<string, number>;
  bookingsByRevenueCategory?: Record<string, number>;
  // Pipeline
  pipelineSoftware: number;
  pipelineServices: number;
  pipelineTotal: number;
  // Cash
  cashContracted: number;
  cashPipelineRenewal: number;
  cashPipelineNewBusiness: number;
  cashForecasted: number;
  cashTotal: number;
  // Customers
  totalCustomers: number;
  newCustomers: number;
  dealCount: number;
}

export interface ScenarioAssumptions {
  segmentKey: string;
  winRate: number;
  avgDealSize: number;
  avgARR: number;
  avgServiceRevenue: number;
  timeToClose: number;
  timeToCloseAdjusted: number;
  nrr: number;
}

export interface PerformanceTarget {
  roleKey: string;
  segmentKey: string;
  dealsPerMonth: number;
  customersManaged: number | null;
}

export interface StaffingPlan {
  roleKey: string;
  segmentKey: string;
  headcountByMonth: Record<string, number>; // "2026-01" → 2
}

// ─── Default Segments & Roles ───────────────────────────────────

export const DEFAULT_SEGMENTS = [
  { key: "us", displayName: "US", color: "#6366f1", sortOrder: 0 },
  { key: "row", displayName: "ROW", color: "#06b6d4", sortOrder: 1 },
];

export const DEFAULT_ROLES = [
  { key: "account_executive", displayName: "Account Executive", roleType: "seller" as const, sortOrder: 0 },
  { key: "sdr", displayName: "SDR", roleType: "seller" as const, sortOrder: 1 },
  { key: "customer_success", displayName: "Customer Success", roleType: "support" as const, sortOrder: 2 },
];

// ─── Closed-Won Stage Detection ─────────────────────────────────

export const CLOSED_WON_PATTERNS = [
  "closedwon",
  "closed won",
  "closed_won",
  "closed won (new business)",
  "closed won (renewal)",
];

export const CLOSED_LOST_PATTERNS = [
  "closedlost",
  "closed lost",
  "closed_lost",
  "closed lost (new business)",
  "closed lost (renewal)",
];

// Stage classification config — Mirrors
// src/lib/config/registry.ts's `stageClassificationSchema` shape without
// importing the registry module (registry.ts imports FROM this file to
// build the section's defaults, so importing back would cycle). Callers
// pass `getOrgConfigSection(orgId, "stageClassification")`'s resolved value
// straight through — the shapes are structurally identical.
export interface StageClassificationConfig {
  overrides: Record<string, "won" | "lost" | "open">;
}

/**
 * `stage` is matched against `overrides` first by exact stage ID, then
 * falls back to the CLOSED_WON_PATTERNS/CLOSED_LOST_PATTERNS substring
 * check — unchanged from before this config existed. An org with no
 * config (or a stage absent from `overrides`) resolves identically to the
 * previous behavior.
 */
export function isClosedWonStage(stage: string, config?: StageClassificationConfig): boolean {
  const override = config?.overrides[stage];
  if (override) return override === "won";
  const lower = stage.toLowerCase().trim();
  return CLOSED_WON_PATTERNS.some((p) => lower.includes(p));
}

export function isClosedLostStage(stage: string, config?: StageClassificationConfig): boolean {
  const override = config?.overrides[stage];
  if (override) return override === "lost";
  const lower = stage.toLowerCase().trim();
  return CLOSED_LOST_PATTERNS.some((p) => lower.includes(p));
}

export function isOpenStage(stage: string, config?: StageClassificationConfig): boolean {
  const override = config?.overrides[stage];
  if (override) return override === "open";
  return !isClosedWonStage(stage) && !isClosedLostStage(stage);
}
