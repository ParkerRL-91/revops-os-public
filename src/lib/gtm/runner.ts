/**
 * The run state machine.
 *
 * A run moves through five states, and the boundary between two of them is the whole point of
 * this module:
 *
 *   discovering → awaiting_enrichment → enriching → ready_for_review → complete
 *                 ╰── nothing is billable before here ──╯
 *
 * Discovery is free. Apollo's organization lookup costs nothing and carries nearly the same
 * filters as its paid search, so a run can find candidates, normalize them to a stable
 * identity, match them against the HubSpot mirror and suppress everything we already own
 * BEFORE a single credit is reserved. That is what keeps the worst case at dozens of credits
 * instead of tens of thousands, and it is why `runDiscovery` has no access to the credit
 * functions at all.
 *
 * Crossing into `enriching` requires two things that cannot be faked: a human's confirmation,
 * recorded with their user id, and a successful reservation against the cap. Enrichment then
 * touches only the rows that human accepted.
 *
 * Every phase is resumable. A hundred-account run will not finish inside the cron route's
 * 300-second budget, so each phase records a cursor and picks up from it.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  gtmAccountMatches,
  gtmAccounts,
  gtmPlayRuns,
  gtmPlays,
  gtmRunAccounts,
} from "@/lib/db/gtm-schema";
import { reserveCredits, settleCredits } from "./credits";
import { loadCompanyIndex, matchProviderCompany, MATCHER_VERSION } from "./matching/matcher";
import { normalizeDomain } from "./matching/normalize";
import { decideSuppression, summariseSuppression, type SuppressionPolicy } from "./suppression";
import type { CompanyQuery, GtmProvider, ProviderCompany } from "./providers/types";

export type RunStatus =
  | "discovering"
  | "awaiting_enrichment"
  | "enriching"
  | "ready_for_review"
  | "complete"
  | "failed"
  | "cancelled";

/**
 * States in which no enrichment credit may be reserved. Discovery pays only for search pages,
 * one credit reserved before each page; enrichment needs a human's confirmation.
 */
const FREE_STATES: ReadonlySet<RunStatus> = new Set(["discovering", "awaiting_enrichment"]);

export class RunStateError extends Error {
  constructor(
    readonly runId: string,
    readonly expected: RunStatus | RunStatus[],
    readonly actual: string
  ) {
    super(
      `Run ${runId} is ${actual}, not ${Array.isArray(expected) ? expected.join(" or ") : expected}. ` +
        `Run phases are ordered on purpose: this one would have skipped a step that protects either ` +
        `a human's decision or their credit balance.`
    );
    this.name = "RunStateError";
  }
}

export class SpendRefusedError extends Error {
  constructor(
    readonly runId: string,
    readonly needed: number,
    readonly remaining: number | null,
    readonly reason: string = "cap_exceeded"
  ) {
    super(
      reason === "no_cap"
        ? `Run ${runId} needs ${needed} credits, but no monthly credit cap is set. Set one on Sources and credits; nothing was spent.`
        : `Run ${runId} needs ${needed} credits and the period has ${remaining ?? 0} left. Nothing was spent.`
    );
    this.name = "SpendRefusedError";
  }
}

/**
 * What confirmRun needs, which is far less than a whole provider: `estimate()` is pure and
 * local by contract, so the spend gate can be reached from a route that holds no credential.
 * Estimating must never cost a request, or the estimate itself costs credits.
 */
export interface EstimateDeps {
  provider: Pick<GtmProvider, "estimate">;
  conn?: typeof db;
  now?: () => Date;
}

export interface RunDeps {
  provider: GtmProvider;
  /** Injected in tests; the app's drizzle client otherwise. */
  conn?: typeof db;
  now?: () => Date;
}

function conn(deps: EstimateDeps | RunDeps) {
  return deps.conn ?? db;
}

async function loadRun(deps: EstimateDeps | RunDeps, runId: string) {
  const [run] = await conn(deps)
    .select()
    .from(gtmPlayRuns)
    .where(eq(gtmPlayRuns.id, runId))
    .limit(1);
  if (!run) throw new Error(`Run ${runId} does not exist`);
  return run;
}

function expectStatus(runId: string, actual: string, expected: RunStatus | RunStatus[]) {
  const allowed = Array.isArray(expected) ? expected : [expected];
  if (!allowed.includes(actual as RunStatus)) throw new RunStateError(runId, expected, actual);
}

// ─── Starting ────────────────────────────────────────────────────

export interface StartRunArgs {
  orgId: string;
  playId: string;
  /** Frozen onto the run: the play can be edited afterwards and the run must still explain itself. */
  configSnapshot: Record<string, unknown>;
  dataSyncedAt?: Date | null;
}

export async function startRun(deps: RunDeps, args: StartRunArgs): Promise<{ runId: string; runNumber: number }> {
  const c = conn(deps);
  const [{ next }] = await c
    .select({ next: sql<number>`coalesce(max(${gtmPlayRuns.runNumber}), 0) + 1` })
    .from(gtmPlayRuns)
    .where(eq(gtmPlayRuns.playId, args.playId));

  const [run] = await c
    .insert(gtmPlayRuns)
    .values({
      orgId: args.orgId,
      playId: args.playId,
      runNumber: next,
      status: "discovering",
      configSnapshot: args.configSnapshot,
      matcherVersion: MATCHER_VERSION,
      dataSyncedAt: args.dataSyncedAt ?? null,
    })
    .returning({ id: gtmPlayRuns.id, runNumber: gtmPlayRuns.runNumber });

  await c
    .update(gtmPlays)
    .set({ lastRunAt: (deps.now ?? (() => new Date()))(), lastRunStatus: "discovering" })
    .where(eq(gtmPlays.id, args.playId));

  return { runId: run.id, runNumber: run.runNumber };
}

// ─── Discovery: free, and the only phase that may be ───────────────

export interface DiscoveryArgs {
  query: CompanyQuery;
  policy: SuppressionPolicy;
  /** Stop after this many accounts. The run can be resumed for more. */
  maxAccounts?: number;
  /** Per-page size handed to the provider. */
  perPage?: number;
  /** The ledger's provider key; defaults to the provider's own key. */
  providerKey?: string;
  /** Never bill more search credits than this for the run (the user-confirmed ceiling). */
  maxSearchCredits?: number;
  manuallyExcludedKeys?: ReadonlySet<string>;
}

export interface DiscoveryResult {
  runId: string;
  status: RunStatus;
  discovered: number;
  included: number;
  suppressed: number;
  review: number;
  byReason: Record<string, number>;
  /** Set when the provider has more pages and the run stopped on the cap. */
  nextCursor: string | null;
  /** Credits billed for search pages in this run so far. */
  searchCredits: number;
}

/**
 * Finds candidates, identifies them, matches them against the mirror and records a disposition
 * for each — all without spending anything.
 *
 * The order is not negotiable. Suppression happens here, against the mirror, so that a company
 * we already own is never passed to a paid call. Sending our contacts to the provider to ask
 * whether they know them would make them a controller of our customer list; the matching is
 * ours and stays ours.
 */
export async function runDiscovery(
  deps: RunDeps,
  runId: string,
  args: DiscoveryArgs
): Promise<DiscoveryResult> {
  const c = conn(deps);
  const now = (deps.now ?? (() => new Date()))();
  const run = await loadRun(deps, runId);
  expectStatus(runId, run.status, "discovering");

  const maxAccounts = Math.max(1, args.maxAccounts ?? 200);
  const index = await loadCompanyIndex(run.orgId);
  const cursorState = (run.cursor ?? {}) as { page?: string | null; seen?: number };
  let cursor: string | null = cursorState.page ?? null;
  let discovered = cursorState.seen ?? 0;

  const decisions: { decision: "included" | "suppressed" | "review"; reason: string | null }[] = [];
  let duplicates = Number((cursorState as { duplicates?: number }).duplicates ?? 0);

  const providerKey = args.providerKey ?? deps.provider.key;
  // Never ask for more rows than the run may keep: Apollo bills per page, not per row.
  const perPage = Math.min(args.perPage ?? 100, maxAccounts);
  let searchCredits = Number((cursorState as { searchCredits?: number }).searchCredits ?? 0);

  for (;;) {
    if (args.maxSearchCredits !== undefined && searchCredits + 1 > args.maxSearchCredits) break;
    // Apollo's public API bills company search at 1 credit per page that returns
    // anything. Each page is reserved against the cap first and settled to what was billed.
    const estimate = deps.provider.estimate({ kind: "searchCompanies", expectedResults: perPage, perPage });
    const reservation = await reserveCredits({
      orgId: run.orgId,
      provider: providerKey,
      runId,
      scope: { type: "run", id: runId },
      operation: "searchCompanies",
      estimate,
    });
    if (!reservation.ok) {
      if (discovered === 0) {
        await c
          .update(gtmPlayRuns)
          .set({ status: "failed", errorMessage: "The credit cap or budget refused the first search page. Nothing was spent." })
          .where(eq(gtmPlayRuns.id, runId));
        throw new SpendRefusedError(runId, estimate.expected, reservation.remaining, reservation.reason);
      }
      break; // keep what was found; the run can resume once credits allow
    }

    let page: Awaited<ReturnType<GtmProvider["searchCompanies"]>>;
    try {
      page = await deps.provider.searchCompanies(args.query, { cursor, perPage });
    } catch (e) {
      await settleCredits({ orgId: run.orgId, provider: providerKey, runId, scope: { type: "run", id: runId }, operation: "searchCompanies", reserved: reservation.reserved, cost: { quantity: 0 } });
      throw e;
    }
    await settleCredits({ orgId: run.orgId, provider: providerKey, runId, scope: { type: "run", id: runId }, operation: "searchCompanies", reserved: reservation.reserved, cost: { quantity: page.cost.quantity } });
    searchCredits += page.cost.quantity;

    for (const company of page.items) {
      if (discovered >= maxAccounts) break;
      discovered++;
      const decision = await recordAccount(deps, { run, company, index, policy: args.policy, now, manuallyExcludedKeys: args.manuallyExcludedKeys });
      if (decision.recorded) decisions.push(decision);
      else duplicates++;
    }

    cursor = page.nextCursor;
    if (!cursor || discovered >= maxAccounts) break;
  }

  const summary = summariseSuppression(decisions as never);
  // `discovered` counts every company Apollo returned (it is what the run's limit applies to);
  // `duplicates` of those resolved to an account this run already held and were not listed twice.
  const counts = {
    searchCredits,
    discovered,
    duplicates,
    included: summary.included,
    suppressed: summary.suppressed,
    review: summary.review,
    byReason: summary.byReason,
  };

  await c
    .update(gtmPlayRuns)
    .set({
      status: "awaiting_enrichment",
      counts,
      cursor: cursor ? { page: cursor, seen: discovered, searchCredits, duplicates } : null,
      dataSyncedAt: index.dataSyncedAt ? new Date(index.dataSyncedAt) : run.dataSyncedAt,
    })
    .where(eq(gtmPlayRuns.id, runId));

  return {
    runId,
    status: "awaiting_enrichment",
    discovered,
    included: summary.included,
    suppressed: summary.suppressed,
    review: summary.review,
    byReason: summary.byReason as unknown as Record<string, number>,
    nextCursor: cursor,
    searchCredits,
  };
}

/** Upserts one discovered company and records what this run decided about it. */
async function recordAccount(
  deps: RunDeps,
  args: {
    run: { id: string; orgId: string };
    company: ProviderCompany;
    index: Awaited<ReturnType<typeof loadCompanyIndex>>;
    policy: SuppressionPolicy;
    now: Date;
    manuallyExcludedKeys?: ReadonlySet<string>;
  }
): Promise<{ decision: "included" | "suppressed" | "review"; reason: string | null; recorded: boolean }> {
  const c = conn(deps);
  const { identity, match } = matchProviderCompany(args.company, args.index);

  const [account] = await c
    .insert(gtmAccounts)
    .values({
      orgId: args.run.orgId,
      entityKey: identity.entityKey,
      name: args.company.name,
      domain: args.company.domain,
      website: args.company.website,
      countryCode: args.company.countryCode,
      region: args.company.region,
      city: args.company.city,
      industry: args.company.industry,
      employeeCount: args.company.employeeCount,
      employeeRange: args.company.employeeRange,
      annualRevenue: args.company.annualRevenue === null ? null : String(args.company.annualRevenue),
      foundedYear: args.company.foundedYear,
      linkedinUrl: args.company.linkedinUrl,
      providerIds: args.company.providerId ? { [deps.provider.key]: args.company.providerId } : {},
      lastSeenAt: args.now,
    })
    .onConflictDoUpdate({
      target: [gtmAccounts.orgId, gtmAccounts.entityKey],
      set: {
        name: sql`excluded.name`,
        domain: sql`excluded.domain`,
        lastSeenAt: sql`excluded.last_seen_at`,
        // Merged, not replaced: an account known to two providers keeps both ids.
        providerIds: sql`coalesce(${gtmAccounts.providerIds}, '{}'::jsonb) || excluded.provider_ids`,
        updatedAt: args.now,
      },
    })
    .returning({ id: gtmAccounts.id });

  const decision = decideSuppression(match, {
    policy: args.policy,
    now: args.now,
    matcherVersion: MATCHER_VERSION,
    dataSyncedAt: args.index.dataSyncedAt,
    manuallyExcluded: args.manuallyExcludedKeys?.has(identity.entityKey) ?? false,
  });

  await c
    .insert(gtmAccountMatches)
    .values({
      orgId: args.run.orgId,
      accountId: account.id,
      matchStatus: match.matchStatus,
      hubspotCompanyId: match.hubspotCompanyId,
      matchMethod: match.matchMethod,
      confidence: match.confidence,
      candidateIds: match.candidateIds,
      matcherVersion: MATCHER_VERSION,
      isCustomer: match.isCustomer,
      hasOpenDeal: match.hasOpenDeal,
      openDealIds: match.openDealIds,
      lastClosedLostAt: match.lastClosedLostAt ? new Date(match.lastClosedLostAt) : null,
      ownerHubspotId: match.ownerHubspotId,
      matchedAt: args.now,
    })
    .onConflictDoUpdate({
      target: gtmAccountMatches.accountId,
      set: {
        matchStatus: sql`excluded.match_status`,
        hubspotCompanyId: sql`excluded.hubspot_company_id`,
        isCustomer: sql`excluded.is_customer`,
        hasOpenDeal: sql`excluded.has_open_deal`,
        matchedAt: sql`excluded.matched_at`,
      },
    });

  const inserted = await c
    .insert(gtmRunAccounts)
    .values({
      orgId: args.run.orgId,
      runId: args.run.id,
      accountId: account.id,
      decision: decision.decision,
      suppressionReason: decision.reason,
      // Frozen. The mirror re-syncs and the matcher gets rewritten; this must still explain itself.
      suppressionEvidence: decision.evidence,
    })
    .onConflictDoNothing()
    .returning({ id: gtmRunAccounts.id });

  // `recorded` is false when Apollo returned a company this run already holds (same account),
  // so the run's tally counts rows a person can actually see, not search results.
  return { decision: decision.decision, reason: decision.reason, recorded: inserted.length > 0 };
}

// ─── The gate ────────────────────────────────────────────────────

export interface ConfirmArgs {
  /** The human doing the confirming. Recorded, because this is the authorization. */
  userId: string;
  /** Only these rows may be enriched. Anything not listed stays untouched. */
  acceptedAccountIds: readonly string[];
  provider: string;
}

/**
 * Accepts rows and reserves the credits for them.
 *
 * The reservation happens here, not at enrichment time, so a refusal costs nothing and happens
 * in front of the person who asked. A run that cannot afford its own enrichment never leaves
 * `awaiting_enrichment`.
 */
export async function confirmRun(
  deps: EstimateDeps,
  runId: string,
  args: ConfirmArgs
): Promise<{ status: RunStatus; accepted: number; reserved: number }> {
  const c = conn(deps);
  const now = (deps.now ?? (() => new Date()))();
  const run = await loadRun(deps, runId);
  expectStatus(runId, run.status, "awaiting_enrichment");

  const accepted = [...new Set(args.acceptedAccountIds)];
  if (accepted.length === 0) {
    await c
      .update(gtmPlayRuns)
      .set({ status: "ready_for_review", confirmedBy: args.userId, confirmedAt: now, confirmedCredits: "0" })
      .where(eq(gtmPlayRuns.id, runId));
    return { status: "ready_for_review", accepted: 0, reserved: 0 };
  }

  // Only rows this run actually produced, and only ones it did not suppress. A suppressed row
  // reaching enrichment would mean paying to contact a customer.
  const rows = await c
    .select({ id: gtmRunAccounts.id, accountId: gtmRunAccounts.accountId, decision: gtmRunAccounts.decision })
    .from(gtmRunAccounts)
    .where(and(eq(gtmRunAccounts.runId, runId), inArray(gtmRunAccounts.accountId, accepted)));

  const eligible = rows.filter((r) => r.decision !== "suppressed");
  if (eligible.length === 0) {
    throw new Error(
      `None of the ${accepted.length} accepted accounts on run ${runId} may be enriched: they were ` +
        `suppressed, or they belong to another run.`
    );
  }

  const estimate = deps.provider.estimate({ kind: "enrichCompany", count: eligible.length });
  const reservation = await reserveCredits({
    orgId: run.orgId,
    provider: args.provider,
    runId,
    scope: { type: "run", id: runId },
    operation: "enrichCompany",
    estimate,
  });

  if (!reservation.ok) {
    throw new SpendRefusedError(runId, estimate.expected, reservation.remaining, reservation.reason);
  }

  await c
    .update(gtmRunAccounts)
    .set({ humanDecision: "accepted", decidedBy: args.userId, decidedAt: now })
    .where(
      and(
        eq(gtmRunAccounts.runId, runId),
        inArray(
          gtmRunAccounts.accountId,
          eligible.map((r) => r.accountId)
        )
      )
    );

  await c
    .update(gtmPlayRuns)
    .set({
      status: "enriching",
      confirmedBy: args.userId,
      confirmedAt: now,
      confirmedCredits: String(reservation.reserved),
      estimatedCredits: String(estimate.expected),
      estimateVerified: estimate.verified,
    })
    .where(eq(gtmPlayRuns.id, runId));

  return { status: "enriching", accepted: eligible.length, reserved: reservation.reserved };
}

// ─── Enrichment: paid, and only on accepted rows ─────────────────

export interface EnrichResult {
  status: RunStatus;
  enriched: number;
  creditsSpent: number;
}

/**
 * Enriches the accepted rows in batches, settling the reservation against what was actually
 * billed.
 *
 * A provider that charges for a miss would make the settled cost match the reservation; Apollo
 * does not, so the difference comes back. Either way the ledger records both numbers.
 */
export async function runEnrichment(
  deps: RunDeps,
  runId: string,
  args: { provider: string; batchSize?: number }
): Promise<EnrichResult> {
  const c = conn(deps);
  const now = (deps.now ?? (() => new Date()))();
  const run = await loadRun(deps, runId);
  expectStatus(runId, run.status, "enriching");

  if (!deps.provider.enrichCompanies) {
    throw new Error(`Provider ${deps.provider.key} cannot enrich companies, so this run cannot proceed.`);
  }

  const pending = await c
    .select({ rowId: gtmRunAccounts.id, accountId: gtmAccounts.id, domain: gtmAccounts.domain, name: gtmAccounts.name })
    .from(gtmRunAccounts)
    .innerJoin(gtmAccounts, eq(gtmAccounts.id, gtmRunAccounts.accountId))
    .where(
      and(
        eq(gtmRunAccounts.runId, runId),
        eq(gtmRunAccounts.humanDecision, "accepted"),
        sql`${gtmRunAccounts.enrichedAt} IS NULL`
      )
    );

  const batchSize = Math.max(1, args.batchSize ?? 10);
  // Carried on the cursor so a run resumed after a crash settles everything it was billed for,
  // not only what the last invocation bought.
  const resumed = (run.cursor ?? {}) as { spent?: number; enriched?: number };
  let spent = Number(resumed.spent ?? 0);
  let enriched = Number(resumed.enriched ?? 0);

  for (let i = 0; i < pending.length; i += batchSize) {
    // A cancel lands between batches: stop before the next paid call. The caller
    // settles the reservation against what the cursor says was billed.
    const [latest] = await c.select({ status: gtmPlayRuns.status }).from(gtmPlayRuns).where(eq(gtmPlayRuns.id, runId)).limit(1);
    if (latest?.status !== "enriching") return { status: (latest?.status ?? "cancelled") as RunStatus, enriched, creditsSpent: spent };
    const batch = pending.slice(i, i + batchSize);
    // Never start a batch that could take spend past what the person confirmed. Each
    // company costs at most 1 credit at the confirmed rate, so a batch can cost batch.length.
    // (A provider billing above its published rate is still recorded in full by settle.)
    if (spent + batch.length > Number(run.confirmedCredits ?? 0)) break;
    const page = await deps.provider.enrichCompanies(
      batch.map((row) => ({ domain: row.domain, name: row.name }))
    );
    spent += page.cost.quantity;
    enriched += page.items.length;

    // Keep what was paid for: write each returned company's firmographics onto the
    // account it was requested for. Matched by normalized domain, the same key the request used.
    const byDomain = new Map<string, ProviderCompany>();
    for (const item of page.items) {
      const key = normalizeDomain(item.domain) ?? normalizeDomain(item.website);
      if (key) byDomain.set(key, item);
    }
    for (const row of batch) {
      const key = normalizeDomain(row.domain) ?? normalizeDomain(row.name);
      const item = key ? byDomain.get(key) : undefined;
      if (!item) continue;
      await c
        .update(gtmAccounts)
        .set({
          website: sql`coalesce(${item.website}, ${gtmAccounts.website})`,
          industry: sql`coalesce(${item.industry}, ${gtmAccounts.industry})`,
          employeeCount: sql`coalesce(${item.employeeCount}::int, ${gtmAccounts.employeeCount})`,
          employeeRange: sql`coalesce(${item.employeeRange}, ${gtmAccounts.employeeRange})`,
          annualRevenue: sql`coalesce(${item.annualRevenue === null ? null : String(item.annualRevenue)}::numeric, ${gtmAccounts.annualRevenue})`,
          countryCode: sql`coalesce(${item.countryCode}, ${gtmAccounts.countryCode})`,
          region: sql`coalesce(${item.region}, ${gtmAccounts.region})`,
          city: sql`coalesce(${item.city}, ${gtmAccounts.city})`,
          foundedYear: sql`coalesce(${item.foundedYear}::int, ${gtmAccounts.foundedYear})`,
          linkedinUrl: sql`coalesce(${item.linkedinUrl}, ${gtmAccounts.linkedinUrl})`,
          updatedAt: now,
        })
        .where(eq(gtmAccounts.id, row.accountId));
    }

    await c
      .update(gtmRunAccounts)
      .set({
        enrichedAt: now,
        // Spread over the batch so the rows add up to what was billed (Apollo charges per match,
        // and which row matched is not reported back).
        creditsSpent: String(page.cost.quantity / batch.length),
      })
      .where(
        inArray(
          gtmRunAccounts.id,
          batch.map((row) => row.rowId)
        )
      );

    // The cursor is updated per batch, so a run killed mid-enrichment resumes from here rather
    // than paying for the batches it already bought.
    await c
      .update(gtmPlayRuns)
      .set({ cursor: { enrichedThrough: i + batch.length, spent, enriched } })
      .where(eq(gtmPlayRuns.id, runId));
  }

  await settleCredits({
    orgId: run.orgId,
    provider: args.provider,
    runId,
    scope: { type: "run", id: runId },
    operation: "enrichCompany",
    reserved: Number(run.confirmedCredits ?? 0),
    cost: { quantity: spent },
  });

  await c
    .update(gtmPlayRuns)
    .set({ status: "ready_for_review", actualCredits: String(spent), completedAt: now, cursor: null })
    .where(eq(gtmPlayRuns.id, runId));

  return { status: "ready_for_review", enriched, creditsSpent: spent };
}

/** True when a run is in a state where no credit may be reserved. Asserted by tests. */
export function isFreeState(status: string): boolean {
  return FREE_STATES.has(status as RunStatus);
}

/** What a run has been billed so far, read from its cursor. */
export function spentSoFar(cursor: unknown): number {
  return Number(((cursor ?? {}) as { spent?: number }).spent ?? 0);
}
