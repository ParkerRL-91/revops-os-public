import { randomUUID } from "crypto";
import { client } from "@/lib/db";

/**
 * Lease rows in cron_leases replace session advisory locks for crons that must
 * survive a frozen tick. Every statement stands alone, so nothing is
 * bound to a backend session: the lease works through transaction-mode poolers,
 * and a holder that dies without releasing stops blocking once expires_at
 * passes. Timestamps are UTC wall-clock time, like every drizzle `timestamp`.
 */

export interface CronBudget {
  /** Epoch milliseconds at which the tick must stop starting new work. */
  deadline: number;
  remainingMs(): number;
  exhausted(): boolean;
}

export interface CronLeaseSkipped {
  skipped: true;
  /** Plain sentence fragment for people; the holder token is kept out of it. */
  reason: string;
  /** Diagnostic holder token (pid-uuid) for logs and the cron's JSON response only. */
  holder: string | null;
  /** ISO expiry of the live lease, for the caller to format. */
  leaseUntil: string | null;
}

export function createCronBudget(budgetMs: number, start: number = Date.now()): CronBudget {
  const deadline = start + budgetMs;
  const remainingMs = () => Math.max(0, deadline - Date.now());
  return { deadline, remainingMs, exhausted: () => remainingMs() <= 0 };
}

/** One atomic statement: inserts the lease, or takes it over only when the current one has expired. */
export async function acquireCronLease(jobKey: string, holder: string, ttlMs: number): Promise<boolean> {
  const rows = await client.unsafe(
    `INSERT INTO cron_leases (job_key, holder, acquired_at, expires_at)
     VALUES ($1, $2, now() AT TIME ZONE 'UTC', (now() AT TIME ZONE 'UTC') + $3::int * interval '1 millisecond')
     ON CONFLICT (job_key) DO UPDATE
       SET holder = excluded.holder, acquired_at = excluded.acquired_at, expires_at = excluded.expires_at
       WHERE cron_leases.expires_at < (now() AT TIME ZONE 'UTC')
     RETURNING job_key`,
    [jobKey, holder, Math.round(ttlMs)]
  );
  return rows.length === 1;
}

/** Expires the lease only if `holder` still owns it; a tick whose lease was taken over cannot release the new holder's. */
export async function releaseCronLease(jobKey: string, holder: string): Promise<void> {
  await client.unsafe(
    `UPDATE cron_leases SET expires_at = (now() AT TIME ZONE 'UTC') - interval '1 millisecond'
     WHERE job_key = $1 AND holder = $2`,
    [jobKey, holder]
  );
}

async function describeHeldLease(jobKey: string): Promise<CronLeaseSkipped> {
  const [row] = await client.unsafe<{ holder: string; expires_at: string }[]>(
    `SELECT holder, to_char(expires_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS expires_at
     FROM cron_leases WHERE job_key = $1`,
    [jobKey]
  );
  return {
    skipped: true,
    reason: "another tick already held the lease",
    holder: row?.holder ?? null,
    leaseUntil: row?.expires_at ?? null,
  };
}

/**
 * Runs `fn` while holding the `jobKey` lease, or returns `{ skipped, reason, holder, leaseUntil }`
 * when another tick holds a live lease. `fn` gets a budget that starts when the
 * lease is taken. The lease is released in `finally`, including when `fn` throws.
 */
export async function withCronLease<T>(
  jobKey: string,
  opts: { ttlMs: number; budgetMs: number },
  fn: (budget: CronBudget) => Promise<T>
): Promise<T | CronLeaseSkipped> {
  const holder = `${process.pid}-${randomUUID().slice(0, 8)}`;
  if (!(await acquireCronLease(jobKey, holder, opts.ttlMs))) {
    return describeHeldLease(jobKey);
  }
  try {
    return await fn(createCronBudget(opts.budgetMs));
  } finally {
    await releaseCronLease(jobKey, holder).catch((e) => console.error(`Failed to release cron lease ${jobKey}:`, e));
  }
}
