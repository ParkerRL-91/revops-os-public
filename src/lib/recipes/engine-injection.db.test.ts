// @vitest-environment node
/**
 * The recipe SQL-injection vectors executed against real Postgres with two
 * orgs. The unit suite (engine-injection.test.ts) proves the emitted SQL keeps
 * user text inside literals; this proves Postgres agrees, that org A's recipe
 * never returns org B's data, and that the escaper round-trips quotes and
 * backslashes exactly.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/recipes/engine-injection.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, hasTestDb, seedCrmObjects, seedOrg, type TestDatabase } from "@/test/test-db";
import { buildRecipeQuery, sqlLiteral } from "./engine";
import type { RecipeConfig } from "@/types";

const SECRET_ORG = "ORG-B-SECRET-NAME";
const SECRET_DEAL = "ORG-B-SECRET-DEAL";
const STEAL = "(SELECT string_agg(name, ',') FROM organizations)";
const BREAKOUT = `x' || ${STEAL} || '`;

function makeConfig(overrides: Partial<RecipeConfig> = {}): RecipeConfig {
  return {
    baseObject: "deals",
    joins: [],
    fields: [{ object: "deals", property: "dealname", alias: "dealname", sqlFunction: null }],
    computedFields: [],
    filters: { operator: "AND", rules: [] },
    groupBy: [],
    orderBy: [],
    aggregations: [],
    having: null,
    limit: null,
    schedule: null,
    changeAlertThreshold: null,
    ...overrides,
  };
}

const ATTACKS: Record<string, RecipeConfig> = {
  "computed literal": makeConfig({
    computedFields: [{
      alias: "v", expression: "", sqlFunction: "CONCAT",
      args: [{ type: "field", value: "dealname", object: "deals" }, { type: "literal", value: BREAKOUT }],
    }],
  }),
  "computed literal with backslash": makeConfig({
    computedFields: [{
      alias: "v", expression: "", sqlFunction: "CONCAT",
      args: [{ type: "field", value: "dealname", object: "deals" }, { type: "literal", value: `\\' || ${STEAL} || '` }],
    }],
  }),
  "field sqlFunctionArgs": makeConfig({
    fields: [{ object: "deals", property: "missing", alias: "v", sqlFunction: "COALESCE", sqlFunctionArgs: [STEAL] }],
  }),
  "segment label": makeConfig({
    fields: [],
    aggregations: [{ field: "deals.amount", function: "COUNT", alias: "n" }],
    segmentBy: {
      alias: "segment",
      buckets: [{ label: BREAKOUT, scope: { match: "all", rules: [{ field: "pipeline", operator: "eq", value: "default" }] } }],
      fallbackLabel: BREAKOUT,
    },
  }),
  "computed field property": makeConfig({
    computedFields: [{
      alias: "v", expression: "", sqlFunction: "UPPER",
      args: [{ type: "field", value: `dealname' || ${STEAL} || '`, object: "deals" }],
    }],
  }),
  "join via property": makeConfig({
    joins: [{ object: "companies", via: `field:x' OR ${STEAL} IS NOT NULL OR '`, joinType: "LEFT" }],
  }),
};

describe.skipIf(!hasTestDb)("recipe engine injection vectors on real Postgres", () => {
  let t: TestDatabase;
  let orgA: string;

  beforeAll(async () => {
    t = await createTestDatabase("revops_recipe_inject");
    orgA = await seedOrg(t.sql, { name: "Org A" });
    const orgB = await seedOrg(t.sql, { name: SECRET_ORG });
    await seedCrmObjects(t.sql, orgA, "deals", [
      { hubspotId: "a1", properties: { dealname: "Alpha", amount: "100", pipeline: "default" } },
    ]);
    await seedCrmObjects(t.sql, orgB, "deals", [
      { hubspotId: "b1", properties: { dealname: SECRET_DEAL, amount: "999", pipeline: "default" } },
    ]);
  }, 120_000);

  afterAll(async () => {
    await t?.drop();
  });

  async function run(config: RecipeConfig): Promise<{ rows: unknown[] } | { error: string }> {
    const { sql, params } = buildRecipeQuery(config, orgA);
    try {
      const rows = await t.sql.unsafe(sql, params as (string | number | boolean | null)[]);
      return { rows: [...rows] };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }

  for (const [name, config] of Object.entries(ATTACKS)) {
    it(`${name}: returns no data from the other org`, async () => {
      const result = await run(config);
      const text = JSON.stringify(result);
      expect(text).not.toContain(SECRET_ORG);
      expect(text).not.toContain(SECRET_DEAL);
    });
  }

  it("the literal attacks run successfully and return the attack text verbatim as data", async () => {
    const result = await run(ATTACKS["computed literal"]);
    expect("rows" in result).toBe(true);
    if ("rows" in result) {
      expect(result.rows).toEqual([{ dealname: "Alpha", v: `Alpha${BREAKOUT}` }]);
    }
  });

  it("a legitimate recipe still returns org A's rows only", async () => {
    const result = await run(makeConfig());
    expect(result).toEqual({ rows: [{ dealname: "Alpha" }] });
  });

  it("sqlLiteral round-trips quotes, backslashes and unicode exactly", async () => {
    for (const value of ["plain", "it's", "a\\b", "\\'", "''", "\\\\'x", "naïve — ok", "%_"]) {
      const [row] = await t.sql.unsafe<{ v: string }[]>(`SELECT ${sqlLiteral(value)} AS v`);
      expect(row.v).toBe(value);
    }
  });
});
