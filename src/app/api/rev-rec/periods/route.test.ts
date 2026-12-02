import { describe, it, expect, vi, beforeEach } from "vitest";

const withTenantMock = vi.fn();
const clientUnsafeMock = vi.fn();
const logAuditEventMock = vi.fn();

let lockedPeriods: Array<{ period: string; locked_by: string | null; locked_at: string }> = [];

vi.mock("@/lib/auth/with-tenant", () => ({
  withTenant: withTenantMock,
}));

vi.mock("@/lib/db", () => ({
  client: { unsafe: clientUnsafeMock },
}));

vi.mock("@/lib/audit", () => ({
  logAuditEvent: logAuditEventMock,
  AUDIT_ACTIONS: {
    REV_REC_PERIOD_CLOSE: "rev_rec_period.close",
    REV_REC_PERIOD_REOPEN: "rev_rec_period.reopen",
  },
}));

const { GET, POST, DELETE } = await import("./route");

const adminCtx = {
  orgId: "org-1",
  userId: "user-1",
  hubId: "hub-1",
  role: "admin" as const,
  ownerHubspotId: null,
};

function makeRequest(method: string, body?: unknown) {
  return new Request("http://localhost/api/rev-rec/periods", {
    method,
    headers: { "Content-Type": "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

beforeEach(() => {
  withTenantMock.mockReset();
  withTenantMock.mockResolvedValue(adminCtx);
  logAuditEventMock.mockReset();
  lockedPeriods = [];

  clientUnsafeMock.mockReset();
  clientUnsafeMock.mockImplementation((sql: string) => {
    if (sql.includes("SELECT period, locked_by, locked_at")) {
      return Promise.resolve(lockedPeriods);
    }
    if (sql.includes("INSERT INTO rev_rec_period_locks")) {
      return Promise.resolve([]);
    }
    if (sql.includes("DELETE FROM rev_rec_period_locks")) {
      return Promise.resolve([]);
    }
    throw new Error(`Unexpected query: ${sql}`);
  });
});

describe("GET /api/rev-rec/periods", () => {
  it("returns an empty list when no periods are closed (the default)", async () => {
    const res = await GET();
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.periods).toEqual([]);
  });

  it("lists closed periods", async () => {
    lockedPeriods = [{ period: "2026-01", locked_by: "user-1", locked_at: "2026-02-01T00:00:00Z" }];
    const res = await GET();
    const body = await res.json();
    expect(body.periods).toEqual([
      { period: "2026-01", lockedBy: "user-1", lockedAt: "2026-02-01T00:00:00Z" },
    ]);
  });
});

describe("POST /api/rev-rec/periods (close)", () => {
  it("rejects non-admin callers", async () => {
    withTenantMock.mockResolvedValue({ ...adminCtx, role: "viewer" as const });
    const res = await POST(makeRequest("POST", { period: "2026-01" }));
    expect(res.status).toBe(403);
  });

  it("rejects a malformed period", async () => {
    const res = await POST(makeRequest("POST", { period: "not-a-period" }));
    expect(res.status).toBe(400);
  });

  it("rejects a missing period", async () => {
    const res = await POST(makeRequest("POST", {}));
    expect(res.status).toBe(400);
  });

  it("closes a valid period and audit-logs the close", async () => {
    const res = await POST(makeRequest("POST", { period: "2026-01" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({ period: "2026-01", closed: true });
    expect(logAuditEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "rev_rec_period.close",
        entityId: "2026-01",
        changes: { period: { before: null, after: "2026-01" } },
      })
    );
  });
});

describe("DELETE /api/rev-rec/periods (reopen)", () => {
  it("rejects non-admin callers", async () => {
    withTenantMock.mockResolvedValue({ ...adminCtx, role: "manager" as const });
    const res = await DELETE(makeRequest("DELETE", { period: "2026-01" }));
    expect(res.status).toBe(403);
  });

  it("rejects a malformed period", async () => {
    const res = await DELETE(makeRequest("DELETE", { period: "2026" }));
    expect(res.status).toBe(400);
  });

  it("reopens a period and audit-logs the reopen", async () => {
    const res = await DELETE(makeRequest("DELETE", { period: "2026-01" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({ period: "2026-01", closed: false });
    expect(logAuditEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "rev_rec_period.reopen",
        entityId: "2026-01",
        changes: { period: { before: "2026-01", after: null } },
      })
    );
  });
});
