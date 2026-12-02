// @vitest-environment node
/**
 * Join fan-out for mixed and joined-only aggregations, on a fresh
 * database. fanout.test.ts covers a base-only aggregation; the other two
 * cases had their own bugs:
 *
 * - Mixed: SUM(deals.amount) with COUNT(contacts...) multiplied the deal
 *   amount by its number of contacts, because the DISTINCT key included the
 *   contact id.
 * - Joined-only: SUM(deals.amount) grouped by contact lifecycle stage counted
 *   a deal once per contact in the group.
 *
 * Fixture: deal d1 (1000) is linked to contacts c1, c2, c3 (all customers);
 * deal d2 (500) is linked to c1; contact c4 is a lead with no deals.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/recipes/fanout.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, hasTestDb, seedCrmObjects, seedOrg, type TestDatabase } from "@/test/test-db";
import { buildRecipeQuery } from "./engine";
import { executeRecipeQuery } from "./execute";
import type { RecipeConfig } from "@/types";

function config(overrides: Partial<RecipeConfig>): RecipeConfig {
  return {
    baseObject: "deals",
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
    ...overrides,
  };
}

describe.skipIf(!hasTestDb)("join fan-out: every aggregation counts each record once per group", () => {
  let t: TestDatabase;
  let orgId: string;

  beforeAll(async () => {
    t = await createTestDatabase("revops_fanout_mixed");
    orgId = await seedOrg(t.sql);
    await seedCrmObjects(t.sql, orgId, "deals", [
      { hubspotId: "d1", properties: { amount: "1000", dealstage: "won" }, associations: { contacts: ["c1", "c2", "c3"] } },
      { hubspotId: "d2", properties: { amount: "500", dealstage: "won" }, associations: { contacts: ["c1"] } },
    ]);
    await seedCrmObjects(t.sql, orgId, "contacts", [
      { hubspotId: "c1", properties: { lifecyclestage: "customer" }, associations: { deals: ["d1", "d2"] } },
      { hubspotId: "c2", properties: { lifecyclestage: "customer" }, associations: { deals: ["d1"] } },
      { hubspotId: "c3", properties: { lifecyclestage: "customer" }, associations: { deals: ["d1"] } },
      { hubspotId: "c4", properties: { lifecyclestage: "lead" }, associations: { deals: [] } },
    ]);
  }, 120_000);

  afterAll(async () => {
    await t?.drop();
  });

  async function run(cfg: RecipeConfig) {
    const rows = await executeRecipeQuery(t.sql, buildRecipeQuery(cfg, orgId), orgId);
    return rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v === null ? null : String(v)])));
  }

  const dealsWithContacts = { baseObject: "deals", joins: [{ object: "contacts", via: "associations", joinType: "LEFT" as const }] };
  const contactsWithDeals = { baseObject: "contacts", joins: [{ object: "deals", via: "associations", joinType: "LEFT" as const }] };

  it("mixed: SUM of the base amount is not multiplied by the joined contacts", async () => {
    const rows = await run(
      config({
        ...dealsWithContacts,
        groupBy: ["deals.dealstage"],
        aggregations: [
          { field: "deals.amount", function: "SUM", alias: "total" },
          { field: "contacts.hs_object_id", function: "COUNT", alias: "contacts" },
        ],
      })
    );
    expect(rows).toEqual([{ dealstage: "won", total: "1500", contacts: "3" }]);
  });

  it("mixed: AVG and COUNT of the base object are per deal", async () => {
    const rows = await run(
      config({
        ...dealsWithContacts,
        aggregations: [
          { field: "deals.amount", function: "AVG", alias: "avg_amount" },
          { field: "deals.hs_object_id", function: "COUNT", alias: "deals" },
          { field: "contacts.hs_object_id", function: "COUNT", alias: "contacts" },
        ],
      })
    );
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].avg_amount)).toBe(750);
    expect(rows[0].deals).toBe("2");
    expect(rows[0].contacts).toBe("3");
  });

  it("joined-only: a deal linked to three customers is summed once in the customer group", async () => {
    const rows = await run(
      config({
        ...contactsWithDeals,
        groupBy: ["contacts.lifecyclestage"],
        aggregations: [
          { field: "deals.amount", function: "SUM", alias: "deal_amount" },
          { field: "deals.hs_object_id", function: "COUNT", alias: "deal_count" },
        ],
        orderBy: [{ field: "lifecyclestage", direction: "ASC" }],
      })
    );
    expect(rows).toEqual([
      { lifecyclestage: "customer", deal_amount: "1500", deal_count: "2" },
      { lifecyclestage: "lead", deal_amount: null, deal_count: "0" },
    ]);
  });

  it("base-only over a join still counts each base record once (existing behavior)", async () => {
    const rows = await run(
      config({
        ...contactsWithDeals,
        groupBy: ["contacts.lifecyclestage"],
        aggregations: [{ field: "contacts.hs_object_id", function: "COUNT", alias: "contacts" }],
        orderBy: [{ field: "lifecyclestage", direction: "ASC" }],
      })
    );
    expect(rows).toEqual([
      { lifecyclestage: "customer", contacts: "3" },
      { lifecyclestage: "lead", contacts: "1" },
    ]);
  });

  it("HAVING on an aggregate and on a group-by field both work over a join", async () => {
    const base = {
      ...contactsWithDeals,
      groupBy: ["contacts.lifecyclestage"],
      aggregations: [{ field: "deals.amount", function: "SUM" as const, alias: "deal_amount" }],
    };
    expect(await run(config({ ...base, having: { operator: "AND", rules: [{ field: "deal_amount", op: "gt", value: 1000 }] } }))).toEqual([
      { lifecyclestage: "customer", deal_amount: "1500" },
    ]);
    expect(
      await run(config({ ...base, having: { operator: "AND", rules: [{ field: "contacts.lifecyclestage", op: "eq", value: "lead" }] } }))
    ).toEqual([{ lifecyclestage: "lead", deal_amount: null }]);
  });

  it("segmentBy works over a join", async () => {
    const rows = await run(
      config({
        ...dealsWithContacts,
        aggregations: [{ field: "deals.amount", function: "SUM", alias: "total" }],
        segmentBy: {
          alias: "size",
          buckets: [{ label: "Large", scope: { match: "all", rules: [{ field: "amount", operator: "gte", value: 1000 }] } }],
          fallbackLabel: "Small",
        },
        orderBy: [{ field: "size", direction: "ASC" }],
      })
    );
    expect(rows).toEqual([
      { size: "Large", total: "1000" },
      { size: "Small", total: "500" },
    ]);
  });
});
