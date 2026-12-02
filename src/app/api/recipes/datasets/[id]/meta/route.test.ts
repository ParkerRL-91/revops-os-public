// @vitest-environment node
/**
 * GET /api/recipes/datasets/[id]/meta against Postgres.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run "src/app/api/recipes/datasets/[id]/meta"
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";

vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: vi.fn() }));
import { withTenant } from "@/lib/auth/with-tenant";

type MetaBody = { dataset: Record<string, unknown> & { columns: string[] } };

describe.skipIf(!hasTestDb)("the dataset meta endpoint", () => {
  let t: TestDatabase;
  let appDb: typeof import("@/lib/db");
  let route: typeof import("./route");
  let orgA: string;
  let recipeId: string;
  let datasetId: string;
  let emptyDatasetId: string;
  let otherOrgDatasetId: string;

  const get = (id: string) =>
    route.GET(new Request(`http://localhost/api/recipes/datasets/${id}/meta`), {
      params: Promise.resolve({ id }),
    });

  beforeAll(async () => {
    t = await createTestDatabase("revops_ds_meta");
    appDb = await bindAppDb(t.url);
    route = await import("./route");
    orgA = await seedOrg(t.sql, { name: "A" });
    const orgB = await seedOrg(t.sql, { name: "B" });
    const userA = await seedUser(t.sql, orgA);
    vi.mocked(withTenant).mockResolvedValue({ orgId: orgA, userId: userA, hubId: "h", role: "viewer", ownerHubspotId: null });
    const [r] = await t.sql<{ id: string }[]>`
      INSERT INTO recipes (org_id, name, config, last_run_status, last_run_error)
      VALUES (${orgA}, 'Open pipeline', '{}'::jsonb, 'error', 'statement timeout') RETURNING id`;
    recipeId = r.id;
    const [d] = await t.sql<{ id: string }[]>`
      INSERT INTO recipe_results (org_id, recipe_id, data, row_count, truncated)
      VALUES (${orgA}, ${recipeId},
        ${t.sql.json([{ dealname: "Acme", amount: 100, stage: "won" }, { dealname: "Globex", amount: 250, stage: "open" }])},
        2, true)
      RETURNING id`;
    datasetId = d.id;
    const [r2] = await t.sql<{ id: string }[]>`
      INSERT INTO recipes (org_id, name, config) VALUES (${orgA}, 'Nothing yet', '{}'::jsonb) RETURNING id`;
    const [e] = await t.sql<{ id: string }[]>`
      INSERT INTO recipe_results (org_id, recipe_id, data, row_count) VALUES (${orgA}, ${r2.id}, '[]'::jsonb, 0) RETURNING id`;
    emptyDatasetId = e.id;
    const [rb] = await t.sql<{ id: string }[]>`
      INSERT INTO recipes (org_id, name, config) VALUES (${orgB}, 'Other org', '{}'::jsonb) RETURNING id`;
    const [ob] = await t.sql<{ id: string }[]>`
      INSERT INTO recipe_results (org_id, recipe_id, data, row_count) VALUES (${orgB}, ${rb.id}, '[{"secret":1}]'::jsonb, 1) RETURNING id`;
    otherOrgDatasetId = ob.id;
  }, 120_000);

  afterAll(async () => {
    await appDb?.client?.end?.({ timeout: 5 }).catch(() => {});
    await t?.drop();
  });

  it("returns metadata and the first row's column names, and never the rows", async () => {
    const res = await get(datasetId);
    expect(res.status).toBe(200);
    const body = (await res.json()) as MetaBody;
    expect(body.dataset).not.toHaveProperty("data");
    expect(JSON.stringify(body)).not.toContain("Acme");
    expect(body.dataset).toMatchObject({
      id: datasetId,
      recipeId,
      recipeName: "Open pipeline",
      rowCount: 2,
      truncated: true,
      lastRunStatus: "error",
      lastRunError: "statement timeout",
    });
    expect(typeof body.dataset.executedAt).toBe("string");
    expect([...body.dataset.columns].sort()).toEqual(["amount", "dealname", "stage"]);
  });

  it("lists columns in the same order the full payload's first row has them", async () => {
    const [{ data }] = await t.sql<{ data: Record<string, unknown>[] }[]>`
      SELECT data FROM recipe_results WHERE id = ${datasetId}`;
    const body = (await (await get(datasetId)).json()) as MetaBody;
    expect(body.dataset.columns).toEqual(Object.keys(data[0]));
  });

  it("returns columns: [] for a dataset with zero rows", async () => {
    const res = await get(emptyDatasetId);
    expect(res.status).toBe(200);
    const body = (await res.json()) as MetaBody;
    expect(body.dataset.columns).toEqual([]);
    expect(body.dataset.rowCount).toBe(0);
  });

  it("returns columns: [] when the first row is not an object", async () => {
    const seeded: string[] = [];
    try {
      for (const [name, data, rowCount] of [
        ["Scalars", '["scalar", 2]', 2],
        ["Nested arrays", "[[1,2]]", 1],
      ] as const) {
        const [r] = await t.sql<{ id: string }[]>`
          INSERT INTO recipes (org_id, name, config) VALUES (${orgA}, ${name}, '{}'::jsonb) RETURNING id`;
        seeded.push(r.id);
        const [d] = await t.sql<{ id: string }[]>`
          INSERT INTO recipe_results (org_id, recipe_id, data, row_count)
          VALUES (${orgA}, ${r.id}, ${data}::jsonb, ${rowCount}) RETURNING id`;
        const res = await get(d.id);
        expect(res.status).toBe(200);
        const body = (await res.json()) as MetaBody;
        expect(body.dataset).not.toHaveProperty("data");
        expect(body.dataset.columns).toEqual([]);
        expect(body.dataset.rowCount).toBe(rowCount);
      }
    } finally {
      for (const id of seeded) {
        await t.sql`DELETE FROM recipe_results WHERE recipe_id = ${id}`;
        await t.sql`DELETE FROM recipes WHERE id = ${id}`;
      }
    }
  });

  it("returns the dataset_deleted 404 shape for a missing id", async () => {
    const res = await get("00000000-0000-0000-0000-000000000000");
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: string; message: string };
    expect(body.error).toBe("dataset_deleted");
    expect(body.message).toMatch(/no longer exists/);
  });

  it("returns 404 for another org's dataset", async () => {
    const res = await get(otherOrgDatasetId);
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: string }).error).toBe("dataset_deleted");
  });
});
