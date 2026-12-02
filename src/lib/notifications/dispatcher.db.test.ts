// @vitest-environment node
/**
 * Per-user notification preferences are chosen per event type.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/notifications/dispatcher.db.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";

describe.skipIf(!hasTestDb)("notification preferences per event type", () => {
  let t: TestDatabase;
  let appDb: typeof import("@/lib/db");
  let dispatcher: typeof import("./dispatcher");
  let orgId: string;
  let userId: string;

  beforeAll(async () => {
    t = await createTestDatabase("revops_notif_prefs");
    appDb = await bindAppDb(t.url);
    dispatcher = await import("./dispatcher");
    orgId = await seedOrg(t.sql, { name: "Prefs Org" });
    userId = await seedUser(t.sql, orgId);
  }, 120_000);

  afterAll(async () => {
    await appDb?.client?.end?.({ timeout: 5 }).catch(() => {});
    await t?.drop();
  });

  beforeEach(async () => {
    await t.sql`DELETE FROM notifications`;
    await t.sql`DELETE FROM notification_events`;
    await t.sql`DELETE FROM notification_preferences`;
  });

  const pref = (eventType: string, inApp: boolean) =>
    t.sql`INSERT INTO notification_preferences (org_id, user_id, event_type, channels, email_digest)
      VALUES (${orgId}, ${userId}, ${eventType}, ${t.sql.json({ in_app: inApp, email: false, slack: false })}, true)`;
  const event = (eventType: string) =>
    t.sql`INSERT INTO notification_events (org_id, event_type, severity, entity_type, entity_id, title, details)
      VALUES (${orgId}, ${eventType}, 'info', 'deals', 'd-1', ${`An ${eventType} event`}, '{}'::jsonb)`;
  const inAppTypes = async () => (await t.sql`SELECT source_type FROM notifications WHERE user_id = ${userId} ORDER BY source_type`).map((r) => r.source_type);

  it("does not let one event type's setting silence another event type", async () => {
    await pref("deal_lost", false);
    await event("deal_lost");
    await event("gtm_new_prospect");
    await dispatcher.dispatchNotificationEvents(orgId);
    expect(await inAppTypes()).toEqual(["gtm_new_prospect"]);
  });

  it("follows the row for the event's own type over the user's default row", async () => {
    await pref("*", false);
    await pref("gtm_new_prospect", true);
    await event("gtm_new_prospect");
    await event("deal_new");
    await dispatcher.dispatchNotificationEvents(orgId);
    expect(await inAppTypes()).toEqual(["gtm_new_prospect"]);
  });

  it("uses the built-in defaults (in-app on) when the user has no row at all", async () => {
    await event("deal_stale");
    await dispatcher.dispatchNotificationEvents(orgId);
    expect(await inAppTypes()).toEqual(["deal_stale"]);
  });
});
