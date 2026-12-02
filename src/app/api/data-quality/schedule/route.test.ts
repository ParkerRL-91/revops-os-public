import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const withTenantMock = vi.fn();
const findFirstMock = vi.fn();
const updateMock = vi.fn();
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

vi.mock("@/lib/data-quality/engine", () => ({
  computeNextRun: computeNextRunMock,
}));

const { PUT } = await import("./route");

function makeRequest(body: unknown) {
  return new NextRequest("http://localhost/api/data-quality/schedule", {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  withTenantMock.mockReset();
  findFirstMock.mockReset();
  updateMock.mockReset();
  computeNextRunMock.mockReset();
});

describe("PUT /api/data-quality/schedule", () => {
  it("rejects unauthenticated callers", async () => {
    withTenantMock.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    );

    const res = await PUT(makeRequest({ checkId: "check-1", schedule: "0 * * * *" }));

    expect(res.status).toBe(401);
    expect(findFirstMock).not.toHaveBeenCalled();
  });

  it("returns 404 when the check does not exist in the caller's org", async () => {
    withTenantMock.mockResolvedValue({ orgId: "org-1", userId: "user-1", role: "admin" });
    findFirstMock.mockResolvedValue(undefined);

    const res = await PUT(makeRequest({ checkId: "check-1", schedule: "0 * * * *" }));

    expect(res.status).toBe(404);
  });

  // P2.4 regression: PATCH enabled:false clears nextRunAt so a disabled
  // check is excluded from cron, but PUT schedule could re-arm nextRunAt on that
  // same disabled check (e.g. re-saving the schedule preset), making the cron
  // pick it back up despite it being disabled.
  it("refuses to update the schedule for a disabled check (409), without touching nextRunAt", async () => {
    withTenantMock.mockResolvedValue({ orgId: "org-1", userId: "user-1", role: "admin" });
    findFirstMock.mockResolvedValue({
      id: "check-1",
      orgId: "org-1",
      enabled: false,
      schedule: "0 * * * *",
      scheduleEnabled: false,
      nextRunAt: null,
    });

    const res = await PUT(makeRequest({ checkId: "check-1", schedule: "0 6 * * *", scheduleEnabled: true }));
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.error).toMatch(/disabled/i);
    expect(updateMock).not.toHaveBeenCalled();
    expect(computeNextRunMock).not.toHaveBeenCalled();
  });

  it("updates the schedule and recomputes nextRunAt for an enabled check", async () => {
    withTenantMock.mockResolvedValue({ orgId: "org-1", userId: "user-1", role: "admin" });
    findFirstMock.mockResolvedValue({
      id: "check-1",
      orgId: "org-1",
      enabled: true,
      schedule: null,
      scheduleEnabled: false,
      nextRunAt: null,
    });
    const nextRun = new Date("2026-07-02T06:00:00Z");
    computeNextRunMock.mockReturnValue(nextRun);

    const whereMock = vi.fn().mockResolvedValue(undefined);
    const setMock = vi.fn().mockReturnValue({ where: whereMock });
    updateMock.mockReturnValue({ set: setMock });

    const res = await PUT(makeRequest({ checkId: "check-1", schedule: "0 6 * * *", scheduleEnabled: true }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.nextRunAt).toBe(nextRun.toISOString());
    expect(setMock).toHaveBeenCalledWith(
      expect.objectContaining({ schedule: "0 6 * * *", scheduleEnabled: true, nextRunAt: nextRun })
    );
  });
});
