import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const withTenantMock = vi.fn();
const logAuditEventMock = vi.fn();

const ctx = {
  orgId: "org-1",
  userId: "user-1",
  hubId: "hub-1",
  role: "admin" as const,
  ownerHubspotId: null,
};

const scenario = { id: "scn-1", orgId: "org-1", name: "Base Case" };
const driverDef = { id: "drv-1", orgId: "org-1", key: "expansion_rate", label: "Expansion Rate", defaultValue: 0.1, archived: false };

let valuesTable: Array<{ scenarioId: string; driverId: string; segmentKey: string; value: number }> = [];

vi.mock("@/lib/auth/with-tenant", () => ({
  withTenant: withTenantMock,
}));

vi.mock("@/lib/audit", () => ({
  logAuditEvent: logAuditEventMock,
  AUDIT_ACTIONS: { FORECAST_DRIVER_VALUES_UPDATE: "forecast_driver_values.update" },
}));

let scenarioTableRef: unknown;
let driverDefTableRef: unknown;
let driverValuesTableRef: unknown;

vi.mock("@/lib/db/forecast-schema", () => {
  const forecastScenarios = { id: "id", orgId: "org_id", _name: "forecast_scenarios" };
  const forecastDriverDefinitions = { id: "id", orgId: "org_id", _name: "forecast_driver_definitions" };
  const forecastDriverValues = { scenarioId: "scenario_id", driverId: "driver_id", _name: "forecast_driver_values" };
  scenarioTableRef = forecastScenarios;
  driverDefTableRef = forecastDriverDefinitions;
  driverValuesTableRef = forecastDriverValues;
  return { forecastScenarios, forecastDriverDefinitions, forecastDriverValues };
});

vi.mock("@/lib/db", () => ({
  db: {
    select: vi.fn(() => ({
      from: vi.fn((table: unknown) => ({
        where: vi.fn(() => {
          if (table === scenarioTableRef) return Promise.resolve([scenario]);
          if (table === driverDefTableRef) return Promise.resolve([driverDef]);
          if (table === driverValuesTableRef) return Promise.resolve(valuesTable);
          return Promise.resolve([]);
        }),
      })),
    })),
    transaction: vi.fn(async (fn: (tx: unknown) => Promise<void>) => {
      const tx = {
        delete: vi.fn(() => ({
          where: vi.fn(() => {
            valuesTable = [];
            return Promise.resolve();
          }),
        })),
        insert: vi.fn(() => ({
          values: vi.fn((rows: typeof valuesTable) => {
            valuesTable.push(...rows);
            return Promise.resolve();
          }),
        })),
      };
      await fn(tx);
    }),
  },
}));

const { GET, PUT } = await import("./route");

beforeEach(() => {
  withTenantMock.mockReset();
  logAuditEventMock.mockReset();
  withTenantMock.mockResolvedValue(ctx);
  valuesTable = [];
});

describe("GET /api/forecast/scenarios/:id/drivers", () => {
  it("returns definitions and values for the scenario", async () => {
    valuesTable = [{ scenarioId: "scn-1", driverId: "drv-1", segmentKey: "_all", value: 0.4 }];
    const res = await GET(new NextRequest("http://localhost/x"), { params: Promise.resolve({ id: "scn-1" }) });
    const body = await res.json();
    expect(body.definitions).toEqual([driverDef]);
    expect(body.values).toEqual(valuesTable);
  });
});

describe("PUT /api/forecast/scenarios/:id/drivers — validation guard", () => {
  it("rejects viewers", async () => {
    withTenantMock.mockResolvedValue({ ...ctx, role: "viewer" as const });
    const req = new NextRequest("http://localhost/x", {
      method: "PUT",
      body: JSON.stringify({ values: [] }),
    });
    const res = await PUT(req, { params: Promise.resolve({ id: "scn-1" }) });
    expect(res.status).toBe(403);
  });

  it("rejects a non-array values body and never writes", async () => {
    const req = new NextRequest("http://localhost/x", {
      method: "PUT",
      body: JSON.stringify({ values: "not-an-array" }),
    });
    const res = await PUT(req, { params: Promise.resolve({ id: "scn-1" }) });
    expect(res.status).toBe(400);
    expect(logAuditEventMock).not.toHaveBeenCalled();
  });

  it("rejects a value entry with a non-finite value and never writes", async () => {
    const req = new NextRequest("http://localhost/x", {
      method: "PUT",
      body: JSON.stringify({ values: [{ driverId: "drv-1", value: NaN }] }),
    });
    const res = await PUT(req, { params: Promise.resolve({ id: "scn-1" }) });
    expect(res.status).toBe(400);
    expect(logAuditEventMock).not.toHaveBeenCalled();
  });

  it("rejects a driverId not owned by this org and never writes", async () => {
    const req = new NextRequest("http://localhost/x", {
      method: "PUT",
      body: JSON.stringify({ values: [{ driverId: "drv-other-org", value: 1 }] }),
    });
    const res = await PUT(req, { params: Promise.resolve({ id: "scn-1" }) });
    expect(res.status).toBe(400);
    expect(logAuditEventMock).not.toHaveBeenCalled();
    expect(valuesTable).toEqual([]);
  });

  it("rejects invalid JSON", async () => {
    const req = new NextRequest("http://localhost/x", { method: "PUT", body: "{bad json" });
    const res = await PUT(req, { params: Promise.resolve({ id: "scn-1" }) });
    expect(res.status).toBe(400);
  });
});

describe("PUT /api/forecast/scenarios/:id/drivers — audit guard", () => {
  it("persists the value and fires an audit event with actor and before/after", async () => {
    const req = new NextRequest("http://localhost/x", {
      method: "PUT",
      body: JSON.stringify({ values: [{ driverId: "drv-1", segmentKey: "us", value: 0.42 }] }),
    });
    const res = await PUT(req, { params: Promise.resolve({ id: "scn-1" }) });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.values).toEqual([{ scenarioId: "scn-1", driverId: "drv-1", segmentKey: "us", value: 0.42 }]);

    expect(logAuditEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        userId: "user-1",
        action: "forecast_driver_values.update",
        entityType: "forecast_scenario",
        entityId: "scn-1",
        changes: expect.objectContaining({
          driverValues: expect.objectContaining({
            before: [],
            after: [{ scenarioId: "scn-1", driverId: "drv-1", segmentKey: "us", value: 0.42 }],
          }),
        }),
      })
    );
  });
});
