import { describe, it, expect, vi, beforeEach } from "vitest";

const withTenantMock = vi.fn();
const selectMock = vi.fn();

vi.mock("@/lib/auth/with-tenant", () => ({
  withTenant: withTenantMock,
}));

vi.mock("@/lib/db", () => ({
  db: {
    select: selectMock,
  },
  schema: {
    orgConfigRevisions: {
      id: "id",
      orgId: "org_id",
      sectionKey: "section_key",
      config: "config",
      version: "version",
      actorUserId: "actor_user_id",
      createdAt: "created_at",
      _name: "org_config_revisions",
    },
  },
}));

const { GET } = await import("./route");

const adminCtx = {
  orgId: "org-1",
  userId: "user-1",
  hubId: "hub-1",
  role: "admin" as const,
  ownerHubspotId: null,
};

function keyParams(key: string) {
  return { params: Promise.resolve({ key }) };
}

function mockRevisionRows(rows: unknown[]) {
  selectMock.mockReturnValue({
    from: () => ({
      where: () => ({
        orderBy: () => ({
          limit: vi.fn().mockResolvedValue(rows),
        }),
      }),
    }),
  });
}

beforeEach(() => {
  withTenantMock.mockReset();
  selectMock.mockReset();
});

describe("GET /api/settings/section/[key]/revisions", () => {
  it("404s on an unregistered section key before auth is checked", async () => {
    const req = new Request("http://localhost/api/settings/section/not_a_real_section/revisions");
    const res = await GET(req as never, keyParams("not_a_real_section"));
    expect(res.status).toBe(404);
    expect(withTenantMock).not.toHaveBeenCalled();
  });

  it("rejects non-admin callers for an adminOnly section", async () => {
    withTenantMock.mockResolvedValue({ ...adminCtx, role: "manager" as const });

    const req = new Request("http://localhost/api/settings/section/arrConfig/revisions");
    const res = await GET(req as never, keyParams("arrConfig"));

    expect(res.status).toBe(403);
    expect(selectMock).not.toHaveBeenCalled();
  });

  it("allows a non-admin caller for a non-adminOnly section", async () => {
    withTenantMock.mockResolvedValue({ ...adminCtx, role: "manager" as const });
    mockRevisionRows([]);

    const req = new Request("http://localhost/api/settings/section/dataQuality/revisions");
    const res = await GET(req as never, keyParams("dataQuality"));

    expect(res.status).toBe(200);
  });

  it("returns revisions most-recent-first as provided by listConfigRevisions", async () => {
    withTenantMock.mockResolvedValue(adminCtx);
    const rows = [
      { id: "rev-2", version: 2, actorUserId: "user-1", createdAt: new Date("2026-07-02") },
      { id: "rev-1", version: 1, actorUserId: "user-1", createdAt: new Date("2026-07-01") },
    ];
    mockRevisionRows(rows);

    const req = new Request("http://localhost/api/settings/section/arrConfig/revisions");
    const res = await GET(req as never, keyParams("arrConfig"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.revisions).toHaveLength(2);
    expect(body.revisions[0].version).toBe(2);
  });
});
