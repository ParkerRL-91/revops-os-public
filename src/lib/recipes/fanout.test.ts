import { describe, it, expect, beforeAll, afterAll } from "vitest";
import postgres from "postgres";
import { randomUUID } from "crypto";
import { buildRecipeQuery } from "./engine";
import type { RecipeConfig } from "@/types";

/**
 * Integration test for join fan-out dedup, run against the
 * real dev Postgres. A pure unit test cannot prove the fan-out fix: the bug is
 * a runtime double-count that only surfaces when the JSONB association join
 * actually fans one deal row into N rows. This inserts one deal associated to
 * two companies that share the same industry and asserts the industry-grouped
 * SUM of deal amount equals the deal amount ONCE (1000), not twice (2000).
 *
 * Fixture rows are org-scoped and deleted in afterAll.
 */

const DATABASE_URL =
  process.env.DATABASE_URL ??
  "postgresql://revops:revops_dev_password@localhost:5433/revops";

const client = postgres(DATABASE_URL, { max: 3 });

// A dedicated throwaway org so cleanup is a single org-scoped delete.
const ORG_ID = randomUUID();
const HUB_ID = `fanout-test-${ORG_ID.slice(0, 8)}`;

beforeAll(async () => {
  await client.unsafe("SELECT 1");

  // Org row (crm_objects.org_id FKs organizations.id).
  await client.unsafe(
    `INSERT INTO organizations
       (id, name, hub_id, plan, access_token_encrypted, refresh_token_encrypted, token_expires_at)
     VALUES ($1, $2, $3, 'free', 'x', 'x', NOW() + INTERVAL '1 day')`,
    [ORG_ID, "Fanout Test Org", HUB_ID]
  );

  // Two companies in the SAME industry.
  await client.unsafe(
    `INSERT INTO crm_objects (org_id, object_type, hubspot_id, properties, associations)
     VALUES
       ($1, 'companies', 'c1', '{"industry":"Manufacturing"}'::jsonb, '{}'::jsonb),
       ($1, 'companies', 'c2', '{"industry":"Manufacturing"}'::jsonb, '{}'::jsonb)`,
    [ORG_ID]
  );

  // One deal (amount 1000) associated to BOTH companies.
  await client.unsafe(
    `INSERT INTO crm_objects (org_id, object_type, hubspot_id, properties, associations)
     VALUES ($1, 'deals', 'd1', '{"amount":"1000","dealstage":"appointmentscheduled"}'::jsonb,
             '{"companies":["c1","c2"]}'::jsonb)`,
    [ORG_ID]
  );
});

afterAll(async () => {
  await client.unsafe(`DELETE FROM crm_objects WHERE org_id = $1`, [ORG_ID]);
  await client.unsafe(`DELETE FROM organizations WHERE id = $1`, [ORG_ID]);
  await client.end();
});

describe("recipe join fan-out (real DB)", () => {
  const config: RecipeConfig = {
    baseObject: "deals",
    joins: [{ object: "companies", via: "associations", joinType: "LEFT" }],
    fields: [],
    computedFields: [],
    filters: { operator: "AND", rules: [] } as unknown as RecipeConfig["filters"],
    groupBy: ["companies.industry"],
    orderBy: [],
    aggregations: [
      { field: "deals.amount", function: "SUM", alias: "total_amount" },
      { field: "deals.hs_object_id", function: "COUNT", alias: "deal_count" },
    ],
    having: null,
    limit: null,
    schedule: null,
    changeAlertThreshold: null,
  };

  it("SUM(deal amount) grouped by company industry counts the deal ONCE (1000), not fanned out (2000)", async () => {
    const { sql, params } = buildRecipeQuery(config, ORG_ID);
    const rows = await client.unsafe(
      sql,
      params as (string | number | boolean | null)[]
    );

    const manufacturing = rows.find(
      (r) => (r as { industry?: string }).industry === "Manufacturing"
    ) as { total_amount: string; deal_count: string } | undefined;

    expect(manufacturing).toBeDefined();
    expect(Number(manufacturing!.total_amount)).toBe(1000);
    // The single deal is counted once in its group, not once per joined company.
    expect(Number(manufacturing!.deal_count)).toBe(1);
  });
});
