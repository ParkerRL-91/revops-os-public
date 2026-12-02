import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";
import { eq, and } from "drizzle-orm";

const withTenantMock = vi.fn();
const selectMock = vi.fn();
const updateMock = vi.fn();
const deleteMock = vi.fn();

vi.mock("@/lib/auth/with-tenant", () => ({
  withTenant: withTenantMock,
}));

vi.mock("@/lib/db", () => ({
  db: {
    select: selectMock,
    update: updateMock,
    delete: deleteMock,
  },
  schema: {
    dashboards: { id: "id", orgId: "org_id" },
  },
}));

const { PUT, DELETE } = await import("./route");

const ctx = {
  orgId: "org-1",
  userId: "user-1",
  hubId: "hub-1",
  role: "admin" as const,
  ownerHubspotId: null,
};

const existingDashboard = { id: "dash-1", orgId: "org-1", name: "Pipeline" };

function mockExistingSelect(result: unknown[]) {
  const limitMock = vi.fn().mockResolvedValue(result);
  const whereMock = vi.fn().mockReturnValue({ limit: limitMock });
  const fromMock = vi.fn().mockReturnValue({ where: whereMock });
  selectMock.mockReturnValue({ from: fromMock });
  return whereMock;
}

beforeEach(() => {
  withTenantMock.mockReset();
  selectMock.mockReset();
  updateMock.mockReset();
  deleteMock.mockReset();
});

describe("PUT /api/dashboards/:id", () => {
  it("scopes the UPDATE WHERE clause by orgId, not just id", async () => {
    withTenantMock.mockResolvedValue(ctx);
    mockExistingSelect([existingDashboard]);

    const returningMock = vi.fn().mockResolvedValue([existingDashboard]);
    const whereMock = vi.fn().mockReturnValue({ returning: returningMock });
    const setMock = vi.fn().mockReturnValue({ where: whereMock });
    updateMock.mockReturnValue({ set: setMock });

    const request = new Request("http://localhost/api/dashboards/dash-1", {
      method: "PUT",
      body: JSON.stringify({ name: "Renamed" }),
    });

    const res = await PUT(request, {
      params: Promise.resolve({ id: "dash-1" }),
    });

    expect(res.status).toBe(200);
    expect(whereMock).toHaveBeenCalledTimes(1);
    const updateWhereArg = whereMock.mock.calls[0][0];
    expect(JSON.stringify(updateWhereArg)).toEqual(
      JSON.stringify(
        and(
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          eq("id" as any, "dash-1"),
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          eq("org_id" as any, "org-1")
        )
      )
    );
  });
});

describe("DELETE /api/dashboards/:id", () => {
  it("scopes the DELETE WHERE clause by orgId, not just id", async () => {
    withTenantMock.mockResolvedValue(ctx);
    mockExistingSelect([existingDashboard]);

    const whereMock = vi.fn().mockResolvedValue(undefined);
    deleteMock.mockReturnValue({ where: whereMock });

    const res = await DELETE(new Request("http://localhost/api/dashboards/dash-1"), {
      params: Promise.resolve({ id: "dash-1" }),
    });

    expect(res.status).toBe(200);
    expect(whereMock).toHaveBeenCalledTimes(1);
    const deleteWhereArg = whereMock.mock.calls[0][0];
    expect(JSON.stringify(deleteWhereArg)).toEqual(
      JSON.stringify(
        and(
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          eq("id" as any, "dash-1"),
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          eq("org_id" as any, "org-1")
        )
      )
    );
  });
});
