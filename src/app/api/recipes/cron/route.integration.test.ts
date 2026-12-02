import { describe, it, expect, beforeAll, afterAll } from "vitest";
import postgres from "postgres";
import { randomUUID } from "crypto";

/**
 * End-to-end proof that recipe scheduling is now a LIVE feature.
 *
 * Before nothing ever set recipes.schedule_enabled / next_run_at, so
 * the cron endpoint's "due recipes" query matched nothing and computeNextRun()
 * was unreachable dead code. This test seeds a recipe with schedule_enabled=true
 * and next_run_at in the PAST against real fixture data, invokes the cron route's
 * GET handler directly (authenticated with a Bearer CRON_SECRET), and asserts the
 * full loop fires: a recipe_runs row is created, a recipe_results row is upserted,
 * and next_run_at is advanced into the future.
 *
 * Also proves the reaper: a run stuck in 'running' beyond the bound is marked
 * failed on the same invocation.
 */

const DATABASE_URL =
  process.env.DATABASE_URL ??
  "postgresql://revops:revops_dev_password@localhost:5433/revops";

process.env.DATABASE_URL = DATABASE_URL;
process.env.CRON_SECRET = "test-cron-secret-345";

const client = postgres(DATABASE_URL, { max: 3 });

const ORG_ID = randomUUID();
const HUB_ID = `cron-sched-test-${ORG_ID.slice(0, 8)}`;
let recipeId: string;
let stuckRunId: string;

// A simple, always-valid aggregation over the seeded deals.
const config = {
  baseObject: "deals",
  joins: [],
  fields: [],
  computedFields: [],
  filters: { operator: "AND", rules: [] },
  groupBy: ["deals.dealstage"],
  orderBy: [],
  aggregations: [{ field: "deals.hs_object_id", function: "COUNT", alias: "deal_count" }],
  having: null,
  limit: null,
  schedule: { cron: "0 8 * * *", enabled: true },
  changeAlertThreshold: null,
};

beforeAll(async () => {
  await client.unsafe("SELECT 1");

  await client.unsafe(
    `INSERT INTO organizations
       (id, name, hub_id, plan, access_token_encrypted, refresh_token_encrypted, token_expires_at)
     VALUES ($1, $2, $3, 'free', 'x', 'x', NOW() + INTERVAL '1 day')`,
    [ORG_ID, "Cron Schedule Test Org", HUB_ID]
  );

  await client.unsafe(
    `INSERT INTO crm_objects (org_id, object_type, hubspot_id, properties, associations)
     VALUES
       ($1, 'deals', 'cs-d1', '{"amount":"1000","dealstage":"appointmentscheduled"}'::jsonb, '{}'::jsonb),
       ($1, 'deals', 'cs-d2', '{"amount":"2000","dealstage":"appointmentscheduled"}'::jsonb, '{}'::jsonb)`,
    [ORG_ID]
  );

  // Recipe that is DUE: schedule_enabled=true, next_run_at one hour in the past.
  const [recipe] = await client.unsafe(
    `INSERT INTO recipes (org_id, name, config, schedule, schedule_enabled, next_run_at)
     VALUES ($1, 'Due Scheduled Recipe', $2::jsonb, '0 8 * * *', true, NOW() - INTERVAL '1 hour')
     RETURNING id`,
    [ORG_ID, JSON.stringify(config)]
  );
  recipeId = recipe.id;

  // A run stuck in 'running' well beyond the 35-minute reaper bound.
  const [stuck] = await client.unsafe(
    `INSERT INTO recipe_runs (org_id, recipe_id, status, started_at)
     VALUES ($1, $2, 'running', NOW() - INTERVAL '2 hours')
     RETURNING id`,
    [ORG_ID, recipeId]
  );
  stuckRunId = stuck.id;
});

afterAll(async () => {
  await client.unsafe(`DELETE FROM recipe_runs WHERE org_id = $1`, [ORG_ID]);
  await client.unsafe(`DELETE FROM recipe_results WHERE org_id = $1`, [ORG_ID]);
  await client.unsafe(`DELETE FROM recipes WHERE org_id = $1`, [ORG_ID]);
  await client.unsafe(`DELETE FROM crm_objects WHERE org_id = $1`, [ORG_ID]);
  await client.unsafe(`DELETE FROM organizations WHERE id = $1`, [ORG_ID]);
  await client.end();
});

describe("GET /api/recipes/cron — scheduling is live end-to-end", () => {
  it("executes a due recipe, creates a run, upserts a result, and advances next_run_at; reaps stuck runs", async () => {
    const { GET } = await import("./route");

    const before = new Date();
    const res = await GET(
      new Request("http://localhost/api/recipes/cron", {
        headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
      })
    );
    expect(res.status).toBe(200);
    const body = await res.json();

    // The due recipe was picked up and executed successfully.
    const executed = (body.results as { recipeId: string; status: string }[]).find(
      (r) => r.recipeId === recipeId
    );
    expect(executed).toBeDefined();
    expect(executed!.status).toBe("success");

    // A recipe_runs row was created for this invocation (status success).
    const successRuns = await client.unsafe(
      `SELECT id, status FROM recipe_runs WHERE recipe_id = $1 AND status = 'success'`,
      [recipeId]
    );
    expect(successRuns.length).toBeGreaterThanOrEqual(1);

    // A recipe_results dataset row was upserted.
    const resultRows = await client.unsafe(
      `SELECT id, row_count FROM recipe_results WHERE recipe_id = $1 AND org_id = $2`,
      [recipeId, ORG_ID]
    );
    expect(resultRows).toHaveLength(1);

    // next_run_at was advanced into the future (computeNextRun is now reachable).
    const recipeRows = await client.unsafe(
      `SELECT next_run_at, last_run_status FROM recipes WHERE id = $1`,
      [recipeId]
    );
    expect(recipeRows[0].last_run_status).toBe("success");
    expect(new Date(recipeRows[0].next_run_at).getTime()).toBeGreaterThan(before.getTime());

    // The reaper marked the stuck run as failed with the abandoned message.
    expect(body.reaped).toBeGreaterThanOrEqual(1);
    const stuckRow = await client.unsafe(
      `SELECT status, error, completed_at FROM recipe_runs WHERE id = $1`,
      [stuckRunId]
    );
    expect(stuckRow[0].status).toBe("error");
    expect(stuckRow[0].error).toContain("run abandoned");
    expect(stuckRow[0].completed_at).not.toBeNull();
  }, 30000);
});
