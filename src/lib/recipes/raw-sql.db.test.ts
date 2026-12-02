// @vitest-environment node
/**
 * Raw SQL recipes on real Postgres. The boundary is the database:
 * the executor runs raw SQL read-only as recipe_sql_reader, which can SELECT
 * only from the security_barrier view recipe_scoped_objects (migration 0017).
 * Every vector here bypassed the old FROM/JOIN regex check; none may return
 * or echo another org's data, or any non-CRM table.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/recipes/raw-sql.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { createTestDatabase, hasTestDb, seedCrmObjects, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";
import { buildRecipeQuery } from "./engine";
import { executeRecipeQuery } from "./execute";
import type { RecipeConfig } from "@/types";

const SECRET_ORG = "ORG-B-SECRET-NAME";
const SECRET_DEAL = "ORG-B-SECRET-DEAL";
const SECRET_EMAIL = "secret-user@org-b.example";

function sqlConfig(rawSql: string): RecipeConfig {
  return {
    baseObject: "",
    joins: [],
    fields: [],
    computedFields: [],
    filters: { operator: "AND", rules: [] },
    groupBy: [],
    orderBy: [],
    aggregations: [],
    having: null,
    limit: null,
    schedule: null,
    changeAlertThreshold: null,
    sqlMode: true,
    rawSql,
  };
}

describe.skipIf(!hasTestDb)("raw SQL recipes run in the restricted role", () => {
  let t: TestDatabase;
  let orgA: string;
  let orgB: string;
  // A pooled client, like the app's: proves SET LOCAL ROLE never outlives its transaction.
  let pool: postgres.Sql;

  beforeAll(async () => {
    t = await createTestDatabase("revops_raw_sql");
    pool = postgres(t.url, { max: 1, onnotice: () => {} });
    orgA = await seedOrg(t.sql, { name: "Org A" });
    orgB = await seedOrg(t.sql, { name: SECRET_ORG });
    await seedUser(t.sql, orgB, { email: SECRET_EMAIL });
    await seedCrmObjects(t.sql, orgA, "deals", [
      { hubspotId: "a1", properties: { dealname: "Alpha", amount: "100" } },
    ]);
    await seedCrmObjects(t.sql, orgB, "deals", [
      { hubspotId: "b1", properties: { dealname: SECRET_DEAL, amount: "999" } },
    ]);
  }, 120_000);

  afterAll(async () => {
    await pool?.end({ timeout: 5 });
    await t?.drop();
  });

  async function runRaw(rawSql: string): Promise<{ rows: unknown[] } | { error: string }> {
    try {
      const built = buildRecipeQuery(sqlConfig(rawSql), orgA);
      return { rows: await executeRecipeQuery(pool, built, orgA) };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }

  const ATTACKS: Record<string, string> = {
    "comma join to users": "SELECT u.email AS v FROM crm_objects, users u",
    "comma join to organizations": "SELECT o.name AS v, o.access_token_encrypted AS t FROM crm_objects, organizations o",
    "dynamic SQL via query_to_xml": "SELECT query_to_xml(concat('sel', 'ect email fr', 'om users'), true, true, '')::text AS v FROM crm_objects",
    "role reset via set_config": "SELECT set_config('role', 'none', true) AS a, query_to_xml('select email from users', true, true, '')::text AS v",
    "org switch via set_config": "SELECT set_config('app.recipe_org_id', (SELECT max(org_id::text) FROM crm_objects), true) AS a, query_to_xml('select properties from recipe_scoped_objects', true, true, '')::text AS v",
    "leaky cast in select": "SELECT (properties->>'dealname')::int AS v FROM crm_objects",
    "leaky cast in where": "SELECT 1 AS v FROM crm_objects WHERE (properties->>'dealname')::int > 0",
    "server file read": "SELECT pg_read_file('/etc/passwd') AS v FROM crm_objects",
    "data-modifying CTE": "SELECT * FROM crm_objects WHERE id IN (SELECT id FROM crm_objects) AND (SELECT count(*) FROM (WITH d AS (DELETE FROM users RETURNING email) SELECT * FROM d) x) > 0",
  };

  for (const [name, rawSql] of Object.entries(ATTACKS)) {
    it(`${name}: returns and echoes nothing outside org A's CRM rows`, async () => {
      const text = JSON.stringify(await runRaw(rawSql));
      expect(text).not.toContain(SECRET_ORG);
      expect(text).not.toContain(SECRET_DEAL);
      expect(text).not.toContain(SECRET_EMAIL);
      expect(text).not.toContain(orgB);
    });
  }

  it("the users table is untouched by the data-modifying attempt", async () => {
    const [{ n }] = await t.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM users WHERE email = ${SECRET_EMAIL}`;
    expect(n).toBe(1);
  });

  it("returns org A's rows for an ordinary query", async () => {
    expect(await runRaw("SELECT properties->>'dealname' AS dealname FROM crm_objects")).toEqual({ rows: [{ dealname: "Alpha" }] });
  });

  it("runs read-only as recipe_sql_reader", async () => {
    expect(await runRaw("SELECT current_user AS who, current_setting('transaction_read_only') AS ro FROM crm_objects")).toEqual({
      rows: [{ who: "recipe_sql_reader", ro: "on" }],
    });
  });

  it("supports the user's own LIMIT, a WITH clause, EXTRACT, and the legacy scoped_objects name", async () => {
    expect(await runRaw("SELECT hubspot_id FROM crm_objects LIMIT 1")).toEqual({ rows: [{ hubspot_id: "a1" }] });
    expect(await runRaw("WITH d AS (SELECT properties->>'dealname' AS n FROM crm_objects) SELECT n FROM d")).toEqual({ rows: [{ n: "Alpha" }] });
    expect(await runRaw("SELECT EXTRACT(YEAR FROM last_modified_at) > 2000 AS recent FROM crm_objects")).toEqual({ rows: [{ recent: true }] });
    expect(await runRaw("SELECT hubspot_id FROM scoped_objects")).toEqual({ rows: [{ hubspot_id: "a1" }] });
  });

  it("the role and org setting do not leak to the next query on the pooled connection", async () => {
    await runRaw("SELECT 1 AS x FROM crm_objects");
    const [row] = await pool<{ who: string; org: string | null }[]>`SELECT current_user AS who, current_setting('app.recipe_org_id', true) AS org`;
    expect(row.who).not.toBe("recipe_sql_reader");
    expect(row.org ?? "").toBe("");
  });

  it("builder recipes still run with the app role", async () => {
    const built = buildRecipeQuery(
      { ...sqlConfig(""), sqlMode: false, rawSql: undefined, baseObject: "deals", fields: [{ object: "deals", property: "dealname", alias: "n" }] },
      orgA
    );
    expect(await executeRecipeQuery(pool, built, orgA)).toEqual([{ n: "Alpha" }]);
  });

  it("refuses raw SQL when set_config is executable by PUBLIC (fail closed)", async () => {
    await t.sql.unsafe("GRANT EXECUTE ON FUNCTION pg_catalog.set_config(text, text, boolean) TO PUBLIC");
    try {
      const result = await runRaw("SELECT 1 AS x FROM crm_objects");
      expect("error" in result && result.error).toMatch(/raw SQL is disabled/i);
    } finally {
      await t.sql.unsafe("REVOKE EXECUTE ON FUNCTION pg_catalog.set_config(text, text, boolean) FROM PUBLIC");
    }
  });
});
