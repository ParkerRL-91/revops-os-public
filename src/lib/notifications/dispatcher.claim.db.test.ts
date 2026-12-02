// @vitest-environment node
/**
 * Concurrent dispatches must not duplicate bell notifications.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/notifications/dispatcher.claim.db.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";

describe.skipIf(!hasTestDb)("dispatcher event claim", () => {
  let t: TestDatabase;
  let appDb: typeof import("@/lib/db");
  let dispatcher: typeof import("./dispatcher");
  let orgId: string;
  let userIds: string[];

  beforeAll(async () => {
    t = await createTestDatabase("revops_notif_claim");
    appDb = await bindAppDb(t.url);
    dispatcher = await import("./dispatcher");
    orgId = await seedOrg(t.sql, { name: "Claim Org" });
    userIds = [await seedUser(t.sql, orgId), await seedUser(t.sql, orgId)];
  }, 120_000);

  afterAll(async () => {
    await appDb?.client?.end?.({ timeout: 5 }).catch(() => {});
    await t?.drop();
  });

  beforeEach(async () => {
    await t.sql`DELETE FROM notifications`;
    await t.sql`DELETE FROM notification_events`;
  });

  const event = (title: string) =>
    t.sql`INSERT INTO notification_events (org_id, event_type, severity, entity_type, entity_id, title, details)
      VALUES (${orgId}, 'deal_stale', 'info', 'deals', 'd-1', ${title}, '{}'::jsonb)`;
  const perRecipient = async () =>
    t.sql`SELECT user_id, count(*)::int AS n FROM notifications GROUP BY user_id ORDER BY user_id`;

  it("creates exactly one notification per recipient when two dispatches race on one event", async () => {
    await event("Race event");
    const [a, b] = await Promise.all([
      dispatcher.dispatchNotificationEvents(orgId),
      dispatcher.dispatchNotificationEvents(orgId),
    ]);
    const rows = await perRecipient();
    expect(rows).toHaveLength(userIds.length);
    expect(rows.every((r) => r.n === 1)).toBe(true);
    expect(a.dispatched + b.dispatched).toBe(1);
  });

  it("leaves the event unprocessed when delivery fails so the next dispatch retries it", async () => {
    await event("Retry event");
    await t.sql`ALTER TABLE notifications ADD CONSTRAINT fail_once CHECK (title <> 'Retry event')`;
    await expect(dispatcher.dispatchNotificationEvents(orgId)).rejects.toThrow();
    await t.sql`ALTER TABLE notifications DROP CONSTRAINT fail_once`;
    const pending = await t.sql`SELECT 1 FROM notification_events WHERE processed_at IS NULL`;
    expect(pending).toHaveLength(1);
    expect((await dispatcher.dispatchNotificationEvents(orgId)).dispatched).toBe(1);
    expect((await perRecipient()).every((r) => r.n === 1)).toBe(true);
  });
});
