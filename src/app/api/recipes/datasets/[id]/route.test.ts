// @vitest-environment node
/**
 * GET /api/recipes/datasets/[id] ETag revalidation against Postgres.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run "src/app/api/recipes/datasets/[id]/route.test.ts"
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";

vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: vi.fn() }));
import { withTenant } from "@/lib/auth/with-tenant";
import { datasetEtag } from "@/lib/recipes/dataset-etag";

describe.skipIf(!hasTestDb)("the full dataset endpoint's ETag revalidation", () => {
  let t: TestDatabase;
  let appDb: typeof import("@/lib/db");
  let route: typeof import("./route");
  let orgA: string;
  let orgB: string;
  let recipeId: string;
  let datasetId: string;
  let otherOrgDatasetId: string;

  const get = (id: string, headers: Record<string, string> = {}) =>
    route.GET(new Request(`http://localhost/api/recipes/datasets/${id}`, { headers }), {
      params: Promise.resolve({ id }),
    });

  beforeAll(async () => {
    t = await createTestDatabase("revops_ds_etag");
    appDb = await bindAppDb(t.url);
    route = await import("./route");
    orgA = await seedOrg(t.sql, { name: "A" });
    orgB = await seedOrg(t.sql, { name: "B" });
    const userA = await seedUser(t.sql, orgA);
    vi.mocked(withTenant).mockResolvedValue({ orgId: orgA, userId: userA, hubId: "h", role: "viewer", ownerHubspotId: null });
    const [r] = await t.sql<{ id: string }[]>`
      INSERT INTO recipes (org_id, name, config, last_run_status) VALUES (${orgA}, 'Open pipeline', '{}'::jsonb, 'success') RETURNING id`;
    recipeId = r.id;
    const [d] = await t.sql<{ id: string }[]>`
      INSERT INTO recipe_results (org_id, recipe_id, data, row_count)
      VALUES (${orgA}, ${recipeId}, ${t.sql.json([{ dealname: "Acme", amount: 100 }, { dealname: "Globex", amount: 250 }])}, 2)
      RETURNING id`;
    datasetId = d.id;
    const [rb] = await t.sql<{ id: string }[]>`
      INSERT INTO recipes (org_id, name, config) VALUES (${orgB}, 'Other org', '{}'::jsonb) RETURNING id`;
    const [db2] = await t.sql<{ id: string }[]>`
      INSERT INTO recipe_results (org_id, recipe_id, data, row_count) VALUES (${orgB}, ${rb.id}, '[{"secret":1}]'::jsonb, 1) RETURNING id`;
    otherOrgDatasetId = db2.id;
  }, 120_000);

  afterAll(async () => {
    await appDb?.client?.end?.({ timeout: 5 }).catch(() => {});
    await t?.drop();
  });

  it("returns the payload with a weak ETag and Cache-Control: private, no-cache", async () => {
    const res = await get(datasetId);
    expect(res.status).toBe(200);
    expect(res.headers.get("etag")).toMatch(/^W\/"[0-9a-f]{40}"$/);
    expect(res.headers.get("cache-control")).toBe("private, no-cache");
    const body = (await res.json()) as { dataset: { data: unknown[]; rowCount: number } };
    expect(body.dataset.rowCount).toBe(2);
    expect(body.dataset.data).toHaveLength(2);
  });

  it("answers a matching If-None-Match with 304, an empty body and the same ETag", async () => {
    const etag = (await get(datasetId)).headers.get("etag")!;
    const res = await get(datasetId, { "if-none-match": etag });
    expect(res.status).toBe(304);
    expect(await res.text()).toBe("");
    expect(res.headers.get("etag")).toBe(etag);
    expect(res.headers.get("cache-control")).toBe("private, no-cache");
  });

  it("serves the 304 from one select that never reads the data column", async () => {
    const etag = (await get(datasetId)).headers.get("etag")!;
    const select = vi.spyOn(appDb.db, "select");
    try {
      const res = await get(datasetId, { "if-none-match": etag });
      expect(res.status).toBe(304);
      expect(select).toHaveBeenCalledTimes(1);
      expect(Object.keys(select.mock.calls[0][0] as object)).not.toContain("data");
    } finally {
      select.mockRestore();
    }
  });

  it("answers a non-matching If-None-Match with 200 and the current ETag", async () => {
    const etag = (await get(datasetId)).headers.get("etag")!;
    const res = await get(datasetId, { "if-none-match": 'W/"stale"' });
    expect(res.status).toBe(200);
    expect(res.headers.get("etag")).toBe(etag);
    expect(((await res.json()) as { dataset: { data: unknown[] } }).dataset.data).toHaveLength(2);
  });

  it("issues a new ETag once the dataset is rewritten, so the old tag gets the new rows", async () => {
    const before = (await get(datasetId)).headers.get("etag")!;
    await t.sql`
      UPDATE recipe_results SET data = '[{"dealname":"Initech","amount":5}]'::jsonb, row_count = 1,
        executed_at = executed_at + interval '1 minute', updated_at = updated_at + interval '1 minute'
      WHERE id = ${datasetId}`;
    const res = await get(datasetId, { "if-none-match": before });
    expect(res.status).toBe(200);
    expect(res.headers.get("etag")).not.toBe(before);
    expect(((await res.json()) as { dataset: { rowCount: number } }).dataset.rowCount).toBe(1);
  });

  it("issues a new ETag when only the recipe's last run fails, so the failure banner is not replayed from cache", async () => {
    const before = (await get(datasetId)).headers.get("etag")!;
    await t.sql`UPDATE recipes SET last_run_status = 'error', last_run_error = 'statement timeout' WHERE id = ${recipeId}`;
    const res = await get(datasetId, { "if-none-match": before });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { dataset: { lastRunStatus: string; lastRunError: string } };
    expect(body.dataset.lastRunStatus).toBe("error");
    expect(body.dataset.lastRunError).toBe("statement timeout");
    await t.sql`UPDATE recipes SET last_run_status = 'success', last_run_error = NULL WHERE id = ${recipeId}`;
  });

  it("keeps the dataset_deleted 404 shape for a missing id, even with If-None-Match: *", async () => {
    const res = await get("00000000-0000-0000-0000-000000000000", { "if-none-match": "*" });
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

  it("returns 404 with no ETag for another org's dataset even when If-None-Match carries its real tag or *", async () => {
    const [row] = await t.sql<
      {
        id: string;
        updated_at: string;
        executed_at: string;
        row_count: number;
        truncated: boolean;
        name: string;
        last_run_status: string | null;
        last_run_error: string | null;
      }[]
    >`
      SELECT rr.id, rr.updated_at::text AS updated_at, rr.executed_at::text AS executed_at, rr.row_count,
        rr.truncated, r.name, r.last_run_status, r.last_run_error
      FROM recipe_results rr JOIN recipes r ON r.id = rr.recipe_id
      WHERE rr.id = ${otherOrgDatasetId}`;
    // timestamp without time zone is read as UTC, the way drizzle's date mode does.
    const realTag = datasetEtag({
      id: row.id,
      updatedAt: new Date(`${row.updated_at}+0000`),
      executedAt: new Date(`${row.executed_at}+0000`),
      rowCount: row.row_count,
      truncated: row.truncated,
      recipeName: row.name,
      lastRunStatus: row.last_run_status,
      lastRunError: row.last_run_error,
    });

    vi.mocked(withTenant).mockResolvedValueOnce({ orgId: orgB, userId: "u", hubId: "h", role: "viewer", ownerHubspotId: null });
    expect((await get(otherOrgDatasetId, { "if-none-match": realTag })).status).toBe(304);

    for (const ifNoneMatch of [realTag, "*"]) {
      const res = await get(otherOrgDatasetId, { "if-none-match": ifNoneMatch });
      expect(res.status).toBe(404);
      expect(res.headers.get("etag")).toBeNull();
      expect(((await res.json()) as { error: string }).error).toBe("dataset_deleted");
    }
  });
});
