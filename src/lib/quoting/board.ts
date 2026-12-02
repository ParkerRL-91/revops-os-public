/**
 * Quote board — pure grouping logic for the kanban of quote status.
 *
 * The board merges two row sources into four columns keyed by a build's approval
 * lifecycle:
 *
 *   - QuotingQuoteBuild rows group by approvalState: DRAFT → Draft, PENDING_APPROVAL
 *     → Awaiting approval, APPROVED → Approved, EXPORTED → Exported. A REJECTED
 *     build renders in Draft (it is back with the rep, editable) with the
 *     rejection reason surfaced. A build whose create FAILED renders in Draft with
 *     an error note, whatever its approvalState.
 *   - Quote rows render in Draft as a not-yet-built card, but only when no build
 *     points at them yet — once a build's parentQuoteId matches a quote the build
 *     row is the authoritative card and the quote is dropped to avoid a duplicate.
 *
 * Nothing here calls HubSpot: deal name / amount / currency / edited-section count
 * are read from what was already frozen onto the build snapshot or the quote
 * payload, falling back to the synced deal (dealLabels), so the board renders
 * from Postgres alone.
 *
 * This module is server-only (it reuses the approval step helpers) but holds no
 * I/O — the route loads rows + a name map and hands them here, and tests drive it
 * with in-memory arrays.
 */
import { currentStep, stepApproverIds } from "./access";

const HOUR_MS = 60 * 60 * 1000;

export type BoardColumnKey = "draft" | "awaiting" | "approved" | "exported";
export type BoardView = "mine" | "waiting" | "all";
export type BoardRole = "REP" | "APPROVER" | "ADMIN";

export interface BoardStepInput {
  stepOrder: number;
  approverUserId: string | null;
  approverGroup: unknown;
  state: "PENDING" | "APPROVED" | "REJECTED" | "SKIPPED";
  reason: string | null;
  createdAt: Date;
}

export interface BoardBuildInput {
  id: string;
  buildId: string;
  dealId: string;
  parentQuoteId: string | null;
  title: string | null;
  status: "PENDING" | "CREATED" | "FAILED";
  approvalState: "DRAFT" | "PENDING_APPROVAL" | "APPROVED" | "REJECTED" | "EXPORTED";
  createdByUserId: string | null;
  approvedSnapshot: unknown;
  attachError: string | null;
  pdfUrl: string | null;
  /** Lineage version this build's export produced, and whether a newer export has
   * superseded it. Null when the build never exported. */
  exportVersion: number | null;
  exportSuperseded: boolean;
  createdAt: Date;
  updatedAt: Date;
  approvals: BoardStepInput[];
}

export interface BoardQuoteInput {
  id: string;
  dealId: string;
  createdByUserId: string;
  name: string;
  isPrimary: boolean;
  payload: unknown;
  createdAt: Date;
  updatedAt: Date;
}

export interface BoardCard {
  id: string;
  source: "build" | "quote";
  column: BoardColumnKey;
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
  /** Export version shown on Exported cards, and whether it is superseded. */
  version: number | null;
  superseded: boolean;
  stale: boolean;
}

/** The synced deal's name, amount and currency, for cards with no submitted snapshot. */
export interface BoardDealLabel {
  name: string;
  amount: number | null;
  currency: string | null;
}

export interface BoardResult {
  view: BoardView;
  availableViews: BoardView[];
  columns: Record<BoardColumnKey, BoardCard[]>;
  counts: Record<BoardColumnKey, number>;
}

export function viewsForRole(role: BoardRole): { default: BoardView; available: BoardView[] } {
  if (role === "REP") return { default: "mine", available: ["mine", "all"] };
  if (role === "APPROVER") return { default: "waiting", available: ["mine", "waiting", "all"] };
  return { default: "all", available: ["mine", "waiting", "all"] };
}

export function resolveView(requested: string | null | undefined, role: BoardRole): BoardView {
  const { default: fallback, available } = viewsForRole(role);
  if (requested && (available as string[]).includes(requested)) return requested as BoardView;
  return fallback;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function buildDeepLink(dealId: string): string {
  return `/quoting/build?dealId=${encodeURIComponent(dealId)}`;
}

function quoteDeepLink(dealId: string, quoteId: string): string {
  return `/quoting/build?dealId=${encodeURIComponent(dealId)}&quoteId=${encodeURIComponent(quoteId)}`;
}

/** True when the build's current pending step accepts a decision from the user. */
export function isWaitingOn(build: BoardBuildInput, userId: string): boolean {
  if (build.approvalState !== "PENDING_APPROVAL") return false;
  const step = currentStep(
    build.approvals.map((s) => ({
      id: `${build.id}-${s.stepOrder}`,
      stepOrder: s.stepOrder,
      approverUserId: s.approverUserId,
      approverGroup: s.approverGroup,
      state: s.state,
    })),
  );
  return step ? stepApproverIds(step).includes(userId) : false;
}

function columnForBuild(build: BoardBuildInput): BoardColumnKey {
  if (build.status === "FAILED") return "draft";
  switch (build.approvalState) {
    case "PENDING_APPROVAL":
      return "awaiting";
    case "APPROVED":
      return "approved";
    case "EXPORTED":
      return "exported";
    case "REJECTED":
    case "DRAFT":
    default:
      return "draft";
  }
}

function cardFromBuild(
  build: BoardBuildInput,
  column: BoardColumnKey,
  names: Map<string, string>,
  quotesById: Map<string, BoardQuoteInput>,
  role: BoardRole,
  staleHours: number,
  nowMs: number,
  label: BoardDealLabel | undefined,
): BoardCard {
  const snapshot = asRecord(build.approvedSnapshot);
  const dealName =
    typeof snapshot?.dealName === "string" && snapshot.dealName.trim()
      ? (snapshot.dealName as string)
      : label?.name ?? `Deal ${build.dealId}`;
  const title = build.title?.trim() || (typeof snapshot?.title === "string" ? (snapshot.title as string) : "") || dealName;
  const hasSnapshotAmount = typeof snapshot?.amount === "number";
  const amount = hasSnapshotAmount ? (snapshot!.amount as number) : label?.amount ?? null;
  const currency = typeof snapshot?.currency === "string" ? (snapshot.currency as string) : hasSnapshotAmount ? null : label?.currency ?? null;

  const sections = Array.isArray(snapshot?.sections) ? (snapshot!.sections as unknown[]) : [];
  const customCount = sections.filter((s) => {
    const sec = asRecord(s);
    return Boolean(sec?.edited) || Boolean(sec?.custom);
  }).length;

  const rejectionReason =
    build.approvalState === "REJECTED"
      ? build.approvals.find((s) => s.state === "REJECTED")?.reason ?? "Returned by the approver."
      : null;

  const errorNote =
    build.status === "FAILED" ? "This quote failed to be created and is back with the rep to retry." : null;

  let pendingOn: string[] = [];
  let stale = false;
  if (column === "awaiting") {
    const pending = build.approvals
      .filter((s) => s.state === "PENDING")
      .sort((a, b) => a.stepOrder - b.stepOrder)[0];
    if (pending) {
      const ids = stepApproverIds({
        id: build.id,
        stepOrder: pending.stepOrder,
        approverUserId: pending.approverUserId,
        approverGroup: pending.approverGroup,
        state: pending.state,
      });
      pendingOn = ids.map((id) => names.get(id) ?? "an approver");
      stale = nowMs - pending.createdAt.getTime() > staleHours * HOUR_MS;
    }
  }

  const attachError = column === "exported" ? build.attachError : null;
  const version = column === "exported" ? build.exportVersion : null;
  const superseded = column === "exported" ? build.exportSuperseded : false;

  const parentQuote = build.parentQuoteId ? quotesById.get(build.parentQuoteId) : undefined;

  let href = buildDeepLink(build.dealId);
  if (column === "awaiting" && (role === "APPROVER" || role === "ADMIN")) {
    href = `/quoting/review/${encodeURIComponent(build.id)}`;
  } else if (column === "exported" && !attachError && build.pdfUrl) {
    href = build.pdfUrl;
  }

  return {
    id: build.id,
    source: "build",
    column,
    dealId: build.dealId,
    dealName,
    title,
    quoteName: parentQuote?.name ?? title,
    isPrimary: parentQuote?.isPrimary ?? false,
    ownerName: build.createdByUserId ? names.get(build.createdByUserId) ?? null : null,
    amount,
    currency,
    customCount,
    createdAt: build.createdAt.toISOString(),
    updatedAt: build.updatedAt.toISOString(),
    href,
    pendingOn,
    rejectionReason,
    errorNote,
    attachError,
    version,
    superseded,
    stale,
  };
}

function cardFromQuote(quote: BoardQuoteInput, names: Map<string, string>, label: BoardDealLabel | undefined): BoardCard {
  const payload = asRecord(quote.payload);
  const edits = asRecord(payload?.edits);
  const customSections = asRecord(payload?.customSections);
  const customCount = (edits ? Object.keys(edits).length : 0) + (customSections ? Object.keys(customSections).length : 0);
  const title = quote.name.trim() || `Deal ${quote.dealId}`;

  return {
    id: `quote-${quote.id}`,
    source: "quote",
    column: "draft",
    dealId: quote.dealId,
    dealName: label?.name ?? `Deal ${quote.dealId}`,
    title,
    quoteName: quote.name,
    isPrimary: quote.isPrimary,
    ownerName: names.get(quote.createdByUserId) ?? null,
    amount: label?.amount ?? null,
    currency: label?.currency ?? null,
    customCount,
    createdAt: quote.createdAt.toISOString(),
    updatedAt: quote.updatedAt.toISOString(),
    href: quoteDeepLink(quote.dealId, quote.id),
    pendingOn: [],
    rejectionReason: null,
    errorNote: null,
    attachError: null,
    version: null,
    superseded: false,
    stale: false,
  };
}

export function buildBoard(params: {
  builds: BoardBuildInput[];
  quotes: BoardQuoteInput[];
  names: Map<string, string>;
  session: { userId: string; role: BoardRole };
  requestedView?: string | null;
  staleHours: number;
  now?: Date;
  dealLabels?: Map<string, BoardDealLabel>;
}): BoardResult {
  const { builds, quotes, names, session, requestedView, staleHours } = params;
  const labels = params.dealLabels ?? new Map<string, BoardDealLabel>();
  const now = params.now ?? new Date();
  const nowMs = now.getTime();
  const view = resolveView(requestedView, session.role);
  const { available } = viewsForRole(session.role);

  const columns: Record<BoardColumnKey, BoardCard[]> = { draft: [], awaiting: [], approved: [], exported: [] };
  const quotesById = new Map(quotes.map((q) => [q.id, q]));
  const builtQuoteIds = new Set(builds.map((b) => b.parentQuoteId).filter((id): id is string => id != null));

  for (const build of builds) {
    const column = columnForBuild(build);
    const mine = build.createdByUserId === session.userId;

    if (view === "mine" && !mine) continue;
    if (view === "waiting" && column === "awaiting" && !isWaitingOn(build, session.userId)) continue;

    columns[column].push(cardFromBuild(build, column, names, quotesById, session.role, staleHours, nowMs, labels.get(build.dealId)));
  }

  for (const quote of quotes) {
    if (builtQuoteIds.has(quote.id)) continue; // a build row already represents this quote

    const mine = quote.createdByUserId === session.userId;
    if (view === "mine" && !mine) continue;

    columns.draft.push(cardFromQuote(quote, names, labels.get(quote.dealId)));
  }

  for (const key of Object.keys(columns) as BoardColumnKey[]) {
    columns[key].sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  }

  return {
    view,
    availableViews: available,
    columns,
    counts: {
      draft: columns.draft.length,
      awaiting: columns.awaiting.length,
      approved: columns.approved.length,
      exported: columns.exported.length,
    },
  };
}
