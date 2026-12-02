/**
 * Starting a GTM run and driving it to the end.
 *
 * Starting costs search credits only: at most ⌈N/100⌉, confirmed by the user before the
 * request is made and enforced here. Discovery suppresses every account already in HubSpot before
 * anything can be paid to enrich. The paid part, enrichment, only ever runs for a run a
 * person confirmed (status `enriching`, credits already reserved), and only from the cron sweep,
 * under one lock, so two workers can never enrich (and bill) the same run twice.
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { gtmPlayRuns, gtmPlays } from "@/lib/db/gtm-schema";
import { withCronLock } from "@/lib/cron/lock";
import { settleCredits } from "../credits";
import { apolloProviderFor } from "../monitors/engine";
import { parsePlayConfig } from "../plays/config";
import type { GtmProvider } from "../providers/types";
import { runDiscovery, runEnrichment, spentSoFar, startRun, type DiscoveryResult } from "../runner";

export class RunStartError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

/** Statuses in which a run is still in flight; a play may have only one. */
export const ACTIVE_RUN_STATUSES = ["discovering", "awaiting_enrichment", "enriching"] as const;

/** Another run of the same play is still in flight. */
export class ActiveRunError extends RunStartError {
  constructor(readonly activeRunId: string, readonly activeRunNumber: number, readonly activeStatus: string) {
    super(`Run ${activeRunNumber} of this play is still ${STATUS_WORDS[activeStatus] ?? activeStatus}. Finish or cancel it before starting another.`, 409);
  }
}

const STATUS_WORDS: Record<string, string> = {
  discovering: "finding accounts",
  awaiting_enrichment: "waiting for you to choose what to enrich",
  enriching: "enriching",
};

/** The start request did not carry a confirmation covering this run's search cost. */
export class SearchCostNotConfirmedError extends RunStartError {
  constructor(readonly maxAccounts: number, readonly searchCreditCeiling: number) {
    super(
      `Finding up to ${maxAccounts} accounts can cost up to ${searchCreditCeiling} search credit${searchCreditCeiling === 1 ? "" : "s"}. Confirm that cost to start the run.`,
      409
    );
  }
}

/** Default and hard ceiling for one run's discovery; a play's own maxAccounts can only lower it. */
export const DEFAULT_RUN_ACCOUNTS = 25;

/** Companies per Apollo Organization Search page. */
export const SEARCH_PAGE_SIZE = 100;

/** The run size a request resolves to: the requested number, never above the play's own limit. */
export function resolveRunSize(requested: number | undefined, playMaxAccounts: number): number {
  return Math.max(1, Math.min(requested ?? DEFAULT_RUN_ACCOUNTS, playMaxAccounts));
}

/**
 * The most search credits a run of `maxAccounts` can be billed: discovery counts every
 * company it sees toward the limit and a page holds up to 100, so it needs ⌈N/100⌉ pages at most,
 * each billed at 1 credit only when it returns anything.
 */
export function searchCreditCeiling(maxAccounts: number): number {
  const n = Math.max(1, Math.floor(maxAccounts));
  return Math.ceil(n / Math.min(SEARCH_PAGE_SIZE, n));
}

export interface DriverDeps {
  providerFor: (orgId: string) => Promise<GtmProvider | null>;
  now?: () => Date;
}

const defaultDeps: DriverDeps = { providerFor: apolloProviderFor };

/**
 * Creates a run of a play and discovers up to `maxAccounts` accounts, billing at most the search
 * credits the user confirmed. A missing or too-low confirmation is refused before any run exists.
 */
export async function startPlayRun(
  orgId: string,
  playId: string,
  opts: { maxAccounts?: number; confirmedSearchCredits?: number } = {},
  deps: DriverDeps = defaultDeps
): Promise<DiscoveryResult & { runNumber: number }> {
  const [play] = await db.select().from(gtmPlays).where(and(eq(gtmPlays.id, playId), eq(gtmPlays.orgId, orgId))).limit(1);
  if (!play) throw new RunStartError("No such play", 404);
  const provider = await deps.providerFor(orgId);
  if (!provider) throw new RunStartError("Connect Apollo on Sources and credits before running a play.", 409);

  const [active] = await db
    .select({ id: gtmPlayRuns.id, runNumber: gtmPlayRuns.runNumber, status: gtmPlayRuns.status })
    .from(gtmPlayRuns)
    .where(and(eq(gtmPlayRuns.playId, playId), eq(gtmPlayRuns.orgId, orgId), inArray(gtmPlayRuns.status, [...ACTIVE_RUN_STATUSES])))
    .limit(1);
  if (active) throw new ActiveRunError(active.id, active.runNumber, active.status);

  const config = parsePlayConfig(play.config);
  const maxAccounts = resolveRunSize(opts.maxAccounts, config.output.maxAccounts);
  const ceiling = searchCreditCeiling(maxAccounts);
  if (opts.confirmedSearchCredits === undefined || opts.confirmedSearchCredits < ceiling) {
    throw new SearchCostNotConfirmedError(maxAccounts, ceiling);
  }
  const runDeps = { provider, now: deps.now };
  const { runId, runNumber } = await startRun(runDeps, { orgId, playId, configSnapshot: config as unknown as Record<string, unknown> });
  try {
    const result = await runDiscovery(runDeps, runId, { query: config.company, policy: config.suppression, maxAccounts, maxSearchCredits: ceiling });
    await db.update(gtmPlays).set({ lastRunStatus: result.status }).where(eq(gtmPlays.id, playId));
    return { ...result, runNumber };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await db.update(gtmPlayRuns).set({ status: "failed", errorMessage: message.slice(0, 2000) }).where(eq(gtmPlayRuns.id, runId));
    await db.update(gtmPlays).set({ lastRunStatus: "failed" }).where(eq(gtmPlays.id, playId));
    throw new RunStartError(`Discovery failed: ${message}`, 502);
  }
}

export interface DriveOutcome {
  runId: string;
  status: "ready_for_review" | "failed" | "waiting_source" | "cancelled";
  creditsSpent: number;
  detail?: string;
}

/**
 * Enriches every confirmed run. Called by the cron sweep under a lock. A provider failure fails
 * the run and settles the reservation against what was actually billed, so unused credits come
 * back instead of staying reserved forever.
 */
export async function driveEnrichingRuns(deps: DriverDeps = defaultDeps): Promise<DriveOutcome[]> {
  // Cancels that landed while a previous sweep held the lock are settled here, under it.
  const unsettled = await db
    .select({ id: gtmPlayRuns.id })
    .from(gtmPlayRuns)
    .where(and(eq(gtmPlayRuns.status, "cancelled"), isNull(gtmPlayRuns.actualCredits)));
  for (const r of unsettled) await settleCancelledRun(r.id);

  const runs = await db.select().from(gtmPlayRuns).where(eq(gtmPlayRuns.status, "enriching"));
  const out: DriveOutcome[] = [];
  for (const run of runs) {
    const provider = await deps.providerFor(run.orgId);
    if (!provider) {
      out.push({ runId: run.id, status: "waiting_source", creditsSpent: 0, detail: "Apollo is not connected" });
      continue;
    }
    try {
      const r = await runEnrichment({ provider, now: deps.now }, run.id, { provider: "apollo" });
      if (r.status === "cancelled") {
        await settleCancelledRun(run.id);
        out.push({ runId: run.id, status: "cancelled", creditsSpent: r.creditsSpent });
        continue;
      }
      await db.update(gtmPlays).set({ lastRunStatus: r.status }).where(eq(gtmPlays.id, run.playId));
      out.push({ runId: run.id, status: "ready_for_review", creditsSpent: r.creditsSpent });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const [latest] = await db.select({ cursor: gtmPlayRuns.cursor }).from(gtmPlayRuns).where(eq(gtmPlayRuns.id, run.id)).limit(1);
      const spent = spentSoFar(latest?.cursor);
      await settleCredits({
        orgId: run.orgId,
        provider: "apollo",
        runId: run.id,
        scope: { type: "run", id: run.id },
        operation: "enrichCompany",
        reserved: Number(run.confirmedCredits ?? 0),
        cost: { quantity: spent },
      });
      await db
        .update(gtmPlayRuns)
        .set({ status: "failed", errorMessage: message.slice(0, 2000), actualCredits: String(spent), cursor: null })
        .where(eq(gtmPlayRuns.id, run.id));
      await db.update(gtmPlays).set({ lastRunStatus: "failed" }).where(eq(gtmPlays.id, run.playId));
      out.push({ runId: run.id, status: "failed", creditsSpent: spent, detail: message });
    }
  }
  return out;
}

/**
 * Settles a cancelled run's enrichment reservation against what its cursor says was billed, once.
 * Only called under the gtm/runs lock, so it never races the driver's own settle.
 */
async function settleCancelledRun(runId: string): Promise<void> {
  const [run] = await db.select().from(gtmPlayRuns).where(eq(gtmPlayRuns.id, runId)).limit(1);
  if (!run || run.status !== "cancelled" || run.actualCredits !== null) return;
  const spent = spentSoFar(run.cursor);
  const reserved = Number(run.confirmedCredits ?? 0);
  if (reserved > 0) {
    await settleCredits({
      orgId: run.orgId,
      provider: "apollo",
      runId: run.id,
      scope: { type: "run", id: run.id },
      operation: "enrichCompany",
      reserved,
      cost: { quantity: spent },
    });
  }
  await db.update(gtmPlayRuns).set({ actualCredits: String(spent), cursor: null }).where(eq(gtmPlayRuns.id, runId));
}

/**
 * Cancels a run that is waiting for a decision or enriching. Makes no provider call
 * and releases every credit reserved but not billed. When the driver is mid-sweep the release
 * happens there, between batches, instead of racing it.
 */
export async function cancelPlayRun(orgId: string, runId: string): Promise<{ status: "cancelled"; settledNow: boolean }> {
  const [run] = await db
    .select({ id: gtmPlayRuns.id, status: gtmPlayRuns.status, playId: gtmPlayRuns.playId })
    .from(gtmPlayRuns)
    .where(and(eq(gtmPlayRuns.id, runId), eq(gtmPlayRuns.orgId, orgId)))
    .limit(1);
  if (!run) throw new RunStartError("No such run", 404);
  const cancelled = await db
    .update(gtmPlayRuns)
    .set({ status: "cancelled", completedAt: new Date() })
    .where(and(eq(gtmPlayRuns.id, runId), inArray(gtmPlayRuns.status, ["awaiting_enrichment", "enriching"])))
    .returning({ id: gtmPlayRuns.id, confirmedCredits: gtmPlayRuns.confirmedCredits });
  if (cancelled.length === 0) throw new RunStartError(`A run that is ${run.status.replace(/_/g, " ")} cannot be cancelled.`, 409);
  await db.update(gtmPlays).set({ lastRunStatus: "cancelled" }).where(eq(gtmPlays.id, run.playId));
  if (cancelled[0].confirmedCredits === null) {
    // Cancelled before anything was reserved for enrichment: nothing to release.
    await db.update(gtmPlayRuns).set({ actualCredits: "0" }).where(eq(gtmPlayRuns.id, runId));
    return { status: "cancelled", settledNow: true };
  }
  const locked = await withCronLock("gtm/runs", () => settleCancelledRun(runId));
  return { status: "cancelled", settledNow: !("skipped" in (locked ?? {})) };
}
