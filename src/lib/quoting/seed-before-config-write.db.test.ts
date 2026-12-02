// @vitest-environment node
/**
 * The Quoting seed commits before the modules config write. A config write that fails
 * after the seed leaves seeded rows with Quoting still off, and a retry must not duplicate them.
 *
 * Opt-in:
 *   TEST_DATABASE_URL=… npx vitest run src/lib/quoting/seed-before-config-write.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";

const failure = vi.hoisted(() => ({ failNextStamp: false }));

vi.mock("@/lib/config/registry", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/config/registry")>();
  return {
    ...actual,
    stampSchemaVersion: ((...args: Parameters<typeof actual.stampSchemaVersion>) => {
      if (failure.failNextStamp) {
        failure.failNextStamp = false;
        throw new Error("injected config write failure");
      }
      return actual.stampSchemaVersion(...args);
    }) as typeof actual.stampSchemaVersion,
  };
});

const SEEDED_TABLES = ["quoting_sections", "quoting_variables", "quoting_templates", "quoting_template_sections", "quoting_settings"] as const;

describe.skipIf(!hasTestDb)("Quoting seed ordering against the config write", () => {
  let t: TestDatabase;
  let orgA: string;
  let orgB: string;
  let userA: string;
  let write: typeof import("@/lib/config/write-section").writeValidatedConfigSection;

  const ctx = (orgId: string, userId: string) => ({ orgId, userId, hubId: "hub", role: "admin" as const, ownerHubspotId: null });
  const enableQuoting = (orgId: string, userId: string) =>
    write({ ctx: ctx(orgId, userId), key: "modules", partial: { enabled: { revops: true, gtm: false, quoting: true } } });

  async function counts(orgId: string): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const table of SEEDED_TABLES) {
      const [row] = await t.sql.unsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${table} WHERE org_id = $1`, [orgId]);
      out[table] = row.n;
    }
    return out;
  }

  async function quotingEnabled(orgId: string): Promise<boolean> {
    const [row] = await t.sql<{ on: boolean }[]>`
      SELECT coalesce((org_config->'modules'->'enabled'->>'quoting')::boolean, false) AS on
      FROM organizations WHERE id = ${orgId}`;
    return row.on;
  }

  beforeAll(async () => {
    t = await createTestDatabase("revops_quoting_seed_order");
    await bindAppDb(t.url);
    orgA = await seedOrg(t.sql);
    orgB = await seedOrg(t.sql);
    userA = await seedUser(t.sql, orgA);
    ({ writeValidatedConfigSection: write } = await import("@/lib/config/write-section"));
  }, 180_000);

  afterAll(async () => {
    const appDb = await import("@/lib/db");
    await appDb.client.end({ timeout: 5 });
    await t?.drop();
  });

  it("keeps one set of seeded rows with Quoting off after a failed write, and a retry adds none", async () => {
    const untouchedBefore = await counts(orgB);
    expect(Object.values(await counts(orgA)).every((n) => n === 0)).toBe(true);

    failure.failNextStamp = true;
    await expect(enableQuoting(orgA, userA)).rejects.toThrow("injected config write failure");

    const afterFailure = await counts(orgA);
    expect(afterFailure.quoting_sections).toBeGreaterThan(0);
    for (const table of SEEDED_TABLES) expect(afterFailure[table], table).toBeGreaterThan(0);
    expect(afterFailure.quoting_settings).toBe(1);
    expect(afterFailure.quoting_templates).toBe(1);
    expect(await quotingEnabled(orgA)).toBe(false);

    const retry = await enableQuoting(orgA, userA);
    expect(retry.ok).toBe(true);
    expect(await counts(orgA)).toEqual(afterFailure);
    expect(await quotingEnabled(orgA)).toBe(true);

    expect(await counts(orgB)).toEqual(untouchedBefore);
    expect(await quotingEnabled(orgB)).toBe(false);
  });
});
