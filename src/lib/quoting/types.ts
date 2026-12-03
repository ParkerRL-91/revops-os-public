/**
 * Quote builder API contract.
 *
 * These types are the interface the /quotes/build page is written against.
 * The real API routes implement the same shapes:
 *   GET  /api/quoting/context/:dealId
 *   POST /api/quoting/evaluate/:dealId
 *   POST /api/quoting/quotes
 */
import type { StagedLine } from "./staged-lines";

export type QuotingStylePreset =
  | "ledger"
  | "masthead"
  | "statute"
  | "signal"
  | "formal"
  | "terminal"
  | "folio"
  | "column"
  | "brut"
  | "gazette";

export type QuotingStyleFont = "sans" | "serif";

export interface QuotingStyleValues {
  /** Document look. Defaults to "ledger". */
  preset: QuotingStylePreset;
  /** Accent hex. */
  accent: string;
  /** Optional custom accent hex (#rrggbb); when set it wins over `accent`. */
  customAccent?: string;
  /** Retained for payload compatibility; no longer affects the render. */
  font: QuotingStyleFont;
  showLogo: boolean;
  /** Retained for payload compatibility; no longer affects the render. */
  compact: boolean;
}

export interface QuotingLineItem {
  /** HubSpot line-item id, so a reprice can write drift back without a second fetch. */
  id?: string;
  sku: string;
  name: string;
  productId: string;
  amount: number;
  quantity: number;
  /** Current unit price from HubSpot, for computing drift against the engine's result. */
  price?: number;
  /**
   * HubSpot's billing FREQUENCY (`recurringbillingfrequency`: annually, monthly, ...), null for a
   * one-time line. The name predates contract terms and is kept because rules and approval hashes read it;
   * the term lives in `termMonths`.
   */
  recurringBillingPeriod: string | null;
  /**
   * The line's term in months: `hs_recurring_billing_period`, else `hs_term_in_months`,
   * else the frequency's default; 12 for each year of a year-line group; null for a one-time line.
   */
  termMonths?: number | null;
  /** `hs_recurring_billing_start_date` as YYYY-MM-DD, or null. */
  startDate?: string | null;
  /** Set when the line is one year of a "<product> – Year k" set (term.ts groupYearLines). */
  termYear?: { index: number; count: number } | null;
  /**
   * Raw line-item property values behind any `prop:` custom columns on the
   * resolved template. Only the properties the template asks for are
   * fetched and threaded here; absent when the template has no custom columns.
   */
  props?: Record<string, string | null>;
  /** A pin in another currency than the quote: not applied (no FX), shown as a note by the renderers. */
  currencyMismatchPin?: { unitPrice: number; currency: string };
}

export interface QuotingDeal {
  dealname: string;
  deal_currency_code: string;
  dealtype?: string;
  [property: string]: string | undefined;
}

export interface QuotingContext {
  deal: QuotingDeal;
  company: Record<string, string>;
  lineItems: QuotingLineItem[];
  sections: Array<{ sectionId: string; name: string; sortOrder: number }>;
  /**
   * The resolved quote template driving composition and rendering:
   * the default template, or the one named by ?templateId= / the picker. Absent
   * only when no active template exists (the builder then falls back to plain
   * library-order composition).
   */
  template?: QuotingBuilderTemplate;
  /** Active templates offered in the builder's template picker. */
  templates?: QuotingTemplateSummary[];
  /** Approval configuration so the builder can show up front when a quote will
   * need approval and from whom. */
  approval?: QuotingApprovalContext;
  /** When true the Style tab is read-only for non-admin reps. */
  styleLocked?: boolean;
}

/** Approval settings surfaced to the rep builder. */
export interface QuotingApprovalContext {
  /** False when approvals are not configured — the gate is inactive. */
  configured: boolean;
  requireApprovalAlways: boolean;
  requireApprovalOnOverride: boolean;
  thresholdAmount: number | null;
  /** Ordered approver display names for the "will need approval from …" strip. */
  chainLabels: string[];
  /**
   * Reason string when the deal's latest pricing run discount exceeds the ceiling,
   * e.g. "total discount 25.7% > 20% threshold"; null when it does not
   * or no ceiling is set. Surfaced so the builder strip explains a discount
   * trigger the same way it lists edited-section reasons.
   */
  discountReason: string | null;
}

/**
 * A template as the rep builder consumes it. Sections are in template
 * order. `mandatory` sections are locked on; `defaultOn` overrides a no-rule
 * section's own default when set (null = inherit the section/rule result).
 */
export interface QuotingBuilderTemplateSection {
  sectionId: string;
  sortOrder: number;
  mandatory: boolean;
  defaultOn: boolean | null;
}

export interface QuotingBuilderTemplate {
  id: string;
  name: string;
  version: number;
  columnConfig: QuotingTemplateColumnConfig;
  headerConfig: QuotingTemplateHeaderField[];
  /** The template's org-default style, consumed by the Style tab. */
  styleConfig: Record<string, unknown> | null;
  sections: QuotingBuilderTemplateSection[];
  /** Section ids that are mandatory (locked on, not removable). */
  mandatoryIds: string[];
}

export interface QuotingSectionResult {
  sectionId: string;
  name: string;
  sortOrder: number;
  /** Rule result — the toggle's initial state. False when `error` is set (fail closed). */
  matched: boolean;
  /** Human-readable rule evaluation trace ("why" accordion). */
  trace: string[];
  /**
   * Section body HTML with tokens already substituted, for the live preview
   * pane. CONTRACT: substituted token values MUST be HTML-escaped server-side
   * — deal-derived values (dealname etc.) are CRM-user-controlled, so an
   * unescaped substitution is stored XSS through the preview. Only the vetted
   * section-library body markup may pass through unescaped.
   */
  html: string;
  /** Present when the section's rule failed to evaluate; the section fails closed. */
  error?: string;
  /**
   * True when the section carries a rule. No-rule sections take their
   * initial state from `default_on` (or the template's defaultOn override); the
   * builder needs to tell the two apart to apply that override correctly.
   */
  hasRule?: boolean;
}

export interface QuotingEvaluateResponse {
  sections: QuotingSectionResult[];
}

/**
 * One resolved quote section as it sits in the builder, sent to the create
 * endpoint. `sectionId` is a library section id, or null for a one-off custom
 * section the rep composed for this quote only. `edited` marks a library
 * section whose body the rep changed in the preview. The server re-sanitizes
 * `html` for every edited and custom section before freezing it onto the
 * quote; for un-edited library sections the server re-renders its own vetted
 * body and ignores the client `html`.
 */
export interface QuotingResolvedSection {
  sectionId: string | null;
  name: string;
  html: string;
  edited: boolean;
}

export interface QuotingCreateQuoteRequest {
  dealId: string;
  /** Stable per build session — lets the API dedupe double submits. */
  buildId: string;
  /** The Quote this build belongs to, so the board can pair them up. */
  parentQuoteId?: string;
  /**
   * The sections for this quote in final order: which library sections are
   * included, any per-quote body edits, and one-off custom sections. Order is
   * authoritative — the frozen quote HTML follows it.
   */
  sections: QuotingResolvedSection[];
  /**
   * Quote details the rep controls. All optional: when a field is
   * absent the server applies the same default it hardcoded before this
   * feature (title "<dealname> — quote", valid-until +30 days), so an
   * old-style request without details behaves exactly as it used to.
   */
  details?: QuotingQuoteDetails;
  /**
   * The template this quote was composed from. The server re-resolves
   * the template, enforces its mandatory sections, and rejects a stale
   * `templateVersion` (409) so a template edited mid-build cannot be silently
   * frozen. Absent for old-style requests, which the server resolves to the
   * default template.
   */
  templateId?: string;
  templateVersion?: number;
  /** Per-quote style override; the server ignores it when style is locked
   * and the requester is not an admin. */
  style?: QuotingStyleValues;
}

/**
 * Rep-entered quote details. `validUntil` is an ISO date (YYYY-MM-DD) that must
 * be today or later; `title` is trimmed and capped at 200 chars server-side;
 * `comments` is an internal note surfaced in the deal timeline note only.
 */
export interface QuotingQuoteDetails {
  title?: string;
  validUntil?: string;
  comments?: string;
}

export interface QuotingCreateQuoteResponse {
  quoteLink: string;
  pdfLink: string;
}

// ── Saved quotes (multi-quote per deal) ──────────────────────────────────────

export interface QuoteSummary {
  id: string;
  dealId: string;
  name: string;
  isPrimary: boolean;
  updatedAt: string;
  /** Access-mode fields (Settings → Access); absent in the mock client. */
  createdByUserId?: string;
  ownerName?: string | null;
  canEdit?: boolean;
}

export interface QuoteDetail extends QuoteSummary {
  payload: unknown | null;
  contextLoadedAt: string | null;
}

// ── In-app PDF export ──────────────────────────────────────────────

/** Same resolved payload as create-quote — the export renders it to a PDF. */
export interface QuotingExportRequest {
  dealId: string;
  /** The saved quote this export belongs to — required by the export endpoint. */
  parentQuoteId: string;
  buildId: string;
  sections: QuotingResolvedSection[];
  details?: QuotingQuoteDetails;
  templateId?: string;
  templateVersion?: number;
  /** Per-quote style override carried into the rendered PDF. */
  style?: QuotingStyleValues;
}

/**
 * Export result. `attached` is false on a partial failure: the PDF rendered and
 * is downloadable, but the HubSpot upload/note step failed and can be retried.
 */
export interface QuotingExportResponse {
  pdfReady: boolean;
  attached: boolean;
  /** Lineage version this export produced. */
  version?: number;
  downloadUrl?: string;
  dealNoteId?: string;
  attachError?: string | null;
}

export interface QuotingRetryAttachResponse {
  attached: boolean;
  dealNoteId?: string;
  attachError?: string;
}

/** One entry in a deal's export version lineage. */
export interface QuotingExportVersion {
  version: number;
  exportedAt: string;
  exportedByUserId: string | null;
  exportedByName: string | null;
  current: boolean;
  superseded: boolean;
  /** approvedContentHash the export was authorized against; null when not gated. */
  approvalHash: string | null;
  downloadUrl: string;
  /** False once retention has pruned the local file; download from HubSpot. */
  pdfAvailable: boolean;
}

export interface QuotingExportVersionsResponse {
  versions: QuotingExportVersion[];
}

export interface QuotingExportApi {
  export(request: QuotingExportRequest): Promise<QuotingExportResponse>;
  /** Renders the PDF from the current payload and returns it as a Blob to view. */
  previewBlob(request: QuotingExportRequest): Promise<Blob>;
  retryAttach(buildId: string): Promise<QuotingRetryAttachResponse>;
  /** Lists a deal's export version lineage, newest first. Pass
   * `quoteId` to scope the lineage to a single saved quote. */
  versions(dealId: string, quoteId?: string): Promise<QuotingExportVersion[]>;
}

/** 400 body when the create endpoint rejects the quote details. */
export interface QuotingCreateQuoteValidationError {
  error: string;
  fieldErrors: Record<string, string[]>;
}

export interface QuotingApi {
  /** `templateId` selects a specific template for composition. */
  getContext(dealId: string, templateId?: string): Promise<QuotingContext>;
  evaluate(dealId: string): Promise<QuotingEvaluateResponse>;
  createQuote(request: QuotingCreateQuoteRequest): Promise<QuotingCreateQuoteResponse>;
}

// ── Deal lookup ─────────────────────────────────────────────────────

/**
 * A deal matched by the home-page lookup. `recent` marks a deal surfaced from the
 * rep's own recent drafts/builds (the zero-typing case) rather than a HubSpot
 * search hit. `amount`/`currency`/`closedate` are best-effort and may be null.
 */
export interface QuotingDealSearchResult {
  id: string;
  dealname: string;
  amount: number | null;
  currency: string | null;
  closedate: string | null;
  recent: boolean;
}

/**
 * Deal-search response. `configured` is false only when a HubSpot query could not
 * run because the connection is not set up — the UI then points the rep at
 * Settings. Recent deals come from Postgres and are returned regardless.
 */
export interface QuotingDealSearchResponse {
  configured: boolean;
  results: QuotingDealSearchResult[];
  /** "unmapped" — the caller has no HubSpot link under a restricted access mode. */
  reason?: string;
}

export interface QuotingDealsApi {
  /** Empty/blank query returns the rep's recent deals; otherwise searches HubSpot. */
  search(query: string): Promise<QuotingDealSearchResponse>;
}

// ── Draft autosave & resume ────────────────────────────────────────

/** A one-off custom section as it is stored in a draft payload. */
export interface QuotingDraftCustomSection {
  id: string;
  name: string;
  html: string;
}

/**
 * The full rep builder state a draft persists so it survives the tab closing.
 * `overrides` are the rep's toggle deviations from the rule result, `edits` are
 * per-quote body edits keyed by library section id, `customSections` are one-off
 * sections keyed by their generated id, and `order` is the authoritative list
 * order (library ids + custom ids). `buildId` is preserved so a resumed draft
 * keeps the same idempotency key it started with.
 */
export interface QuotingDraftPayload {
  templateId: string | null;
  templateVersion: number | null;
  buildId: string;
  overrides: Record<string, boolean>;
  edits: Record<string, string>;
  customSections: Record<string, QuotingDraftCustomSection>;
  order: string[];
  details: { title: string; validUntil: string; comments: string };
  /** Per-quote style override; absent means inherit the template default. */
  style?: QuotingStyleValues;
  /** Staged line items; absent until the Line items tab is first opened. */
  lines?: StagedLine[];
}

// ── HubSpot connection settings ────────────────────────────────────
// These endpoints are real, so unlike
// QuotingApi there is no mock implementation — quotingConnectionApi is always
// the fetch-backed client.

export interface QuotingConnectionStatus {
  configured: boolean;
  /** Last 4 characters of the stored token. */
  tokenHint?: string;
  lastVerifiedAt?: string | null;
}

export interface QuotingConnectionSaveResponse {
  tokenHint: string;
  lastVerifiedAt: null;
}

export interface QuotingConnectionTestResponse {
  ok: boolean;
  lastVerifiedAt?: string;
  error?: string;
  /**
   * Scope requirements the token does NOT satisfy (labels naming the scope and
   * what breaks without it). Absent when the granted scopes could not
   * be determined; empty when every required scope is granted.
   */
  missingScopes?: string[];
}

export interface QuotingConnectionApi {
  getStatus(): Promise<QuotingConnectionStatus>;
  save(token: string): Promise<QuotingConnectionSaveResponse>;
  test(): Promise<QuotingConnectionTestResponse>;
}

// ── Section & rules admin editor ───────────────────────────────────

/** A rule document as stored/edited — bare node or versioned envelope, or null. */
export type QuotingRuleDocument = Record<string, unknown> | null;

/** Row summary for the sections list. */
export interface QuotingSectionSummary {
  id: string;
  sectionId: string;
  name: string;
  sortOrder: number;
  defaultOn: boolean;
  active: boolean;
  isBuiltin: boolean;
  hasRule: boolean;
}

/** Full section record for the editor. */
export interface QuotingSectionDetail extends QuotingSectionSummary {
  body: string;
  ruleJson: QuotingRuleDocument;
  notes: string | null;
  updatedAt: string;
}

/** Create payload — sectionId is set once here and is immutable afterward. */
export interface QuotingSectionCreateInput {
  sectionId: string;
  name: string;
  body: string;
  ruleJson: QuotingRuleDocument;
  sortOrder: number;
  defaultOn: boolean;
  active: boolean;
  notes: string | null;
}

/** Update payload — sectionId is intentionally omitted (immutable). */
export type QuotingSectionUpdateInput = Omit<QuotingSectionCreateInput, "sectionId">;

/** 400 body when server-side validation rejects a section write. */
export interface QuotingSectionValidationError {
  error: string;
  fieldErrors: Record<string, string[]>;
}

export interface QuotingSectionsApi {
  list(): Promise<{ sections: QuotingSectionSummary[] }>;
  get(id: string): Promise<QuotingSectionDetail>;
  create(input: QuotingSectionCreateInput): Promise<QuotingSectionDetail>;
  update(id: string, input: QuotingSectionUpdateInput): Promise<QuotingSectionDetail>;
  deactivate(id: string): Promise<{ id: string; active: boolean }>;
}

// ── Admin-defined variables ──────────────────────────────────────────

/** Full admin variable record for the Variables admin page. */
export interface QuotingVariableSummary {
  id: string;
  name: string;
  value: string;
  description: string | null;
  active: boolean;
  isBuiltin: boolean;
  updatedAt: string;
}

/** Create payload — name is set once here and is immutable afterward. */
export interface QuotingVariableCreateInput {
  name: string;
  value: string;
  description: string | null;
  active: boolean;
}

/** Update payload — name is intentionally omitted (immutable). */
export type QuotingVariableUpdateInput = Omit<QuotingVariableCreateInput, "name">;

/** Insertable variable names for the section editor and builder token dropdown. */
export interface QuotingVariableNames {
  computed: string[];
  variables: Array<{ name: string; description: string | null }>;
}

export interface QuotingVariablesApi {
  list(): Promise<{ variables: QuotingVariableSummary[] }>;
  create(input: QuotingVariableCreateInput): Promise<QuotingVariableSummary>;
  update(id: string, input: QuotingVariableUpdateInput): Promise<QuotingVariableSummary>;
  remove(id: string): Promise<{ id: string; deleted: boolean }>;
  names(): Promise<QuotingVariableNames>;
}

// ── Default content ────────────────────────────────────────────────
// Install status, restore, and clear of the built-in terms library. Shapes are
// produced by lib/quoting/default-content.ts.

export interface QuotingDefaultsKindStatus {
  expected: number;
  installed: number;
  builtinCount: number;
}

export interface QuotingDefaultsStatus {
  sections: QuotingDefaultsKindStatus;
  variables: QuotingDefaultsKindStatus;
  templates: QuotingDefaultsKindStatus;
  customTemplatesUsingDefaults: Array<{ id: string; name: string; sectionIds: string[] }>;
}

export interface QuotingDefaultsInstallResult {
  sections: { created: number; skipped: number };
  variables: { created: number; skipped: number };
  templates: { created: number; skipped: number };
}

export interface QuotingDefaultsClearResult {
  deleted: { sections: number; variables: number; templates: number };
  strippedTemplates: Array<{ id: string; name: string; removedSectionIds: string[] }>;
}

export interface QuotingDefaultsApi {
  status(): Promise<QuotingDefaultsStatus>;
  restore(): Promise<QuotingDefaultsInstallResult>;
  clear(): Promise<QuotingDefaultsClearResult>;
}

/** HubSpot property autocomplete — degrades to free text when not configured. */
export interface QuotingPropertyOptions {
  configured: boolean;
  properties: Array<{ name: string; label: string; type?: string; fieldType?: string }>;
}

/**
 * HubSpot property typeahead. Serves deal/company/contact/
 * quote/line_item property definitions for the rule builder and the template
 * field/column pickers. Mock vs real follows the same switch as quotingApi.
 */
export interface QuotingPropertiesApi {
  list(objectType: string): Promise<QuotingPropertyOptions>;
}

// ── Quote templates ────────────────────────────────────────────────
// The config shapes are defined and validated in lib/quoting/templates.ts; these
// are the client-facing API contract types.

export interface QuotingTemplateColumn {
  key: string;
  label?: string;
  enabled: boolean;
  /** Formatting hint for `prop:` custom columns. */
  propType?: "string" | "number" | "currency" | "date";
}

export interface QuotingTemplateColumnConfig {
  columns: QuotingTemplateColumn[];
  showTotalRow: boolean;
  totalLabel?: string;
  /** "contract" (default) or "yearly". */
  totalsDisplay?: "contract" | "yearly";
}

export interface QuotingTemplateHeaderField {
  key: string;
  label?: string;
  enabled: boolean;
}

export interface QuotingTemplateSectionInput {
  sectionId: string;
  mandatory: boolean;
  defaultOn: boolean | null;
}

export interface QuotingTemplateSectionDetail extends QuotingTemplateSectionInput {
  name: string;
  sectionActive: boolean;
  sortOrder: number;
}

export interface QuotingTemplateSummary {
  id: string;
  name: string;
  description: string | null;
  active: boolean;
  isDefault: boolean;
  isBuiltin: boolean;
  version: number;
  sectionCount: number;
  mandatoryCount: number;
}

export interface QuotingTemplateDetail extends QuotingTemplateSummary {
  columnConfig: QuotingTemplateColumnConfig;
  headerConfig: QuotingTemplateHeaderField[];
  styleConfig: Record<string, unknown> | null;
  sections: QuotingTemplateSectionDetail[];
  updatedAt: string;
}

export interface QuotingTemplateInput {
  name: string;
  description: string | null;
  active: boolean;
  isDefault?: boolean;
  columnConfig: QuotingTemplateColumnConfig;
  headerConfig: QuotingTemplateHeaderField[];
  styleConfig: Record<string, unknown> | null;
  sections: QuotingTemplateSectionInput[];
}

export interface QuotingTemplatesApi {
  list(): Promise<{ templates: QuotingTemplateSummary[] }>;
  get(id: string): Promise<QuotingTemplateDetail>;
  create(input: QuotingTemplateInput): Promise<QuotingTemplateDetail>;
  update(id: string, input: QuotingTemplateInput): Promise<QuotingTemplateDetail>;
  deactivate(id: string): Promise<{ id: string; active: boolean }>;
  duplicate(id: string): Promise<QuotingTemplateDetail>;
  setDefault(id: string): Promise<QuotingTemplateDetail>;
}

// ── Approval chains ─────────────────────────────────────────────────

export interface QuotingApprovalStep {
  id: string;
  stepOrder: number;
  state: "PENDING" | "APPROVED" | "REJECTED" | "SKIPPED";
  approverLabel: string;
  approverUserIds: string[];
  selfApproved: boolean;
  reason: string | null;
  sectionAnchor: string | null;
  decidedByLabel: string | null;
  decidedAt: string | null;
}

export interface QuotingApprovalDetail {
  buildRowId: string;
  clientBuildId: string;
  dealId: string;
  approvalState: "DRAFT" | "PENDING_APPROVAL" | "APPROVED" | "REJECTED" | "EXPORTED";
  createdByUserId: string | null;
  snapshot: unknown;
  steps: QuotingApprovalStep[];
  currentStepOrder: number | null;
  submittedAt: string | null;
  updatedAt: string;
}

/** Payload the builder sends to submit a quote for approval. */
export interface QuotingApprovalSubmitRequest {
  dealId: string;
  buildId: string;
  /** The Quote this build belongs to, so the board can pair them up. */
  parentQuoteId?: string;
  sections: QuotingResolvedSection[];
  details?: QuotingQuoteDetails;
  templateId?: string;
  templateVersion?: number;
  /** One-click self-approval by an owner approver/admin. */
  selfApprove?: boolean;
}

export interface QuotingApprovalQueueItem {
  buildRowId: string;
  dealId: string;
  dealName: string;
  amount: number | null;
  currency: string | null;
  triggerReasons: string[];
  currentStep: QuotingApprovalStep | null;
  submittedAt: string | null;
}

export interface QuotingApprovalsApi {
  listPending(): Promise<{ approvals: QuotingApprovalQueueItem[] }>;
  get(buildRowId: string): Promise<QuotingApprovalDetail>;
  submit(request: QuotingApprovalSubmitRequest): Promise<QuotingApprovalDetail>;
  decide(
    buildRowId: string,
    decision: { decision: "approve" | "reject"; reason?: string; sectionAnchor?: string },
  ): Promise<QuotingApprovalDetail>;
}

// ── Approval settings admin ─────────────────────────────────────────

export type QuotingApprovalChainStep = { approverUserId: string } | { anyOf: string[] };

export interface QuotingApprovalSettings {
  configured: boolean;
  approvalThresholdAmount: number | null;
  requireApprovalOnOverride: boolean;
  requireApprovalAlways: boolean;
  /** Hours a quote may sit in PENDING_APPROVAL before it is flagged stale. */
  staleApprovalHours: number;
  /** When true the rep builder Style tab is read-only for non-admins. */
  styleLocked: boolean;
  chain: QuotingApprovalChainStep[];
}

export interface QuotingApprover {
  id: string;
  name: string;
  email: string;
  role: string;
}

export interface QuotingSettingsResponse {
  settings: QuotingApprovalSettings;
  approvers: QuotingApprover[];
}

export interface QuotingSettingsInput {
  approvalThresholdAmount: number | null;
  requireApprovalOnOverride: boolean;
  requireApprovalAlways: boolean;
  staleApprovalHours: number;
  styleLocked: boolean;
  chain: QuotingApprovalChainStep[];
}

export interface QuotingSettingsApi {
  get(): Promise<QuotingSettingsResponse>;
  save(input: QuotingSettingsInput): Promise<QuotingSettingsResponse>;
}

// ── Module toggles ──────────────────────────────────────────────────
export interface QuotingCapabilityFlags {
  pricingEnabled: boolean;
  quotingEnabled: boolean;
}

export interface QuotingModulesApi {
  get(): Promise<QuotingCapabilityFlags>;
  save(input: QuotingCapabilityFlags): Promise<QuotingCapabilityFlags>;
}

// ── Pricing rules admin ─────────────────────────────────────────────

/** A currency-keyed money value, e.g. { USD: 95, GBP: 78 }. */
export type QuotingMoney = Record<string, number>;

export interface QuotingPricingRuleSummary {
  id: string;
  name: string;
  description: string | null;
  active: boolean;
  priority: number;
  isBuiltin: boolean;
  ruleJson: Record<string, unknown> | null;
  updatedAt: string;
}

export interface QuotingPricingRuleDetail extends QuotingPricingRuleSummary {
  createdAt: string;
}

export interface QuotingPricingRuleInput {
  name: string;
  description?: string | null;
  active: boolean;
  priority: number;
  ruleJson: Record<string, unknown>;
}

/** One computed line in a pricing preview (mirrors the DealPricing service shape). */
export interface QuotingPricingPreviewLine {
  lineItemId: string | number;
  sku?: string;
  name?: string;
  quantity: number;
  listUnitPrice: number;
  computedUnitPrice: number;
  computedAmount: number;
  discountPercent: number;
  appliedRules: Array<{ ruleId: string; name: string; trace: string[] }>;
  currentUnitPrice: number;
  drift: boolean;
  overridden: boolean;
}

export interface QuotingPricingPreviewTotals {
  list: number;
  computed: number;
  discountAmount: number;
  discountPercent: number;
  recurringByPeriod: Record<string, number>;
}

/** GET /api/quoting/pricing/preview/:dealId response (read-only dry run). */
export interface QuotingPricingPreview {
  dealId: string;
  currency: string;
  lines: QuotingPricingPreviewLine[];
  totals: QuotingPricingPreviewTotals;
  unmatchedLines: Array<string | number>;
  errors: Array<{ ruleId: string; message: string }>;
  hasDrift: boolean;
  inputHash: string;
}

export interface QuotingPricingApi {
  listRules(): Promise<{ rules: QuotingPricingRuleSummary[] }>;
  getRule(id: string): Promise<QuotingPricingRuleDetail>;
  createRule(input: QuotingPricingRuleInput): Promise<QuotingPricingRuleDetail>;
  updateRule(id: string, input: QuotingPricingRuleInput): Promise<QuotingPricingRuleDetail>;
  deleteRule(id: string): Promise<{ id: string; deleted: boolean }>;
  /** Dry-run preview; pass `rulesOverride` to test unsaved edits via the ?rules= param. */
  preview(dealId: string, rulesOverride?: Array<Record<string, unknown>>): Promise<QuotingPricingPreview>;
}

// ── Company logo / branding ───────────────────────────────────────────────────
export interface QuotingBrandingMeta {
  hasLogo: boolean;
  mimeType: string | null;
  /** Millisecond timestamp for cache-busting the on-screen logo URL. */
  updatedAt: number | null;
}

export interface QuotingBrandingApi {
  getStatus(): Promise<QuotingBrandingMeta>;
  upload(input: { dataBase64: string; mimeType: string }): Promise<QuotingBrandingMeta>;
  remove(): Promise<QuotingBrandingMeta>;
}

// ── In-app notifications ────────────────────────────────────────────

export type QuotingNotificationType =
  | "SUBMITTED"
  | "APPROVED"
  | "REJECTED"
  | "STALE_APPROVAL"
  | "QUOTE_EXPIRED";

export interface QuotingNotification {
  id: string;
  type: QuotingNotificationType;
  message: string;
  buildId: string | null;
  /** Deal the build belongs to, for the builder deep link; null for build-less rows. */
  dealId: string | null;
  readAt: string | null;
  createdAt: string;
}

export interface QuotingNotificationsResponse {
  notifications: QuotingNotification[];
  unreadCount: number;
}

export interface QuotingNotificationsApi {
  list(): Promise<QuotingNotificationsResponse>;
  markRead(id: string): Promise<void>;
  markAllRead(): Promise<{ count: number }>;
}

// ── Quote board ─────────────────────────────────────────────────────

export type QuotingBoardColumnKey = "draft" | "awaiting" | "approved" | "exported";
export type QuotingBoardView = "mine" | "waiting" | "all";

export interface QuotingBoardCard {
  id: string;
  source: "build" | "quote";
  column: QuotingBoardColumnKey;
  dealId: string;
  dealName: string;
  title: string;
  quoteName: string;
  isPrimary: boolean;
  ownerName: string | null;
  amount: number | null;
  currency: string | null;
  customCount: number;
  createdAt: string;
  updatedAt: string;
  href: string;
  pendingOn: string[];
  rejectionReason: string | null;
  errorNote: string | null;
  attachError: string | null;
  /** Export version on Exported cards, and whether it is superseded. */
  version: number | null;
  superseded: boolean;
  stale: boolean;
}

export interface QuotingBoardResponse {
  view: QuotingBoardView;
  availableViews: QuotingBoardView[];
  columns: Record<QuotingBoardColumnKey, QuotingBoardCard[]>;
  counts: Record<QuotingBoardColumnKey, number>;
}

export interface QuotingBoardApi {
  get(view?: QuotingBoardView): Promise<QuotingBoardResponse>;
}

// ── Build claims — admin release path ───────────────────────────────

export type QuotingClaimStatus = "PENDING" | "CREATED" | "FAILED";

export interface QuotingClaim {
  id: string;
  buildId: string;
  dealId: string;
  quoteId: string | null;
  status: QuotingClaimStatus;
  approvalState: string;
  attachError: string | null;
  ageMinutes: number;
  stuck: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface QuotingClaimsResponse {
  claims: QuotingClaim[];
  stuckCount: number;
  thresholdMinutes: number;
}

export interface QuotingClaimReleaseResponse {
  released: boolean;
  id: string;
  buildId: string;
  dealId: string;
  status: "FAILED";
  quoteId: string | null;
  warning: string | null;
}

export interface QuotingClaimsApi {
  list(filter?: { status?: QuotingClaimStatus; olderThanMinutes?: number }): Promise<QuotingClaimsResponse>;
  release(id: string): Promise<QuotingClaimReleaseResponse>;
}

// ── Home-dashboard scratch notes ───────────────────────────────────
// Owner-scoped notes, each optionally tagged to a quote by its deal. Amber is
// reserved for the stitch, so it is not an offered note color (see lib/quoting/notes.ts).
export type QuotingNoteColor = "neutral" | "accent" | "good" | "bad";

export interface QuotingNote {
  id: string;
  body: string;
  color: QuotingNoteColor;
  /** HubSpot deal id the note is tagged to, or null for a general note. */
  dealId: string | null;
  /** Denormalized deal display label captured at write time. */
  dealName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface QuotingNoteInput {
  body: string;
  color?: QuotingNoteColor;
  dealId?: string | null;
  dealName?: string | null;
}

export interface QuotingNotesResponse {
  notes: QuotingNote[];
}

export interface QuotingNotesApi {
  list(): Promise<QuotingNotesResponse>;
  create(input: QuotingNoteInput): Promise<QuotingNote>;
  update(id: string, input: QuotingNoteInput): Promise<QuotingNote>;
  remove(id: string): Promise<{ id: string; deleted: boolean }>;
}
