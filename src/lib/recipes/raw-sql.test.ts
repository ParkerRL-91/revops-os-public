import { describe, it, expect } from "vitest";
import { buildRecipeQuery, describeRecipeSqlError, validateRecipeConfig } from "./engine";
import type { RecipeConfig } from "@/types";

// Raw SQL is built for the restricted executor (see execute.ts and
// raw-sql.db.test.ts for the Postgres-enforced boundary). These unit tests
// cover the SQL shape, the fast-check fixes, and error mapping.

const ORG = "00000000-0000-0000-0000-000000000001";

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

describe("raw SQL build shape", () => {
  it("marks the query restricted and binds no org parameter (the executor scopes it)", () => {
    const built = buildRecipeQuery(sqlConfig("SELECT properties FROM crm_objects"), ORG);
    expect(built.restricted).toBe(true);
    expect(built.params).toEqual([]);
  });

  it("reads the org-scoped view instead of crm_objects", () => {
    const { sql } = buildRecipeQuery(sqlConfig(`SELECT properties FROM "crm_objects" c JOIN scoped_objects s ON s.id = c.id`), ORG);
    expect(sql).toContain("recipe_scoped_objects c");
    expect(sql).toContain("recipe_scoped_objects s");
    expect(sql).not.toMatch(/(?<!recipe_)\b(crm_objects|scoped_objects)\b/);
  });

  it("wraps the user's query as a subquery so its own LIMIT and WITH still work", () => {
    const withLimit = buildRecipeQuery(sqlConfig("SELECT properties FROM crm_objects LIMIT 100"), ORG).sql;
    expect(withLimit).toMatch(/^SELECT \* FROM \(\n[\s\S]*LIMIT 100\n\) AS raw_query\nLIMIT 10000$/);
    const withCte = buildRecipeQuery(sqlConfig("WITH d AS (SELECT properties FROM crm_objects) SELECT * FROM d"), ORG).sql;
    expect(withCte.startsWith("SELECT * FROM (\nWITH d AS")).toBe(true);
  });

  it("builder recipes are not restricted", () => {
    const built = buildRecipeQuery(
      { ...sqlConfig(""), sqlMode: false, rawSql: undefined, baseObject: "deals", fields: [{ object: "deals", property: "dealname", alias: "n" }] },
      ORG
    );
    expect(built.restricted).toBeFalsy();
  });
});

describe("fast check accepts FROM inside functions", () => {
  for (const sql of [
    "SELECT EXTRACT(YEAR FROM last_modified_at) AS y FROM crm_objects",
    "SELECT SUBSTRING(hubspot_id FROM 1 FOR 3) AS s FROM crm_objects",
    "SELECT TRIM(BOTH ' ' FROM object_type) AS t FROM crm_objects",
    "SELECT EXTRACT(epoch FROM (NOW() - last_modified_at)) AS age FROM crm_objects",
    "SELECT hubspot_id FROM crm_objects WHERE properties->>'hs_is_closed' IS DISTINCT FROM 'true' AND object_type = 'deals'",
    "SELECT hubspot_id FROM crm_objects WHERE object_type IS NOT DISTINCT FROM hubspot_id",
  ]) {
    it(`accepts: ${sql}`, () => {
      expect(validateRecipeConfig(sqlConfig(sql))).toEqual([]);
    });
  }

  it("still rejects a FROM that names another table after a function", () => {
    expect(validateRecipeConfig(sqlConfig("SELECT EXTRACT(YEAR FROM last_modified_at) FROM users")).length).toBeGreaterThan(0);
  });

  it("accepts the org-scoped view name and the legacy scoped_objects name", () => {
    expect(validateRecipeConfig(sqlConfig("SELECT * FROM recipe_scoped_objects"))).toEqual([]);
    expect(validateRecipeConfig(sqlConfig("SELECT * FROM scoped_objects"))).toEqual([]);
  });
});

describe("describeRecipeSqlError", () => {
  it("explains a permission error in SQL mode without implying another table is readable", () => {
    const msg = describeRecipeSqlError("permission denied for table users", { sqlMode: true });
    expect(msg).toMatch(/only read your CRM data/i);
  });

  it("explains a blocked function in SQL mode", () => {
    expect(describeRecipeSqlError("permission denied for function set_config", { sqlMode: true })).toMatch(/not allowed/i);
  });

  it("shows the Postgres message for other SQL-mode errors so admins can fix syntax", () => {
    expect(describeRecipeSqlError('syntax error at or near "FORM"', { sqlMode: true })).toContain('syntax error at or near "FORM"');
  });

  it("never echoes the Postgres message for builder recipes", () => {
    const msg = describeRecipeSqlError('invalid input syntax for type integer: "jane@acme.com"', { sqlMode: false });
    expect(msg).not.toContain("jane@acme.com");
  });

  it("keeps the timeout guidance", () => {
    expect(describeRecipeSqlError("canceling statement due to statement timeout", { sqlMode: false })).toMatch(/too long/i);
  });
});
