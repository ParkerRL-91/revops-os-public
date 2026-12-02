import { describe, it, expect } from "vitest";
import { cronLockKey } from "./lock";
import { withCronLock } from "./lock";

/**
 * Integration test proving the advisory-lock overlap guard against the real
 * dev Postgres. Mocking the client cannot exercise pg_try_advisory_lock's
 * connection-scoped semantics — the whole point is that a second concurrent
 * caller on a *different* pooled connection is refused the lock.
 *
 * Requires DATABASE_URL (exported from .env.local for DB tests).
 */

describe("cronLockKey", () => {
  it("is stable for the same job key", () => {
    expect(cronLockKey("recipes/cron")).toBe(cronLockKey("recipes/cron"));
  });

  it("differs across job keys", () => {
    expect(cronLockKey("recipes/cron")).not.toBe(cronLockKey("data-quality/cron"));
  });

  it("fits the signed int64 advisory-lock space", () => {
    const k = cronLockKey("cron/report-delivery");
    const min = -(BigInt(2) ** BigInt(63));
    const max = BigInt(2) ** BigInt(63) - BigInt(1);
    expect(k >= min).toBe(true);
    expect(k <= max).toBe(true);
  });
});

describe("withCronLock overlap guard (real DB)", () => {
  it("runs exactly one of two concurrent calls on the same key; the other is skipped", async () => {
    const jobKey = `test/withCronLock/${Date.now()}/${Math.random()}`;

    let running = 0;
    let maxConcurrent = 0;

    // A body that stays "in flight" long enough for the second call to attempt
    // the lock while the first still holds it.
    const body = async () => {
      running += 1;
      maxConcurrent = Math.max(maxConcurrent, running);
      await new Promise((r) => setTimeout(r, 300));
      running -= 1;
      return "ran" as const;
    };

    const [a, b] = await Promise.all([
      withCronLock(jobKey, body),
      // Slight stagger so the second reliably observes the lock held.
      new Promise<Awaited<ReturnType<typeof withCronLock<"ran">>>>((resolve) =>
        setTimeout(() => resolve(withCronLock(jobKey, body)), 50)
      ),
    ]);

    const outcomes = [a, b];
    const ran = outcomes.filter((o) => o === "ran");
    const skipped = outcomes.filter((o) => typeof o === "object" && o !== null && "skipped" in o);

    expect(ran.length).toBe(1);
    expect(skipped.length).toBe(1);
    // The guard's job: the two bodies never overlapped.
    expect(maxConcurrent).toBe(1);
  }, 15000);

  it("releases the lock after the body completes, so a later call re-acquires it", async () => {
    const jobKey = `test/withCronLock/serial/${Date.now()}/${Math.random()}`;

    const first = await withCronLock(jobKey, async () => "first" as const);
    const second = await withCronLock(jobKey, async () => "second" as const);

    expect(first).toBe("first");
    expect(second).toBe("second");
  }, 15000);

  it("releases the lock even when the body throws", async () => {
    const jobKey = `test/withCronLock/throw/${Date.now()}/${Math.random()}`;

    await expect(
      withCronLock(jobKey, async () => {
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");

    // Lock must be free again for the next tick.
    const after = await withCronLock(jobKey, async () => "recovered" as const);
    expect(after).toBe("recovered");
  }, 15000);
});
