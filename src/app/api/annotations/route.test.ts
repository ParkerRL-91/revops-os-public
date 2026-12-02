import { describe, it, expect, vi, beforeEach } from "vitest";

const withTenantMock = vi.fn();
const clientUnsafeMock = vi.fn();

vi.mock("@/lib/auth/with-tenant", () => ({
  withTenant: withTenantMock,
}));

vi.mock("@/lib/db", () => ({
  client: {
    unsafe: clientUnsafeMock,
  },
}));

const { POST, DELETE } = await import("./route");

beforeEach(() => {
  withTenantMock.mockReset();
  clientUnsafeMock.mockReset();
  clientUnsafeMock.mockResolvedValue([{ id: "annotation-1" }]);
});

function viewerCtx() {
  return {
    orgId: "org-1",
    userId: "api-key-abc",
    hubId: "hub-1",
    role: "viewer" as const,
    ownerHubspotId: null,
  };
}

function managerCtx() {
  return {
    orgId: "org-1",
    userId: "user-1",
    hubId: "hub-1",
    role: "manager" as const,
    ownerHubspotId: null,
  };
}

describe("POST /api/annotations", () => {
  it("rejects viewer-role callers", async () => {
    withTenantMock.mockResolvedValue(viewerCtx());

    const request = new Request("http://localhost/api/annotations", {
      method: "POST",
      body: JSON.stringify({
        pageSlug: "pipeline",
        chartKey: "waterfall",
        date: "2026-01-01",
        label: "Renewal spike",
      }),
    });

    const res = await POST(request);

    expect(res.status).toBe(403);
    expect(clientUnsafeMock).not.toHaveBeenCalled();
  });

  it("allows manager-role callers", async () => {
    withTenantMock.mockResolvedValue(managerCtx());

    const request = new Request("http://localhost/api/annotations", {
      method: "POST",
      body: JSON.stringify({
        pageSlug: "pipeline",
        chartKey: "waterfall",
        date: "2026-01-01",
        label: "Renewal spike",
      }),
    });

    const res = await POST(request);

    expect(res.status).toBe(201);
    expect(clientUnsafeMock).toHaveBeenCalled();
  });
});

describe("DELETE /api/annotations", () => {
  it("rejects viewer-role callers", async () => {
    withTenantMock.mockResolvedValue(viewerCtx());

    const request = new Request("http://localhost/api/annotations?id=annotation-1", {
      method: "DELETE",
    });

    const res = await DELETE(request);

    expect(res.status).toBe(403);
    expect(clientUnsafeMock).not.toHaveBeenCalled();
  });

  it("allows manager-role callers", async () => {
    withTenantMock.mockResolvedValue(managerCtx());

    const request = new Request("http://localhost/api/annotations?id=annotation-1", {
      method: "DELETE",
    });

    const res = await DELETE(request);

    expect(res.status).toBe(200);
    expect(clientUnsafeMock).toHaveBeenCalled();
  });
});
