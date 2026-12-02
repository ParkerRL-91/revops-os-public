import { describe, it, expect, beforeAll, afterAll } from "vitest";
import postgres from "postgres";

/**
 * Regression test for computeHeadcountPlan's real SQL.
 *
 * The query joins forecast_staffing_plans → forecast_scenarios and filters on
 * `forecast_scenarios.org_id`, because forecast_staffing_plans has NO org_id
 * column (org isolation is transitive through the scenario). A prior version
 * filtered `WHERE org_id = $1` directly on forecast_staffing_plans, so
 * GET /api/forecast/headcount always 500'd with "column org_id does not exist".
 * The existing headcount.test.ts only covers the pure projection helpers, so
 * that query was never exercised. This test runs the real query against a real
 * Postgres so the org_id class can't regress, and asserts org isolation.
 */

const DATABASE_URL =
  process.env.DATABASE_URL ??
  "postgresql://revops:revops_dev_password@localhost:5433/revops";
process.env.DATABASE_URL = DATABASE_URL;

const sql = postgres(DATABASE_URL, { max: 1 });
const { computeHeadcountPlan } = await import("./headcount");

const orgA = "00000000-0000-4000-8000-0000000000b1";
const orgB = "00000000-0000-4000-8000-0000000000b2";
const scnA = "00000000-0000-4000-8000-0000000000b3";
const scnB = "00000000-0000-4000-8000-0000000000b4";

async function seed() {
  await cleanup();
  for (const [org, hub] of [[orgA, "hc-test-a"], [orgB, "hc-test-b"]] as const) {
    await sql`
      INSERT INTO organizations (id, name, hub_id, access_token_encrypted, refresh_token_encrypted, token_expires_at)
      VALUES (${org}, 'Headcount Test ' || ${hub}, ${hub}, 'enc', 'enc', now() + interval '1 hour')
      ON CONFLICT (id) DO NOTHING`;
  }
  await sql`
    INSERT INTO forecast_scenarios (id, org_id, name, status, is_baseline, created_at, updated_at)
    VALUES (${scnA}, ${orgA}, 'A', 'active', true, now(), now()),
           (${scnB}, ${orgB}, 'B', 'active', true, now(), now())`;
  // org A plans 3 AE hires; org B plans 5. totalPlannedHires sums every
  // headcount_by_month value regardless of the projection window, so it is a
  // date-independent proxy for "did the org filter work".
  await sql`
    INSERT INTO forecast_staffing_plans (scenario_id, role_key, segment_key, headcount_by_month)
    VALUES (${scnA}, 'ae', 'us', ${sql.json({ "2027-01": 3 })}),
           (${scnB}, 'ae', 'us', ${sql.json({ "2027-01": 5 })})`;
}

async function cleanup() {
  await sql`DELETE FROM forecast_staffing_plans WHERE scenario_id IN (${scnA}, ${scnB})`;
  await sql`DELETE FROM forecast_scenarios WHERE id IN (${scnA}, ${scnB})`;
  await sql`DELETE FROM organizations WHERE id IN (${orgA}, ${orgB})`;
}

describe("computeHeadcountPlan (real Postgres) — org_id join regression", () => {
  beforeAll(seed);
  afterAll(async () => {
    await cleanup();
    await sql.end();
  });

  it("runs without a 'column org_id does not exist' error and returns a 24-month projection", async () => {
    const result = await computeHeadcountPlan(orgA);
    expect(Array.isArray(result.months)).toBe(true);
    expect(result.months.length).toBe(24);
  });

  it("isolates by org through the scenario join (org A sees only its own staffing)", async () => {
    const a = await computeHeadcountPlan(orgA);
    const b = await computeHeadcountPlan(orgB);
    expect(a.summary.totalPlannedHires).toBe(3); // org A only — NOT 3 + 5
    expect(b.summary.totalPlannedHires).toBe(5); // org B only
  });

  it("filters by scenarioId when provided", async () => {
    const scoped = await computeHeadcountPlan(orgA, scnA);
    expect(scoped.summary.totalPlannedHires).toBe(3);
    // A scenario belonging to another org returns nothing for this org.
    const crossOrg = await computeHeadcountPlan(orgA, scnB);
    expect(crossOrg.summary.totalPlannedHires).toBe(0);
  });
});
