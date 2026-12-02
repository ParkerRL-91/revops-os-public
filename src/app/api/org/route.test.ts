import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const withTenantMock = vi.fn();
const selectMock = vi.fn();

vi.mock("@/lib/auth/with-tenant", () => ({
  withTenant: withTenantMock,
}));

vi.mock("@/lib/db", () => ({
  db: {
    select: selectMock,
  },
}));

vi.mock("@/lib/db/schema", () => ({
  organizations: {
    _name: "organizations",
    id: "col:id",
    name: "col:name",
    hubId: "col:hubId",
    plan: "col:plan",
    accessTokenEncrypted: "col:accessTokenEncrypted",
    refreshTokenEncrypted: "col:refreshTokenEncrypted",
    tokenExpiresAt: "col:tokenExpiresAt",
    schemaSnapshot: "col:schemaSnapshot",
    propertyMappings: "col:propertyMappings",
    orgConfig: "col:orgConfig",
    syncConfig: "col:syncConfig",
    onboardingCompleted: "col:onboardingCompleted",
    recipesSeededAt: "col:recipesSeededAt",
    createdAt: "col:createdAt",
    updatedAt: "col:updatedAt",
  },
}));

const { GET } = await import("./route");

const SECRET_COLUMNS = ["accessTokenEncrypted", "refreshTokenEncrypted", "tokenExpiresAt"];
const CONFIG_COLUMNS = ["orgConfig", "syncConfig", "schemaSnapshot", "propertyMappings"];
const ALLOWED_KEYS = ["id", "name", "hubId", "plan", "onboardingCompleted", "createdAt", "updatedAt", "orgId", "role"];

const VIEWER_CTX = { orgId: "org-1", userId: "user-1", hubId: "hub-1", role: "viewer", ownerHubspotId: null };

function fullOrgRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "org-1",
    name: "Real Org Name",
    hubId: "hub-1",
    plan: "pro",
    accessTokenEncrypted: "enc-access",
    refreshTokenEncrypted: "enc-refresh",
    tokenExpiresAt: new Date("2026-11-06T00:00:00Z"),
    schemaSnapshot: { deals: [] },
    propertyMappings: { amount: "amount" },
    orgConfig: { slackWebhookUrl: "https://hooks.slack.com/services/T0/B0/x" },
    syncConfig: { propertyOverrides: {} },
    onboardingCompleted: true,
    recipesSeededAt: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-11-01T00:00:00Z"),
    ...overrides,
  };
}

function mockOrgRow(row: Record<string, unknown>) {
  const limitMock = vi.fn().mockResolvedValue([row]);
  const whereMock = vi.fn().mockReturnValue({ limit: limitMock });
  const fromMock = vi.fn().mockReturnValue({ where: whereMock });
  selectMock.mockReturnValue({ from: fromMock });
}

beforeEach(() => {
  withTenantMock.mockReset();
  selectMock.mockReset();
});

describe("GET /api/org", () => {
  it("rejects unauthenticated callers", async () => {
    withTenantMock.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    );

    const res = await GET();

    expect(res.status).toBe(401);
    expect(selectMock).not.toHaveBeenCalled();
  });

  it("returns the caller's org row from the database, not just ctx fields", async () => {
    withTenantMock.mockResolvedValue({
      orgId: "org-1",
      userId: "user-1",
      hubId: "hub-1",
      role: "admin",
      ownerHubspotId: null,
    });
    mockOrgRow({
      id: "org-1",
      name: "Real Org Name",
      hubId: "hub-1",
      plan: "pro",
      onboardingCompleted: true,
    });

    const res = await GET();
    const body = await res.json();

    expect(body.name).toBe("Real Org Name");
    expect(body.plan).toBe("pro");
    expect(body.hubId).toBe("hub-1");
    expect(body.orgId).toBe("org-1");
    expect(body.role).toBe("admin");
  });

  it("never returns HubSpot token columns, even when the row carries them", async () => {
    withTenantMock.mockResolvedValue({
      orgId: "org-1",
      userId: "user-1",
      hubId: "hub-1",
      role: "admin",
      ownerHubspotId: null,
    });
    mockOrgRow({
      id: "org-1",
      name: "Real Org Name",
      hubId: "hub-1",
      plan: "pro",
      accessTokenEncrypted: "enc-access",
      refreshTokenEncrypted: "enc-refresh",
      tokenExpiresAt: new Date("2026-11-06T00:00:00Z"),
      onboardingCompleted: true,
    });

    const res = await GET();
    const body = await res.json();

    for (const key of SECRET_COLUMNS) expect(body).not.toHaveProperty(key);
    expect(Object.keys(body).filter((k) => /token|encrypted/i.test(k))).toEqual([]);
    expect(JSON.stringify(body)).not.toMatch(/enc-access|enc-refresh/);
  });

  it("does not load the token columns from the database at all", async () => {
    withTenantMock.mockResolvedValue({
      orgId: "org-1",
      userId: "user-1",
      hubId: "hub-1",
      role: "viewer",
      ownerHubspotId: null,
    });
    mockOrgRow({ id: "org-1", name: "Org", hubId: "hub-1" });

    await GET();

    expect(selectMock).toHaveBeenCalledTimes(1);
    const selection = selectMock.mock.calls[0][0] as Record<string, unknown> | undefined;
    expect(selection).toBeDefined();
    const selected = Object.values(selection ?? {});
    for (const key of SECRET_COLUMNS) expect(selected).not.toContain(`col:${key}`);
    expect(selection).toHaveProperty("hubId", "col:hubId");
  });

  it("returns exactly the allowlisted keys, even when the row carries every column", async () => {
    withTenantMock.mockResolvedValue(VIEWER_CTX);
    mockOrgRow(fullOrgRow());

    const res = await GET();
    const body = await res.json();

    expect(Object.keys(body).sort()).toEqual([...ALLOWED_KEYS].sort());
  });

  it("does not load the JSONB config columns from the database", async () => {
    withTenantMock.mockResolvedValue(VIEWER_CTX);
    mockOrgRow(fullOrgRow());

    await GET();

    const selection = (selectMock.mock.calls[0][0] ?? {}) as Record<string, unknown>;
    for (const key of CONFIG_COLUMNS) {
      expect(Object.keys(selection)).not.toContain(key);
      expect(Object.values(selection)).not.toContain(`col:${key}`);
    }
  });

  it("never returns the Slack webhook stored in orgConfig", async () => {
    withTenantMock.mockResolvedValue(VIEWER_CTX);
    mockOrgRow(fullOrgRow());

    const res = await GET();
    const body = await res.json();

    expect(body).not.toHaveProperty("orgConfig");
    expect(JSON.stringify(body)).not.toContain("hooks.slack.com");
  });
});
