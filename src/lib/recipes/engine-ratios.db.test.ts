// @vitest-environment node
/**
 * Conditional aggregations, ratio columns and relative
 * period operators on real Postgres.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/recipes/engine-ratios.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, hasTestDb, seedCrmObjects, seedOrg, type TestDatabase } from "@/test/test-db";
import { buildRecipeQuery, validateRecipeConfig } from "./engine";
import { executeRecipeQuery } from "./execute";
import type { FilterRule, RecipeConfig } from "@/types";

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

const DAY = 86_400_000;
const iso = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString();
/** The first day of the month `offset` months from now, plus `days`, at noon UTC. */
function monthDay(offset: number, days = 1): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, days, 12)).toISOString();
}

describe.skipIf(!hasTestDb)("conditional aggregations, ratios and relative periods", () => {
  let t: TestDatabase;
  let orgId: string;
  let otherOrg: string;

  beforeAll(async () => {
    t = await createTestDatabase("revops_ratios");
    orgId = await seedOrg(t.sql);
    otherOrg = await seedOrg(t.sql);
    // Rep A: 3 won, 1 lost. Rep B: 1 won, 3 lost. Plus one open deal per rep.
    const deal = (id: string, owner: string, state: "won" | "lost" | "open", amount: string, closedate: string, extra: Record<string, string> = {}) => ({
      hubspotId: id,
      properties: {
        hubspot_owner_id: owner,
        amount,
        closedate,
        hs_is_closed: state === "open" ? "false" : "true",
        hs_is_closed_won: state === "won" ? "true" : "false",
        ...extra,
      },
    });
    await seedCrmObjects(t.sql, orgId, "deals", [
      deal("a1", "A", "won", "100", monthDay(0, 1)),
      deal("a2", "A", "won", "200", monthDay(-1, 10)),
      deal("a3", "A", "won", "300", monthDay(-1, 11)),
      deal("a4", "A", "lost", "400", monthDay(-1, 12)),
      deal("a5", "A", "open", "1000", iso(10), { hs_lastmodifieddate: iso(-40) }),
      deal("b1", "B", "won", "50", monthDay(-1, 3)),
      deal("b2", "B", "lost", "60", monthDay(-1, 4)),
      deal("b3", "B", "lost", "70", monthDay(-1, 5)),
      deal("b4", "B", "lost", "80", monthDay(-1, 6)),
      deal("b5", "B", "open", "2000", iso(-3), { hs_lastmodifieddate: iso(-2) }),
    ]);
    // Another org's deals must never count.
    await seedCrmObjects(t.sql, otherOrg, "deals", [deal("x1", "A", "lost", "999", monthDay(-1, 10))]);
  }, 120_000);

  afterAll(async () => {
    await t?.drop();
  });

  async function run(cfg: RecipeConfig) {
    expect(validateRecipeConfig(cfg)).toEqual([]);
    return executeRecipeQuery(t.sql, buildRecipeQuery(cfg, orgId), orgId);
  }

  const won = { operator: "AND" as const, rules: [{ field: "deals.hs_is_closed_won", op: "eq", value: "true" }] };
  const closed: FilterRule = { field: "deals.hs_is_closed", op: "eq", value: "true" };

  it("computes win rate per rep from a filtered count over a closed count", async () => {
    const rows = await run(
      config({
        groupBy: ["deals.hubspot_owner_id"],
        filters: { operator: "AND", rules: [closed] },
        aggregations: [
          { function: "COUNT", field: "deals.hs_object_id", alias: "won", filter: won },
          { function: "COUNT", field: "deals.hs_object_id", alias: "closed" },
        ],
        ratios: [{ alias: "win_rate", numerator: "won", denominator: "closed", multiplier: 100, decimals: 1 }],
        orderBy: [{ field: "win_rate", direction: "DESC" }],
      })
    );
    expect(rows.map((r) => [r.hubspot_owner_id, Number(r.won), Number(r.closed), Number(r.win_rate)])).toEqual([
      ["A", 3, 4, 75],
      ["B", 1, 4, 25],
    ]);
  });

  it("sums a filtered amount and divides by a constant target", async () => {
    const rows = await run(
      config({
        aggregations: [{ function: "SUM", field: "deals.amount", alias: "won_value", filter: won }],
        ratios: [{ alias: "attainment", numerator: "won_value", denominatorValue: 1300, multiplier: 100, decimals: 1 }],
      })
    );
    expect(Number(rows[0].won_value)).toBe(650);
    expect(Number(rows[0].attainment)).toBe(50);
  });

  it("returns NULL, not an error, for a zero denominator", async () => {
    const rows = await run(
      config({
        filters: { operator: "AND", rules: [{ field: "deals.hubspot_owner_id", op: "eq", value: "nobody" }] },
        aggregations: [
          { function: "COUNT", field: "deals.hs_object_id", alias: "won", filter: won },
          { function: "COUNT", field: "deals.hs_object_id", alias: "closed" },
        ],
        ratios: [{ alias: "win_rate", numerator: "won", denominator: "closed" }],
      })
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].win_rate).toBeNull();
  });

  it("this_month and last_month select calendar months", async () => {
    const count = async (op: string) =>
      Number(
        (await run(config({ filters: { operator: "AND", rules: [closed, { field: "deals.closedate", op, value: "" }] }, aggregations: [{ function: "COUNT", field: "deals.hs_object_id", alias: "n" }] })))[0].n
      );
    expect(await count("this_month")).toBe(1);
    expect(await count("last_month")).toBe(7);
  });

  it("in_next_days, before_today and older_than_days select relative to today", async () => {
    const ids = async (rule: FilterRule) =>
      (await run(config({ fields: [{ object: "deals", property: "hs_object_id", alias: "id" }], filters: { operator: "AND", rules: [{ field: "deals.hs_is_closed", op: "eq", value: "false" }, rule] } })))
        .map((r) => r.id)
        .sort();
    await t.sql`UPDATE crm_objects SET properties = properties || jsonb_build_object('hs_object_id', hubspot_id) WHERE org_id = ${orgId}`;
    expect(await ids({ field: "deals.closedate", op: "in_next_days", value: "30" })).toEqual(["a5"]);
    expect(await ids({ field: "deals.closedate", op: "before_today", value: "" })).toEqual(["b5"]);
    expect(await ids({ field: "deals.hs_lastmodifieddate", op: "older_than_days", value: "30" })).toEqual(["a5"]);
  });
});
