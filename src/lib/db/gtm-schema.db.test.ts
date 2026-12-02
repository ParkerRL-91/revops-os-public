// @vitest-environment node
/**
 * The GTM tables, as migrated.
 *
 * These assert the properties that are expensive to fix later and invisible in review:
 * that every table can be tenant-scoped at all, that no money column is floating point, and
 * that the credit cap can actually be enforced without a read-then-write race.
 *
 * Opt-in:
 *   TEST_DATABASE_URL=… npx vitest run src/lib/db/gtm-schema.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, hasTestDb, seedOrg, type TestDatabase } from "@/test/test-db";

const GTM_TABLES = [
  "gtm_sources",
  "gtm_credit_periods",
  "gtm_credit_ledger",
  "gtm_plays",
  "gtm_play_runs",
  "gtm_accounts",
  "gtm_account_matches",
  "gtm_run_accounts",
  "gtm_people",
  "gtm_suppression_list",
  // Credit guardrails: held to the same org_id and no-float rules.
  "gtm_credit_policies",
  "gtm_credit_budgets",
  "gtm_credit_budget_periods",
  // Lists.
  "gtm_lists",
  "gtm_list_members",
  // Monitors and signals.
  "gtm_monitors",
  "gtm_monitor_snapshots",
  "gtm_monitor_checks",
  "gtm_signals",
  // Signal routing.
  "gtm_routing_settings",
  // Possible matches held for review.
  "gtm_monitor_candidates",
] as const;

describe.skipIf(!hasTestDb)("the GTM schema", () => {
  let t: TestDatabase;

  beforeAll(async () => {
    t = await createTestDatabase("revops_gtm_schema");
  }, 120_000);

  afterAll(async () => {
    await t?.drop();
  });

  it("creates every GTM table", async () => {
    const rows = await t.sql<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name LIKE 'gtm\\_%'`;
    expect(rows.map((r) => r.table_name).sort()).toEqual([...GTM_TABLES].sort());
  });

  it.each(GTM_TABLES)("%s can be tenant-scoped: it has org_id, not null", async (table) => {
    // There is no row-level security in this database — src/lib/auth/with-tenant.ts still
    // carries the TODO where it would go — so isolation is one hand-written filter per query.
    // A table without this column makes that filter impossible to write.
    const [col] = await t.sql<{ is_nullable: string }[]>`
      SELECT is_nullable FROM information_schema.columns
      WHERE table_name = ${table} AND column_name = 'org_id'`;
    expect(col, `${table} has no org_id`).toBeDefined();
    expect(col.is_nullable).toBe("NO");
  });

  it.each(GTM_TABLES)("%s points its org_id at organizations", async (table) => {
    const [fk] = await t.sql<{ foreign_table_name: string }[]>`
      SELECT ccu.table_name AS foreign_table_name
      FROM information_schema.table_constraints tc
      JOIN information_schema.key_column_usage kcu ON kcu.constraint_name = tc.constraint_name
      JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = tc.constraint_name
      WHERE tc.table_name = ${table} AND tc.constraint_type = 'FOREIGN KEY' AND kcu.column_name = 'org_id'`;
    expect(fk?.foreign_table_name).toBe("organizations");
  });

  it("stores no money or credit value as floating point", async () => {
    // Migration 0003 exists solely to undo this mistake on the forecast tables, and
    // rev_rec_schedules.total_amount is still paying for it. float4 rendered a rate as
    // 28.999999165534973 in front of a user.
    const rows = await t.sql<{ table_name: string; column_name: string; data_type: string }[]>`
      SELECT table_name, column_name, data_type FROM information_schema.columns
      WHERE table_name LIKE 'gtm\\_%'
        AND (column_name ~ '(credit|amount|cap|used|balance|revenue|score|estimated|actual)')
        AND data_type IN ('real', 'double precision')`;
    expect(rows).toEqual([]);
  });

  it("keeps one account per entity key within an org, and lets two orgs hold the same one", async () => {
    const orgA = await seedOrg(t.sql, { name: "A" });
    const orgB = await seedOrg(t.sql, { name: "B" });
    const insert = (org: string) =>
      t.sql`INSERT INTO gtm_accounts (org_id, entity_key, name) VALUES (${org}, ${"d:umbrella.co.uk"}, 'Umbrella')`;

    await insert(orgA);
    // The same company discovered by another tenant is that tenant's own row, not a clash.
    await expect(insert(orgB)).resolves.toBeDefined();
    await expect(insert(orgA)).rejects.toThrow(/duplicate key/i);
  });

  it("keeps one credit period per org, provider, unit and start", async () => {
    const org = await seedOrg(t.sql, { name: "Credits" });
    const row = () => t.sql`
      INSERT INTO gtm_credit_periods (org_id, provider, unit, period_start, cap)
      VALUES (${org}, 'apollo', 'credit', '2026-11-01T00:00:00Z', 1000)`;
    await row();
    await expect(row()).rejects.toThrow(/duplicate key/i);
  });

  describe("the credit cap", () => {
    it("is enforceable by one conditional UPDATE, which is the only way it holds", async () => {
      // Read-then-write loses: two runs that both read "900 of 1000 used" both conclude they
      // fit, and the cap that existed to stop exactly that is passed. This locks in the shape
      // src/lib/gtm/credits.ts has to use.
      const org = await seedOrg(t.sql, { name: "Cap" });
      await t.sql`
        INSERT INTO gtm_credit_periods (org_id, provider, unit, period_start, cap, used)
        VALUES (${org}, 'apollo', 'credit', '2026-11-01T00:00:00Z', 1000, 900)`;

      const reserve = (amount: number) => t.sql`
        UPDATE gtm_credit_periods SET used = used + ${amount}
        WHERE org_id = ${org} AND provider = 'apollo'
          AND (cap IS NULL OR used + ${amount} <= cap)
        RETURNING used`;

      // Two reservations of 80 against 100 remaining: the first fits, the second must not.
      const first = await reserve(80);
      const second = await reserve(80);
      expect(first).toHaveLength(1);
      expect(second).toHaveLength(0);

      const [after] = await t.sql<{ used: string }[]>`
        SELECT used FROM gtm_credit_periods WHERE org_id = ${org}`;
      expect(Number(after.used)).toBe(980);
    });

    it("lets an uncapped period through", async () => {
      const org = await seedOrg(t.sql, { name: "Uncapped" });
      await t.sql`
        INSERT INTO gtm_credit_periods (org_id, provider, unit, period_start, cap, used)
        VALUES (${org}, 'apollo', 'credit', '2026-11-01T00:00:00Z', NULL, 99999)`;
      const rows = await t.sql`
        UPDATE gtm_credit_periods SET used = used + 500
        WHERE org_id = ${org} AND (cap IS NULL OR used + 500 <= cap) RETURNING used`;
      expect(rows).toHaveLength(1);
    });

    it("keeps credits exact rather than approximately right", async () => {
      const org = await seedOrg(t.sql, { name: "Precision" });
      await t.sql`
        INSERT INTO gtm_credit_periods (org_id, provider, unit, period_start, used)
        VALUES (${org}, 'apollo', 'credit', '2026-11-01T00:00:00Z', 0)`;
      for (let i = 0; i < 10; i++) {
        await t.sql`UPDATE gtm_credit_periods SET used = used + 0.1 WHERE org_id = ${org}`;
      }
      const [row] = await t.sql<{ used: string }[]>`SELECT used FROM gtm_credit_periods WHERE org_id = ${org}`;
      // numeric gives exactly 1. Floating point would not.
      expect(Number(row.used)).toBe(1);
    });
  });

  it("will not record a run decision without its evidence", async () => {
    // The evidence is the whole point of the row: the mirror re-syncs, companies get deleted in
    // HubSpot and the matcher gets rewritten, and a run still has to explain itself afterwards.
    const [col] = await t.sql<{ is_nullable: string }[]>`
      SELECT is_nullable FROM information_schema.columns
      WHERE table_name = 'gtm_run_accounts' AND column_name = 'suppression_evidence'`;
    expect(col.is_nullable).toBe("NO");
  });

  it("gives gtm_people an expiry, because the data in it is not ours to keep indefinitely", async () => {
    const [col] = await t.sql<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
      WHERE table_name = 'gtm_people' AND column_name = 'expires_at'`;
    expect(col).toBeDefined();
  });

  it("stores a hash on the suppression list and not the address itself", async () => {
    const cols = await t.sql<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns WHERE table_name = 'gtm_suppression_list'`;
    const names = cols.map((c) => c.column_name);
    expect(names).toContain("value_hash");
    // A do-not-contact list is the one place holding details of people who asked not to be
    // contacted, which is the worst possible thing to keep in the clear.
    expect(names).not.toContain("email");
    expect(names).not.toContain("value");
  });
});
