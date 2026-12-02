import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse, NextRequest } from "next/server";

const withTenantMock = vi.fn();

const ctx = {
  orgId: "org-1",
  userId: "user-1",
  hubId: "hub-1",
  role: "admin" as const,
  ownerHubspotId: null,
};

const scenario = { id: "scn-1", orgId: "org-1", name: "Base Case" };

// In-memory table backing both the Assumptions tab's PUT and the
// Staffing/forecast engine's GET — proves there is one shared store,
// not two disconnected copies of role performance data.
let targetsTable: Array<{
  scenarioId: string;
  roleKey: string;
  segmentKey: string;
  dealsPerMonth: number;
  customersManaged: number | null;
}> = [];

vi.mock("@/lib/auth/with-tenant", () => ({
  withTenant: withTenantMock,
}));

vi.mock("@/lib/db", () => ({
  db: {
    select: vi.fn(() => ({
      from: vi.fn((table: { _name?: string }) => ({
        where: vi.fn(() => {
          if (table === scenarioTableRef) return Promise.resolve([scenario]);
          return Promise.resolve(targetsTable);
        }),
      })),
    })),
    transaction: vi.fn(async (fn: (tx: unknown) => Promise<void>) => {
      const tx = {
        delete: vi.fn(() => ({
          where: vi.fn(() => {
            targetsTable = [];
            return Promise.resolve();
          }),
        })),
        insert: vi.fn(() => ({
          values: vi.fn((rows: typeof targetsTable) => {
            targetsTable.push(...rows);
            return Promise.resolve();
          }),
        })),
      };
      await fn(tx);
    }),
  },
}));

let scenarioTableRef: unknown;

vi.mock("@/lib/db/forecast-schema", () => {
  const forecastScenarios = { id: "id", orgId: "org_id", _name: "forecast_scenarios" };
  scenarioTableRef = forecastScenarios;
  return {
    forecastScenarios,
    forecastPerformanceTargets: { scenarioId: "scenario_id", _name: "forecast_performance_targets" },
  };
});

const { GET, PUT } = await import("./route");

beforeEach(() => {
  withTenantMock.mockReset();
  withTenantMock.mockResolvedValue(ctx);
  targetsTable = [];
});

describe("performance-targets shared source of truth", () => {
  it("makes a target saved via PUT visible via a subsequent GET", async () => {
    const putRequest = new NextRequest("http://localhost/api/forecast/scenarios/scn-1/performance-targets", {
      method: "PUT",
      body: JSON.stringify({
        targets: [
          { roleKey: "sdr", segmentKey: "us", dealsPerMonth: 12, customersManaged: null },
        ],
      }),
    });

    const putRes = await PUT(putRequest, { params: Promise.resolve({ id: "scn-1" }) });
    expect(putRes.status).toBe(200);

    const getRes = await GET(
      new NextRequest("http://localhost/api/forecast/scenarios/scn-1/performance-targets"),
      { params: Promise.resolve({ id: "scn-1" }) }
    );
    const body = await getRes.json();

    expect(body.targets).toHaveLength(1);
    expect(body.targets[0]).toMatchObject({ roleKey: "sdr", segmentKey: "us", dealsPerMonth: 12 });
  });

  it("rejects viewers attempting to write performance targets", async () => {
    withTenantMock.mockResolvedValue({ ...ctx, role: "viewer" as const });

    const request = new NextRequest("http://localhost/api/forecast/scenarios/scn-1/performance-targets", {
      method: "PUT",
      body: JSON.stringify({ targets: [] }),
    });

    const res = await PUT(request, { params: Promise.resolve({ id: "scn-1" }) });
    expect(res.status).toBe(403);
  });

  it("returns 401 when unauthenticated", async () => {
    withTenantMock.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    );

    const res = await GET(
      new NextRequest("http://localhost/api/forecast/scenarios/scn-1/performance-targets"),
      { params: Promise.resolve({ id: "scn-1" }) }
    );
    expect(res.status).toBe(401);
  });
});
