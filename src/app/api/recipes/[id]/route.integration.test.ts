import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import postgres from "postgres";
import { randomUUID } from "crypto";

/**
 * D-F9 regression proof: DELETE /api/recipes/:id must not 500 on the
 * recipe_runs foreign key.
 *
 * Every recipe run inserts a recipe_runs row, and the FK is ON DELETE no
 * action (drizzle/0000_awesome_captain_stacy.sql:698). The route deleted
 * recipe_results + recipes but never recipe_runs, so deleting any recipe that
 * had ever been run threw `violates foreign key constraint
 * "recipe_runs_recipe_id_recipes_id_fk"` → unhandled 500. This test creates a
 * recipe WITH a run row and a result row, invokes the DELETE handler, and
 * asserts 200 + all three tables cleared.
 */

const DATABASE_URL =
  process.env.DATABASE_URL ??
  "postgresql://revops:revops_dev_password@localhost:5433/revops";

process.env.DATABASE_URL = DATABASE_URL;

const client = postgres(DATABASE_URL, { max: 2 });

const ORG_ID = randomUUID();
const HUB_ID = `del-fk-test-${ORG_ID.slice(0, 8)}`;
let recipeId: string;

// Route auth goes through withTenant() (session/headers); mock it to return a
// tenant context for the test org so the handler runs against the real DB.
vi.mock("@/lib/auth/with-tenant", () => ({
  withTenant: vi.fn(async () => ({
    orgId: ORG_ID,
    userId: null,
    hubId: HUB_ID,
    role: "admin",
    ownerHubspotId: null,
  })),
}));

beforeAll(async () => {
  await client.unsafe("SELECT 1");

  await client.unsafe(
    `INSERT INTO organizations
       (id, name, hub_id, plan, access_token_encrypted, refresh_token_encrypted, token_expires_at)
     VALUES ($1, $2, $3, 'free', 'x', 'x', NOW() + INTERVAL '1 day')`,
    [ORG_ID, "Delete FK Test Org", HUB_ID]
  );

  const [recipe] = await client.unsafe(
    `INSERT INTO recipes (org_id, name, config)
     VALUES ($1, 'Recently Run Recipe', '{"baseObject":"deals","joins":[],"fields":[],"computedFields":[],"filters":{"operator":"AND","rules":[]},"groupBy":["deals.dealstage"],"orderBy":[],"aggregations":[{"field":"deals.hs_object_id","function":"COUNT","alias":"n"}],"having":null,"limit":null,"schedule":null,"changeAlertThreshold":null}'::jsonb)
     RETURNING id`,
    [ORG_ID]
  );
  recipeId = recipe.id;

  // The rows a real run leaves behind: a recipe_runs history row (the FK that
  // 500s) and a recipe_results dataset row.
  await client.unsafe(
    `INSERT INTO recipe_runs (org_id, recipe_id, status, started_at, completed_at, row_count)
     VALUES ($1, $2, 'success', NOW() - INTERVAL '5 minutes', NOW() - INTERVAL '4 minutes', 3)`,
    [ORG_ID, recipeId]
  );
  await client.unsafe(
    `INSERT INTO recipe_results (org_id, recipe_id, data, row_count, executed_at)
     VALUES ($1, $2, '[{"n":3}]'::jsonb, 1, NOW() - INTERVAL '4 minutes')`,
    [ORG_ID, recipeId]
  );
});

afterAll(async () => {
  await client.unsafe(`DELETE FROM audit_log WHERE org_id = $1`, [ORG_ID]);
  await client.unsafe(`DELETE FROM recipe_runs WHERE org_id = $1`, [ORG_ID]);
  await client.unsafe(`DELETE FROM recipe_results WHERE org_id = $1`, [ORG_ID]);
  await client.unsafe(`DELETE FROM recipes WHERE org_id = $1`, [ORG_ID]);
  await client.unsafe(`DELETE FROM organizations WHERE id = $1`, [ORG_ID]);
  await client.end();
});

describe("DELETE /api/recipes/:id — recipe with run history (D-F9)", () => {
  it("returns 200 and removes recipe + results + runs", async () => {
    const { DELETE } = await import("./route");

    const res = await DELETE(
      new Request(`http://localhost/api/recipes/${recipeId}`, {
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: recipeId }) }
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.deleted).toBe(true);

    const runs = await client.unsafe(
      `SELECT id FROM recipe_runs WHERE recipe_id = $1`,
      [recipeId]
    );
    expect(runs).toHaveLength(0);

    const results = await client.unsafe(
      `SELECT id FROM recipe_results WHERE recipe_id = $1`,
      [recipeId]
    );
    expect(results).toHaveLength(0);

    const recipes = await client.unsafe(
      `SELECT id FROM recipes WHERE id = $1`,
      [recipeId]
    );
    expect(recipes).toHaveLength(0);
  }, 30000);
});
