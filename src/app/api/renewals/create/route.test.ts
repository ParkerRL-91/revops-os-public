import { describe, it, expect, vi, beforeEach } from "vitest";

const withTenantMock = vi.fn();
const insertMock = vi.fn();
const selectMock = vi.fn();
const updateMock = vi.fn();
const logAuditEventMock = vi.fn();

vi.mock("@/lib/auth/with-tenant", () => ({
  withTenant: withTenantMock,
}));

vi.mock("@/lib/db", () => ({
  db: {
    insert: insertMock,
    select: selectMock,
    update: updateMock,
  },
}));

vi.mock("@/lib/db/schema", () => ({
  organizations: { id: "id" },
  dealRenewals: { id: "id" },
}));

vi.mock("@/lib/crypto", () => ({
  decrypt: vi.fn().mockReturnValue("decrypted-token"),
}));

vi.mock("@/lib/hubspot/client", () => ({
  HubSpotClient: vi.fn(),
  HubSpotAuthError: class HubSpotAuthError extends Error {},
  HubSpotApiError: class HubSpotApiError extends Error {},
}));

vi.mock("@/lib/audit", () => ({
  logAuditEvent: logAuditEventMock,
  AUDIT_ACTIONS: { RENEWAL_CREATE: "renewal.create" },
}));

const { POST } = await import("./route");

const proposal = {
  originalDeal: { hubspotId: "deal-1" },
  renewalDeal: {},
  renewalLineItems: [],
  renewalNumber: 1,
};

function makeRequest() {
  return new Request("http://localhost/api/renewals/create", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ proposal }),
  });
}

beforeEach(() => {
  withTenantMock.mockReset();
  insertMock.mockReset();
  selectMock.mockReset();
  updateMock.mockReset();
  logAuditEventMock.mockReset();
});

describe("POST /api/renewals/create", () => {
  it("rejects viewer-role callers before any HubSpot write is attempted", async () => {
    withTenantMock.mockResolvedValue({
      orgId: "org-1",
      userId: "api-key-abc",
      hubId: "hub-1",
      role: "viewer",
      ownerHubspotId: null,
    });

    const res = await POST(makeRequest());

    expect(res.status).toBe(403);
    expect(insertMock).not.toHaveBeenCalled();
  });

  it("rejects rep-role callers", async () => {
    withTenantMock.mockResolvedValue({
      orgId: "org-1",
      userId: "user-1",
      hubId: "hub-1",
      role: "rep",
      ownerHubspotId: null,
    });

    const res = await POST(makeRequest());

    expect(res.status).toBe(403);
    expect(insertMock).not.toHaveBeenCalled();
  });

  it("allows manager-role callers through the role check", async () => {
    withTenantMock.mockResolvedValue({
      orgId: "org-1",
      userId: "user-1",
      hubId: "hub-1",
      role: "manager",
      ownerHubspotId: null,
    });

    const returningMock = vi.fn().mockResolvedValue([{ id: "renewal-row-1" }]);
    const valuesMock = vi.fn().mockReturnValue({ returning: returningMock });
    insertMock.mockReturnValue({ values: valuesMock });

    // No org row with an access token → route throws before any HubSpot call,
    // which is enough to prove the role check let the request past 403.
    const limitMock = vi.fn().mockResolvedValue([]);
    const whereMock = vi.fn().mockReturnValue({ limit: limitMock });
    const fromMock = vi.fn().mockReturnValue({ where: whereMock });
    selectMock.mockReturnValue({ from: fromMock });

    const updateWhereMock = vi.fn().mockResolvedValue(undefined);
    const setMock = vi.fn().mockReturnValue({ where: updateWhereMock });
    updateMock.mockReturnValue({ set: setMock });

    const res = await POST(makeRequest());

    expect(res.status).not.toBe(403);
    expect(insertMock).toHaveBeenCalled();
  });

  it("audit-logs a failed creation with the attempted deal ID and error message", async () => {
    withTenantMock.mockResolvedValue({
      orgId: "org-1",
      userId: "user-1",
      hubId: "hub-1",
      role: "admin",
      ownerHubspotId: null,
    });

    const returningMock = vi.fn().mockResolvedValue([{ id: "renewal-row-1" }]);
    const valuesMock = vi.fn().mockReturnValue({ returning: returningMock });
    insertMock.mockReturnValue({ values: valuesMock });

    // No org row with an access token → the route throws and lands in the
    // catch block, which must write an audit entry.
    const limitMock = vi.fn().mockResolvedValue([]);
    const whereMock = vi.fn().mockReturnValue({ limit: limitMock });
    const fromMock = vi.fn().mockReturnValue({ where: whereMock });
    selectMock.mockReturnValue({ from: fromMock });

    const updateWhereMock = vi.fn().mockResolvedValue(undefined);
    const setMock = vi.fn().mockReturnValue({ where: updateWhereMock });
    updateMock.mockReturnValue({ set: setMock });

    const res = await POST(makeRequest());

    expect(res.status).toBe(500);
    expect(logAuditEventMock).toHaveBeenCalledTimes(1);
    expect(logAuditEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        userId: "user-1",
        action: "renewal.create_failed",
        entityType: "deal_renewal",
        entityId: "renewal-row-1",
        changes: {
          renewal: {
            before: null,
            after: {
              originalDealHubspotId: "deal-1",
              status: "failed",
              errorMessage: expect.stringContaining("HubSpot not connected"),
            },
          },
        },
      })
    );
  });
});
