/**
 * Approval chains — isomorphic core.
 *
 * Everything in this module is pure and dependency-light so the rep builder
 * (client) and the route handlers (server) share ONE definition of what triggers
 * approval, how the content is canonicalized, and what the approval chain looks
 * like. The sha256 of the canonical string lives in the server-only
 * src/lib/quoting/approvals.ts so this file never pulls in node:crypto.
 */

import { hasRole } from "@/lib/auth/roles";
import { currencyMismatchNote } from "./render-doc";

/** A resolved section as it sits on the quote — the unit the content hash covers. */
export interface CanonicalSection {
  sectionId: string | null;
  name: string;
  html: string;
}

/**
 * What is being SOLD, as the approval covers it. The approver is shown the
 * products table and the total, and the exported PDF renders them fresh from
 * HubSpot — so leaving them out of the hash meant a quote approved at one
 * number could be exported at another, with no one asked again.
 */
// Deliberately permissive: the client and server line-item types differ in
// optionality, and canonicalPayloadString normalizes every field anyway.
export interface CanonicalLineItem {
  id?: string | null;
  sku?: string | null;
  name?: string | null;
  quantity?: number | string | null;
  amount?: number | string | null;
  /** Unit price, from the same `price` property the PDF's unit-price column reads. */
  price?: number | string | null;
  /** From `recurringbillingfrequency`, as the PDF's billing column reads it. */
  recurringBillingPeriod?: string | null;
  /** The unapplied cross-currency pin; the quote shows it as a note, so it is part of what is approved. */
  currencyMismatchPin?: { unitPrice: number; currency: string } | null;
  /** The term and start the quote renders and totals (TCV) from, so a term change re-requires approval. */
  termMonths?: number | null;
  startDate?: string | null;
  termYear?: { index: number; count: number } | null;
}

export interface CanonicalPayloadInput {
  sections: CanonicalSection[];
  title: string;
  validUntil: string;
  templateId: string | null;
  templateVersion: number | null;
  /**
   * Optional so a caller that genuinely has no line items (a test of the
   * section half) need not invent any; every real call site passes them.
   */
  lineItems?: CanonicalLineItem[];
  /**
   * Resolved header values the PDF renders above the products table, keyed by
   * header key (quoteDate, currency, preparedFor, repName, deal.po_number, ...).
   */
  header?: Record<string, string | number | null | undefined>;
}

/**
 * Deterministic JSON of the content that approval is granted against: the ordered
 * sections (id, name, body), the customer-facing details, the template identity,
 * and the deal's line items. Any change to these — a reorder, an edit, a title
 * tweak, a template switch, a line item added or repriced — changes this string
 * and therefore the hash, which is what invalidates a prior approval.
 */
export function canonicalPayloadString(input: CanonicalPayloadInput): string {
  const sections = input.sections.map((section, index) => ({
    order: index,
    sectionId: section.sectionId ?? null,
    name: section.name,
    html: section.html,
  }));
  // Sorted by id, and money/quantity normalized to fixed-precision strings, so
  // neither HubSpot's ordering nor "42000" vs "42000.00" invalidates anything
  // on its own.
  const lineItems = [...(input.lineItems ?? [])]
    .map((li) => ({
      id: String(li.id ?? ""),
      sku: li.sku ?? null,
      name: li.name ?? "",
      quantity: Number(li.quantity ?? 0).toFixed(4),
      amount: Number(li.amount ?? 0).toFixed(2),
      price: Number(li.price ?? 0).toFixed(2),
      recurringBillingPeriod: li.recurringBillingPeriod ?? null,
      note: li.currencyMismatchPin ? currencyMismatchNote(li.currencyMismatchPin) : null,
      // Only present on recurring lines, so a one-time-only quote hashes exactly as before contract terms.
      ...(li.termMonths != null ? { term: `${li.termMonths}@${li.startDate ?? ""}${li.termYear ? `#${li.termYear.index + 1}/${li.termYear.count}` : ""}` } : {}),
    }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return JSON.stringify({
    sections,
    title: input.title ?? "",
    validUntil: input.validUntil ?? "",
    templateId: input.templateId ?? "",
    templateVersion: input.templateVersion ?? 0,
    lineItems,
    header: Object.keys(input.header ?? {})
      .sort()
      .map((key) => [key, String(input.header![key] ?? "")]),
  });
}

// ── Triggers ──────────────────────────────────────────────────────────────────

/** One step of the approval chain, resolved with a display label. */
export type ResolvedChainStep =
  | { kind: "user"; approverUserId: string; label: string }
  | { kind: "anyOf"; userIds: string[]; label: string };

export interface ApprovalConfig {
  /** True only when an admin has saved approval settings — the gate is off otherwise. */
  configured: boolean;
  requireApprovalAlways: boolean;
  requireApprovalOnOverride: boolean;
  thresholdAmount: number | null;
  /**
   * Org-wide discount ceiling as a percent; null = no cap, so the
   * discount trigger is inactive. Optional so existing ApprovalConfig literals
   * (e.g. the builder's client-side trigger config, which surfaces the discount
   * reason separately) need not carry it — loadApprovalConfig always sets it.
   */
  maxDiscountPercent?: number | null;
  chain: ResolvedChainStep[];
  /**
   * Whether anyone can actually approve a quote. Defaults to `chain.length > 0`;
   * the builder sets it explicitly because it receives the chain as display
   * labels rather than resolved steps. Only the quote-content gate consults it —
   * the pricing-override trigger routes to its own decide endpoint, not the
   * quote chain, so it stays chain-independent.
   */
  hasApprovers?: boolean;
}

export interface TriggerInput {
  /** Total line-item amount on the quote. */
  amount: number;
  /** The rep edited a body, added a custom section, or toggled a section off its rule result. */
  hasOverride: boolean;
}

export interface TriggerResult {
  required: boolean;
  reasons: string[];
}

/** Formats a threshold amount for the human-readable reason string. */
function formatThreshold(amount: number): string {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(amount);
}

/**
 * Evaluates whether a quote needs approval and why. The gate is off entirely when
 * approval has not been configured, so quotes behave exactly as they did before
 * this feature until an admin configures approvals.
 */
export function evaluateTriggers(config: ApprovalConfig, input: TriggerInput): TriggerResult {
  if (!config.configured) return { required: false, reasons: [] };
  // No approvers means no approval is obtainable: POST /api/quoting/approvals
  // refuses an empty chain with 409, so requiring approval here would block
  // export with no way to clear it. The settings row is shared with
  // unrelated settings (the Modules toggles upsert it), so its mere existence
  // must not switch the gate on.
  const hasApprovers = config.hasApprovers ?? config.chain.length > 0;
  if (!hasApprovers) return { required: false, reasons: [] };
  const reasons: string[] = [];
  if (config.requireApprovalAlways) {
    reasons.push("every quote requires approval");
  }
  if (config.thresholdAmount !== null && input.amount > config.thresholdAmount) {
    reasons.push(`the quote total is over the ${formatThreshold(config.thresholdAmount)} approval threshold`);
  }
  if (config.requireApprovalOnOverride && input.hasOverride) {
    reasons.push("the quote has edited or custom content");
  }
  return { required: reasons.length > 0, reasons };
}

// ── Pricing triggers (extension point) ─────────────────────────────────────────
// Pricing-side approval triggers live below. Each is a small, self-contained
// evaluator that returns a TriggerResult from the same ApprovalConfig, so callers
// compose them the same way evaluateTriggers composes the quote-content reasons.
// The price-override trigger lives here with a sibling
// discount-threshold trigger alongside it (do not fold either into the other —
// keep one function per trigger so they stay independently testable).

export interface PriceOverrideTriggerInput {
  /** The engine-computed unit price the override replaced. */
  enginePrice: number;
  /** The rep-entered pinned unit price. */
  overridePrice: number;
  /** Currency the override price was entered in. */
  currency: string;
  /** True when the override currency differs from the deal currency (no FX). */
  currencyMismatch?: boolean;
}

function formatMoney(currency: string, amount: number): string {
  return `${currency.toUpperCase()} ${amount.toFixed(2)}`;
}

/**
 * Whether a price override needs approval, and the reason with the delta vs the
 * engine price. Reuses the `requireApprovalOnOverride` gate: a pinned
 * price is a deviation, so it routes to the same approver chain as edited quote
 * content. Off entirely until an admin configures approval.
 */
export function evaluatePriceOverrideTrigger(
  config: Pick<ApprovalConfig, "configured" | "requireApprovalOnOverride">,
  input: PriceOverrideTriggerInput,
): TriggerResult {
  if (!config.configured || !config.requireApprovalOnOverride) {
    return { required: false, reasons: [] };
  }
  const pinned = formatMoney(input.currency, input.overridePrice);
  if (input.currencyMismatch) {
    return {
      required: true,
      reasons: [`a price override pins ${pinned}, entered in a currency the engine did not price in`],
    };
  }
  const delta = input.overridePrice - input.enginePrice;
  const sign = delta >= 0 ? "+" : "-";
  const engine = formatMoney(input.currency, input.enginePrice);
  return {
    required: true,
    reasons: [`a price override pins ${pinned} (${sign}${Math.abs(delta).toFixed(2)} vs the engine price of ${engine})`],
  };
}

export interface DiscountThresholdTriggerInput {
  /** Effective TOTAL discount percent from the deal's latest pricing run (25.7 = 25.7%). */
  totalDiscountPercent: number;
  /**
   * Highest single-line discount percent on the run and the line it sits on.
   * Threaded for per-line awareness; v1 does NOT gate on it (see BOUNDARY note).
   */
  maxLineDiscountPercent?: number;
  maxLineLabel?: string;
}

/** Formats a discount percent for the reason string, trimming binary-float dust. */
function formatPercent(pct: number): string {
  return `${Math.round(pct * 100) / 100}%`;
}

/**
 * Whether the engine-computed discount needs approval, and why. Reuses
 * the same compose-a-TriggerResult shape as evaluatePriceOverrideTrigger so
 * callers OR it into the quote-content reasons. Inactive when approvals are not
 * configured or no ceiling is set (maxDiscountPercent null).
 *
 * BOUNDARY — fires on strictly-greater-than (`>`) the ceiling: a deal discounted
 * EXACTLY at maxDiscountPercent is allowed WITHOUT approval. This mirrors how
 * evaluateTriggers treats thresholdAmount (`amount > threshold`), so the two
 * gates read consistently.
 *
 * v1 gates on the TOTAL discount only. maxLineDiscountPercent/maxLineLabel are
 * accepted so a later version can flip to a per-line gate without changing call
 * sites, but they do not fire the trigger today.
 */
export function evaluateDiscountThresholdTrigger(
  config: Pick<ApprovalConfig, "configured" | "maxDiscountPercent">,
  input: DiscountThresholdTriggerInput,
): TriggerResult {
  const ceiling = config.maxDiscountPercent ?? null;
  if (!config.configured || ceiling === null) return { required: false, reasons: [] };
  if (input.totalDiscountPercent > ceiling) {
    return {
      required: true,
      reasons: [`total discount ${formatPercent(input.totalDiscountPercent)} > ${formatPercent(ceiling)} threshold`],
    };
  }
  return { required: false, reasons: [] };
}

/** The ordered approver names a triggered quote will route to, for the UI strip. */
export function chainLabels(config: ApprovalConfig): string[] {
  return config.chain.map((step) => step.label);
}

// ── Section inclusion baseline (shared client/server) ────────────────────────
// The rep builder and the route handlers must agree on what counts as a rep
// OVERRIDE, because `requireApprovalOnOverride` gates export on it. They used to
// derive the baseline independently — the builder from the template defaults,
// the server from the rule result alone — so a section that is mandatory in the
// template, or rule-less with a template `defaultOn`, was a permanent override
// server-side that the builder never showed. The rep then saw an enabled Export
// button, a 403 telling them to submit for approval, and no Submit control.
// One definition lives here so the two cannot drift again.

/** A template's per-section defaults, as the baseline needs them. */
export interface BaselineTemplateSection {
  mandatory?: boolean;
  defaultOn?: boolean | null;
}

/** A rules-engine section result, as the baseline needs it. */
export interface BaselineSection {
  matched: boolean;
  /** False when the section carries no rule, so the template default governs. */
  hasRule?: boolean;
}

/**
 * Whether a section is included by DEFAULT — with no rep action at all.
 *
 * Precedence: a section the template marks mandatory is always on; a section
 * with no rule of its own takes the template's `defaultOn` when the template
 * sets one; otherwise the rule result stands (which already reflects the
 * section's own `default_on`).
 *
 * `mandatory` is passed separately because the builder carries it as a
 * `mandatoryIds` set rather than on the template-section record.
 */
export function sectionBaseSelected(
  section: BaselineSection | undefined,
  templateSection: BaselineTemplateSection | undefined,
  mandatory = false,
): boolean {
  if (mandatory || templateSection?.mandatory) return true;
  if (!section) return false;
  if (
    section.hasRule === false &&
    templateSection &&
    templateSection.defaultOn !== null &&
    templateSection.defaultOn !== undefined
  ) {
    return templateSection.defaultOn;
  }
  return section.matched;
}

// ── Chain order, decisions, export lock, alerts ───────────────────

export type ApprovalStepState = "PENDING" | "APPROVED" | "REJECTED" | "SKIPPED";

/** The first still-pending step in stepOrder, or null when the chain is complete. */
export function currentStep<T extends { stepOrder: number; state: string }>(steps: T[]): T | null {
  return [...steps].sort((a, b) => a.stepOrder - b.stepOrder).find((s) => s.state === "PENDING") ?? null;
}

export type DecisionCheck =
  | { allowed: true; selfApproved: boolean }
  | { allowed: false; reason: "not_an_approver" | "self_approval_not_allowed" };

/**
 * Whether an actor may decide the current step. Admins decide any step; an
 * approver on the step decides it; and the quote
 * owner may decide their own quote when they hold approver rank (manager or
 * above) even if the step names someone else. The owner deciding is a
 * self-approval: allowed and flagged unless the org setting turns it off. A rep
 * is never an approver unless the step names them.
 */
export function checkDecisionAllowed(input: {
  actorUserId: string;
  actorRole: string | null | undefined;
  ownerUserId: string | null;
  step: { approverIds: string[] };
  allowSelfApproval?: boolean;
}): DecisionCheck {
  const isAdmin = input.actorRole === "admin";
  const selfApproved = input.ownerUserId !== null && input.ownerUserId === input.actorUserId;
  const approverRank = hasRole(input.actorRole, "manager");
  if (!isAdmin && !input.step.approverIds.includes(input.actorUserId) && !(selfApproved && approverRank)) {
    return { allowed: false, reason: "not_an_approver" };
  }
  if (selfApproved && input.allowSelfApproval === false) {
    return { allowed: false, reason: "self_approval_not_allowed" };
  }
  return { allowed: true, selfApproved };
}

export type ExportBlockedReason =
  | "approval_required"
  | "approval_pending"
  | "approval_rejected"
  | "content_changed_after_approval";

export type ExportCheck = { allowed: true } | { allowed: false; reason: ExportBlockedReason; message: string };

/**
 * The content-hash lock. An approved quote exports only when its current
 * content hash equals the hash the approval was granted against, whether or not
 * its triggers still fire; a quote that needs approval exports only once approved.
 */
export function assertExportAllowed(
  quote: { contentHash: string; approvalRequired: boolean },
  approval: { approvalState: string; approvedContentHash: string | null } | null,
): ExportCheck {
  if (approval?.approvalState === "APPROVED" || approval?.approvalState === "EXPORTED") {
    if (approval.approvedContentHash && approval.approvedContentHash === quote.contentHash) return { allowed: true };
    if (approval.approvedContentHash) {
      return {
        allowed: false,
        reason: "content_changed_after_approval",
        message: "The quote changed after it was approved. Submit it for approval again before exporting.",
      };
    }
  }
  if (!quote.approvalRequired) return { allowed: true };
  if (approval?.approvalState === "PENDING_APPROVAL") {
    return { allowed: false, reason: "approval_pending", message: "The quote is waiting for approval." };
  }
  if (approval?.approvalState === "REJECTED") {
    return { allowed: false, reason: "approval_rejected", message: "The quote was rejected. Revise it and resubmit." };
  }
  return { allowed: false, reason: "approval_required", message: "The quote needs approval before it can be exported." };
}

const HOUR_MS = 60 * 60 * 1000;
const EXPIRY_WINDOW_MS = 30 * 24 * HOUR_MS;

/** A step waiting at least `staleHours` since it was created is stale. */
export function isApprovalStale(stepCreatedAt: Date, now: Date, staleHours: number): boolean {
  return now.getTime() - stepCreatedAt.getTime() >= staleHours * HOUR_MS;
}

/** A quote whose validUntil passed within the last 30 days (fired once per build). */
export function isRecentlyExpired(validUntil: string | Date | null, now: Date): boolean {
  if (!validUntil) return false;
  const expMs = new Date(validUntil).getTime();
  const nowMs = now.getTime();
  return expMs < nowMs && nowMs - expMs <= EXPIRY_WINDOW_MS;
}
