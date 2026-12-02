/**
 * Deal/quote access control.
 *
 * One org-wide mode (quoting_settings.access_mode) decides who can see deals and who can
 * create/edit quotes:
 *
 *   OPEN            — everyone sees all deals; every quote is editable by anyone.
 *   QUOTE_OWNERSHIP — everyone sees all deals and all quotes; a quote is editable by its creator only.
 *   DEAL_OWNERSHIP  — a user sees and works only the deals they own in HubSpot, including every
 *                     quote on those deals (any creator).
 *   TEAMS           — DEAL_OWNERSHIP widened to deals owned by any teammate.
 *
 * Admins bypass every restriction. Scoping keys off the deal owner denormalized onto
 * quoting_quotes.deal_owner_id / quoting_quote_builds.deal_owner_id, so board and list reads
 * never call HubSpot. Pure functions only: loadAccessContext (which reads Postgres) lives in
 * service.ts.
 */

export type AccessMode = "OPEN" | "QUOTE_OWNERSHIP" | "DEAL_OWNERSHIP" | "TEAMS";
export const ACCESS_MODES: readonly AccessMode[] = ["OPEN", "QUOTE_OWNERSHIP", "DEAL_OWNERSHIP", "TEAMS"];

/** The two quoting roles. RevOps "admin" maps to ADMIN; every other RevOps role is a REP here. */
export type QuotingRole = "ADMIN" | "REP";

export function isAccessMode(value: unknown): value is AccessMode {
  return typeof value === "string" && (ACCESS_MODES as readonly string[]).includes(value);
}

export function toQuotingRole(role: string | null | undefined): QuotingRole {
  return role === "admin" ? "ADMIN" : "REP";
}

export interface AccessContext {
  mode: AccessMode;
  userId: string;
  role: QuotingRole;
  /** The caller's mapped HubSpot owner id; null when unmapped or unrestricted. */
  hubspotOwnerId: string | null;
  /**
   * HubSpot owner ids whose deals this user may see (self + teammates in TEAMS).
   * null = unrestricted; an empty array means the user is unmapped and can see no deals.
   */
  visibleOwnerIds: string[] | null;
}

export const UNRESTRICTED_MODES: readonly AccessMode[] = ["OPEN", "QUOTE_OWNERSHIP"];

export interface ApprovalStepRow {
  id: string;
  stepOrder: number;
  approverUserId: string | null;
  approverGroup: unknown;
  state: "PENDING" | "APPROVED" | "REJECTED" | "SKIPPED";
}

/** The approver ids a step accepts a decision from (single approver or any-of). */
export function stepApproverIds(step: Pick<ApprovalStepRow, "approverUserId" | "approverGroup"> & Partial<ApprovalStepRow>): string[] {
  if (step.approverUserId) return [step.approverUserId];
  if (Array.isArray(step.approverGroup)) return (step.approverGroup as unknown[]).filter((v): v is string => typeof v === "string");
  return [];
}

/** The first still-pending step in stepOrder, or null when the chain is complete. */
export function currentStep<T extends { stepOrder: number; state: string }>(steps: T[]): T | null {
  return [...steps].sort((a, b) => a.stepOrder - b.stepOrder).find((s) => s.state === "PENDING") ?? null;
}

/** Whether the caller may open/work a deal owned by `dealOwnerId` in HubSpot. */
export function canViewDeal(ctx: AccessContext, dealOwnerId: string | null | undefined): boolean {
  if (ctx.visibleOwnerIds === null) return true;
  if (!dealOwnerId) return false; // ownerless deals are admin-only in restricted modes
  return ctx.visibleOwnerIds.includes(dealOwnerId);
}

/** Creating a quote on a deal requires the same visibility as opening it. */
export const canCreateQuoteOnDeal = canViewDeal;

/** Standard 403 payload for a deal outside the caller's access. */
export const DEAL_ACCESS_ERROR = "You don't have access to this deal under the current access mode.";

/**
 * Filter scoping quote/build rows the caller may SEE. Empty object = no restriction (OPEN,
 * QUOTE_OWNERSHIP, ADMIN); otherwise only rows whose deal owner is visible. service.ts turns
 * it into SQL.
 */
export function quoteViewWhere(ctx: AccessContext): { dealOwnerId?: { in: string[] } } {
  if (ctx.role === "ADMIN" || ctx.visibleOwnerIds === null) return {};
  return { dealOwnerId: { in: ctx.visibleOwnerIds } };
}

/** Whether the caller may SEE a specific quote/build row by its deal owner. */
export function canViewQuote(ctx: AccessContext, row: { dealOwnerId: string | null }): boolean {
  if (ctx.role === "ADMIN" || ctx.visibleOwnerIds === null) return true;
  if (!row.dealOwnerId) return false; // legacy/ownerless rows: admin-only
  return ctx.visibleOwnerIds.includes(row.dealOwnerId);
}

/**
 * Whether the caller may EDIT/DELETE a specific quote row.
 *   OPEN → anyone. QUOTE_OWNERSHIP → the creator only.
 *   DEAL_OWNERSHIP/TEAMS → anyone who can see the deal (its owner / teammates).
 */
export function canEditQuote(
  ctx: AccessContext,
  quote: { createdByUserId: string | null; dealOwnerId: string | null }
): boolean {
  if (ctx.role === "ADMIN" || ctx.mode === "OPEN") return true;
  if (ctx.mode === "QUOTE_OWNERSHIP") return quote.createdByUserId === ctx.userId;
  return canViewQuote(ctx, quote);
}

/**
 * Whether the caller may SEE a build's approval detail / PDF: the build's deal is visible to
 * them, OR they are named anywhere in its approval chain.
 */
export function canViewBuild(
  ctx: AccessContext,
  build: { dealOwnerId: string | null; approvals: Array<{ approverUserId: string | null; approverGroup: unknown }> }
): boolean {
  if (canViewQuote(ctx, build)) return true;
  return build.approvals.some((step) => stepApproverIds(step).includes(ctx.userId));
}
