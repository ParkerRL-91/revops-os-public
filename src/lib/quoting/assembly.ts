/**
 * Quote content assembly on the org-scoped
 * quoting_* tables. Everything the export, approval-submit and evaluate routes need to turn a
 * persisted quote plus a live HubSpot read into the authoritative content, and the one place that
 * defines the content hash an approval is granted against.
 *
 * The hash is always computed here from persisted quote content and the live deal; no caller can
 * supply it. HASH_EXCLUDED_HEADER_KEYS names the only rendered header fields it leaves out.
 */
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { quotingPricingRuns } from "@/lib/db/quoting-schema";
import { evaluateSections } from "./rules/evaluate";
import { computeVariables } from "./rules/tokens";
import { substituteTokensEscaped } from "./render";
import { loadRuleReferencedProperties, pricedDealContext, unpopulatedSourcesIn } from "./pricing";
import { mergeVariables } from "./variables";
import { canViewDeal, DEAL_ACCESS_ERROR, type AccessContext } from "./access";
import { evaluateDiscountThresholdTrigger, evaluateTriggers, type ApprovalConfig, type TriggerResult } from "./approval-shared";
import { contentHash, loadApprovalConfig } from "./approvals";
import {
  getDefaultTemplate,
  getTemplate,
  listSections,
  listTemplates,
  loadAdminVariables,
  type TemplateWithSections,
} from "./content";
import { customLineItemProperties, fetchLiveDealContext, type DealContext, type DealContextReader } from "./context";
import { normalizePayload } from "./draft-payload";
import {
  missingMandatorySections,
  resolvePayloadSections,
  resumedOrder,
  templateOrder,
  type OverrideRecord,
  type ResolvedSection,
  type SectionPayload,
} from "./section-resolution";
import { buildRenderedHeader, quoteTermTotals, type HeaderContext } from "./render-doc";
import { normalizeStyle, type QuotingStyleValues } from "./style";
import { defaultColumnConfig, defaultHeaderConfig, PROP_COLUMN_RE, propColumnName, type ColumnConfig, type HeaderConfig } from "./templates";
import type { ExportContent } from "./pdf/export";

const MAX_TITLE_LENGTH = 200;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const EXPIRATION_DAYS = 30;

export interface AssemblyError {
  status: number;
  error: string;
  fieldErrors?: Record<string, string[]>;
}

// ── Section evaluation ───────────────────────────────────────────────────────

export interface SectionEvaluation {
  sectionId: string;
  name: string;
  sortOrder: number;
  matched: boolean;
  trace: string[];
  html: string;
  error?: string;
  hasRule: boolean;
}

export interface DealEvaluation {
  dealContext: DealContext;
  variables: Record<string, string | number | boolean>;
  sections: SectionEvaluation[];
}

/** The parity-locked evaluator's no-rule trace names the default_on column, not the value it applied. */
const EVALUATOR_NO_RULE_TRACE = "no rule => default_on";

function statedTrace(trace: string[], matched: boolean): string[] {
  return trace.map((line) => (line === EVALUATOR_NO_RULE_TRACE ? `no rule => section default (${matched ? "on" : "off"})` : line));
}

/** Rule-evaluates the org's active sections against the live deal, as priced. Reader errors propagate. */
export async function evaluateDeal(
  orgId: string,
  reader: DealContextReader,
  dealId: string,
  extraLineItemProperties: string[] = []
): Promise<DealEvaluation> {
  const [rows, liveContext, adminVariables] = await Promise.all([
    listSections(orgId, { activeOnly: true }),
    loadRuleReferencedProperties(orgId).then((ruleProperties) => fetchLiveDealContext(reader, dealId, extraLineItemProperties, ruleProperties)),
    loadAdminVariables(orgId),
  ]);
  // Rules, variables, the PDF table, the hash and the approval amount all see the priced lines.
  const dealContext = await pricedDealContext(orgId, dealId, liveContext);
  const ruleContext = { deal: dealContext.deal, company: dealContext.company, lineItems: dealContext.lineItems };
  const results = evaluateSections(
    rows.map((row) => ({
      section_id: row.sectionKey,
      name: row.name,
      rule_json: row.ruleJson as never,
      default_on: row.defaultOn,
      active: row.active,
      sort_order: row.sortOrder,
    })),
    ruleContext
  );
  const variables = mergeVariables(adminVariables, computeVariables(ruleContext));
  const rowByKey = new Map(rows.map((row) => [row.sectionKey, row]));
  const sections: SectionEvaluation[] = results.map((result) => {
    const row = rowByKey.get(result.sectionId)!;
    // Render fails closed: a broken conditional block flags that section, not the whole evaluation.
    let html = "";
    let error = result.error;
    try {
      html = substituteTokensEscaped(row.body, variables, ruleContext);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
    if (!error && row.ruleJson != null) {
      const unpopulated = [...unpopulatedSourcesIn(row.ruleJson)].sort();
      if (unpopulated.length) {
        error = `This rule reads ${unpopulated.map((s) => `"${s}"`).join(" and ")}, which Quoting does not load for a quote. Edit the rule in Settings, Sections.`;
      }
    }
    return { ...result, trace: statedTrace(result.trace, result.matched), sortOrder: row.sortOrder, html, error, hasRule: row.ruleJson != null };
  });
  return { dealContext, variables, sections };
}

// ── Details and template ─────────────────────────────────────────────────────

export interface ParsedDetails {
  title?: string;
  validUntil?: string;
  comments?: string;
}

/** Validates the optional rep-entered quote details. Any field error rejects the request. */
export function parseQuoteDetails(raw: unknown, now: Date = new Date()): { details: ParsedDetails; fieldErrors: Record<string, string[]> } {
  const fieldErrors: Record<string, string[]> = {};
  const details: ParsedDetails = {};
  const input = (raw ?? {}) as Record<string, unknown>;

  if (input.title !== undefined && input.title !== null && input.title !== "") {
    const trimmed = typeof input.title === "string" ? input.title.trim() : "";
    if (!trimmed) fieldErrors.title = ["Enter a quote title."];
    else if (trimmed.length > MAX_TITLE_LENGTH) fieldErrors.title = [`Keep the quote title to ${MAX_TITLE_LENGTH} characters or fewer.`];
    else details.title = trimmed;
  }

  if (input.validUntil !== undefined && input.validUntil !== null && input.validUntil !== "") {
    const value = input.validUntil;
    const parsed = typeof value === "string" && ISO_DATE.test(value) ? new Date(`${value}T00:00:00Z`) : null;
    if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
      fieldErrors.validUntil = ["Enter a valid date (YYYY-MM-DD)."];
    } else if (parsed.getTime() < Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())) {
      fieldErrors.validUntil = ["The valid-until date must be today or later."];
    } else {
      details.validUntil = value as string;
    }
  }

  if (typeof input.comments === "string" && input.comments.trim()) details.comments = input.comments.trim();
  return { details, fieldErrors };
}

/**
 * The template a quote names (by id and version), or the org default. A deactivated template or
 * one that moved on since the rep started is a 409 so a stale builder never exports silently.
 */
export async function resolveQuoteTemplate(
  orgId: string,
  requested: { templateId?: string | null; templateVersion?: number | null }
): Promise<{ ok: true; template: TemplateWithSections | null } | { ok: false; error: AssemblyError }> {
  if (!requested.templateId) {
    return { ok: true, template: (await getDefaultTemplate(orgId)) ?? (await listTemplates(orgId, { activeOnly: true }))[0] ?? null };
  }
  const template = await getTemplate(orgId, requested.templateId);
  if (!template || !template.active) {
    return {
      ok: false,
      error: { status: 409, error: "The quote template is no longer available. It may have been deactivated. Reload the builder and start again." },
    };
  }
  if (requested.templateVersion != null && template.version !== requested.templateVersion) {
    return {
      ok: false,
      error: {
        status: 409,
        error: `The template "${template.name}" changed since you started this quote (now v${template.version}). Reload the builder to pick up the current version.`,
      },
    };
  }
  return { ok: true, template };
}

// ── Assembly ─────────────────────────────────────────────────────────────────

export type { OverrideRecord, ResolvedSection } from "./section-resolution";

export interface AssembledQuoteContent {
  dealContext: DealContext;
  sections: SectionEvaluation[];
  resolved: ResolvedSection[];
  overrides: OverrideRecord;
  hasOverride: boolean;
  lineItemTotal: number;
}

function libraryIds(resolved: ResolvedSection[]): string[] {
  return resolved.filter((s) => !s.custom && s.sectionId).map((s) => s.sectionId!);
}

function missingMandatoryMessage(templateName: string, names: string[]): string {
  const plural = names.length > 1;
  return `This quote is missing ${plural ? "sections" : "a section"} that the template "${templateName}" requires: ${names.join(", ")}. Add ${plural ? "them" : "it"} and try again.`;
}

/**
 * What preview, submit and export would refuse in a saved draft, found without reading HubSpot:
 * invalid details, a template that is gone or moved on, an edited section that left
 * the library or is switched off, and missing mandatory sections. Saving stays allowed; the save route
 * returns these as warnings. Uses the same resolver as assembly so the two cannot disagree.
 */
export async function draftWarnings(orgId: string, rawPayload: unknown, now: Date = new Date()): Promise<string[]> {
  const payload = normalizePayload(rawPayload);
  const warnings = Object.values(parseQuoteDetails(payload.details, now).fieldErrors).flat();
  const templateResult = await resolveQuoteTemplate(orgId, payload);
  if (!templateResult.ok) warnings.push(templateResult.error.error);
  const template = templateResult.ok ? templateResult.template : null;

  // Without the deal, a ruled section's result is unknown: treat it as unmatched, and judge only
  // what does not depend on it (a no-rule section follows its own default, as in the evaluator).
  const rows = await listSections(orgId, { activeOnly: true });
  const sections = rows.map((row) => ({
    sectionId: row.sectionKey,
    name: row.name,
    html: "",
    matched: row.ruleJson == null && row.defaultOn,
    hasRule: row.ruleJson != null,
    sortOrder: row.sortOrder,
  }));
  const resolution = resolvePayloadSections(payload, sections, template);
  if (!resolution.ok) {
    warnings.push(resolution.error);
    return warnings;
  }
  const names = new Map(rows.map((row) => [row.sectionKey, row.name]));
  const included = new Set(libraryIds(resolution.resolved));
  const order = new Set(resumedOrder(payload.order, templateOrder(template, sections)));
  const editedOff = Object.keys(payload.edits).filter((id) => {
    const row = rows.find((r) => r.sectionKey === id);
    return row && order.has(id) && !included.has(id) && (row.ruleJson == null || payload.overrides[id] === false);
  });
  if (editedOff.length > 0) {
    const list = editedOff.map((id) => `"${names.get(id)}"`).join(", ");
    warnings.push(
      editedOff.length === 1
        ? `Section ${list} has an edit but is switched off, so the quote leaves it out. Switch it on to include the edited text.`
        : `Sections ${list} have edits but are switched off, so the quote leaves them out. Switch them on to include the edited text.`
    );
  }
  if (template) {
    const missing = missingMandatorySections(template, included);
    if (missing.length > 0) warnings.push(missingMandatoryMessage(template.name, missing.map((id) => names.get(id) ?? id)));
  }
  return warnings;
}

/**
 * Re-evaluates the rules server-side, then resolves the saved payload's sections exactly as the
 * builder does (resolvePayloadSections), enforces the template's mandatory set and rebuilds the
 * override record. Edited and custom bodies are sanitized; an un-edited library section always
 * renders from the vetted body.
 */
export async function assembleQuoteContent(
  orgId: string,
  reader: DealContextReader,
  dealId: string,
  payload: SectionPayload,
  template: TemplateWithSections | null
): Promise<{ ok: true; value: AssembledQuoteContent } | { ok: false; error: AssemblyError }> {
  const { dealContext, sections } = await evaluateDeal(
    orgId,
    reader,
    dealId,
    customLineItemProperties(template?.columnConfig as { columns?: Array<{ key?: unknown }> } | null)
  );
  const serverById = new Map(sections.map((s) => [s.sectionId, s]));

  const resolution = resolvePayloadSections(payload, sections, template);
  if (!resolution.ok) return { ok: false, error: { status: 422, error: resolution.error } };
  const { resolved, overrides } = resolution;

  const missing = missingMandatorySections(template, libraryIds(resolved));
  if (template && missing.length > 0) {
    return { ok: false, error: { status: 422, error: missingMandatoryMessage(template.name, missing.map((id) => serverById.get(id)?.name ?? id)) } };
  }

  const hasOverride = Object.keys(overrides.toggles).length > 0 || overrides.edited.length > 0 || overrides.custom.length > 0;
  // The approval amount is the total contract value, not the first period's amounts.
  const lineItemTotal = quoteTermTotals(dealContext.lineItems).tcv;
  return { ok: true, value: { dealContext, sections, resolved, overrides, hasOverride, lineItemTotal } };
}

// ── Discount gate ────────────────────────────────────────────────────────────

/** The deal's latest pricing run decides the discount trigger; no run means no discount trigger. */
export async function evaluateDiscountGate(orgId: string, dealId: string, config: ApprovalConfig): Promise<TriggerResult> {
  if (!config.configured || (config.maxDiscountPercent ?? null) === null) return { required: false, reasons: [] };
  const [run] = await db
    .select({ resultJson: quotingPricingRuns.resultJson })
    .from(quotingPricingRuns)
    .where(and(eq(quotingPricingRuns.orgId, orgId), eq(quotingPricingRuns.dealId, dealId)))
    .orderBy(desc(quotingPricingRuns.createdAt))
    .limit(1);
  const result = run?.resultJson as { totals?: { discountPercent?: unknown }; lines?: Array<{ discountPercent?: unknown; name?: unknown }> } | null | undefined;
  const total = result?.totals?.discountPercent;
  if (typeof total !== "number") return { required: false, reasons: [] };
  let maxLine = 0;
  let maxLabel: string | undefined;
  for (const line of result?.lines ?? []) {
    if (typeof line?.discountPercent === "number" && line.discountPercent > maxLine) {
      maxLine = line.discountPercent;
      maxLabel = typeof line.name === "string" ? line.name : undefined;
    }
  }
  return evaluateDiscountThresholdTrigger(config, { totalDiscountPercent: total, maxLineDiscountPercent: maxLine, maxLineLabel: maxLabel });
}

// ── Hash input ───────────────────────────────────────────────────────────────

/**
 * Rendered header fields the content hash leaves out. The quote date is stamped when the PDF is
 * rendered, so hashing it would void every approval at midnight without any content change.
 * Every other field the PDF renders above the products table is hashed.
 */
export const HASH_EXCLUDED_HEADER_KEYS: readonly string[] = ["quoteDate"];

/** Rendered header values the hash covers, plus the values behind custom `prop:` product columns. */
export function hashHeaderMap(input: {
  headerConfig: HeaderConfig;
  columnConfig: ColumnConfig;
  header: HeaderContext;
  lineItems: DealContext["lineItems"];
}): Record<string, string> {
  const map: Record<string, string> = {};
  for (const field of buildRenderedHeader(input.headerConfig, input.header)) {
    if (!HASH_EXCLUDED_HEADER_KEYS.includes(field.key)) map[field.key] = field.value;
  }
  for (const column of input.columnConfig.columns) {
    if (!column.enabled || !PROP_COLUMN_RE.test(column.key)) continue;
    const name = propColumnName(column.key)!;
    for (const item of input.lineItems) map[`lineItem.${item.id ?? ""}.${column.key}`] = item.props?.[name] ?? "";
  }
  return map;
}

// ── Export content ───────────────────────────────────────────────────────────

export interface PreparedExport {
  content: ExportContent;
  dealId: string;
  dealOwnerId: string | null;
  comments: string | null;
  templateId: string | null;
  templateVersion: number | null;
  triggerReasons: string[];
  lineItemTotal: number;
  assembled: AssembledQuoteContent;
  details: ParsedDetails;
}

function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** What a quote would export right now, from persisted content and a live read of the deal. */
export async function prepareQuoteContent(args: {
  orgId: string;
  reader: DealContextReader;
  quote: { dealId: string; payload: unknown; ownerName: string | null };
  access: AccessContext;
  /** True when style is admin-locked and the caller is not an admin: the template style wins. */
  lockStyle: boolean;
  now?: Date;
}): Promise<{ ok: true; value: PreparedExport } | { ok: false; error: AssemblyError }> {
  const now = args.now ?? new Date();
  const payload = normalizePayload(args.quote.payload);

  const { details, fieldErrors } = parseQuoteDetails(payload.details, now);
  if (Object.keys(fieldErrors).length > 0) return { ok: false, error: { status: 400, error: "The quote details are invalid.", fieldErrors } };

  const templateResult = await resolveQuoteTemplate(args.orgId, { templateId: payload.templateId, templateVersion: payload.templateVersion });
  if (!templateResult.ok) return templateResult;
  const template = templateResult.template;

  const assembled = await assembleQuoteContent(args.orgId, args.reader, args.quote.dealId, payload, template);
  if (!assembled.ok) return assembled;
  const { dealContext, resolved, hasOverride, lineItemTotal } = assembled.value;

  const dealOwnerId = dealContext.deal.hubspot_owner_id ?? null;
  if (!canViewDeal(args.access, dealOwnerId)) return { ok: false, error: { status: 403, error: DEAL_ACCESS_ERROR } };

  const dealName = dealContext.deal.dealname || `Deal ${args.quote.dealId}`;
  const title = details.title ?? `${dealName} quote`;
  const validUntil = details.validUntil ?? isoDay(new Date(now.getTime() + EXPIRATION_DAYS * 24 * 60 * 60 * 1000));
  const columnConfig = (template?.columnConfig as unknown as ColumnConfig | undefined) ?? defaultColumnConfig();
  const headerConfig = (template?.headerConfig as unknown as HeaderConfig | undefined) ?? defaultHeaderConfig();
  const quoteDate = isoDay(now);
  const repName = args.quote.ownerName ?? undefined;

  const config = await loadApprovalConfig(args.orgId);
  const content = evaluateTriggers(config, { amount: lineItemTotal, hasOverride });
  const discount = await evaluateDiscountGate(args.orgId, args.quote.dealId, config);

  const header: HeaderContext = {
    deal: dealContext.deal,
    company: dealContext.company,
    currency: dealContext.deal.deal_currency_code || "USD",
    validUntil,
    quoteDate,
    repName,
    lineItems: dealContext.lineItems,
  };
  const hash = contentHash({
    sections: resolved.map((s) => ({ sectionId: s.sectionId, name: s.name, html: s.html })),
    title,
    validUntil,
    templateId: template?.id ?? null,
    templateVersion: template?.version ?? null,
    lineItems: dealContext.lineItems,
    header: hashHeaderMap({ headerConfig, columnConfig, header, lineItems: dealContext.lineItems }),
  });

  const templateStyle = normalizeStyle(template?.styleConfig ?? null);
  const style: QuotingStyleValues = args.lockStyle || !payload.style ? templateStyle : normalizeStyle(payload.style);

  return {
    ok: true,
    value: {
      content: {
        title,
        validUntil,
        quoteDate,
        contentHash: hash,
        approvalRequired: content.required || discount.required,
        columnConfig,
        headerConfig,
        sections: resolved.map((s) => ({ name: s.name, html: s.html })),
        style,
        repName,
      },
      dealId: args.quote.dealId,
      dealOwnerId,
      comments: details.comments ?? null,
      templateId: template?.id ?? null,
      templateVersion: template?.version ?? null,
      triggerReasons: [...content.reasons, ...discount.reasons],
      lineItemTotal,
      assembled: assembled.value,
      details,
    },
  };
}
