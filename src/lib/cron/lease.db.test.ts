// @vitest-environment node
/**
 * The cron lease is one row per job with a TTL, taken with a single
 * atomic INSERT ... ON CONFLICT statement, so it works through transaction-mode
 * poolers and a frozen holder stops blocking once its lease expires.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/cron/lease.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, type TestDatabase } from "@/test/test-db";

type LeaseModule = typeof import("./lease");

describe.skipIf(!hasTestDb)("cron lease", () => {
  let t: TestDatabase;
  let closeAppDb: () => Promise<void>;
  let lease: LeaseModule;

  beforeAll(async () => {
    t = await createTestDatabase("revops_cron_lease");
    const appDb = await bindAppDb(t.url);
    closeAppDb = () => appDb.client.end({ timeout: 5 });
    lease = await import("./lease");
  }, 120_000);

  afterAll(async () => {
    await closeAppDb?.();
    await t?.drop();
  });

  it("two concurrent ticks: exactly one runs, the other is skipped with a reason naming the holder", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let runs = 0;
    const tick = () =>
      lease.withCronLease("test/concurrent", { ttlMs: 90_000, budgetMs: 45_000 }, async () => {
        runs += 1;
        await gate;
        return "ran";
      });

    const first = tick();
    const second = tick();
    const settled = await Promise.race([
      Promise.all([first, second]),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 2_000)),
    ]);
    // One tick is parked on the gate; the other must already have returned skipped.
    expect(settled).toBeNull();
    release();
    const outcomes = await Promise.all([first, second]);

    expect(runs).toBe(1);
    expect(outcomes.filter((o) => o === "ran")).toHaveLength(1);
    const skipped = outcomes.find((o) => typeof o === "object" && o !== null && "skipped" in o) as
      | { skipped: true; reason: string; holder: string | null; leaseUntil: string | null }
      | undefined;
    expect(skipped?.skipped).toBe(true);
    // The user-facing reason is plain text; the holder token and expiry travel separately.
    expect(skipped?.reason).toBe("another tick already held the lease");
    expect(skipped?.holder).toMatch(/^\d+-[0-9a-f]{8}$/);
    expect(skipped?.leaseUntil).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  it("two concurrent raw acquires: one wins, one loses", async () => {
    const [a, b] = await Promise.all([
      lease.acquireCronLease("test/raw", "holder-a", 90_000),
      lease.acquireCronLease("test/raw", "holder-b", 90_000),
    ]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    const [row] = await t.sql<{ holder: string }[]>`SELECT holder FROM cron_leases WHERE job_key = 'test/raw'`;
    expect(row.holder).toBe(a ? "holder-a" : "holder-b");
  });

  it("an expired lease is taken over and the holder changes", async () => {
    await t.sql`
      INSERT INTO cron_leases (job_key, holder, acquired_at, expires_at)
      VALUES ('test/expired', 'frozen-tick', (now() AT TIME ZONE 'UTC') - interval '5 minutes',
              (now() AT TIME ZONE 'UTC') - interval '1 second')`;

    const outcome = await lease.withCronLease("test/expired", { ttlMs: 90_000, budgetMs: 45_000 }, async () => {
      const [row] = await t.sql<{ holder: string }[]>`SELECT holder FROM cron_leases WHERE job_key = 'test/expired'`;
      return row.holder;
    });

    expect(typeof outcome).toBe("string");
    expect(outcome).not.toBe("frozen-tick");
  });

  it("a live lease held by someone else is not taken over", async () => {
    await t.sql`
      INSERT INTO cron_leases (job_key, holder, acquired_at, expires_at)
      VALUES ('test/live', 'busy-tick', now() AT TIME ZONE 'UTC', (now() AT TIME ZONE 'UTC') + interval '60 seconds')`;
    let ran = false;
    const outcome = await lease.withCronLease("test/live", { ttlMs: 90_000, budgetMs: 45_000 }, async () => {
      ran = true;
    });
    expect(ran).toBe(false);
    expect(outcome).toEqual({
      skipped: true,
      reason: "another tick already held the lease",
      holder: "busy-tick",
      leaseUntil: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
    });
  });

  it("release by a non-holder does not release the lease", async () => {
    expect(await lease.acquireCronLease("test/release", "owner", 90_000)).toBe(true);
    await lease.releaseCronLease("test/release", "intruder");
    expect(await lease.acquireCronLease("test/release", "next-tick", 90_000)).toBe(false);

    await lease.releaseCronLease("test/release", "owner");
    expect(await lease.acquireCronLease("test/release", "next-tick", 90_000)).toBe(true);
  });

  it("releases the lease when fn throws, so the next tick runs", async () => {
    await expect(
      lease.withCronLease("test/throws", { ttlMs: 90_000, budgetMs: 45_000 }, async () => {
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");
    const outcome = await lease.withCronLease("test/throws", { ttlMs: 90_000, budgetMs: 45_000 }, async () => "ran");
    expect(outcome).toBe("ran");
  });

  it("hands fn a budget whose deadline is budgetMs after the lease was taken", async () => {
    const before = Date.now();
    const seen = await lease.withCronLease("test/budget", { ttlMs: 90_000, budgetMs: 45_000 }, async (budget) => ({
      deadline: budget.deadline,
      remaining: budget.remainingMs(),
      exhausted: budget.exhausted(),
    }));
    if (typeof seen !== "object" || seen === null || "skipped" in seen) throw new Error("lease not acquired");
    expect(seen.deadline).toBeGreaterThanOrEqual(before + 45_000);
    expect(seen.remaining).toBeGreaterThan(40_000);
    expect(seen.remaining).toBeLessThanOrEqual(45_000);
    expect(seen.exhausted).toBe(false);

    const zero = await lease.withCronLease("test/budget", { ttlMs: 90_000, budgetMs: 0 }, async (budget) => budget.exhausted());
    expect(zero).toBe(true);
  });
});
