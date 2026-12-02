import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const withTenantMock = vi.fn();
const findFirstMock = vi.fn();
const updateMock = vi.fn();
const logAuditEventMock = vi.fn();
const computeNextRunMock = vi.fn();

vi.mock("@/lib/auth/with-tenant", () => ({
  withTenant: withTenantMock,
}));

vi.mock("@/lib/db", () => ({
  db: {
    query: {
      dataQualityChecks: {
        findFirst: findFirstMock,
      },
    },
    update: updateMock,
  },
  schema: {
    dataQualityChecks: { id: "id", orgId: "orgId" },
  },
}));

vi.mock("@/lib/audit", () => ({
  logAuditEvent: logAuditEventMock,
  AUDIT_ACTIONS: { DQ_CHECK_TOGGLE: "data_quality.check_toggle" },
}));

vi.mock("@/lib/data-quality/engine", () => ({
  computeNextRun: computeNextRunMock,
}));

const { PATCH } = await import("./route");

function makeRequest(body: unknown) {
  return new NextRequest("http://localhost/api/data-quality/checks/check-1", {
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
  computeNextRunMock.mockReset();
});

describe("PATCH /api/data-quality/checks/[id]", () => {
  it("rejects unauthenticated callers", async () => {
    withTenantMock.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    );

    const res = await PATCH(makeRequest({ enabled: false }), params("check-1"));

    expect(res.status).toBe(401);
    expect(findFirstMock).not.toHaveBeenCalled();
  });

  it("rejects viewer role", async () => {
    withTenantMock.mockResolvedValue({ orgId: "org-1", userId: "user-1", role: "viewer" });

    const res = await PATCH(makeRequest({ enabled: false }), params("check-1"));

    expect(res.status).toBe(403);
    expect(findFirstMock).not.toHaveBeenCalled();
  });

  it("returns 404 when the check does not exist in the caller's org", async () => {
    withTenantMock.mockResolvedValue({ orgId: "org-1", userId: "user-1", role: "admin" });
    findFirstMock.mockResolvedValue(undefined);

    const res = await PATCH(makeRequest({ enabled: false }), params("check-1"));

    expect(res.status).toBe(404);
  });

  it("rejects a non-boolean enabled value", async () => {
    withTenantMock.mockResolvedValue({ orgId: "org-1", userId: "user-1", role: "admin" });
    findFirstMock.mockResolvedValue({
      id: "check-1",
      orgId: "org-1",
      enabled: true,
      schedule: null,
      scheduleEnabled: false,
    });

    const res = await PATCH(makeRequest({ enabled: "nope" }), params("check-1"));

    expect(res.status).toBe(400);
    expect(updateMock).not.toHaveBeenCalled();
  });

  // PATCH previously updated enabled/nextRunAt with no audit trail at
  // all — /api/audit stayed empty after a toggle. This is the regression test.
  it("disables a check, clears nextRunAt, and writes a data_quality.check_toggle audit event with before/after enabled", async () => {
    withTenantMock.mockResolvedValue({ orgId: "org-1", userId: "user-1", role: "admin" });
    findFirstMock.mockResolvedValue({
      id: "check-1",
      orgId: "org-1",
      enabled: true,
      schedule: "0 * * * *",
      scheduleEnabled: true,
    });

    const whereMock = vi.fn().mockResolvedValue(undefined);
    const setMock = vi.fn().mockReturnValue({ where: whereMock });
    updateMock.mockReturnValue({ set: setMock });

    const request = makeRequest({ enabled: false });
    const res = await PATCH(request, params("check-1"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.enabled).toBe(false);
    expect(body.nextRunAt).toBeNull();
    expect(setMock).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: false, nextRunAt: null })
    );
    expect(computeNextRunMock).not.toHaveBeenCalled();

    expect(logAuditEventMock).toHaveBeenCalledTimes(1);
    expect(logAuditEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        userId: "user-1",
        action: "data_quality.check_toggle",
        entityType: "data_quality_check",
        entityId: "check-1",
        changes: { enabled: { before: true, after: false } },
        request,
      })
    );
  });

  it("re-enables a check, recomputes nextRunAt from the schedule, and audits before/after enabled", async () => {
    withTenantMock.mockResolvedValue({ orgId: "org-1", userId: "user-1", role: "admin" });
    findFirstMock.mockResolvedValue({
      id: "check-1",
      orgId: "org-1",
      enabled: false,
      schedule: "0 * * * *",
      scheduleEnabled: true,
    });
    const nextRun = new Date("2026-07-02T00:00:00Z");
    computeNextRunMock.mockReturnValue(nextRun);

    const whereMock = vi.fn().mockResolvedValue(undefined);
    const setMock = vi.fn().mockReturnValue({ where: whereMock });
    updateMock.mockReturnValue({ set: setMock });

    const res = await PATCH(makeRequest({ enabled: true }), params("check-1"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.enabled).toBe(true);
    expect(body.nextRunAt).toBe(nextRun.toISOString());
    expect(setMock).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: true, nextRunAt: nextRun })
    );

    expect(logAuditEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        changes: { enabled: { before: false, after: true } },
      })
    );
  });
});
