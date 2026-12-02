import { describe, it, expect, vi, beforeEach } from "vitest";

const withTenantMock = vi.fn();

vi.mock("@/lib/auth/with-tenant", () => ({
  withTenant: withTenantMock,
}));

vi.mock("@/lib/db", () => ({
  db: { query: { organizations: { findFirst: vi.fn() } } },
  schema: { organizations: { id: "id", _name: "organizations" } },
}));

const { GET } = await import("./route");

const viewerCtx = { orgId: "org-1", userId: "user-1", hubId: "hub-1", role: "viewer" as const, ownerHubspotId: null };

function keyParams(key: string) {
  return { params: Promise.resolve({ key }) };
}

beforeEach(() => {
  withTenantMock.mockReset();
});

describe("GET /api/settings/section/[key]/schema", () => {
  it("404s on an unregistered section key", async () => {
    const req = new Request("http://localhost/api/settings/section/not_a_real_section/schema");
    const res = await GET(req as never, keyParams("not_a_real_section"));
    expect(res.status).toBe(404);
    expect(withTenantMock).not.toHaveBeenCalled();
  });

  it("describes arrConfig as an object section with named fields, isWholeSectionField false", async () => {
    withTenantMock.mockResolvedValue(viewerCtx);
    const req = new Request("http://localhost/api/settings/section/arrConfig/schema");
    const res = await GET(req as never, keyParams("arrConfig"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.isWholeSectionField).toBe(false);
    const byKey = Object.fromEntries(body.fields.map((f: { key: string }) => [f.key, f]));
    expect(byKey.methodology.kind).toBe("enum");
  });

  it("describes features as a single whole-section record field", async () => {
    withTenantMock.mockResolvedValue(viewerCtx);
    const req = new Request("http://localhost/api/settings/section/features/schema");
    const res = await GET(req as never, keyParams("features"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.isWholeSectionField).toBe(true);
    expect(body.fields).toHaveLength(1);
    expect(body.fields[0].key).toBe("features");
    expect(body.fields[0].kind).toBe("record");
  });

  it("carries the section's registered uiHints through untouched", async () => {
    withTenantMock.mockResolvedValue(viewerCtx);
    const req = new Request("http://localhost/api/settings/section/features/schema");
    const res = await GET(req as never, keyParams("features"));
    const body = await res.json();

    expect(body.uiHints.title).toBe("Feature Flags");
  });
});
