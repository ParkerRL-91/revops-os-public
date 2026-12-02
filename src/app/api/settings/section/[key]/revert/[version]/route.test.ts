import { describe, it, expect, vi, beforeEach } from "vitest";

const withTenantMock = vi.fn();
const findFirstMock = vi.fn();
const updateMock = vi.fn();
const logAuditEventMock = vi.fn();
const insertMock = vi.fn();
const selectMock = vi.fn();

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

const { POST } = await import("./route");

const adminCtx = {
  orgId: "org-1",
  userId: "user-1",
  hubId: "hub-1",
  role: "admin" as const,
  ownerHubspotId: null,
};

function versionParams(key: string, version: string) {
  return { params: Promise.resolve({ key, version }) };
}

// getConfigRevision (a select().from().where().limit() chain, no orderBy)
function mockRevisionLookup(row: unknown) {
  selectMock.mockReturnValueOnce({
    from: () => ({
      where: () => ({
        limit: vi.fn().mockResolvedValue(row ? [row] : []),
      }),
    }),
  });
}

// getNextRevisionVersion (a select().from().where().orderBy().limit() chain)
function mockNextVersionLookup(rows: unknown[]) {
  selectMock.mockReturnValueOnce({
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
  findFirstMock.mockReset();
  updateMock.mockReset();
  logAuditEventMock.mockReset();
  insertMock.mockReset();
  insertMock.mockReturnValue({ values: vi.fn().mockResolvedValue(undefined) });
  selectMock.mockReset();
});

describe("POST /api/settings/section/[key]/revert/[version]", () => {
  it("404s on an unregistered section key before auth is checked", async () => {
    const req = new Request("http://localhost/x", { method: "POST" });
    const res = await POST(req as never, versionParams("not_a_real_section", "1"));
    expect(res.status).toBe(404);
    expect(withTenantMock).not.toHaveBeenCalled();
  });

  it("rejects a non-integer version", async () => {
    withTenantMock.mockResolvedValue(adminCtx);
    const req = new Request("http://localhost/x", { method: "POST" });
    const res = await POST(req as never, versionParams("arrConfig", "not-a-number"));
    expect(res.status).toBe(400);
  });

  it("rejects non-admin callers for an adminOnly section", async () => {
    withTenantMock.mockResolvedValue({ ...adminCtx, role: "manager" as const });
    const req = new Request("http://localhost/x", { method: "POST" });
    const res = await POST(req as never, versionParams("arrConfig", "1"));
    expect(res.status).toBe(403);
  });

  it("404s when the requested revision doesn't exist", async () => {
    withTenantMock.mockResolvedValue(adminCtx);
    mockRevisionLookup(undefined);

    const req = new Request("http://localhost/x", { method: "POST" });
    const res = await POST(req as never, versionParams("arrConfig", "7"));
    expect(res.status).toBe(404);
  });

  it("restores a prior revision's config, writes a NEW revision, and audits the revert", async () => {
    withTenantMock.mockResolvedValue(adminCtx);

    const priorConfig = {
      includedPipelines: ["default"],
      includedDealTypes: [],
      methodology: "hs_arr",
      inferMultiYearTerms: true,
      termInferenceThreshold: 1,
      termCapMonths: 36,
      defaultTermMonths: 12,
      effectiveStartBasis: "close_date",
      renewingSoonDays: 90,
    };
    mockRevisionLookup({ id: "rev-1", version: 1, actorUserId: "user-1", createdAt: new Date(), config: priorConfig });

    findFirstMock.mockResolvedValue({
      orgConfig: { arrConfig: { methodology: "net_amount" } },
    });

    const whereMock = vi.fn().mockResolvedValue(undefined);
    const setMock = vi.fn().mockReturnValue({ where: whereMock });
    updateMock.mockReturnValue({ set: setMock });

    mockNextVersionLookup([{ version: 1 }]); // latest existing revision is v1 → revert becomes v2

    const req = new Request("http://localhost/x", { method: "POST" });
    const res = await POST(req as never, versionParams("arrConfig", "1"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.methodology).toBe("hs_arr");

    const setArg = setMock.mock.calls[0][0];
    expect(setArg.orgConfig.arrConfig.methodology).toBe("hs_arr");

    // Revert writes a NEW revision (v2), never overwriting the reverted-to row (v1).
    const valuesMock = insertMock.mock.results[0].value.values as ReturnType<typeof vi.fn>;
    expect(valuesMock).toHaveBeenCalledWith(
      expect.objectContaining({ version: 2, config: expect.objectContaining({ methodology: "hs_arr" }) })
    );

    expect(logAuditEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "settings.update",
        changes: expect.objectContaining({
          arrConfig: expect.objectContaining({
            before: expect.objectContaining({ methodology: "net_amount" }),
            after: expect.objectContaining({ methodology: "hs_arr" }),
          }),
        }),
      })
    );
  });

  it("rejects a revert whose stored revision fails current validation", async () => {
    withTenantMock.mockResolvedValue(adminCtx);
    mockRevisionLookup({
      id: "rev-1",
      version: 1,
      actorUserId: "user-1",
      createdAt: new Date(),
      config: { methodology: "not_a_real_methodology" },
    });
    findFirstMock.mockResolvedValue({ orgConfig: {} });

    const req = new Request("http://localhost/x", { method: "POST" });
    const res = await POST(req as never, versionParams("arrConfig", "1"));

    expect(res.status).toBe(400);
    expect(updateMock).not.toHaveBeenCalled();
  });
});
