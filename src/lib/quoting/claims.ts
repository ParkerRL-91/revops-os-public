/**
 * Quote-build claims plus the claim/release writes
 * the quote routes need. Rows live in quoting_quote_builds keyed by
 * (org_id, build_key); `buildId` in the views below is that build key.
 *
 * Quote-build claim inspection — pure logic for the admin release path.
 *
 * A build claims its buildId row PENDING before any HubSpot write (see
 * app/api/quoting/quotes + export). If the process crashes mid-build, or a rollback
 * whose HubSpot delete failed leaves the row behind, the row stays PENDING forever
 * and blocks that buildId: the existing takeover path only reclaims FAILED rows.
 *
 * This module turns raw build rows into an admin-facing view — age, a stuck flag,
 * and filtering — with no I/O so it can be unit-tested with in-memory arrays. A
 * row is "stuck" when it is still PENDING more than STUCK_THRESHOLD_MINUTES after
 * it was claimed; releasing it (route side) marks it FAILED so the takeover path
 * can reclaim the buildId.
 */

import { and, eq, exists, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { quotingQuoteBuilds, quotingQuotes } from "@/lib/db/quoting-schema";

export const STUCK_THRESHOLD_MINUTES = 15;

export type ClaimBuildStatus = "PENDING" | "CREATED" | "FAILED";

export interface ClaimRowInput {
  id: string;
  buildId: string;
  dealId: string;
  quoteId: string | null;
  status: ClaimBuildStatus;
  approvalState: string;
  attachError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ClaimView {
  id: string;
  buildId: string;
  dealId: string;
  quoteId: string | null;
  status: ClaimBuildStatus;
  approvalState: string;
  attachError: string | null;
  /** Whole minutes since the claim row was created. */
  ageMinutes: number;
  /** PENDING for longer than the stuck threshold — blocking its buildId. */
  stuck: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ClaimFilter {
  status?: ClaimBuildStatus | null;
  olderThanMinutes?: number | null;
}

export function claimAgeMinutes(createdAt: Date, nowMs: number): number {
  return Math.max(0, Math.floor((nowMs - createdAt.getTime()) / 60000));
}

/**
 * "Stuck" means a claim row is blocking its buildId with nothing working on it.
 *
 * A build waiting on an approver is also status=PENDING, and it is meant to be:
 * approvals legitimately take days. Flagging those as stuck put every quote in
 * the approval queue on the admin's Build claims page inviting a release, and
 * releasing one clears the claim while the approval rows stay — leaving the
 * board and the approval state describing different things. A build in an
 * approval state is never stuck, however old.
 */
const APPROVAL_LIFECYCLE_STATES = new Set(["PENDING_APPROVAL", "APPROVED", "REJECTED"]);

export function isStuck(
  row: { status: ClaimBuildStatus; approvalState?: string; createdAt: Date },
  nowMs: number,
): boolean {
  if (row.approvalState && APPROVAL_LIFECYCLE_STATES.has(row.approvalState)) return false;
  return row.status === "PENDING" && claimAgeMinutes(row.createdAt, nowMs) > STUCK_THRESHOLD_MINUTES;
}

export function toClaimView(row: ClaimRowInput, nowMs: number): ClaimView {
  return {
    id: row.id,
    buildId: row.buildId,
    dealId: row.dealId,
    quoteId: row.quoteId,
    status: row.status,
    approvalState: row.approvalState,
    attachError: row.attachError,
    ageMinutes: claimAgeMinutes(row.createdAt, nowMs),
    stuck: isStuck(row, nowMs),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Maps raw rows to views (newest first), applying the optional status /
 * olderThanMinutes filters, and reports how many of the returned rows are stuck.
 */
export function buildClaimsList(params: {
  rows: ClaimRowInput[];
  filter?: ClaimFilter;
  now?: Date;
}): { claims: ClaimView[]; stuckCount: number; thresholdMinutes: number } {
  const nowMs = (params.now ?? new Date()).getTime();
  const status = params.filter?.status ?? null;
  const olderThan = params.filter?.olderThanMinutes ?? null;

  const claims = params.rows
    .map((row) => toClaimView(row, nowMs))
    .filter((c) => (status ? c.status === status : true))
    .filter((c) => (olderThan != null ? c.ageMinutes >= olderThan : true))
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  return {
    claims,
    stuckCount: claims.filter((c) => c.stuck).length,
    thresholdMinutes: STUCK_THRESHOLD_MINUTES,
  };
}

// ── Postgres (org-scoped) ───────────────────────────────────────────────────

type BuildRow = typeof quotingQuoteBuilds.$inferSelect;

export interface ClaimInput {
  buildKey: string;
  dealId: string;
  dealOwnerId: string | null;
  quoteId: string | null;
  createdByUserId: string;
  title?: string | null;
}

/**
 * Claims `buildKey` PENDING before any HubSpot write. A FAILED row on the key is taken over
 * atomically by the same deal and quote, keeping its original ids; any other existing row is a conflict (a PENDING claim blocks until it finishes
 * or an admin releases it once stuck).
 */
export async function claimBuild(
  orgId: string,
  input: ClaimInput
): Promise<{ status: "claimed" | "conflict"; row: BuildRow }> {
  const values = {
    dealId: input.dealId,
    dealOwnerId: input.dealOwnerId,
    quoteId: input.quoteId,
    createdByUserId: input.createdByUserId,
    title: input.title ?? null,
  };
  const [inserted] = await db
    .insert(quotingQuoteBuilds)
    .values({ orgId, buildKey: input.buildKey, status: "PENDING", ...values })
    .onConflictDoNothing({ target: [quotingQuoteBuilds.orgId, quotingQuoteBuilds.buildKey] })
    .returning();
  if (inserted) return { status: "claimed", row: inserted };

  // A reused key stays bound to the deal and quote it was first claimed for, and that quote must
  // be this org's quote on this deal; otherwise the takeover is a conflict and the row is untouched.
  const quoteMatches =
    input.quoteId === null
      ? isNull(quotingQuoteBuilds.quoteId)
      : and(
          eq(quotingQuoteBuilds.quoteId, input.quoteId),
          exists(
            db
              .select({ id: quotingQuotes.id })
              .from(quotingQuotes)
              .where(
                and(
                  eq(quotingQuotes.id, input.quoteId),
                  eq(quotingQuotes.orgId, orgId),
                  eq(quotingQuotes.dealId, input.dealId)
                )
              )
          )
        );
  // The takeover keeps the build's identity (dealId, quoteId, createdByUserId); only this attempt's
  // data changes. createdAt restarts so the stuck clock measures this attempt, not the failed one.
  const [takenOver] = await db
    .update(quotingQuoteBuilds)
    .set({
      dealOwnerId: values.dealOwnerId,
      title: values.title,
      status: "PENDING",
      attachError: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(quotingQuoteBuilds.orgId, orgId),
        eq(quotingQuoteBuilds.buildKey, input.buildKey),
        eq(quotingQuoteBuilds.status, "FAILED"),
        eq(quotingQuoteBuilds.dealId, input.dealId),
        quoteMatches
      )
    )
    .returning();
  if (takenOver) return { status: "claimed", row: takenOver };

  const [existing] = await db
    .select()
    .from(quotingQuoteBuilds)
    .where(and(eq(quotingQuoteBuilds.orgId, orgId), eq(quotingQuoteBuilds.buildKey, input.buildKey)));
  return { status: "conflict", row: existing };
}

async function setStatus(orgId: string, id: string, patch: Partial<BuildRow>): Promise<boolean> {
  const rows = await db
    .update(quotingQuoteBuilds)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(quotingQuoteBuilds.orgId, orgId), eq(quotingQuoteBuilds.id, id)))
    .returning({ id: quotingQuoteBuilds.id });
  return rows.length > 0;
}

export function markBuildCreated(orgId: string, id: string, hubspotQuoteId: string | null): Promise<boolean> {
  return setStatus(orgId, id, { status: "CREATED", hubspotQuoteId });
}

export function markBuildFailed(orgId: string, id: string, error: string | null): Promise<boolean> {
  return setStatus(orgId, id, { status: "FAILED", attachError: error });
}

function toClaimRow(row: BuildRow): ClaimRowInput {
  return {
    id: row.id,
    buildId: row.buildKey,
    dealId: row.dealId,
    quoteId: row.quoteId,
    status: row.status as ClaimBuildStatus,
    approvalState: row.approvalState,
    attachError: row.attachError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function listClaims(orgId: string, filter?: ClaimFilter, now?: Date) {
  const rows = await db.select().from(quotingQuoteBuilds).where(eq(quotingQuoteBuilds.orgId, orgId));
  return buildClaimsList({ rows: rows.map(toClaimRow), filter, now });
}

/** Releases a stuck claim (marks it FAILED so the key can be reclaimed). Only stuck claims release. */
export async function releaseClaim(
  orgId: string,
  id: string,
  now: Date = new Date()
): Promise<{ status: "not_found" | "not_stuck" | "released" }> {
  const [row] = await db
    .select()
    .from(quotingQuoteBuilds)
    .where(and(eq(quotingQuoteBuilds.orgId, orgId), eq(quotingQuoteBuilds.id, id)));
  if (!row) return { status: "not_found" };
  if (!isStuck(toClaimRow(row), now.getTime())) return { status: "not_stuck" };
  const [released] = await db
    .update(quotingQuoteBuilds)
    .set({ status: "FAILED", attachError: "Released by an admin after the claim stalled.", updatedAt: now })
    .where(
      and(
        eq(quotingQuoteBuilds.orgId, orgId),
        eq(quotingQuoteBuilds.id, id),
        eq(quotingQuoteBuilds.status, "PENDING")
      )
    )
    .returning({ id: quotingQuoteBuilds.id });
  return { status: released ? "released" : "not_stuck" };
}
