import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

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
      users: {
        findFirst: findFirstMock,
      },
    },
    update: updateMock,
  },
  schema: {
    users: { id: "id", orgId: "orgId", role: "role" },
  },
}));

vi.mock("@/lib/audit", () => ({
  logAuditEvent: logAuditEventMock,
  AUDIT_ACTIONS: { USER_ROLE_UPDATE: "user.role_update" },
}));

const { PATCH } = await import("./route");

function makeRequest(body: unknown) {
  return new NextRequest("http://localhost/api/settings/users/user-2/role", {
    method: "PATCH",
    body: JSON.stringify(body),
  });
}

function params(id: string) {
  return { params: Promise.resolve({ id }) };
}

beforeEach(() => {
  withTenantMock.mockReset();
  findFirstMock.mockReset();
  updateMock.mockReset();
  logAuditEventMock.mockReset();
});

describe("PATCH /api/settings/users/[id]/role", () => {
  it("rejects unauthenticated callers", async () => {
    withTenantMock.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    );

    const res = await PATCH(makeRequest({ role: "manager" }), params("user-2"));

    expect(res.status).toBe(401);
    expect(findFirstMock).not.toHaveBeenCalled();
  });

  it("rejects non-admin callers", async () => {
    withTenantMock.mockResolvedValue({
      orgId: "org-1",
      userId: "user-1",
      hubId: "hub-1",
      role: "manager",
      ownerHubspotId: null,
    });

    const res = await PATCH(makeRequest({ role: "admin" }), params("user-2"));
    const body = await res.json();

    expect(res.status).toBe(403);
    expect(body.error).toMatch(/admin/i);
    expect(findFirstMock).not.toHaveBeenCalled();
  });

  it("rejects an invalid role string", async () => {
    withTenantMock.mockResolvedValue({
      orgId: "org-1",
      userId: "user-1",
      hubId: "hub-1",
      role: "admin",
      ownerHubspotId: null,
    });

    const res = await PATCH(makeRequest({ role: "superuser" }), params("user-2"));
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error).toMatch(/role/i);
    expect(findFirstMock).not.toHaveBeenCalled();
  });

  it("returns 404 when the target user does not exist in the caller's org", async () => {
    withTenantMock.mockResolvedValue({
      orgId: "org-1",
      userId: "user-1",
      hubId: "hub-1",
      role: "admin",
      ownerHubspotId: null,
    });
    findFirstMock.mockResolvedValue(undefined);

    const res = await PATCH(makeRequest({ role: "manager" }), params("user-2"));

    expect(res.status).toBe(404);
  });

  it("blocks an admin from demoting themself when they are the last admin", async () => {
    withTenantMock.mockResolvedValue({
      orgId: "org-1",
      userId: "user-1",
      hubId: "hub-1",
      role: "admin",
      ownerHubspotId: null,
    });
    findFirstMock
      .mockResolvedValueOnce({ id: "user-1", orgId: "org-1", role: "admin" })
      .mockResolvedValueOnce(undefined);

    const res = await PATCH(makeRequest({ role: "manager" }), params("user-1"));
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.error).toMatch(/last remaining admin/i);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("updates the role, writes an audit event, and returns the updated user", async () => {
    withTenantMock.mockResolvedValue({
      orgId: "org-1",
      userId: "user-1",
      hubId: "hub-1",
      role: "admin",
      ownerHubspotId: null,
    });
    findFirstMock.mockResolvedValue({
      id: "user-2",
      orgId: "org-1",
      role: "viewer",
    });

    const returningMock = vi.fn().mockResolvedValue([
      { id: "user-2", orgId: "org-1", role: "manager", email: "a@b.com", name: "A B" },
    ]);
    const whereMock = vi.fn().mockReturnValue({ returning: returningMock });
    const setMock = vi.fn().mockReturnValue({ where: whereMock });
    updateMock.mockReturnValue({ set: setMock });

    const res = await PATCH(makeRequest({ role: "manager" }), params("user-2"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.user.role).toBe("manager");
    expect(setMock).toHaveBeenCalledWith(
      expect.objectContaining({ role: "manager" })
    );
    expect(logAuditEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        userId: "user-1",
        entityType: "user",
        entityId: "user-2",
        changes: { role: { before: "viewer", after: "manager" } },
      })
    );
  });
});
