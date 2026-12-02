// @vitest-environment node
/**
 * Recipe configurations the validator accepts must run on real
 * Postgres and return one JS key per output column. The review's P2 list
 * found configs that passed validation and then failed in the database
 * (segmentBy without aggregations bound parameters it never referenced; an
 * ORDER BY named a column aggregation mode had dropped; a segment whose
 * buckets all had empty scopes emitted CASE with no WHEN) or ran but
 * collapsed two output columns into one JS key (duplicate aliases).
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/recipes/sql-correctness.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, hasTestDb, seedCrmObjects, seedOrg, type TestDatabase } from "@/test/test-db";
import { buildRecipeQuery, validateRecipeConfig } from "./engine";
import { executeRecipeQuery } from "./execute";
import type { RecipeConfig } from "@/types";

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

const sizeSegment: NonNullable<RecipeConfig["segmentBy"]> = {
  alias: "size_segment",
  buckets: [
    { label: "Enterprise", scope: { match: "all", rules: [{ field: "amount", operator: "gte", value: 100000 }] } },
    { label: "SMB", scope: { match: "all", rules: [{ field: "amount", operator: "lt", value: 100000 }] } },
  ],
  fallbackLabel: "Unclassified",
};

const withContacts = { joins: [{ object: "contacts", via: "associations", joinType: "LEFT" as const }] };
const withCompanies = { joins: [{ object: "companies", via: "associations", joinType: "LEFT" as const }] };

// Every config here was accepted by validateRecipeConfig before 
const MATRIX: { name: string; cfg: RecipeConfig }[] = [
  { name: "segmentBy without aggregations", cfg: config({ segmentBy: sizeSegment }) },
  {
    name: "segmentBy with only empty-scope buckets",
    cfg: config({ segmentBy: { ...sizeSegment, buckets: [{ label: "All", scope: { match: "all", rules: [] } }] } }),
  },
  {
    name: "segmentBy with only empty-scope buckets, aggregated",
    cfg: config({
      fields: [],
      aggregations: [{ function: "COUNT", alias: "n" } as RecipeConfig["aggregations"][number]],
      segmentBy: { ...sizeSegment, buckets: [{ label: "All", scope: { match: "all", rules: [] } }] },
    }),
  },
  {
    name: "ORDER BY a selected field in aggregation mode",
    cfg: config({
      groupBy: ["deals.dealstage"],
      aggregations: [{ field: "deals.amount", function: "SUM", alias: "total" }],
      orderBy: [{ field: "dealname", direction: "ASC" }],
    }),
  },
  {
    name: "ORDER BY a selected field in joined aggregation mode",
    cfg: config({
      ...withContacts,
      groupBy: ["deals.dealstage"],
      aggregations: [{ field: "deals.amount", function: "SUM", alias: "total" }],
      orderBy: [{ field: "dealname", direction: "ASC" }],
    }),
  },
  {
    name: "two group-bys sharing a property name",
    cfg: config({
      ...withCompanies,
      fields: [],
      groupBy: ["deals.name", "companies.name"],
      aggregations: [{ function: "COUNT", alias: "n" } as RecipeConfig["aggregations"][number]],
    }),
  },
  {
    name: "segmentBy with a group-by and no aggregations",
    cfg: config({
      fields: [{ object: "deals", property: "dealstage", alias: "dealstage" }],
      groupBy: ["deals.dealstage"],
      segmentBy: sizeSegment,
    }),
  },
  {
    name: "computed field with a group-by and no aggregations",
    cfg: config({
      fields: [{ object: "deals", property: "dealstage", alias: "dealstage" }],
      groupBy: ["deals.dealstage"],
      computedFields: [{ alias: "name_upper", expression: "", sqlFunction: "UPPER", args: [{ type: "field", value: "dealname" }] }],
    }),
  },
  {
    name: "ORDER BY a group-by key that is not selected, no aggregations",
    cfg: config({
      fields: [
        { object: "deals", property: "dealname", alias: "dealname" },
        { object: "deals", property: "amount", alias: "amount" },
      ],
      groupBy: ["deals.dealstage"],
      orderBy: [{ field: "dealstage", direction: "ASC" }],
    }),
  },
  {
    name: "a selected field outside the group-by, no aggregations",
    cfg: config({
      fields: [
        { object: "deals", property: "dealname", alias: "dealname" },
        { object: "deals", property: "amount", alias: "amount" },
        { object: "deals", property: "dealstage", alias: "dealstage" },
      ],
      groupBy: ["deals.dealstage"],
      orderBy: [{ field: "dealstage", direction: "ASC" }],
    }),
  },
  {
    name: "two fields sharing an alias",
    cfg: config({
      fields: [
        { object: "deals", property: "dealname", alias: "label" },
        { object: "deals", property: "dealstage", alias: "label" },
      ],
    }),
  },
];

describe.skipIf(!hasTestDb)("recipe SQL correctness on real Postgres", () => {
  let t: TestDatabase;
  let orgId: string;

  beforeAll(async () => {
    t = await createTestDatabase("revops_sql_correct", {});
    orgId = await seedOrg(t.sql);
    await seedCrmObjects(t.sql, orgId, "companies", [{ hubspotId: "co1", properties: { name: "Acme" } }]);
    await seedCrmObjects(t.sql, orgId, "contacts", [{ hubspotId: "c1", properties: { firstname: "Ada" } }]);
    await seedCrmObjects(t.sql, orgId, "deals", [
      {
        hubspotId: "d1",
        properties: { dealname: "Big", name: "Big", amount: "150000", dealstage: "closedwon" },
        associations: { contacts: ["c1"], companies: ["co1"] },
      },
      { hubspotId: "d2", properties: { dealname: "Small", name: "Small", amount: "5000", dealstage: "closedwon" } },
      { hubspotId: "d3", properties: { dealname: "Blank", name: "Blank", amount: "", dealstage: "appointmentscheduled" } },
    ]);
  }, 120_000);

  afterAll(async () => {
    await t?.drop();
  }, 60_000);

  it("segmentBy without aggregations returns each row with its bucket label", async () => {
    const rows = await executeRecipeQuery(t.sql, buildRecipeQuery(config({ segmentBy: sizeSegment }), orgId), orgId);
    const byName = Object.fromEntries(rows.map((r) => [String(r.dealname), r.size_segment]));
    expect(byName).toEqual({ Big: "Enterprise", Small: "SMB", Blank: "Unclassified" });
  });

  it("segmentBy with a group-by and no aggregations is accepted and labels each group", async () => {
    const cfg = config({
      fields: [{ object: "deals", property: "dealstage", alias: "dealstage" }],
      groupBy: ["deals.dealstage"],
      segmentBy: sizeSegment,
    });
    expect(validateRecipeConfig(cfg)).toEqual([]);
    const rows = await executeRecipeQuery(t.sql, buildRecipeQuery(cfg, orgId), orgId);
    const pairs = rows.map((r) => `${r.dealstage}/${r.size_segment}`).sort();
    expect(pairs).toEqual(["appointmentscheduled/Unclassified", "closedwon/Enterprise", "closedwon/SMB"]);
  });

  it("ORDER BY a group-by key that is not selected is rejected by validation, not at run time", () => {
    const errors = validateRecipeConfig(
      config({
        fields: [
          { object: "deals", property: "dealname", alias: "dealname" },
          { object: "deals", property: "amount", alias: "amount" },
        ],
        groupBy: ["deals.dealstage"],
        orderBy: [{ field: "dealstage", direction: "ASC" }],
      })
    );
    expect(errors).toContain(
      'Order-by field "dealstage" is a group-by key but is not a selected field; add it to the selected fields to order by it'
    );
  });

  it("ORDER BY a selected group-by key without aggregations validates and runs", async () => {
    const cfg = config({
      fields: [{ object: "deals", property: "dealstage", alias: "dealstage" }],
      groupBy: ["deals.dealstage"],
      orderBy: [{ field: "dealstage", direction: "DESC" }],
    });
    expect(validateRecipeConfig(cfg)).toEqual([]);
    const rows = await executeRecipeQuery(t.sql, buildRecipeQuery(cfg, orgId), orgId);
    expect(rows.map((r) => r.dealstage)).toEqual(["closedwon", "appointmentscheduled"]);
  });

  for (const { name, cfg } of MATRIX) {
    it(`guard: "${name}" is either rejected by validation or runs with one key per output column`, async () => {
      const errors = validateRecipeConfig(cfg);
      if (errors.length > 0) return;
      const built = buildRecipeQuery(cfg, orgId);
      const result = await t.sql.unsafe(built.sql, built.params as never[]);
      const columns = result.columns.map((c) => c.name);
      expect(new Set(columns).size).toBe(columns.length);
    });
  }

  it("the matrix still exercises real execution: the valid configs in it produce rows", async () => {
    const valid = MATRIX.filter(({ cfg }) => validateRecipeConfig(cfg).length === 0);
    expect(valid.length).toBeGreaterThan(0);
    for (const { cfg } of valid) {
      const rows = await executeRecipeQuery(t.sql, buildRecipeQuery(cfg, orgId), orgId);
      expect(rows.length).toBeGreaterThan(0);
    }
  });
});
