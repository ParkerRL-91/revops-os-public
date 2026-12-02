import { createHash } from "crypto";
import { client } from "@/lib/db";

/**
 * Map a cron job key to a stable signed 64-bit integer for
 * pg_try_advisory_lock, whose single-argument form takes a bigint.
 *
 * We take the first 8 bytes of a SHA-256 of the key and read them as a signed
 * big-endian int64. Postgres advisory-lock keys live in the signed int64
 * space, so the value is interpreted the same on every connection regardless
 * of driver, and two different job keys practically never collide.
 */
export function cronLockKey(jobKey: string): bigint {
  const digest = createHash("sha256").update(jobKey).digest();
  return digest.readBigInt64BE(0);
}

export interface CronLockSkipped {
  skipped: true;
}

/**
 * Run `fn` under a Postgres session-level advisory lock keyed on `jobKey`,
 * guaranteeing at most one concurrent execution across processes/ticks.
 *
 * The lock and its release must run on the SAME physical connection — a
 * session-level advisory lock is bound to the backend that took it. We reserve
 * one connection out of the pool for the whole lock lifetime; releasing it on
 * whatever connection the pool happened to hand back later would leak the lock
 * forever.
 *
 * pg_try_advisory_lock is non-blocking: if another tick already holds the
 * lock, this returns `{ skipped: true }` immediately instead of running `fn`
 * a second time. The lock is always released in `finally`, including when
 * `fn` throws.
 *
 * Overlapping cron ticks (a slow run still in flight when the next fires) are
 * the failure mode this prevents — without it, both ticks pick up the same
 * due rows and double-execute (duplicate runs/emails).
 */
export async function withCronLock<T>(
  jobKey: string,
  fn: () => Promise<T>
): Promise<T | CronLockSkipped> {
  const lockKey = cronLockKey(jobKey);
  const conn = await client.reserve();

  try {
    const rows = await conn.unsafe<{ locked: boolean }[]>(
      "SELECT pg_try_advisory_lock($1) AS locked",
      [lockKey as unknown as string]
    );
    if (rows[0]?.locked !== true) {
      return { skipped: true };
    }

    try {
      return await fn();
    } finally {
      await conn
        .unsafe("SELECT pg_advisory_unlock($1)", [lockKey as unknown as string])
        .catch(() => {});
    }
  } finally {
    conn.release();
  }
}
