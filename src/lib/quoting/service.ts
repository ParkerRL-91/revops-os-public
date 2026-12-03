/**
 * Quote service and access-context loading on the
 * quoting_* tables. Every query is org_id scoped; the caller (userId,
 * RevOps role, HubSpot owner id) is passed explicitly rather than read from a session.
 *
 * One primary quote per DEAL (not one per deal per creator). Writes that change the primary take a per-(org, deal) advisory lock.
 */
import { createHash } from "node:crypto";
import { and, count, desc, eq, inArray, ne, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";
import { crmObjects, users } from "@/lib/db/schema";
import {
  quotingApprovals,
  quotingExportVersions,
  quotingQuoteBuilds,
  quotingQuotes,
  quotingSettings,
} from "@/lib/db/quoting-schema";
import { logAuditEvent } from "@/lib/audit";
import { dealLockKey } from "./deal-lock";
import {
  buildBoard,
  type BoardDealLabel,
  type BoardBuildInput,
  type BoardQuoteInput,
  type BoardResult,
  type BoardRole,
} from "./board";
import {
  canEditQuote,
  canViewBuild,
  canViewDeal,
  canViewQuote,
  stepApproverIds,
  isAccessMode,
  quoteViewWhere,
  toQuotingRole,
  UNRESTRICTED_MODES,
  type AccessContext,
  type AccessMode,
} from "./access";
import { teammateOwnerIds } from "./teams";
import { stableStringify } from "./templates";

export interface QuotingCaller {
  userId: string;
  /** RevOps role: admin | manager | viewer. Only admin bypasses access modes. */
  role: string;
  hubspotOwnerId: string | null;
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function loadAccessMode(orgId: string): Promise<AccessMode> {
  const [row] = await db
    .select({ accessMode: quotingSettings.accessMode })
    .from(quotingSettings)
    .where(eq(quotingSettings.orgId, orgId));
  return isAccessMode(row?.accessMode) ? row.accessMode : "OPEN";
}

export async function loadAccessContext(orgId: string, caller: QuotingCaller): Promise<AccessContext> {
  const mode = await loadAccessMode(orgId);
  const base = { mode, userId: caller.userId, role: toQuotingRole(caller.role) };
  if (base.role === "ADMIN" || UNRESTRICTED_MODES.includes(mode)) {
    return { ...base, hubspotOwnerId: null, visibleOwnerIds: null };
  }
  const hubspotOwnerId = caller.hubspotOwnerId ?? null;
  if (mode === "DEAL_OWNERSHIP") {
    return { ...base, hubspotOwnerId, visibleOwnerIds: hubspotOwnerId ? [hubspotOwnerId] : [] };
  }
  const visible = new Set(await teammateOwnerIds(orgId, caller.userId));
  if (hubspotOwnerId) visible.add(hubspotOwnerId);
  return { ...base, hubspotOwnerId, visibleOwnerIds: [...visible] };
}

/** sha256 of the canonical (key-sorted) JSON payload; approvals and exports compare against it. */
export function contentHash(payload: unknown): string {
  return createHash("sha256").update(stableStringify(payload)).digest("hex");
}

export class LastQuoteError extends Error {
  constructor() {
    super("A deal must keep at least one quote.");
    this.name = "LastQuoteError";
  }
}

export class ExportedQuoteError extends Error {
  constructor(readonly versions: number) {
    super(
      versions === 1
        ? "This quote has an exported PDF attached to the deal, so it cannot be deleted. Create a new quote instead."
        : `This quote has ${versions} exported PDFs attached to the deal, so it cannot be deleted. Create a new quote instead.`
    );
    this.name = "ExportedQuoteError";
  }
}

export interface QuoteSummary {
  id: string;
  dealId: string;
  name: string;
  isPrimary: boolean;
  status: string;
  contentHash: string | null;
  updatedAt: string;
  createdByUserId: string;
  ownerName: string | null;
  canEdit: boolean;
}

type QuoteRow = typeof quotingQuotes.$inferSelect;
type QuoteWithOwner = QuoteRow & { ownerName: string | null };

const toSummary = (q: QuoteWithOwner, access: AccessContext): QuoteSummary => ({
  id: q.id,
  dealId: q.dealId,
  name: q.name,
  isPrimary: q.isPrimary,
  status: q.status,
  contentHash: q.contentHash,
  updatedAt: q.updatedAt.toISOString(),
  createdByUserId: q.createdByUserId,
  ownerName: q.ownerName,
  canEdit: canEditQuote(access, q),
});

function viewFilter(access: AccessContext): SQL | undefined {
  const where = quoteViewWhere(access);
  if (!where.dealOwnerId) return undefined;
  if (!where.dealOwnerId.in.length) return sql`false`;
  return inArray(quotingQuotes.dealOwnerId, where.dealOwnerId.in);
}

async function selectQuotes(where: SQL | undefined, executor: typeof db | Tx = db): Promise<QuoteWithOwner[]> {
  const rows = await executor
    .select({ quote: quotingQuotes, ownerName: sql<string | null>`coalesce(${users.name}, ${users.email})` })
    .from(quotingQuotes)
    .leftJoin(users, eq(users.id, quotingQuotes.createdByUserId))
    .where(where)
    .orderBy(desc(quotingQuotes.isPrimary), desc(quotingQuotes.updatedAt));
  return rows.map((r) => ({ ...r.quote, ownerName: r.ownerName }));
}

async function lockDeal(tx: Tx, orgId: string, dealId: string) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${dealLockKey(orgId, dealId)}))`);
}

async function clearPrimary(tx: Tx, orgId: string, dealId: string) {
  await tx
    .update(quotingQuotes)
    .set({ isPrimary: false })
    .where(and(eq(quotingQuotes.orgId, orgId), eq(quotingQuotes.dealId, dealId), eq(quotingQuotes.isPrimary, true)));
}

export async function listQuotes(orgId: string, dealId: string, access: AccessContext): Promise<QuoteSummary[]> {
  const rows = await selectQuotes(and(eq(quotingQuotes.orgId, orgId), eq(quotingQuotes.dealId, dealId), viewFilter(access)));
  return rows.map((row) => toSummary(row, access));
}

export type QuoteLookup =
  | { status: "not_found" }
  | { status: "forbidden"; row: QuoteWithOwner }
  | { status: "ok"; row: QuoteWithOwner };

export async function locateQuote(
  orgId: string,
  quoteId: string,
  access: AccessContext,
  need: "view" | "edit"
): Promise<QuoteLookup> {
  const [row] = await selectQuotes(and(eq(quotingQuotes.orgId, orgId), eq(quotingQuotes.id, quoteId), viewFilter(access)));
  if (!row) return { status: "not_found" };
  if (need === "edit" && !canEditQuote(access, row)) return { status: "forbidden", row };
  return { status: "ok", row };
}

export async function createQuote(params: {
  orgId: string;
  dealId: string;
  access: AccessContext;
  name: string;
  makePrimary: boolean;
  dealOwnerId: string | null;
}): Promise<QuoteSummary> {
  const { orgId, dealId, access, name, makePrimary, dealOwnerId } = params;
  return db.transaction(async (tx) => {
    await lockDeal(tx, orgId, dealId);
    const [{ n }] = await tx
      .select({ n: count() })
      .from(quotingQuotes)
      .where(and(eq(quotingQuotes.orgId, orgId), eq(quotingQuotes.dealId, dealId)));
    const primary = n === 0 ? true : makePrimary;
    if (primary && n > 0) await clearPrimary(tx, orgId, dealId);
    const [row] = await tx
      .insert(quotingQuotes)
      .values({ orgId, dealId, createdByUserId: access.userId, dealOwnerId, name: name.trim() || "Quote", isPrimary: primary })
      .returning({ id: quotingQuotes.id });
    const [created] = await selectQuotes(eq(quotingQuotes.id, row.id), tx);
    return toSummary(created, access);
  });
}

export async function setPrimary(orgId: string, quoteId: string, access: AccessContext): Promise<QuoteLookup> {
  const found = await locateQuote(orgId, quoteId, access, "edit");
  if (found.status !== "ok") return found;
  await db.transaction(async (tx) => {
    await lockDeal(tx, orgId, found.row.dealId);
    await clearPrimary(tx, orgId, found.row.dealId);
    await tx
      .update(quotingQuotes)
      .set({ isPrimary: true })
      .where(and(eq(quotingQuotes.orgId, orgId), eq(quotingQuotes.id, quoteId)));
  });
  return found;
}

export async function saveQuote(params: {
  orgId: string;
  quoteId: string;
  access: AccessContext;
  name?: string;
  payload: unknown;
  contextLoadedAt: Date;
}): Promise<QuoteLookup & { quote?: QuoteSummary }> {
  const found = await locateQuote(params.orgId, params.quoteId, params.access, "edit");
  if (found.status !== "ok") return found;
  // Staged lines are edited on the Line items step, and the push records HubSpot's term check
  //; a builder save without them keeps them.
  const saved = found.row.payload as { lines?: unknown; termCheck?: unknown } | null;
  const incoming = params.payload as Record<string, unknown> | null;
  let payload = params.payload;
  if (incoming && typeof incoming === "object" && !Array.isArray(incoming)) {
    const kept: Record<string, unknown> = {};
    if (!("lines" in incoming) && saved?.lines !== undefined) kept.lines = saved.lines;
    if (!("termCheck" in incoming) && saved?.termCheck !== undefined) kept.termCheck = saved.termCheck;
    if (Object.keys(kept).length > 0) payload = { ...incoming, ...kept };
  }
  await db
    .update(quotingQuotes)
    .set({
      payload,
      contentHash: contentHash(payload),
      contextLoadedAt: params.contextLoadedAt,
      updatedAt: new Date(),
      ...(params.name !== undefined ? { name: params.name.trim() || "Quote" } : {}),
    })
    .where(and(eq(quotingQuotes.orgId, params.orgId), eq(quotingQuotes.id, params.quoteId)));
  const [row] = await selectQuotes(and(eq(quotingQuotes.orgId, params.orgId), eq(quotingQuotes.id, params.quoteId)));
  return { ...found, quote: toSummary(row, params.access) };
}

/** Saves only the staged lines of a quote; every other part of the draft is left as it is. */
export async function saveQuoteLines(params: { orgId: string; quoteId: string; access: AccessContext; lines: unknown[] }): Promise<QuoteLookup> {
  const found = await locateQuote(params.orgId, params.quoteId, params.access, "edit");
  if (found.status !== "ok") return found;
  await db
    .update(quotingQuotes)
    .set({
      payload: sql`jsonb_set(coalesce(${quotingQuotes.payload}, '{}'::jsonb), '{lines}', ${JSON.stringify(params.lines)}::jsonb)`,
      updatedAt: new Date(),
    })
    .where(and(eq(quotingQuotes.orgId, params.orgId), eq(quotingQuotes.id, params.quoteId)));
  return found;
}

export async function quoteDeletionImpact(
  orgId: string,
  quoteId: string,
  executor: typeof db | Tx = db
): Promise<{ builds: number; approvals: number; exportVersions: number }> {
  const [[builds], [approvals], [exportVersions]] = await Promise.all([
    executor
      .select({ n: count() })
      .from(quotingQuoteBuilds)
      .where(and(eq(quotingQuoteBuilds.orgId, orgId), eq(quotingQuoteBuilds.quoteId, quoteId))),
    executor
      .select({ n: count() })
      .from(quotingApprovals)
      .innerJoin(quotingQuoteBuilds, eq(quotingQuoteBuilds.id, quotingApprovals.buildId))
      .where(and(eq(quotingApprovals.orgId, orgId), eq(quotingQuoteBuilds.quoteId, quoteId))),
    executor
      .select({ n: count() })
      .from(quotingExportVersions)
      .where(and(eq(quotingExportVersions.orgId, orgId), eq(quotingExportVersions.quoteId, quoteId))),
  ]);
  return { builds: builds.n, approvals: approvals.n, exportVersions: exportVersions.n };
}

export async function deleteQuote(orgId: string, quoteId: string, access: AccessContext): Promise<QuoteLookup> {
  const found = await locateQuote(orgId, quoteId, access, "edit");
  if (found.status !== "ok") return found;
  const target = found.row;

  const impact = await db.transaction(async (tx) => {
    await lockDeal(tx, orgId, target.dealId);
    // Refuse before the cascade can run, and only once the lock stops a concurrent export.
    const impact = await quoteDeletionImpact(orgId, quoteId, tx);
    if (impact.exportVersions > 0) throw new ExportedQuoteError(impact.exportVersions);
    const siblings = await tx
      .select({ id: quotingQuotes.id })
      .from(quotingQuotes)
      .where(and(eq(quotingQuotes.orgId, orgId), eq(quotingQuotes.dealId, target.dealId), ne(quotingQuotes.id, quoteId)))
      .orderBy(desc(quotingQuotes.updatedAt));
    if (siblings.length === 0) throw new LastQuoteError();
    await tx.delete(quotingQuotes).where(and(eq(quotingQuotes.orgId, orgId), eq(quotingQuotes.id, quoteId)));
    if (target.isPrimary) {
      await tx
        .update(quotingQuotes)
        .set({ isPrimary: true })
        .where(and(eq(quotingQuotes.orgId, orgId), eq(quotingQuotes.id, siblings[0].id)));
    }
    return impact;
  });

  // A delete still takes builds and approval decisions with it, so record what went.
  await logAuditEvent({
    orgId,
    userId: access.userId,
    action: "quoting_quote.delete",
    entityType: "quoting_quote",
    entityId: quoteId,
    changes: {
      quote: { before: { dealId: target.dealId, name: target.name } },
      cascaded: { before: { builds: impact.builds, approvals: impact.approvals } },
    },
  });
  return found;
}

/** Re-stamps the denormalized deal owner after a HubSpot reassignment (access follows the owner). */
export async function refreshDealOwner(orgId: string, dealId: string, dealOwnerId: string | null): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .update(quotingQuotes)
      .set({ dealOwnerId })
      .where(and(eq(quotingQuotes.orgId, orgId), eq(quotingQuotes.dealId, dealId)));
    await tx
      .update(quotingQuoteBuilds)
      .set({ dealOwnerId })
      .where(and(eq(quotingQuoteBuilds.orgId, orgId), eq(quotingQuoteBuilds.dealId, dealId)));
  });
}

// ── Board ───────────────────────────────────────────────────────────────────

/** RevOps admin → ADMIN, manager → APPROVER, everyone else → REP (board view defaults). */
export function toBoardRole(role: string | null | undefined): BoardRole {
  return role === "admin" ? "ADMIN" : role === "manager" ? "APPROVER" : "REP";
}

/**
 * Access-mode scoping for board rows. Restricted modes keep only rows whose deal owner is
 * visible, plus any build the caller is named on as an approver.
 */
export function scopeBoardRows<
  B extends { dealOwnerId: string | null; approvals: Array<{ approverUserId: string | null; approverGroup: unknown }> },
  Q extends { dealOwnerId: string | null },
>(access: AccessContext, buildRows: B[], quoteRows: Q[]): { buildRows: B[]; quoteRows: Q[] } {
  if (access.role === "ADMIN" || access.visibleOwnerIds === null) return { buildRows, quoteRows };
  return {
    buildRows: buildRows.filter((b) => canViewBuild(access, b)),
    quoteRows: quoteRows.filter((q) => canViewQuote(access, q)),
  };
}

/** Synced deal names and amounts for board cards, limited to the deals the caller may see under the access mode. */
export async function loadDealLabels(orgId: string, access: AccessContext, ids: string[]): Promise<Map<string, BoardDealLabel>> {
  const labels = new Map<string, BoardDealLabel>();
  if (ids.length === 0) return labels;
  const rows = await db
    .select({ id: crmObjects.hubspotId, properties: crmObjects.properties })
    .from(crmObjects)
    .where(and(eq(crmObjects.orgId, orgId), eq(crmObjects.objectType, "deals"), inArray(crmObjects.hubspotId, ids)));
  for (const row of rows) {
    const props = row.properties as Record<string, string | undefined>;
    if (!props.dealname || !canViewDeal(access, props.hubspot_owner_id ?? null)) continue;
    const amount = props.amount !== undefined && props.amount !== "" ? Number(props.amount) : NaN;
    labels.set(row.id, { name: props.dealname, amount: Number.isFinite(amount) ? amount : null, currency: props.deal_currency_code ?? null });
  }
  return labels;
}

export async function loadBoard(orgId: string, caller: QuotingCaller, requestedView?: string | null): Promise<BoardResult> {
  const [buildRows0, approvalRows, quoteRows0, settings, access] = await Promise.all([
    db.select().from(quotingQuoteBuilds).where(eq(quotingQuoteBuilds.orgId, orgId)).orderBy(desc(quotingQuoteBuilds.updatedAt)),
    db.select().from(quotingApprovals).where(eq(quotingApprovals.orgId, orgId)),
    db.select().from(quotingQuotes).where(eq(quotingQuotes.orgId, orgId)).orderBy(desc(quotingQuotes.updatedAt)),
    db.select({ staleApprovalHours: quotingSettings.staleApprovalHours }).from(quotingSettings).where(eq(quotingSettings.orgId, orgId)),
    loadAccessContext(orgId, caller),
  ]);
  const withApprovals = buildRows0.map((b) => ({ ...b, approvals: approvalRows.filter((a) => a.buildId === b.id) }));
  const { buildRows, quoteRows } = scopeBoardRows(access, withApprovals, quoteRows0);

  const builds: BoardBuildInput[] = buildRows.map((b) => ({
    id: b.id,
    buildId: b.buildKey,
    dealId: b.dealId,
    parentQuoteId: b.quoteId,
    title: b.title,
    status: b.status as BoardBuildInput["status"],
    approvalState: b.approvalState as BoardBuildInput["approvalState"],
    createdByUserId: b.createdByUserId,
    approvedSnapshot: b.approvedSnapshot,
    attachError: b.attachError,
    pdfUrl: b.hubspotFileUrl,
    exportVersion: null,
    exportSuperseded: false,
    createdAt: b.createdAt,
    updatedAt: b.updatedAt,
    approvals: b.approvals.map((s) => ({
      stepOrder: s.stepOrder,
      approverUserId: s.approverUserId,
      approverGroup: s.approverGroup,
      state: s.state as BoardBuildInput["approvals"][number]["state"],
      reason: s.reason,
      createdAt: s.createdAt,
    })),
  }));
  const quotes: BoardQuoteInput[] = quoteRows.map((q) => ({
    id: q.id,
    dealId: q.dealId,
    createdByUserId: q.createdByUserId,
    name: q.name,
    isPrimary: q.isPrimary,
    payload: q.payload,
    createdAt: q.createdAt,
    updatedAt: q.updatedAt,
  }));

  const nameIds = new Set<string>();
  for (const b of buildRows) {
    if (b.createdByUserId) nameIds.add(b.createdByUserId);
    for (const step of b.approvals) for (const id of stepApproverIds({ approverUserId: step.approverUserId, approverGroup: step.approverGroup })) nameIds.add(id);
  }
  for (const q of quoteRows) nameIds.add(q.createdByUserId);
  const people = nameIds.size
    ? await db
        .select({ id: users.id, name: users.name, email: users.email })
        .from(users)
        .where(and(eq(users.orgId, orgId), inArray(users.id, [...nameIds])))
    : [];
  const names = new Map(people.map((u) => [u.id, u.name || u.email]));
  const dealLabels = await loadDealLabels(orgId, access, [...new Set([...buildRows, ...quoteRows].map((row) => row.dealId))]);

  return buildBoard({
    dealLabels,
    builds,
    quotes,
    names,
    session: { userId: caller.userId, role: toBoardRole(caller.role) },
    requestedView,
    staleHours: settings[0]?.staleApprovalHours ?? 48,
  });
}
