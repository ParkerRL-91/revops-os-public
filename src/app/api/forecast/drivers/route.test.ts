import { describe, it, expect, vi, beforeEach } from "vitest";

const withTenantMock = vi.fn();
const logAuditEventMock = vi.fn();

const ctx = {
  orgId: "org-1",
  userId: "user-1",
  hubId: "hub-1",
  role: "admin" as const,
  ownerHubspotId: null,
};

let driverTable: Array<{
  id: string;
  orgId: string;
  key: string;
  label: string;
  defaultValue: number;
  archived: boolean;
  updatedAt?: Date;
}> = [];
let nextId = 1;

vi.mock("@/lib/auth/with-tenant", () => ({
  withTenant: withTenantMock,
}));

vi.mock("@/lib/audit", () => ({
  logAuditEvent: logAuditEventMock,
  AUDIT_ACTIONS: { FORECAST_DRIVER_DEFINITION_UPDATE: "forecast_driver_definition.update" },
}));

vi.mock("@/lib/db/forecast-schema", () => ({
  forecastDriverDefinitions: { id: "id", orgId: "org_id", _name: "forecast_driver_definitions" },
}));

vi.mock("@/lib/db", () => ({
  db: {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        // Return copies so a later update()'s Object.assign onto the live
        // table row can't retroactively mutate an already-returned
        // "existing" snapshot a route handler is holding onto.
        where: vi.fn(() => Promise.resolve(driverTable.filter((d) => d.orgId === "org-1").map((d) => ({ ...d })))),
      })),
    })),
    insert: vi.fn(() => ({
      values: vi.fn((row: { orgId: string; key: string; label: string; defaultValue: number }) => ({
        returning: vi.fn(() => {
          if (driverTable.some((d) => d.orgId === row.orgId && d.key === row.key)) {
            const err = new Error("duplicate") as Error & { code?: string };
            err.code = "23505";
            throw err;
          }
          const created = { id: `drv-${nextId++}`, archived: false, ...row };
          driverTable.push(created);
          return Promise.resolve([created]);
        }),
      })),
    })),
    update: vi.fn(() => ({
      set: vi.fn((updates: Record<string, unknown>) => ({
        where: vi.fn(() => ({
          returning: vi.fn(() => {
            // The mocked update() chain can't parse a real `.where(eq(id, x))`
            // call, so the route test drives which row to update via this
            // module-level id set immediately before each PUT call.
            const target = driverTable.find((d) => d.id === currentUpdateId)!;
            Object.assign(target, updates);
            return Promise.resolve([target]);
          }),
        })),
      })),
    })),
  },
}));

let currentUpdateId = "";

const { GET, POST, PUT } = await import("./route");

beforeEach(() => {
  withTenantMock.mockReset();
  logAuditEventMock.mockReset();
  withTenantMock.mockResolvedValue(ctx);
  driverTable = [];
  nextId = 1;
  currentUpdateId = "";
});

describe("GET /api/forecast/drivers", () => {
  it("lists only this org's driver definitions", async () => {
    driverTable = [
      { id: "drv-1", orgId: "org-1", key: "expansion_rate", label: "Expansion Rate", defaultValue: 0.1, archived: false },
      { id: "drv-2", orgId: "org-2", key: "other", label: "Other", defaultValue: 0, archived: false },
    ];
    const res = await GET();
    const body = await res.json();
    expect(body.drivers).toHaveLength(1);
    expect(body.drivers[0].key).toBe("expansion_rate");
  });
});

describe("POST /api/forecast/drivers — validation guard", () => {
  it("rejects viewers", async () => {
    withTenantMock.mockResolvedValue({ ...ctx, role: "viewer" as const });
    const req = new Request("http://localhost/x", { method: "POST", body: JSON.stringify({ key: "x", label: "X" }) });
    const res = await POST(req);
    expect(res.status).toBe(403);
  });

  it("rejects a key that fails the [a-z0-9_]+ allowlist and never writes", async () => {
    const req = new Request("http://localhost/x", {
      method: "POST",
      body: JSON.stringify({ key: "Expansion Rate!", label: "Expansion Rate" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
    expect(logAuditEventMock).not.toHaveBeenCalled();
    expect(driverTable).toHaveLength(0);
  });

  it("rejects a missing label", async () => {
    const req = new Request("http://localhost/x", { method: "POST", body: JSON.stringify({ key: "expansion_rate" }) });
    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  it("rejects a non-numeric defaultValue", async () => {
    const req = new Request("http://localhost/x", {
      method: "POST",
      body: JSON.stringify({ key: "expansion_rate", label: "Expansion Rate", defaultValue: "not-a-number" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  it("rejects invalid JSON", async () => {
    const req = new Request("http://localhost/x", { method: "POST", body: "{bad" });
    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  it("rejects a duplicate key with 409", async () => {
    driverTable = [{ id: "drv-1", orgId: "org-1", key: "expansion_rate", label: "Expansion Rate", defaultValue: 0.1, archived: false }];
    const req = new Request("http://localhost/x", {
      method: "POST",
      body: JSON.stringify({ key: "expansion_rate", label: "Dup" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(409);
  });
});

describe("POST /api/forecast/drivers — audit guard", () => {
  it("creates a driver and fires an audit event with actor and before/after", async () => {
    const req = new Request("http://localhost/x", {
      method: "POST",
      body: JSON.stringify({ key: "expansion_rate", label: "Expansion Rate", defaultValue: 0.1 }),
    });
    const res = await POST(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.driver.key).toBe("expansion_rate");

    expect(logAuditEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        userId: "user-1",
        action: "forecast_driver_definition.update",
        entityType: "forecast_driver_definition",
        changes: expect.objectContaining({
          driver: expect.objectContaining({
            before: null,
            after: expect.objectContaining({ key: "expansion_rate", label: "Expansion Rate", defaultValue: 0.1 }),
          }),
        }),
      })
    );
  });
});

describe("PUT /api/forecast/drivers — validation + audit guard", () => {
  it("404s when the driver doesn't belong to this org", async () => {
    driverTable = [{ id: "drv-1", orgId: "org-2", key: "x", label: "X", defaultValue: 0, archived: false }];
    const req = new Request("http://localhost/x", { method: "PUT", body: JSON.stringify({ id: "drv-1", label: "Y" }) });
    const res = await PUT(req);
    expect(res.status).toBe(404);
    expect(logAuditEventMock).not.toHaveBeenCalled();
  });

  it("rejects a non-numeric defaultValue update and never writes", async () => {
    driverTable = [{ id: "drv-1", orgId: "org-1", key: "x", label: "X", defaultValue: 0, archived: false }];
    const req = new Request("http://localhost/x", { method: "PUT", body: JSON.stringify({ id: "drv-1", defaultValue: "not-a-number" }) });
    const res = await PUT(req);
    expect(res.status).toBe(400);
    expect(logAuditEventMock).not.toHaveBeenCalled();
  });

  it("archives a driver and fires an audit event with before/after", async () => {
    driverTable = [{ id: "drv-1", orgId: "org-1", key: "expansion_rate", label: "Expansion Rate", defaultValue: 0.1, archived: false }];
    currentUpdateId = "drv-1";
    const req = new Request("http://localhost/x", { method: "PUT", body: JSON.stringify({ id: "drv-1", archived: true }) });
    const res = await PUT(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.driver.archived).toBe(true);
    expect(logAuditEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "forecast_driver_definition.update",
        entityId: "drv-1",
        changes: expect.objectContaining({
          archived: { before: false, after: true },
        }),
      })
    );
  });
});
