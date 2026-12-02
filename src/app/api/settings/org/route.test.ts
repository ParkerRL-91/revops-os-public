import { describe, it, expect, vi, beforeEach } from "vitest";

const withTenantMock = vi.fn();
const findFirstMock = vi.fn();
const updateMock = vi.fn();
const logAuditEventMock = vi.fn();
const insertMock = vi.fn();
const selectMock = vi.fn(() => ({
  from: () => ({
    where: () => ({
      orderBy: () => ({
        limit: vi.fn().mockResolvedValue([]),
      }),
    }),
  }),
}));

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
    select: selectMock,
    insert: insertMock,
  },
  schema: {
    organizations: { id: "id", _name: "organizations" },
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

vi.mock("@/lib/audit", () => ({
  logAuditEvent: logAuditEventMock,
  AUDIT_ACTIONS: { SETTINGS_UPDATE: "settings.update" },
}));

const { GET, PUT } = await import("./route");
const { DEFAULT_ORG_SETTINGS } = await import("@/lib/fiscal");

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
  insertMock.mockReset();
  insertMock.mockReturnValue({ values: vi.fn().mockResolvedValue(undefined) });
  selectMock.mockClear();
});

/**
 * Reference-migration guard: settings/org now delegates to the
 * generic settings/section/[key] handler. This pins the exact response
 * shape and side effects a caller saw before the migration.
 */
describe("GET /api/settings/org (reference migration onto the generic handler)", () => {
  it("returns DEFAULT_ORG_SETTINGS verbatim when unset", async () => {
    withTenantMock.mockResolvedValue(adminCtx);
    findFirstMock.mockResolvedValue({ orgConfig: {} });

    const res = await GET();
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual(DEFAULT_ORG_SETTINGS);
  });

  it("merges saved orgSettings under defaults", async () => {
    withTenantMock.mockResolvedValue(adminCtx);
    findFirstMock.mockResolvedValue({ orgConfig: { orgSettings: { fiscalYearStartMonth: 4 } } });

    const res = await GET();
    const body = await res.json();

    expect(body).toEqual({ ...DEFAULT_ORG_SETTINGS, fiscalYearStartMonth: 4 });
  });
});

describe("PUT /api/settings/org (reference migration onto the generic handler)", () => {
  it("rejects non-admin callers", async () => {
    withTenantMock.mockResolvedValue({ ...adminCtx, role: "manager" as const });

    const request = new Request("http://localhost/api/settings/org", {
      method: "PUT",
      body: JSON.stringify({ fiscalYearStartMonth: 4 }),
    });
    const res = await PUT(request as never);

    expect(res.status).toBe(403);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("rejects an invalid fiscalYearStartMonth", async () => {
    withTenantMock.mockResolvedValue(adminCtx);
    findFirstMock.mockResolvedValue({ orgConfig: {} });

    const request = new Request("http://localhost/api/settings/org", {
      method: "PUT",
      body: JSON.stringify({ fiscalYearStartMonth: 13 }),
    });
    const res = await PUT(request as never);

    expect(res.status).toBe(400);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("persists into organizations.orgConfig.orgSettings and audit-logs with entityType org_settings", async () => {
    withTenantMock.mockResolvedValue(adminCtx);
    findFirstMock.mockResolvedValue({ orgConfig: { arrConfig: { methodology: "hs_arr" } } });

    const whereMock = vi.fn().mockResolvedValue(undefined);
    const setMock = vi.fn().mockReturnValue({ where: whereMock });
    updateMock.mockReturnValue({ set: setMock });

    const request = new Request("http://localhost/api/settings/org", {
      method: "PUT",
      body: JSON.stringify({ fiscalYearStartMonth: 7, defaultCurrency: "EUR" }),
    });
    const res = await PUT(request as never);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({ ...DEFAULT_ORG_SETTINGS, fiscalYearStartMonth: 7, defaultCurrency: "EUR" });

    const setArg = setMock.mock.calls[0][0];
    expect(setArg.orgConfig.arrConfig).toEqual({ methodology: "hs_arr" });
    expect(setArg.orgConfig.orgSettings).toEqual(body);

    expect(logAuditEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        action: "settings.update",
        entityType: "org_settings",
      })
    );
  });
});
