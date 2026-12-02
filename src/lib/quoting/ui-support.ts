/**
 * View models for the Quoting pages. The builder and the approval review were written
 * against richer payloads; these assemble the same shapes from the org-scoped libraries so
 * the UI needs no server logic of its own.
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { quotingApprovals } from "@/lib/db/quoting-schema";
import { canViewBuild, canViewDeal, DEAL_ACCESS_ERROR } from "./access";
import { loadApprovalConfig } from "./approvals";
import { evaluateDiscountGate, prepareQuoteContent, type PreparedExport } from "./assembly";
import { getSettings, listSections, listTemplates } from "./content";
import { customLineItemProperties, fetchLiveDealContext, loadSyncedDealContext } from "./context";
import { hubspotExportClient } from "./pdf/export";
import { loadRuleReferencedProperties, pricedDealContext } from "./pricing";
import { toggledSections, type ToggledSection } from "./section-resolution";
import {
  findBuildById,
  findBuildByKey,
  findQuoteContent,
  hubspotFor,
  isUuid,
  systemAccess,
} from "./route-support";
import { loadAccessContext, refreshDealOwner, type QuotingCaller } from "./service";
import { toBuilderTemplate, type ColumnConfig, type HeaderConfig } from "./templates";
import type { QuotingApprovalDetail, QuotingApprovalStep, QuotingContext, QuotingLineItem } from "./types";

export type UiResult<T> = { ok: true; value: T } | { ok: false; status: number; error: string };

const fail = (status: number, error: string): { ok: false; status: number; error: string } => ({ ok: false, status, error });

/** Everything the builder loads for a deal: live context, the section list, templates and the approval strip. */
export async function buildBuilderContext(args: {
  orgId: string;
  caller: QuotingCaller;
  dealId: string;
  templateId?: string | null;
}): Promise<UiResult<QuotingContext>> {
  const { orgId, caller, dealId } = args;
  const [templates, sectionRows, config, settings, access] = await Promise.all([
    listTemplates(orgId, { activeOnly: true }),
    listSections(orgId, { activeOnly: true }),
    loadApprovalConfig(orgId),
    getSettings(orgId),
    loadAccessContext(orgId, caller),
  ]);
  const chosen = templates.find((t) => t.id === args.templateId) ?? templates.find((t) => t.isDefault) ?? templates[0];
  const template = chosen ? toBuilderTemplate(chosen) : null;
  const extraLineItemProperties = customLineItemProperties(template?.columnConfig as ColumnConfig | undefined);

  const [reader, ruleProperties] = await Promise.all([hubspotFor(orgId).then(hubspotExportClient), loadRuleReferencedProperties(orgId)]);
  const liveContext = await fetchLiveDealContext(reader, dealId, extraLineItemProperties, ruleProperties);
  const ownerId = liveContext.deal.hubspot_owner_id ?? null;
  if (!canViewDeal(access, ownerId)) return fail(403, DEAL_ACCESS_ERROR);
  const dealContext = await pricedDealContext(orgId, dealId, liveContext);
  await refreshDealOwner(orgId, dealId, ownerId);
  const discount = await evaluateDiscountGate(orgId, dealId, config);

  return {
    ok: true,
    value: {
      deal: dealContext.deal as unknown as QuotingContext["deal"],
      company: dealContext.company,
      lineItems: dealContext.lineItems as unknown as QuotingLineItem[],
      sections: sectionRows.map((row) => ({ sectionId: row.sectionKey, name: row.name, sortOrder: row.sortOrder })),
      template: template as unknown as QuotingContext["template"],
      templates: templates.map((row) => ({
        id: row.id,
        name: row.name,
        description: row.description,
        active: row.active,
        isDefault: row.isDefault,
        version: row.version,
        sectionCount: row.sections.length,
        mandatoryCount: row.sections.filter((s) => s.mandatory).length,
      })) as unknown as QuotingContext["templates"],
      approval: {
        configured: config.configured,
        requireApprovalAlways: config.requireApprovalAlways,
        requireApprovalOnOverride: config.requireApprovalOnOverride,
        thresholdAmount: config.thresholdAmount,
        chainLabels: config.chain.map((step) => step.label),
        discountReason: discount.reasons[0] ?? null,
      },
      styleLocked: settings.styleLocked,
    },
  };
}

export interface ReviewSection {
  sectionId: string | null;
  name: string;
  html: string;
  edited: boolean;
  custom: boolean;
  libraryHtml: string | null;
}

export interface ReviewSnapshot {
  dealName: string;
  dealId: string;
  currency: string;
  title: string;
  validUntil: string;
  amount: number;
  triggerReasons: string[];
  deal: Record<string, string>;
  company: Record<string, string>;
  lineItems: QuotingLineItem[];
  columnConfig: ColumnConfig;
  headerConfig: HeaderConfig;
  templateName: string;
  sections: ReviewSection[];
  /** True when the build's approved content hash equals the saved quote's hash now. */
  approvalCurrent: boolean;
  /** Sections the rep switched on or off against the template defaults; these count as overrides. */
  toggledSections: ToggledSection[];
}

/** What an approver reviews: the quote as it would export now, with each edited section's library body beside it. */
export function composeReviewSnapshot(prepared: PreparedExport, templateName: string, approvedContentHash: string | null): ReviewSnapshot {
  const { content, assembled, dealId, triggerReasons, lineItemTotal } = prepared;
  const libraryById = new Map(assembled.sections.map((s) => [s.sectionId, s.html]));
  const { deal, company, lineItems } = assembled.dealContext;
  return {
    dealName: deal.dealname || `Deal ${dealId}`,
    dealId,
    currency: deal.deal_currency_code || "USD",
    title: content.title,
    validUntil: content.validUntil,
    amount: lineItemTotal,
    triggerReasons,
    deal: deal as unknown as Record<string, string>,
    company,
    lineItems: lineItems as unknown as QuotingLineItem[],
    columnConfig: content.columnConfig,
    headerConfig: content.headerConfig,
    templateName,
    approvalCurrent: approvedContentHash !== null && approvedContentHash === content.contentHash,
    toggledSections: toggledSections(assembled.overrides.toggles, assembled.sections),
    sections: assembled.resolved.map((s) => ({
      sectionId: s.sectionId,
      name: s.name,
      html: s.html,
      edited: s.edited,
      custom: s.custom,
      libraryHtml: s.edited && s.sectionId ? (libraryById.get(s.sectionId) ?? null) : null,
    })),
  };
}

/** A build by row id or by the builder's own build key, with its steps, the chain labels and the review snapshot. */
export async function loadApprovalReview(orgId: string, caller: QuotingCaller, ref: string): Promise<UiResult<QuotingApprovalDetail>> {
  const build = (isUuid(ref) ? await findBuildById(orgId, ref) : null) ?? (await findBuildByKey(orgId, ref));
  if (!build) return fail(404, "Approval not found.");

  const steps = await db
    .select()
    .from(quotingApprovals)
    .where(and(eq(quotingApprovals.orgId, orgId), eq(quotingApprovals.buildId, build.id)))
    .orderBy(asc(quotingApprovals.stepOrder));
  const access = await loadAccessContext(orgId, caller);
  if (build.createdByUserId !== caller.userId && !canViewBuild(access, { dealOwnerId: build.dealOwnerId, approvals: steps })) {
    return fail(404, "Approval not found.");
  }

  const groupIds = (step: (typeof steps)[number]): string[] =>
    step.approverUserId ? [step.approverUserId] : Array.isArray(step.approverGroup) ? (step.approverGroup as unknown[]).filter((v): v is string => typeof v === "string") : [];
  const ids = new Set<string>();
  for (const step of steps) {
    groupIds(step).forEach((id) => ids.add(id));
    if (step.decidedByUserId) ids.add(step.decidedByUserId);
  }
  const people = ids.size
    ? await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(and(eq(users.orgId, orgId), inArray(users.id, [...ids])))
    : [];
  const names = new Map(people.map((p) => [p.id, p.name || p.email]));

  if (!build.quoteId) return fail(409, "This approval has no quote content to review.");
  const quote = await findQuoteContent(orgId, build.quoteId);
  if (!quote) return fail(404, "The quote behind this approval no longer exists.");
  const settings = await getSettings(orgId);
  const prepared = await prepareQuoteContent({
    orgId,
    reader: hubspotExportClient(await hubspotFor(orgId)),
    quote,
    access: systemAccess(caller.userId),
    lockStyle: settings.styleLocked,
  });
  if (!prepared.ok) return fail(prepared.error.status, prepared.error.error);
  const templateName = (await listTemplates(orgId)).find((t) => t.id === prepared.value.templateId)?.name ?? "Quote template";

  const mapped: QuotingApprovalStep[] = steps.map((step) => ({
    id: step.id,
    stepOrder: step.stepOrder,
    state: step.state as QuotingApprovalStep["state"],
    approverLabel: groupIds(step).map((id) => names.get(id) ?? "Former user").join(" or ") || "An approver",
    approverUserIds: groupIds(step),
    selfApproved: step.selfApproved,
    reason: step.reason,
    sectionAnchor: step.sectionAnchor,
    decidedByLabel: step.decidedByUserId ? (names.get(step.decidedByUserId) ?? "Former user") : null,
    decidedAt: step.decidedAt ? step.decidedAt.toISOString() : null,
  }));
  const pending = mapped.find((s) => s.state === "PENDING");
  return {
    ok: true,
    value: {
      buildRowId: build.id,
      clientBuildId: build.buildKey,
      dealId: build.dealId,
      approvalState: build.approvalState as QuotingApprovalDetail["approvalState"],
      createdByUserId: build.createdByUserId,
      snapshot: composeReviewSnapshot(prepared.value, templateName, build.approvedContentHash),
      steps: mapped,
      currentStepOrder: pending ? pending.stepOrder : null,
      submittedAt: steps[0]?.createdAt.toISOString() ?? null,
      updatedAt: build.updatedAt.toISOString(),
    },
  };
}

/** The deal's name and owner for the build page: a live HubSpot read, then the synced deal. Throws when neither answers. */
export async function loadDealSummary(orgId: string, dealId: string): Promise<{ name: string; ownerId: string | null; currency: string }> {
  try {
    const deal = await (await hubspotFor(orgId)).getObject("deals", dealId, ["dealname", "hubspot_owner_id", "deal_currency_code"]);
    return {
      name: deal.properties.dealname?.trim() || `Deal ${dealId}`,
      ownerId: deal.properties.hubspot_owner_id ?? null,
      currency: (deal.properties.deal_currency_code || "USD").toUpperCase(),
    };
  } catch (err) {
    const synced = await loadSyncedDealContext(orgId, dealId);
    if (!synced) throw err;
    return {
      name: synced.deal.dealname?.trim() || `Deal ${dealId}`,
      ownerId: synced.deal.hubspot_owner_id ?? null,
      currency: (synced.deal.deal_currency_code || "USD").toUpperCase(),
    };
  }
}
