import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

// The validate route dry-runs (executes) a config, so raw SQL is
// admin-only here as well as on save and run, and the generated SQL preview
// is returned to admins only.

const withTenant = vi.fn();
const dryRunRecipe = vi.fn();
const loadOrgSchemaSnapshot = vi.fn();

vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: () => withTenant() }));
vi.mock("@/lib/db", () => ({ client: {} }));
vi.mock("@/lib/recipes/engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/recipes/engine")>()),
  dryRunRecipe: (...args: unknown[]) => dryRunRecipe(...args),
}));
vi.mock("@/lib/recipes/org-schema-snapshot", () => ({
  loadOrgSchemaSnapshot: (...args: unknown[]) => loadOrgSchemaSnapshot(...args),
}));

const { POST } = await import("./route");

const RAW = {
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
  rawSql: "SELECT properties FROM crm_objects",
};

const BUILDER = {
  ...RAW,
  sqlMode: false,
  rawSql: undefined,
  baseObject: "deals",
  fields: [{ object: "deals", property: "dealname", alias: "n" }],
};

function post(config: unknown) {
  return POST(new Request("http://test/api/recipes/validate", { method: "POST", body: JSON.stringify({ config }) }));
}

function asRole(role: string, userId = "user-1") {
  withTenant.mockResolvedValue({ orgId: "org-1", userId, hubId: "1", role, ownerHubspotId: null });
}

beforeEach(() => {
  withTenant.mockReset();
  dryRunRecipe.mockReset();
  loadOrgSchemaSnapshot.mockReset();
  loadOrgSchemaSnapshot.mockResolvedValue(null);
  dryRunRecipe.mockResolvedValue({ valid: true, errors: [], warnings: [], rowPreview: 3, sqlPreview: "SELECT ..." });
});

describe("POST /api/recipes/validate — raw SQL role matrix", () => {
  for (const [label, role, userId] of [
    ["viewer", "viewer", "user-1"],
    ["manager", "manager", "user-1"],
    ["API key", "viewer", "api-key-1"],
  ] as const) {
    it(`${label}: 403 and the query is never executed`, async () => {
      asRole(role, userId);
      const res = await post(RAW);
      expect(res.status).toBe(403);
      expect(dryRunRecipe).not.toHaveBeenCalled();
    });
  }

  it("admin: the raw SQL dry-run runs and returns the SQL preview", async () => {
    asRole("admin");
    const res = await post(RAW);
    expect(res.status).toBe(200);
    expect(dryRunRecipe).toHaveBeenCalledOnce();
    expect((await res.json()).sqlPreview).toBe("SELECT ...");
  });

  it("the dry run receives the org's current schema snapshot", async () => {
    const SNAPSHOT = { properties: { deals: [{ name: "dealname" }] } };
    loadOrgSchemaSnapshot.mockResolvedValue(SNAPSHOT);
    asRole("manager");
    const res = await post(BUILDER);
    expect(res.status).toBe(200);
    expect(loadOrgSchemaSnapshot).toHaveBeenCalledWith("org-1");
    expect(dryRunRecipe).toHaveBeenCalledWith(
      expect.anything(),
      "org-1",
      expect.anything(),
      expect.objectContaining({ schemaSnapshot: SNAPSHOT }),
    );
  });

  it("non-admins validating a builder recipe get the verdict without the SQL preview", async () => {
    asRole("manager");
    const res = await post(BUILDER);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.rowPreview).toBe(3);
    expect(body).not.toHaveProperty("sqlPreview");
  });

  it("sample rows and the truncation flag reach non-admins; only the SQL stays admin-only", async () => {
    dryRunRecipe.mockResolvedValue({
      valid: true, errors: [], warnings: [], rowPreview: 25, sqlPreview: "SELECT ...",
      sampleRows: [{ n: "a" }], sampleTruncated: true,
    });
    asRole("manager");
    const body = await (await post(BUILDER)).json();
    expect(body.sampleRows).toEqual([{ n: "a" }]);
    expect(body.sampleTruncated).toBe(true);
    expect(body).not.toHaveProperty("sqlPreview");
  });

  it("an unauthenticated request is rejected before anything else", async () => {
    withTenant.mockResolvedValue(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
    expect((await post(RAW)).status).toBe(401);
  });
});
