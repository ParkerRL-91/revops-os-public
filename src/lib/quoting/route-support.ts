/**
 * Shared plumbing for the /api/quoting routes: the caller built from the authenticated
 * user row, JSON body parsing, error mapping and the live deal-owner read. Routes stay thin and
 * keep the withTenant / withModule / requireRole calls in plain sight for the guard tests.
 */
import { NextResponse } from "next/server";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { withCronLock } from "@/lib/cron/lock";
import { users } from "@/lib/db/schema";
import { quotingExportVersions, quotingQuoteBuilds, quotingQuotes } from "@/lib/db/quoting-schema";
import { getHubSpotClient } from "@/lib/hubspot/batch-update";
import { HubSpotApiError, HubSpotAuthError, type HubSpotClient } from "@/lib/hubspot/client";
import { PricingDisabledError } from "./capabilities";
import { loadSyncedDealContext } from "./context";
import { loadSteps } from "./approvals";
import type { AccessContext } from "./access";
import type { QuotingCaller } from "./service";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ids that are not UUIDs can never match a row; answering 404 beats a Postgres cast error. */
export const isUuid = (value: unknown): value is string => typeof value === "string" && UUID_RE.test(value);

/**
 * The caller from the users row, never from the request. An API key or a user that no longer
 * exists in this org has no row and cannot own quotes.
 */
export async function loadQuotingCaller(ctx: { orgId: string; userId: string }): Promise<QuotingCaller | NextResponse> {
  const [row] = isUuid(ctx.userId)
    ? await db
        .select({ id: users.id, role: users.role, hubspotOwnerId: users.hubspotOwnerId })
        .from(users)
        .where(and(eq(users.id, ctx.userId), eq(users.orgId, ctx.orgId)))
    : [];
  if (!row) {
    return NextResponse.json({ error: "A signed-in user account is required to use Quoting." }, { status: 403 });
  }
  return { userId: row.id, role: row.role, hubspotOwnerId: row.hubspotOwnerId ?? null };
}

export async function readJsonObject(request: Request): Promise<Record<string, unknown> | NextResponse> {
  try {
    const body: unknown = await request.json();
    if (body && typeof body === "object" && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch {
    // fall through to the 400 below
  }
  return NextResponse.json({ error: "The request body must be a JSON object." }, { status: 400 });
}

export function validationFailed(fieldErrors: Record<string, string[] | string>): NextResponse {
  return NextResponse.json({ error: "Validation failed", fieldErrors }, { status: 400 });
}

export function notFound(what: string): NextResponse {
  return NextResponse.json({ error: `${what} not found` }, { status: 404 });
}

export const pricingDisabledResponse = (err: PricingDisabledError): NextResponse =>
  NextResponse.json({ error: err.message, code: err.code, reason: err.reason }, { status: 409 });

/** Maps the failures every quoting route can hit; unknown errors are logged and answered 500, never as empty data. */
export function errorResponse(err: unknown, label: string): NextResponse {
  if (err instanceof PricingDisabledError) return pricingDisabledResponse(err);
  if (err instanceof ExportCapacityError) {
    return NextResponse.json(
      { error: "Quoting is exporting several quotes right now. Try again in a few seconds.", code: "export_busy" },
      { status: 429, headers: { "Retry-After": "5" } }
    );
  }
  if (err instanceof HubSpotAuthError) {
    return NextResponse.json(
      { error: "HubSpot rejected the stored credentials. Reconnect HubSpot in Settings and try again.", code: "hubspot_auth" },
      { status: 409 }
    );
  }
  if (err instanceof HubSpotApiError) {
    // HubSpot's raw body (in .message and .body) stays in the server log; responses carry fixed text.
    console.error(`[quoting] ${label} HubSpot error`, { status: err.status, body: err.body ?? err.message });
    if (err.status === 404) {
      return NextResponse.json(
        { error: "The record was not found in HubSpot. It may have been deleted or merged.", code: "hubspot_not_found" },
        { status: 404 }
      );
    }
    return NextResponse.json(
      { error: `HubSpot returned an error, so Quoting could not ${label}. Try again in a moment.`, code: "hubspot_error" },
      { status: 502 }
    );
  }
  console.error(`[quoting] ${label} failed`, err);
  return NextResponse.json({ error: `Failed to ${label}` }, { status: 500 });
}

export function hubspotFor(orgId: string): Promise<HubSpotClient> {
  return getHubSpotClient(orgId);
}

/**
 * The deal's owner for an access decision: a live HubSpot read, falling back to the synced deal.
 * When neither answers the original error is thrown so the route fails visibly.
 */
export async function resolveDealOwner(orgId: string, dealId: string): Promise<string | null> {
  try {
    const deal = await (await hubspotFor(orgId)).getObject("deals", dealId, ["hubspot_owner_id"]);
    return deal.properties.hubspot_owner_id ?? null;
  } catch (err) {
    const synced = await loadSyncedDealContext(orgId, dealId);
    if (!synced) throw err;
    return synced.deal.hubspot_owner_id ?? null;
  }
}

/**
 * withCronLock reserves one pooled connection for the whole export (render, upload, attach) while
 * the export's own queries need further connections from the same pool (postgres.js default max
 * 10). Capping in-flight exports per process keeps most of the pool free, so slow exports can
 * neither starve other requests nor deadlock each other.
 */
export const MAX_CONCURRENT_EXPORTS = 3;
const exportsInFlight = new Set<string>();

export class ExportCapacityError extends Error {
  constructor() {
    super("Quoting is already exporting the maximum number of quotes at once.");
    this.name = "ExportCapacityError";
  }
}

/**
 * Runs `fn` while holding a session advisory lock on the build, so two requests cannot export the
 * same build at once (exportQuote has no in-function guard). The lock dies with its connection.
 * A second export of a build this process is already exporting is refused without touching the
 * pool; when the per-process cap is full this throws ExportCapacityError, answered 429.
 */
export async function withBuildLock<T>(
  orgId: string,
  buildRowId: string,
  fn: () => Promise<T>
): Promise<{ locked: true; value: T } | { locked: false }> {
  const key = `quoting-export:${orgId}:${buildRowId}`;
  if (exportsInFlight.has(key)) return { locked: false };
  if (exportsInFlight.size >= MAX_CONCURRENT_EXPORTS) throw new ExportCapacityError();
  exportsInFlight.add(key);
  try {
    const result = await withCronLock(key, async () => ({ value: await fn() }));
    return "skipped" in result ? { locked: false } : { locked: true, value: result.value };
  } finally {
    exportsInFlight.delete(key);
  }
}

export type BuildRow = typeof quotingQuoteBuilds.$inferSelect;

export async function findBuildByKey(orgId: string, buildKey: string): Promise<BuildRow | null> {
  const [row] = await db
    .select()
    .from(quotingQuoteBuilds)
    .where(and(eq(quotingQuoteBuilds.orgId, orgId), eq(quotingQuoteBuilds.buildKey, buildKey)));
  return row ?? null;
}

export async function findBuildById(orgId: string, id: string): Promise<BuildRow | null> {
  const [row] = await db
    .select()
    .from(quotingQuoteBuilds)
    .where(and(eq(quotingQuoteBuilds.orgId, orgId), eq(quotingQuoteBuilds.id, id)));
  return row ?? null;
}

export async function findVersionQuoteId(orgId: string, versionId: string): Promise<string | null> {
  const [row] = await db
    .select({ quoteId: quotingExportVersions.quoteId })
    .from(quotingExportVersions)
    .where(and(eq(quotingExportVersions.orgId, orgId), eq(quotingExportVersions.id, versionId)));
  return row?.quoteId ?? null;
}

/**
 * The access an approver is judged under when the decide route recomputes a quote's content hash.
 * Who may decide is settled by decideApproval; this only lets the live read proceed.
 */
export function systemAccess(userId: string): AccessContext {
  return { mode: "OPEN", userId, role: "ADMIN", hubspotOwnerId: null, visibleOwnerIds: null };
}

/** An approval's steps with approver names resolved, for the detail view. */
export async function loadApprovalDetail(orgId: string, build: BuildRow) {
  const steps = await loadSteps(orgId, build.id);
  const ids = new Set<string>();
  for (const step of steps) {
    if (step.approverUserId) ids.add(step.approverUserId);
    if (Array.isArray(step.approverGroup)) for (const id of step.approverGroup) if (typeof id === "string") ids.add(id);
  }
  const people = ids.size
    ? await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(and(eq(users.orgId, orgId), inArray(users.id, [...ids])))
    : [];
  const names = new Map(people.map((u) => [u.id, u.name || u.email]));
  return {
    id: build.id,
    buildKey: build.buildKey,
    dealId: build.dealId,
    title: build.title,
    approvalState: build.approvalState,
    steps: steps.map((step) => ({
      id: step.id,
      stepOrder: step.stepOrder,
      state: step.state,
      approvers: [
        ...(step.approverUserId ? [step.approverUserId] : []),
        ...(Array.isArray(step.approverGroup) ? (step.approverGroup as unknown[]).filter((v): v is string => typeof v === "string") : []),
      ].map((id) => ({ id, name: names.get(id) ?? "Former user" })),
    })),
  };
}

/** The persisted content of a quote, for recomputing its hash outside the author's session. */
export async function findQuoteContent(orgId: string, quoteId: string) {
  const [row] = await db
    .select({ dealId: quotingQuotes.dealId, payload: quotingQuotes.payload })
    .from(quotingQuotes)
    .where(and(eq(quotingQuotes.orgId, orgId), eq(quotingQuotes.id, quoteId)));
  return row ? { ...row, ownerName: null as string | null } : null;
}
