// @vitest-environment node
/**
 * Date and number comparisons on real HubSpot-shaped values.
 *
 * Previously, gt/lt/between cast the property to numeric, so filtering
 * closedate (an ISO datetime) failed the whole run, and any "N/A" or "1,000"
 * in a numeric property threw instead of being skipped. Comparisons now take
 * their kind from the filter value, and every cast returns NULL for values it
 * cannot read.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/recipes/date-filters.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, hasTestDb, seedCrmObjects, seedOrg, type TestDatabase } from "@/test/test-db";
import { buildRecipeQuery } from "./engine";
import { executeRecipeQuery } from "./execute";
import type { FilterRule, RecipeConfig } from "@/types";

const MARCH_5_EPOCH_MS = String(Date.UTC(2026, 2, 5));

function config(overrides: Partial<RecipeConfig> = {}): RecipeConfig {
  return {
    baseObject: "deals",
    joins: [],
    fields: [{ object: "deals", property: "dealname", alias: "dealname" }],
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

const where = (...rules: FilterRule[]): Partial<RecipeConfig> => ({ filters: { operator: "AND", rules } });

describe.skipIf(!hasTestDb)("date and number comparisons on real Postgres", () => {
  let t: TestDatabase;
  let orgId: string;

  beforeAll(async () => {
    t = await createTestDatabase("revops_date_filters", {});
    orgId = await seedOrg(t.sql);
    await seedCrmObjects(t.sql, orgId, "deals", [
      { hubspotId: "d1", properties: { dealname: "Feb 15 datetime", closedate: "2026-02-15T17:00:00Z", amount: "100" } },
      { hubspotId: "d2", properties: { dealname: "Mar 1 date-only", closedate: "2026-03-01", amount: "N/A" } },
      { hubspotId: "d3", properties: { dealname: "Mar 5 epoch ms", closedate: MARCH_5_EPOCH_MS, amount: "1,000" } },
      { hubspotId: "d4", properties: { dealname: "Blank", closedate: "", amount: "" } },
      { hubspotId: "d5", properties: { dealname: "Not a date", closedate: "next tuesday", amount: "250" } },
    ]);
  }, 120_000);

  afterAll(async () => {
    await t?.drop();
  });

  async function names(cfg: RecipeConfig): Promise<string[]> {
    const rows = await executeRecipeQuery(t.sql, buildRecipeQuery(cfg, orgId), orgId);
    return rows.map((r) => String(r.dealname)).sort();
  }

  const close = (op: string, value: string): FilterRule => ({ field: "deals.closedate", op: op as FilterRule["op"], value });

  it("gt a date means after that whole day", async () => {
    expect(await names(config(where(close("gt", "2026-02-28"))))).toEqual(["Mar 1 date-only", "Mar 5 epoch ms"]);
    expect(await names(config(where(close("gt", "2026-03-01"))))).toEqual(["Mar 5 epoch ms"]);
  });

  it("gte, lt and lte use whole days", async () => {
    expect(await names(config(where(close("gte", "2026-03-01"))))).toEqual(["Mar 1 date-only", "Mar 5 epoch ms"]);
    expect(await names(config(where(close("lt", "2026-03-01"))))).toEqual(["Feb 15 datetime"]);
    expect(await names(config(where(close("lte", "2026-03-01"))))).toEqual(["Feb 15 datetime", "Mar 1 date-only"]);
  });

  it("between two dates includes both days", async () => {
    expect(await names(config(where(close("between", "2026-02-15,2026-03-01"))))).toEqual(["Feb 15 datetime", "Mar 1 date-only"]);
  });

  it("eq a date matches any time that day", async () => {
    expect(await names(config(where(close("eq", "2026-02-15"))))).toEqual(["Feb 15 datetime"]);
  });

  it("a datetime value compares exactly", async () => {
    expect(await names(config(where(close("gt", "2026-02-15T16:00:00Z"))))).toEqual(["Feb 15 datetime", "Mar 1 date-only", "Mar 5 epoch ms"]);
    expect(await names(config(where(close("gt", "2026-02-15T18:00:00Z"))))).toEqual(["Mar 1 date-only", "Mar 5 epoch ms"]);
  });

  it("number comparisons skip values that are not numbers instead of failing", async () => {
    expect(await names(config(where({ field: "deals.amount", op: "gt", value: "50" })))).toEqual(["Feb 15 datetime", "Not a date"]);
    expect(await names(config(where({ field: "deals.amount", op: "between", value: "200,300" })))).toEqual(["Not a date"]);
  });

  it("relative date filters skip unreadable dates instead of failing", async () => {
    expect(await names(config(where(close("in_last_days", "36500"))))).toEqual(["Feb 15 datetime", "Mar 1 date-only", "Mar 5 epoch ms"]);
    await expect(names(config(where(close("this_year", ""))))).resolves.toBeDefined();
  });

  it("aggregations ignore values that are not numbers", async () => {
    const rows = await executeRecipeQuery(
      t.sql,
      buildRecipeQuery(config({ fields: [], aggregations: [{ field: "deals.amount", function: "SUM", alias: "total" }] }), orgId),
      orgId
    );
    expect(Number(rows[0].total)).toBe(350);
  });

  it("date functions and the CAST function read every format and never throw", async () => {
    const rows = await executeRecipeQuery(
      t.sql,
      buildRecipeQuery(
        config({
          fields: [
            { object: "deals", property: "dealname", alias: "dealname" },
            { object: "deals", property: "closedate", alias: "month", sqlFunction: "DATE_TRUNC", sqlFunctionArgs: ["month"] },
            { object: "deals", property: "amount", alias: "amount_num", sqlFunction: "CAST", sqlFunctionArgs: ["numeric"] },
            { object: "deals", property: "amount", alias: "amount_rounded", sqlFunction: "ROUND", sqlFunctionArgs: ["0"] },
          ],
          computedFields: [
            {
              alias: "age_days",
              expression: "",
              sqlFunction: "DATE_DIFF",
              args: [{ type: "field", value: "closedate", object: "deals" }, { type: "literal", value: "2026-03-15" }],
            },
          ],
        }),
        orgId
      ),
      orgId
    );
    const byName = Object.fromEntries(rows.map((r) => [r.dealname, r]));
    expect(String((byName["Feb 15 datetime"].month as Date).toISOString())).toBe("2026-02-01T00:00:00.000Z");
    expect(String((byName["Mar 5 epoch ms"].month as Date).toISOString())).toBe("2026-03-01T00:00:00.000Z");
    expect(byName["Not a date"].month).toBeNull();
    expect(byName["Mar 1 date-only"].amount_num).toBeNull();
    expect(Number(byName["Feb 15 datetime"].amount_num)).toBe(100);
    expect(Number(byName["Mar 1 date-only"].age_days)).toBe(14);
    expect(byName["Blank"].age_days).toBeNull();
  });
});
