import { describe, it, expect, vi, beforeEach } from "vitest";

const withTenantMock = vi.fn();
const findFirstMock = vi.fn();
const updateMock = vi.fn();
const logAuditEventMock = vi.fn();

vi.mock("@/lib/auth/with-tenant", () => ({
  withTenant: withTenantMock,
}));

vi.mock("@/lib/db", () => ({
  db: {
    query: {
      organizations: {
        findFirst: findFirstMock,
      },
    },
    update: updateMock,
  },
  schema: {
    organizations: { id: "id", _name: "organizations" },
  },
}));

vi.mock("@/lib/audit", () => ({
  logAuditEvent: logAuditEventMock,
  AUDIT_ACTIONS: { SETTINGS_UPDATE: "settings.update" },
}));

const { GET, PUT } = await import("./route");

const adminCtx = {
  orgId: "org-1",
  userId: "user-1",
  hubId: "hub-1",
  role: "admin" as const,
  ownerHubspotId: null,
};

beforeEach(() => {
  withTenantMock.mockReset();
  findFirstMock.mockReset();
  updateMock.mockReset();
  logAuditEventMock.mockReset();
});

describe("GET /api/settings/role-views", () => {
  it("reads roleViews from organizations.orgConfig, not a global app_config row", async () => {
    withTenantMock.mockResolvedValue(adminCtx);
    findFirstMock.mockResolvedValue({
      orgConfig: { roleViews: { rep: { hiddenPages: ["/custom"] } } },
    });

    const res = await GET();
    const body = await res.json();

    expect(findFirstMock).toHaveBeenCalled();
    expect(body.rep.hiddenPages).toEqual(["/custom"]);
    // Defaults still merged in for roles not overridden.
    expect(body.admin.hiddenPages).toEqual([]);
  });

  it("falls back to defaults when the org has no roleViews config yet", async () => {
    withTenantMock.mockResolvedValue(adminCtx);
    findFirstMock.mockResolvedValue({ orgConfig: {} });

    const res = await GET();
    const body = await res.json();

    expect(body.viewer.hiddenPages).toContain("/settings");
  });
});

describe("PUT /api/settings/role-views", () => {
  it("rejects non-admin callers", async () => {
    withTenantMock.mockResolvedValue({ ...adminCtx, role: "manager" as const });

    const request = new Request("http://localhost/api/settings/role-views", {
      method: "PUT",
      body: JSON.stringify({ rep: { hiddenPages: [] } }),
    });

    const res = await PUT(request);

    expect(res.status).toBe(403);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("persists into organizations.orgConfig.roleViews and writes an audit event", async () => {
    withTenantMock.mockResolvedValue(adminCtx);
    findFirstMock.mockResolvedValue({
      orgConfig: { arrConfig: { methodology: "hs_arr" } },
    });

    const whereMock = vi.fn().mockResolvedValue(undefined);
    const setMock = vi.fn().mockReturnValue({ where: whereMock });
    updateMock.mockReturnValue({ set: setMock });

    const request = new Request("http://localhost/api/settings/role-views", {
      method: "PUT",
      body: JSON.stringify({ rep: { hiddenPages: ["/only-this"] } }),
    });

    const res = await PUT(request);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.rep.hiddenPages).toEqual(["/only-this"]);

    // Existing orgConfig keys (e.g. arrConfig) must survive the update.
    const setArg = setMock.mock.calls[0][0];
    expect(setArg.orgConfig.arrConfig).toEqual({ methodology: "hs_arr" });
    expect(setArg.orgConfig.roleViews.rep.hiddenPages).toEqual(["/only-this"]);

    expect(logAuditEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        action: "settings.update",
        entityType: "role_views",
      })
    );
  });
});
