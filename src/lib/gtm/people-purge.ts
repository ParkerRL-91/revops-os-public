/**
 * The purge that makes `gtm_people.expires_at` mean something.
 *
 * Until this ran, that column was a promise with nothing behind it — and the promise is the only
 * reason the table is defensible at all. The people in it never asked to be there. Holding their
 * details makes this an independent controller of data about strangers; Apollo is an independent
 * controller too under its own DPA, so it provides no cover, and CNIL fined Kaspr €240,000 in
 * December 2024 for exactly this collection pattern.
 *
 * Two rules, both enforced here rather than documented:
 *
 *   A row past its expiry is DELETED, not hidden. A soft delete would leave the data in the
 *   table while letting everyone believe it was gone, which is the worst of both.
 *
 *   A row that should never have been stored is deleted whatever its expiry says. People in the
 *   UK, the EEA and Switzerland are meant to be fetched, shown, exported and never persisted;
 *   `storage_allowed = false` with a row still present means something upstream was wrong, and
 *   the purge is the backstop that catches it.
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { withCronLock, type CronLockSkipped } from "@/lib/cron/lock";

/** The cron lock key, shared with nothing else; see src/lib/cron/lock.ts for how keys hash. */
export const PEOPLE_PURGE_JOB_KEY = "gtm/people-purge";

/** How long a storable person is kept when nothing set an explicit expiry. */
export const DEFAULT_PERSON_TTL_DAYS = 180;

export interface PeoplePurgeResult {
  status: "ok" | "locked";
  /** Rows removed because their TTL had run out. */
  expired: number;
  /** Rows removed because they should never have been stored at all. */
  notStorable: number;
  /** Rows given an expiry because they had none. */
  backfilled: number;
  durationMs: number;
}

export interface PeoplePurgeDeps {
  now: () => Date;
  /** Runs `fn` under the purge's lock, or reports that another instance holds it. */
  withLock: <T>(fn: () => Promise<T>) => Promise<T | CronLockSkipped>;
  conn: typeof db;
}

function withDefaults(deps?: Partial<PeoplePurgeDeps>): PeoplePurgeDeps {
  return {
    now: deps?.now ?? (() => new Date()),
    withLock: deps?.withLock ?? ((fn) => withCronLock(PEOPLE_PURGE_JOB_KEY, fn)),
    conn: deps?.conn ?? db,
  };
}

function rowCount(result: unknown): number {
  return (result as { count?: number } | undefined)?.count ?? 0;
}

/** How long a person is kept; GTM_PERSON_TTL_DAYS, else 180 days. */
export function personTtlDays(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.GTM_PERSON_TTL_DAYS?.trim();
  if (!raw) return DEFAULT_PERSON_TTL_DAYS;
  const n = Number(raw);
  // A TTL of zero or a negative one would delete everything on the next tick, which is a
  // configuration mistake rather than a policy anyone meant.
  return Number.isInteger(n) && n >= 1 ? n : DEFAULT_PERSON_TTL_DAYS;
}

/**
 * Deletes expired and never-storable people, and gives an expiry to any row that somehow lacks
 * one.
 *
 * Runs across every org in one pass: this is a legal obligation rather than a per-tenant
 * feature, and an org whose rows were skipped because the sweep ran out of budget would be an
 * org quietly holding data past its retention.
 */
export async function purgeExpiredPeople(
  opts: { ttlDays?: number } = {},
  deps?: Partial<PeoplePurgeDeps>
): Promise<PeoplePurgeResult> {
  const d = withDefaults(deps);
  const started = Date.now();
  const ttlDays = Math.max(1, Math.trunc(opts.ttlDays ?? personTtlDays()));

  const result = await d.withLock(async (): Promise<PeoplePurgeResult> => {
    const now = d.now();

    // First, because a row that should not exist is more urgent than one that merely expired,
    // and because it would otherwise sit until its TTL ran out.
    const notStorable = rowCount(
      await d.conn.execute(sql`DELETE FROM gtm_people WHERE storage_allowed = false`)
    );

    const expired = rowCount(
      await d.conn.execute(
        sql`DELETE FROM gtm_people WHERE expires_at IS NOT NULL AND expires_at <= ${now.toISOString()}::timestamptz`
      )
    );

    // A row with no expiry would otherwise be kept for ever. Dated from when it was first seen,
    // not from now, so a row that slipped through does not get a fresh lease every tick.
    const backfilled = rowCount(
      await d.conn.execute(sql`
        UPDATE gtm_people
        SET expires_at = first_seen_at + make_interval(days => ${ttlDays})
        WHERE expires_at IS NULL`)
    );

    return { status: "ok", expired, notStorable, backfilled, durationMs: Date.now() - started };
  });

  if ("skipped" in result) {
    return { status: "locked", expired: 0, notStorable: 0, backfilled: 0, durationMs: Date.now() - started };
  }
  return result;
}
