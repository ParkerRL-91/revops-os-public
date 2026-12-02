import { describe, it, expect, vi, beforeEach } from "vitest";

const withTenantMock = vi.fn();
const findFirstMock = vi.fn();
const updateMock = vi.fn();
const logAuditEventMock = vi.fn();
const insertMock = vi.fn();

// Revision-version lookup (getNextRevisionVersion) runs a `db.select(...)`
// chain; default it to "no prior revisions" (version 1) unless a test cares.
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

beforeEach(() => {
  withTenantMock.mockReset();
  findFirstMock.mockReset();
  updateMock.mockReset();
  logAuditEventMock.mockReset();
  insertMock.mockReset();
  insertMock.mockReturnValue({ values: vi.fn().mockResolvedValue(undefined) });
  selectMock.mockClear();
});

describe("GET /api/settings/section/[key]", () => {
  it("404s on an unregistered section key", async () => {
    const req = new Request("http://localhost/api/settings/section/not_a_real_section");
    const res = await GET(req as never, keyParams("not_a_real_section"));
    expect(res.status).toBe(404);
  });

  it("returns registered defaults when the section is unset", async () => {
    withTenantMock.mockResolvedValue(adminCtx);
    findFirstMock.mockResolvedValue({ orgConfig: {} });

    const req = new Request("http://localhost/api/settings/section/arrConfig");
    const res = await GET(req as never, keyParams("arrConfig"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.methodology).toBe("hybrid");
  });
});

describe("PUT /api/settings/section/[key]", () => {
  it("404s on an unregistered section key before auth is even checked", async () => {
    const req = new Request("http://localhost/api/settings/section/not_a_real_section", {
      method: "PUT",
      body: JSON.stringify({}),
    });
    const res = await PUT(req as never, keyParams("not_a_real_section"));
    expect(res.status).toBe(404);
    expect(withTenantMock).not.toHaveBeenCalled();
  });

  it("rejects non-admin callers for an adminOnly section", async () => {
    withTenantMock.mockResolvedValue({ ...adminCtx, role: "manager" as const });

    const req = new Request("http://localhost/api/settings/section/arrConfig", {
      method: "PUT",
      body: JSON.stringify({ methodology: "hs_arr" }),
    });
    const res = await PUT(req as never, keyParams("arrConfig"));

    expect(res.status).toBe(403);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("allows a non-admin caller for a non-adminOnly section", async () => {
    withTenantMock.mockResolvedValue({ ...adminCtx, role: "manager" as const });
    findFirstMock.mockResolvedValue({ orgConfig: {} });
    const whereMock = vi.fn().mockResolvedValue(undefined);
    const setMock = vi.fn().mockReturnValue({ where: whereMock });
    updateMock.mockReturnValue({ set: setMock });

    const req = new Request("http://localhost/api/settings/section/dataQuality", {
      method: "PUT",
      body: JSON.stringify({ alertThreshold: 90 }),
    });
    const res = await PUT(req as never, keyParams("dataQuality"));

    expect(res.status).toBe(200);
  });

  // ─── Validation guard ───────────────────────────────────────────
  it("rejects invalid input with field-level errors and never reaches the DB write", async () => {
    withTenantMock.mockResolvedValue(adminCtx);
    findFirstMock.mockResolvedValue({ orgConfig: {} });

    const req = new Request("http://localhost/api/settings/section/arrConfig", {
      method: "PUT",
      body: JSON.stringify({ methodology: "not_a_real_methodology" }),
    });
    const res = await PUT(req as never, keyParams("arrConfig"));
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.fieldErrors).toBeTruthy();
    expect(body.fieldErrors.methodology).toBeTruthy();
    expect(updateMock).not.toHaveBeenCalled();
    expect(logAuditEventMock).not.toHaveBeenCalled();
  });

  it("rejects a non-object body", async () => {
    withTenantMock.mockResolvedValue(adminCtx);

    const req = new Request("http://localhost/api/settings/section/arrConfig", {
      method: "PUT",
      body: JSON.stringify("not-an-object"),
    });
    const res = await PUT(req as never, keyParams("arrConfig"));

    expect(res.status).toBe(400);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("rejects invalid JSON", async () => {
    withTenantMock.mockResolvedValue(adminCtx);

    const req = new Request("http://localhost/api/settings/section/arrConfig", {
      method: "PUT",
      body: "{not json",
    });
    const res = await PUT(req as never, keyParams("arrConfig"));

    expect(res.status).toBe(400);
    expect(updateMock).not.toHaveBeenCalled();
  });

  // ─── Audit guard ────────────────────────────────────────────────
  it("persists the merged section and fires a logAuditEvent with before/after and actor", async () => {
    withTenantMock.mockResolvedValue(adminCtx);
    findFirstMock.mockResolvedValue({ orgConfig: { roleViews: { rep: { hiddenPages: ["/x"] } } } });

    const whereMock = vi.fn().mockResolvedValue(undefined);
    const setMock = vi.fn().mockReturnValue({ where: whereMock });
    updateMock.mockReturnValue({ set: setMock });

    const req = new Request("http://localhost/api/settings/section/arrConfig", {
      method: "PUT",
      body: JSON.stringify({ methodology: "hs_arr" }),
    });
    const res = await PUT(req as never, keyParams("arrConfig"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.methodology).toBe("hs_arr");

    // Existing unrelated orgConfig keys survive the write.
    const setArg = setMock.mock.calls[0][0];
    expect(setArg.orgConfig.roleViews).toEqual({ rep: { hiddenPages: ["/x"] } });
    expect(setArg.orgConfig.arrConfig.methodology).toBe("hs_arr");

    // schemaVersion is stamped opportunistically on every write.
    expect(setArg.orgConfig._meta.schemaVersion).toBe(1);

    // an immutable revision row is written alongside the audit log.
    expect(insertMock).toHaveBeenCalledTimes(1);
    const valuesMock = insertMock.mock.results[0].value.values as ReturnType<typeof vi.fn>;
    expect(valuesMock).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        sectionKey: "arrConfig",
        version: 1,
        actorUserId: "user-1",
        config: expect.objectContaining({ methodology: "hs_arr" }),
      })
    );

    expect(logAuditEventMock).toHaveBeenCalledTimes(1);
    expect(logAuditEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        userId: "user-1",
        action: "settings.update",
        entityType: "arrConfig",
        entityId: "org-1",
        changes: expect.objectContaining({
          arrConfig: expect.objectContaining({
            before: expect.objectContaining({ methodology: "hybrid" }),
            after: expect.objectContaining({ methodology: "hs_arr" }),
          }),
        }),
      })
    );
  });

  it("uses the registered auditEntityType override instead of the raw key", async () => {
    withTenantMock.mockResolvedValue(adminCtx);
    findFirstMock.mockResolvedValue({ orgConfig: {} });

    const whereMock = vi.fn().mockResolvedValue(undefined);
    const setMock = vi.fn().mockReturnValue({ where: whereMock });
    updateMock.mockReturnValue({ set: setMock });

    const req = new Request("http://localhost/api/settings/section/orgSettings", {
      method: "PUT",
      body: JSON.stringify({ defaultCurrency: "EUR" }),
    });
    await PUT(req as never, keyParams("orgSettings"));

    expect(logAuditEventMock).toHaveBeenCalledWith(
      expect.objectContaining({ entityType: "org_settings" })
    );
  });

  it("writes a flat section (notificationTransport) into top-level orgConfig keys", async () => {
    withTenantMock.mockResolvedValue(adminCtx);
    findFirstMock.mockResolvedValue({ orgConfig: { arrConfig: { methodology: "hs_arr" } } });

    const whereMock = vi.fn().mockResolvedValue(undefined);
    const setMock = vi.fn().mockReturnValue({ where: whereMock });
    updateMock.mockReturnValue({ set: setMock });

    const req = new Request("http://localhost/api/settings/section/notificationTransport", {
      method: "PUT",
      body: JSON.stringify({ slackWebhookUrl: "https://hooks.slack.com/abc" }),
    });
    const res = await PUT(req as never, keyParams("notificationTransport"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.slackWebhookUrl).toBe("https://hooks.slack.com/abc");

    const setArg = setMock.mock.calls[0][0];
    expect(setArg.orgConfig.notificationTransport).toBeUndefined();
    expect(setArg.orgConfig.slackWebhookUrl).toBe("https://hooks.slack.com/abc");
    expect(setArg.orgConfig.arrConfig).toEqual({ methodology: "hs_arr" });
  });
});
