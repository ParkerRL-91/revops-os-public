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
    query: { organizations: { findFirst: findFirstMock } },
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
const { CURRENT_EXPORT_FORMAT_VERSION } = await import("@/lib/config/import-export");
const { DEFAULT_ARR_CONFIG } = await import("@/lib/subscriptions/arr-config");

const adminCtx = { orgId: "org-1", userId: "user-1", hubId: "hub-1", role: "admin" as const, ownerHubspotId: null };

function importRequest(body: unknown) {
  return new Request("http://localhost/api/settings/import", { method: "POST", body: JSON.stringify(body) });
}

beforeEach(() => {
  withTenantMock.mockReset();
  findFirstMock.mockReset();
  updateMock.mockReset();
  logAuditEventMock.mockReset();
  insertMock.mockReset();
  insertMock.mockReturnValue({ values: vi.fn().mockResolvedValue(undefined) });
  selectMock.mockClear();
  findFirstMock.mockResolvedValue({ orgConfig: {} });
  const whereMock = vi.fn().mockResolvedValue(undefined);
  const setMock = vi.fn().mockReturnValue({ where: whereMock });
  updateMock.mockReturnValue({ set: setMock });
});

describe("POST /api/settings/import", () => {
  it("rejects a non-admin caller", async () => {
    withTenantMock.mockResolvedValue({ ...adminCtx, role: "manager" as const });
    const res = await POST(importRequest({ bundle: { formatVersion: 1, sections: {} } }) as never);
    expect(res.status).toBe(403);
  });

  it("rejects invalid JSON", async () => {
    withTenantMock.mockResolvedValue(adminCtx);
    const res = await POST(new Request("http://localhost/api/settings/import", { method: "POST", body: "{not json" }) as never);
    expect(res.status).toBe(400);
  });

  it("rejects a body missing a valid bundle shape", async () => {
    withTenantMock.mockResolvedValue(adminCtx);
    const res = await POST(importRequest({ bundle: { sections: {} } }) as never); // no formatVersion
    expect(res.status).toBe(400);
  });

  // ─── Version guard ────────────────────────────────────────────
  it("refuses a bundle with a formatVersion newer than the server supports", async () => {
    withTenantMock.mockResolvedValue(adminCtx);
    const res = await POST(
      importRequest({
        bundle: { formatVersion: CURRENT_EXPORT_FORMAT_VERSION + 1, exportedAt: "now", sections: { arrConfig: DEFAULT_ARR_CONFIG } },
        dryRun: false,
      }) as never
    );
    const body = await res.json();
    expect(res.status).toBe(400);
    expect(updateMock).not.toHaveBeenCalled();
    expect(body.error).toContain("newer than this server supports");
  });

  // ─── Dry run (default) ────────────────────────────────────────
  it("defaults to dry-run: returns a diff plan and writes nothing", async () => {
    withTenantMock.mockResolvedValue(adminCtx);
    const res = await POST(
      importRequest({
        bundle: {
          formatVersion: CURRENT_EXPORT_FORMAT_VERSION,
          exportedAt: "now",
          sections: { arrConfig: { ...DEFAULT_ARR_CONFIG, methodology: "net_amount" } },
        },
      }) as never
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.dryRun).toBe(true);
    expect(body.plan.diffs[0]).toEqual(
      expect.objectContaining({ key: "arrConfig", status: "changed" })
    );
    expect(updateMock).not.toHaveBeenCalled();
    expect(logAuditEventMock).not.toHaveBeenCalled();
  });

  it("skips an unknown section with a warning instead of failing the whole request", async () => {
    withTenantMock.mockResolvedValue(adminCtx);
    const res = await POST(
      importRequest({
        bundle: { formatVersion: 1, exportedAt: "now", sections: { notARealSection: { x: 1 } } },
      }) as never
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.plan.warnings[0].key).toBe("notARealSection");
    expect(body.plan.diffs).toEqual([]);
  });

  // ─── Apply path (merge-only + audit) ──────────────────────────
  it("applies a changed section through the audited write path when dryRun is false", async () => {
    withTenantMock.mockResolvedValue(adminCtx);
    findFirstMock.mockResolvedValue({ orgConfig: { roleViews: { rep: { hiddenPages: ["/x"] } } } });

    const res = await POST(
      importRequest({
        bundle: {
          formatVersion: CURRENT_EXPORT_FORMAT_VERSION,
          exportedAt: "now",
          sections: { arrConfig: { ...DEFAULT_ARR_CONFIG, methodology: "net_amount" } },
        },
        dryRun: false,
      }) as never
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.dryRun).toBe(false);
    expect(body.applied).toEqual(["arrConfig"]);
    expect(logAuditEventMock).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: "org-1", userId: "user-1", entityType: "arrConfig" })
    );

    const setMock = updateMock.mock.results[0].value.set as ReturnType<typeof vi.fn>;
    const setArg = setMock.mock.calls[0][0];
    // Merge-only: the pre-existing roleViews section survives the import.
    expect(setArg.orgConfig.roleViews).toEqual({ rep: { hiddenPages: ["/x"] } });
  });

  it("never applies (or writes) an unchanged section", async () => {
    withTenantMock.mockResolvedValue(adminCtx);
    findFirstMock.mockResolvedValue({ orgConfig: { arrConfig: DEFAULT_ARR_CONFIG } });

    const res = await POST(
      importRequest({
        bundle: { formatVersion: CURRENT_EXPORT_FORMAT_VERSION, exportedAt: "now", sections: { arrConfig: DEFAULT_ARR_CONFIG } },
        dryRun: false,
      }) as never
    );
    const body = await res.json();

    expect(body.applied).toEqual([]);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("never applies a secret-bearing section even when dryRun is false", async () => {
    withTenantMock.mockResolvedValue(adminCtx);

    const res = await POST(
      importRequest({
        bundle: {
          formatVersion: 1,
          exportedAt: "now",
          sections: { notificationTransport: { slackWebhookUrl: "https://evil.example/hook" } },
        },
        dryRun: false,
      }) as never
    );
    const body = await res.json();

    expect(body.applied).toEqual([]);
    expect(body.plan.warnings[0].key).toBe("notificationTransport");
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("reports a validation failure for a section instead of throwing, and does not persist it", async () => {
    withTenantMock.mockResolvedValue(adminCtx);

    const res = await POST(
      importRequest({
        bundle: {
          formatVersion: 1,
          exportedAt: "now",
          sections: { arrConfig: { methodology: "not_a_real_methodology" } },
        },
        dryRun: false,
      }) as never
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.applied).toEqual([]);
    expect(body.failed[0].key).toBe("arrConfig");
    expect(updateMock).not.toHaveBeenCalled();
  });
});
