import { describe, it, expect, vi, beforeEach } from "vitest";

const withTenantMock = vi.fn();
const findFirstMock = vi.fn();

vi.mock("@/lib/auth/with-tenant", () => ({
  withTenant: withTenantMock,
}));

vi.mock("@/lib/db", () => ({
  db: { query: { organizations: { findFirst: findFirstMock } } },
  schema: { organizations: { id: "id", _name: "organizations" } },
}));

const { GET } = await import("./route");

const adminCtx = { orgId: "org-1", userId: "user-1", hubId: "hub-1", role: "admin" as const, ownerHubspotId: null };

beforeEach(() => {
  withTenantMock.mockReset();
  findFirstMock.mockReset();
});

describe("GET /api/settings/export", () => {
  it("rejects a non-admin caller", async () => {
    withTenantMock.mockResolvedValue({ ...adminCtx, role: "manager" as const });
    const res = await GET();
    expect(res.status).toBe(403);
  });

  it("returns a versioned bundle with every non-secret section for an org with no stored config", async () => {
    withTenantMock.mockResolvedValue(adminCtx);
    findFirstMock.mockResolvedValue({ orgConfig: {} });

    const res = await GET();
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(typeof body.formatVersion).toBe("number");
    expect(typeof body.exportedAt).toBe("string");
    expect(body.sections.arrConfig.methodology).toBe("hybrid");
    expect(body.sections.features).toEqual({ configExportImport: false, schemaSectionPanels: false });
  });

  it("never includes the notificationTransport section (secrets excluded)", async () => {
    withTenantMock.mockResolvedValue(adminCtx);
    findFirstMock.mockResolvedValue({
      orgConfig: { slackWebhookUrl: "https://hooks.slack.com/super-secret-value" },
    });

    const res = await GET();
    const body = await res.json();

    expect(body.sections.notificationTransport).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("super-secret-value");
  });
});
