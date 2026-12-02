import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const withTenantMock = vi.fn();
const getHubSpotCredentialsMock = vi.fn();
const invalidateCredentialsCacheMock = vi.fn();
const insertMock = vi.fn();

vi.mock("@/lib/auth/with-tenant", () => ({
  withTenant: withTenantMock,
}));

vi.mock("@/lib/auth/credentials", () => ({
  getHubSpotCredentials: getHubSpotCredentialsMock,
  invalidateCredentialsCache: invalidateCredentialsCacheMock,
}));

vi.mock("@/lib/db", () => ({
  db: {
    insert: insertMock,
  },
}));

vi.mock("@/lib/db/schema", () => ({
  appConfig: { key: "key", _name: "appConfig" },
}));

vi.mock("@/lib/crypto", () => ({
  encrypt: (v: string) => `encrypted:${v}`,
}));

const { POST } = await import("./route");

function makeRequest(body: unknown) {
  return new Request("http://localhost/api/setup/hubspot", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  withTenantMock.mockReset();
  getHubSpotCredentialsMock.mockReset();
  invalidateCredentialsCacheMock.mockReset();
  insertMock.mockReset();
  insertMock.mockReturnValue({
    values: () => ({
      onConflictDoUpdate: async () => undefined,
    }),
  });
});

describe("POST /api/setup/hubspot", () => {
  it("rejects callers without an authenticated admin session", async () => {
    withTenantMock.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    );

    const res = await POST(
      makeRequest({ clientId: "abc", clientSecret: "def" })
    );

    expect(res.status).toBe(401);
    expect(insertMock).not.toHaveBeenCalled();
  });

  it("rejects authenticated non-admin callers", async () => {
    withTenantMock.mockResolvedValue({
      orgId: "org-1",
      userId: "user-1",
      hubId: "hub-1",
      role: "viewer",
      ownerHubspotId: null,
    });

    const res = await POST(
      makeRequest({ clientId: "abc", clientSecret: "def" })
    );

    expect(res.status).toBe(403);
    expect(insertMock).not.toHaveBeenCalled();
  });

  it("rejects the request with 409 when HubSpot credentials are already configured, leaving credentials unchanged", async () => {
    withTenantMock.mockResolvedValue({
      orgId: "org-1",
      userId: "user-1",
      hubId: "hub-1",
      role: "admin",
      ownerHubspotId: null,
    });
    getHubSpotCredentialsMock.mockResolvedValue({
      clientId: "existing-id",
      clientSecret: "existing-secret",
    });

    const res = await POST(
      makeRequest({ clientId: "attacker-id", clientSecret: "attacker-secret" })
    );

    expect(res.status).toBe(409);
    expect(insertMock).not.toHaveBeenCalled();
  });

  it("allows an authenticated admin to configure HubSpot credentials when none exist yet", async () => {
    withTenantMock.mockResolvedValue({
      orgId: "org-1",
      userId: "user-1",
      hubId: "hub-1",
      role: "admin",
      ownerHubspotId: null,
    });
    getHubSpotCredentialsMock.mockResolvedValue(null);

    const res = await POST(
      makeRequest({ clientId: "abc", clientSecret: "def" })
    );

    expect(res.status).toBe(200);
    expect(insertMock).toHaveBeenCalledTimes(1);
  });
});
