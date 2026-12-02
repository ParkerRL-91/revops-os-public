import { describe, expect, it } from "vitest";
import type { PropertyDefinition, RecipeConfig, SchemaSnapshot } from "@/types";
import {
  collectReferencedProperties,
  detectSchemaDrift,
  recipeSchemaWarnings,
} from "./schema-drift";

function prop(name: string): PropertyDefinition {
  return { name, label: name, type: "string", fieldType: "text", groupName: "info" };
}

function snapshot(properties: Record<string, string[]>): SchemaSnapshot {
  return {
    objects: Object.keys(properties),
    pipelines: [],
    properties: Object.fromEntries(
      Object.entries(properties).map(([object, names]) => [object, names.map(prop)])
    ),
    associations: [],
    owners: [],
    accountInfo: {},
    discoveredAt: "2026-11-07T00:00:00.000Z",
  };
}

function makeConfig(overrides: Partial<RecipeConfig> = {}): RecipeConfig {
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
    limit: 100,
    schedule: null,
    changeAlertThreshold: null,
    ...overrides,
  };
}

const SNAP = snapshot({
  deals: ["dealname", "amount", "dealstage", "closedate", "hs_object_id", "company_ref"],
  contacts: ["email", "lifecyclestage", "hs_object_id"],
  companies: ["name", "industry", "hs_object_id"],
});

const missing = (config: RecipeConfig, snap: SchemaSnapshot | null = SNAP) =>
  detectSchemaDrift(config, snap).map((w) => `${w.object}.${w.property}`);

describe("detectSchemaDrift", () => {
  it("warns about a renamed property and names it in the message", () => {
    const config = makeConfig({
      fields: [
        { object: "deals", property: "dealname", alias: "name" },
        { object: "deals", property: "deal_amount_old", alias: "amount" },
      ],
    });
    const warnings = detectSchemaDrift(config, SNAP);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ object: "deals", property: "deal_amount_old" });
    expect(warnings[0].message).toContain('"deal_amount_old"');
    expect(warnings[0].message).toContain("deals");
  });

  it("returns no warnings when every referenced property is present", () => {
    const config = makeConfig({
      fields: [{ object: "deals", property: "dealname", alias: "name" }],
      filters: { operator: "AND", rules: [{ field: "deals.amount", op: "gt", value: 5 }] },
      groupBy: ["deals.dealstage"],
      aggregations: [{ field: "deals.amount", function: "SUM", alias: "total" }],
    });
    expect(detectSchemaDrift(config, SNAP)).toEqual([]);
  });

  it("treats a null snapshot as unknown, not drift", () => {
    const config = makeConfig({ fields: [{ object: "deals", property: "nope", alias: "n" }] });
    expect(detectSchemaDrift(config, null)).toEqual([]);
    expect(detectSchemaDrift(config, undefined)).toEqual([]);
  });

  it("treats an object type absent from the snapshot (or with no properties) as unknown", () => {
    const config = makeConfig({
      baseObject: "p_custom_widgets",
      fields: [{ object: "p_custom_widgets", property: "serial", alias: "serial" }],
    });
    expect(detectSchemaDrift(config, SNAP)).toEqual([]);
    const empty = snapshot({ deals: [] });
    expect(missing(makeConfig({ fields: [{ object: "deals", property: "x", alias: "x" }] }), empty)).toEqual([]);
  });

  it("never warns for a raw SQL recipe", () => {
    const config = makeConfig({
      sqlMode: true,
      rawSql: "SELECT properties->>'gone' FROM crm_objects",
      fields: [{ object: "deals", property: "gone", alias: "g" }],
    });
    expect(detectSchemaDrift(config, SNAP)).toEqual([]);
  });

  it("finds properties inside nested OR filter groups", () => {
    const config = makeConfig({
      filters: {
        operator: "AND",
        rules: [
          { field: "deals.amount", op: "gt", value: 1 },
          {
            operator: "OR",
            rules: [
              { field: "deals.dealstage", op: "eq", value: "won" },
              { operator: "AND", rules: [{ field: "deals.deep_gone", op: "is_not_null", value: "" }] },
            ],
          },
        ],
      },
    });
    expect(missing(config)).toEqual(["deals.deep_gone"]);
  });

  it("finds segmentBy bucket rules (bare names resolve to the base object)", () => {
    const config = makeConfig({
      segmentBy: {
        alias: "segment",
        fallbackLabel: "Other",
        buckets: [
          { label: "Big", scope: { match: "all", rules: [{ field: "amount", operator: "gt", value: 100 }] } },
          { label: "Tier", scope: { match: "any", rules: [{ field: "tier_gone", operator: "eq", value: "1" }] } },
        ],
      },
    });
    expect(missing(config)).toEqual(["deals.tier_gone"]);
  });

  it("checks HAVING rules on group-by fields but skips aggregation aliases", () => {
    const config = makeConfig({
      groupBy: ["deals.dealstage"],
      aggregations: [{ field: "deals.amount", function: "SUM", alias: "total" }],
      having: {
        operator: "OR",
        rules: [
          { field: "total", op: "gt", value: 10 },
          { field: "deals.having_gone", op: "eq", value: "x" },
        ],
      },
    });
    expect(missing(config)).toEqual(["deals.having_gone"]);
  });

  it("checks computed field source fields, defaulting their object to the base", () => {
    const config = makeConfig({
      computedFields: [
        {
          alias: "c",
          expression: "",
          sqlFunction: "COALESCE",
          args: [
            { type: "field", value: "computed_gone" },
            { type: "field", value: "email", object: "contacts" },
            { type: "literal", value: "not_a_property" },
          ],
        },
      ],
      joins: [{ object: "contacts", via: "associations", joinType: "LEFT" }],
    });
    expect(missing(config)).toEqual(["deals.computed_gone"]);
  });

  it("checks joined-object fields, aggregations and the property behind a field: join", () => {
    const config = makeConfig({
      joins: [
        { object: "contacts", via: "associations", joinType: "LEFT" },
        { object: "companies", via: "field:company_ref_gone", joinType: "LEFT", alias: "co" },
      ],
      fields: [
        { object: "contacts", property: "email", alias: "email" },
        { object: "contacts", property: "contact_gone", alias: "cg" },
        { object: "co", property: "industry", alias: "industry" },
        { object: "co", property: "company_gone", alias: "cog" },
      ],
      groupBy: ["companies.name"],
      aggregations: [
        { field: "", function: "COUNT", alias: "n" },
        { field: "contacts.agg_gone", function: "COUNT", alias: "m" },
      ],
    });
    expect(missing(config)).toEqual([
      "deals.company_ref_gone",
      "contacts.contact_gone",
      "companies.company_gone",
      "contacts.agg_gone",
    ]);
  });

  it("reports each missing property once even when referenced in several places", () => {
    const config = makeConfig({
      fields: [{ object: "deals", property: "gone", alias: "g" }],
      filters: { operator: "AND", rules: [{ field: "deals.gone", op: "is_not_null", value: "" }] },
      groupBy: ["deals.gone"],
    });
    expect(missing(config)).toEqual(["deals.gone"]);
  });
});

describe("collectReferencedProperties", () => {
  it("resolves every reference to an object and property", () => {
    const refs = collectReferencedProperties(
      makeConfig({
        fields: [{ object: "deals", property: "dealname", alias: "n" }],
        filters: { operator: "AND", rules: [{ field: "deals.amount", op: "gt", value: 1 }] },
      })
    );
    expect(refs).toEqual([
      { object: "deals", property: "dealname" },
      { object: "deals", property: "amount" },
    ]);
  });
});

describe("recipeSchemaWarnings", () => {
  it("parses a stored config and returns the drift messages", () => {
    const stored = makeConfig({ fields: [{ object: "deals", property: "gone", alias: "g" }] });
    const warnings = recipeSchemaWarnings(stored, SNAP);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('"gone"');
  });

  it("returns a single config-invalid warning instead of throwing on an unparseable config", () => {
    expect(() => recipeSchemaWarnings({ fields: "nope" }, SNAP)).not.toThrow();
    const warnings = recipeSchemaWarnings({ fields: "nope" }, SNAP);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/configuration is invalid/i);
    expect(recipeSchemaWarnings(null, SNAP)).toHaveLength(1);
  });

  it("returns no warnings with no snapshot, even for an unparseable config", () => {
    expect(recipeSchemaWarnings({ fields: "nope" }, null)).toEqual([]);
    const stored = makeConfig({ fields: [{ object: "deals", property: "gone", alias: "g" }] });
    expect(recipeSchemaWarnings(stored, null)).toEqual([]);
  });
});
