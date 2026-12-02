// @vitest-environment node
/**
 * Status read: GET /api/automation/status scopes the recipe tick to
 * the viewing org, turns an unreadable or malformed app_config
 * 'cron_tick_status' row into recipeTickError (never an empty tick), and flags
 * a tick whose heartbeat was written but which never finished.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/app/api/automation/status/route.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, type TestDatabase } from "@/test/test-db";

const ENDPOINT = "/api/recipes/cron";
const tenant = { orgId: "", userId: "user-1", hubId: "hub-1", role: "admin" as const, ownerHubspotId: null };

vi.mock("@/lib/auth/with-tenant", () => ({
  withTenant: vi.fn(async () => tenant),
}));

type StatusBody = {
  recipeTick?: Record<string, unknown> | null;
  recipeTickError?: string | null;
  error?: string;
};

describe.skipIf(!hasTestDb)("GET /api/automation/status recipe tick slice", () => {
  let t: TestDatabase;
  let closeAppDb: () => Promise<void>;
  let route: typeof import("./route");
  let orgA: string;
  let orgB: string;

  async function setRow(key: string, value: string) {
    await t.sql`
      INSERT INTO app_config (key, value) VALUES (${key}, ${value})
      ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
  }

  async function getStatus(): Promise<{ status: number; body: StatusBody; text: string }> {
    const res = await route.GET();
    const text = await res.text();
    return { status: res.status, body: JSON.parse(text) as StatusBody, text };
  }

  beforeAll(async () => {
    t = await createTestDatabase("revops_auto_status");
    const appDb = await bindAppDb(t.url);
    closeAppDb = () => appDb.client.end({ timeout: 5 });
    orgA = await seedOrg(t.sql, { name: "Org A" });
    orgB = await seedOrg(t.sql, { name: "Org B" });
    tenant.orgId = orgA;
    route = await import("./route");
  }, 120_000);

  beforeEach(async () => {
    await t.sql`DELETE FROM app_config`;
  });

  afterAll(async () => {
    await closeAppDb?.();
    await t?.drop();
  });

  it("returns no tick and no error when no tick status has been recorded", async () => {
    const { status, body } = await getStatus();
    expect(status).toBe(200);
    expect(body.recipeTick).toBeNull();
    expect(body.recipeTickError).toBeNull();
  });

  it("returns only the viewing org's deferred count and exactly the view keys, never other orgs' ids", async () => {
    const lastTickAt = new Date(Date.now() - 60_000).toISOString();
    await setRow(
      "cron_tick_status",
      JSON.stringify({
        [ENDPOINT]: {
          lastTickAt,
          lastDeferredCount: 7,
          lastDeferredByOrg: { [orgA]: 3, [orgB]: 4 },
          lastSkippedAt: null,
          lastSkipReason: null,
          lastSkipLeaseUntil: null,
        },
      })
    );
    const { status, body, text } = await getStatus();
    expect(status).toBe(200);
    expect(body.recipeTickError).toBeNull();
    expect(Object.keys(body.recipeTick ?? {}).sort()).toEqual([
      "deferredCount",
      "lastSkipLeaseUntil",
      "lastSkipReason",
      "lastSkippedAt",
      "lastTickAt",
      "lastTickStale",
      "unfinishedTickStartedAt",
    ]);
    expect(body.recipeTick).toMatchObject({ lastTickAt, deferredCount: 3, lastTickStale: false, unfinishedTickStartedAt: null });
    expect(text).not.toContain(orgB);
    expect(text).not.toContain("lastDeferredByOrg");
  });

  it.each([
    ["a value that is not JSON", "{not json", /not valid JSON/],
    ["an array row", "[]", /not a JSON object/],
    ["an entry with a numeric lastTickAt", JSON.stringify({ [ENDPOINT]: { lastTickAt: 1731000000000 } }), /field lastTickAt/],
    ["an entry with a string lastDeferredByOrg", JSON.stringify({ [ENDPOINT]: { lastDeferredByOrg: "x" } }), /field lastDeferredByOrg/],
  ])("reports %s as recipeTickError instead of an empty tick", async (_label, value, pattern) => {
    await setRow("cron_tick_status", value);
    const { status, body } = await getStatus();
    expect(status).toBe(200);
    expect(body.recipeTick).toBeNull();
    expect(body.recipeTickError).toMatch(pattern);
  });

  it("does not leak another org's id through a malformed per-org count", async () => {
    await setRow(
      "cron_tick_status",
      JSON.stringify({ [ENDPOINT]: { lastTickAt: new Date().toISOString(), lastDeferredByOrg: { [orgB]: "4" } } })
    );
    const { body, text } = await getStatus();
    expect(body.recipeTickError).toMatch(/field lastDeferredByOrg/);
    expect(text).not.toContain(orgB);
  });

  it("flags a tick whose heartbeat is newer than lastTickAt and older than the 90 s lease as not finished", async () => {
    const lastTickAt = new Date(Date.now() - 10 * 60_000).toISOString();
    const startedAt = new Date(Date.now() - 5 * 60_000).toISOString();
    await setRow("cron_tick_status", JSON.stringify({ [ENDPOINT]: { lastTickAt, lastDeferredByOrg: {} } }));
    await setRow("cron_heartbeats", JSON.stringify({ [ENDPOINT]: startedAt, "/api/sync/cron": new Date().toISOString() }));
    const { body, text } = await getStatus();
    expect(body.recipeTickError).toBeNull();
    expect(body.recipeTick).toMatchObject({ lastTickAt, unfinishedTickStartedAt: startedAt });
    expect(text).not.toContain("holder");
  });

  it("flags an unfinished first tick when no tick status row exists and the recipe heartbeat is 10 minutes old", async () => {
    const startedAt = new Date(Date.now() - 10 * 60_000).toISOString();
    await setRow("cron_heartbeats", JSON.stringify({ [ENDPOINT]: startedAt }));
    const { status, body } = await getStatus();
    expect(status).toBe(200);
    expect(body.recipeTickError).toBeNull();
    expect(body.recipeTick).toMatchObject({ lastTickAt: null, deferredCount: 0, unfinishedTickStartedAt: startedAt });
  });

  it("marks a last tick older than the scheduler staleness threshold as stale", async () => {
    const { STALE_THRESHOLD_MS } = await import("@/lib/cron/heartbeat");
    const lastTickAt = new Date(Date.now() - STALE_THRESHOLD_MS - 60_000).toISOString();
    await setRow("cron_tick_status", JSON.stringify({ [ENDPOINT]: { lastTickAt, lastDeferredByOrg: {} } }));
    const { body } = await getStatus();
    expect(body.recipeTick).toMatchObject({ lastTickAt, lastTickStale: true });
  });

  it("reports a database read failure as recipeTickError, not as no tick", async () => {
    await t.sql`ALTER TABLE app_config RENAME TO app_config_hidden`;
    try {
      const { status, body } = await getStatus();
      expect(status).toBe(200);
      expect(body.recipeTick).toBeNull();
      expect(body.recipeTickError).toBe(
        "The recipe cron tick status could not be read from the database, so recipe tick skips and deferrals cannot be shown."
      );
    } finally {
      await t.sql`ALTER TABLE app_config_hidden RENAME TO app_config`;
    }
  });
});
