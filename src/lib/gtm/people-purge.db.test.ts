// @vitest-environment node
/**
 * The retention purge, against a real database.
 *
 * This is the code that makes `gtm_people.expires_at` a promise rather than a comment, so the
 * tests are written as the questions a regulator would ask: is a row past its retention actually
 * gone, is a row that should never have been stored gone whatever its dates say, and can a row
 * end up kept for ever by having no expiry at all.
 *
 * Opt-in:
 *   TEST_DATABASE_URL=… npx vitest run src/lib/gtm/people-purge.db.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, type TestDatabase } from "@/test/test-db";

type Purge = typeof import("./people-purge");
type AppDb = typeof import("@/lib/db");

const NOW = new Date("2026-11-04T12:00:00.000Z");
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
const ahead = (days: number) => new Date(NOW.getTime() + days * 86_400_000).toISOString();

describe.skipIf(!hasTestDb)("the gtm_people retention purge", () => {
  let t: TestDatabase;
  let appDb: AppDb;
  let purge: Purge;
  let orgId: string;
  let accountId: string;

  beforeAll(async () => {
    t = await createTestDatabase("revops_people_purge");
    appDb = await bindAppDb(t.url);
    purge = await import("./people-purge");
    orgId = await seedOrg(t.sql, { name: "Example Vendor" });
    const [account] = await t.sql<{ id: string }[]>`
      INSERT INTO gtm_accounts (org_id, entity_key, name) VALUES (${orgId}, 'd:umbrella.co.uk', 'Umbrella') RETURNING id`;
    accountId = account.id;
  }, 120_000);

  beforeEach(async () => {
    await t.sql`DELETE FROM gtm_people`;
  });

  afterAll(async () => {
    await appDb?.client?.end?.({ timeout: 5 }).catch(() => {});
    await t?.drop();
  });

  const person = async (key: string, over: { expiresAt?: string | null; storageAllowed?: boolean; firstSeenAt?: string } = {}) => {
    await t.sql`
      INSERT INTO gtm_people (org_id, account_id, person_key, full_name, expires_at, storage_allowed, first_seen_at)
      VALUES (${orgId}, ${accountId}, ${key}, ${key}, ${over.expiresAt ?? null},
              ${over.storageAllowed ?? true}, ${over.firstSeenAt ?? ago(1)})`;
  };

  const keys = async () => {
    const rows = await t.sql<{ person_key: string }[]>`SELECT person_key FROM gtm_people ORDER BY person_key`;
    return rows.map((r) => r.person_key);
  };

  const run = (opts = {}) => purge.purgeExpiredPeople(opts, { now: () => NOW, conn: appDb.db });

  it("deletes a row whose retention has run out", async () => {
    await person("expired", { expiresAt: ago(1) });
    await person("current", { expiresAt: ahead(30) });
    const result = await run();
    expect(result.expired).toBe(1);
    expect(await keys()).toEqual(["current"]);
  });

  it("deletes rather than hides, so what is gone is actually gone", async () => {
    // A soft delete leaves the data in the table while everyone believes it has gone, which is
    // the worst of both.
    await person("expired", { expiresAt: ago(1) });
    await run();
    const [{ count }] = await t.sql<{ count: string }[]>`SELECT count(*) FROM gtm_people`;
    expect(Number(count)).toBe(0);
  });

  it("treats the expiry moment itself as expired", async () => {
    await person("exactly-now", { expiresAt: NOW.toISOString() });
    await run();
    expect(await keys()).toEqual([]);
  });

  it("removes a row that should never have been stored, whatever its expiry says", async () => {
    // storage_allowed = false means UK, EEA or Swiss: fetched, shown, exported, never persisted.
    // A row like this means something upstream was wrong, and this is the backstop.
    await person("should-not-exist", { storageAllowed: false, expiresAt: ahead(999) });
    const result = await run();
    expect(result.notStorable).toBe(1);
    expect(await keys()).toEqual([]);
  });

  it("gives an expiry to a row that has none, rather than keeping it for ever", async () => {
    await person("no-expiry", { expiresAt: null, firstSeenAt: ago(10) });
    const result = await run();
    expect(result.backfilled).toBe(1);
    const [row] = await t.sql<{ expires_at: Date }[]>`SELECT expires_at FROM gtm_people`;
    // Dated from first_seen_at, not from now: 10 days ago plus a 180-day TTL.
    const expected = new Date(new Date(ago(10)).getTime() + 180 * 86_400_000);
    expect(new Date(row.expires_at).toISOString().slice(0, 10)).toBe(expected.toISOString().slice(0, 10));
  });

  it("does not hand a row that slipped through a fresh lease on every tick", async () => {
    // Backfilling from now() would renew the row indefinitely, which is the opposite of a TTL.
    await person("no-expiry", { expiresAt: null, firstSeenAt: ago(400) });
    await run();
    const second = await run();
    // 400 days ago plus 180 is long past, so the second pass deletes it.
    expect(second.expired).toBe(1);
    expect(await keys()).toEqual([]);
  });

  it("honors a configured TTL", async () => {
    await person("no-expiry", { expiresAt: null, firstSeenAt: ago(10) });
    await run({ ttlDays: 5 });
    // 10 days ago plus 5 is already past, so the next pass removes it.
    expect((await run()).expired).toBe(1);
  });

  it("refuses a TTL of zero rather than deleting everything on the next tick", async () => {
    // A TTL of zero is a configuration mistake, not a policy anyone meant. It clamps to one day,
    // so a row first seen now survives this tick instead of being deleted by the next one.
    await person("no-expiry", { expiresAt: null, firstSeenAt: NOW.toISOString() });
    await run({ ttlDays: 0 });
    const [row] = await t.sql<{ expires_at: Date }[]>`SELECT expires_at FROM gtm_people`;
    expect(new Date(row.expires_at).getTime()).toBe(NOW.getTime() + 86_400_000);
    expect((await run()).expired).toBe(0);
  });

  it("leaves a current row alone", async () => {
    await person("current", { expiresAt: ahead(30) });
    const result = await run();
    expect(result).toMatchObject({ expired: 0, notStorable: 0, backfilled: 0 });
    expect(await keys()).toEqual(["current"]);
  });

  it("runs across every org, because retention is not a per-tenant feature", async () => {
    const other = await seedOrg(t.sql, { name: "Other" });
    const [otherAccount] = await t.sql<{ id: string }[]>`
      INSERT INTO gtm_accounts (org_id, entity_key, name) VALUES (${other}, 'd:other.com', 'Other') RETURNING id`;
    await t.sql`
      INSERT INTO gtm_people (org_id, account_id, person_key, expires_at)
      VALUES (${other}, ${otherAccount.id}, 'other-expired', ${ago(1)})`;
    await person("mine-expired", { expiresAt: ago(1) });

    // An org skipped because a sweep ran out of budget is an org quietly holding data past its
    // retention, so this one does not iterate orgs at all.
    expect((await run()).expired).toBe(2);
    expect(await keys()).toEqual([]);
  });

  it("does nothing and says so when another instance holds the lock", async () => {
    const result = await purge.purgeExpiredPeople(
      {},
      { now: () => NOW, conn: appDb.db, withLock: async () => ({ skipped: true as const }) }
    );
    expect(result.status).toBe("locked");
    expect(result).toMatchObject({ expired: 0, notStorable: 0, backfilled: 0 });
  });

  it("frees the real cron lock when a purge throws, so the next purge still runs", async () => {
    // A lock held by a crashed purge blocks every later one, and retention stops happening.
    const failing = { ...appDb.db, execute: async () => { throw new Error("boom"); } } as unknown as typeof appDb.db;
    await expect(purge.purgeExpiredPeople({}, { now: () => NOW, conn: failing })).rejects.toThrow("boom");
    const next = await purge.purgeExpiredPeople({}, { now: () => NOW, conn: appDb.db });
    expect(next.status).toBe("ok");
  });
});
