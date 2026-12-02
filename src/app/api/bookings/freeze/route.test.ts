import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const withTenantMock = vi.fn();
const selectMock = vi.fn();
const insertMock = vi.fn();
const logAuditEventMock = vi.fn();
const getOrgConfigSectionMock = vi.fn();
const resolveBulkDealsMock = vi.fn();

vi.mock("@/lib/auth/with-tenant", () => ({
  withTenant: withTenantMock,
}));

vi.mock("@/lib/db", () => ({
  db: {
    select: selectMock,
    insert: insertMock,
  },
  schema: {
    bookingsPeriodSnapshots: {
      id: "id",
      orgId: "org_id",
      period: "period",
      version: "version",
      totals: "totals",
      dealIds: "deal_ids",
      frozenBy: "frozen_by",
      frozenAt: "frozen_at",
      _name: "bookings_period_snapshots",
    },
  },
}));

vi.mock("@/lib/audit", () => ({
  logAuditEvent: logAuditEventMock,
  AUDIT_ACTIONS: { BOOKINGS_PERIOD_FREEZE: "bookings_period.freeze" },
}));

vi.mock("@/lib/config/registry", () => ({
  getOrgConfigSection: getOrgConfigSectionMock,
}));

vi.mock("@/lib/forecast/resolver", () => ({
  resolveBulkDeals: resolveBulkDealsMock,
}));

const { GET, POST } = await import("./route");

const adminCtx = {
  orgId: "org-1",
  userId: "user-1",
  hubId: "hub-1",
  role: "admin" as const,
  ownerHubspotId: null,
};

const DEFAULT_BOOKINGS_CONFIG = {
  types: [
    { id: "new_business", name: "New Business", archived: false },
    { id: "renewal", name: "Renewal", archived: false },
  ],
  rules: [
    { id: "legacy_renewal_substring", typeId: "renewal", scope: { match: "all" as const, rules: [{ field: "dealtype", operator: "contains" as const, value: "renewal" }] } },
  ],
  fallbackTypeId: "new_business",
  measure: "tcv" as const,
  recognitionTiming: "close_month" as const,
  pipelineWeightingSource: "deal_probability" as const,
  renewalDealTypeValue: "existingbusiness",
};

function makeDeal(overrides: Record<string, unknown> = {}) {
  return {
    hubspotId: "1",
    dealAmount: 1000,
    dealAmountHomeCurrency: 1000,
    exchangeRate: 1,
    dealARR: 1000,
    dealMRR: 0,
    closeDate: "2026-01-15",
    dealStage: "closedwon",
    pipeline: "default",
    dealProbability: 100,
    dealType: "",
    marketSegment: "default",
    dealOwner: "",
    isClosedWon: true,
    isClosed: true,
    companyName: "",
    lineItems: [],
    ...overrides,
  };
}

function mockLatestSnapshotLookup(rows: unknown[]) {
  selectMock.mockReturnValueOnce({
    from: () => ({
      where: () => ({
        orderBy: () => ({
          limit: vi.fn().mockResolvedValue(rows),
        }),
      }),
    }),
  });
}

function getRequest(period: string | null) {
  const url = period ? `http://localhost/api/bookings/freeze?period=${period}` : "http://localhost/api/bookings/freeze";
  return new NextRequest(url);
}

function postRequest(body?: unknown) {
  return new Request("http://localhost/api/bookings/freeze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }) as never;
}

beforeEach(() => {
  withTenantMock.mockReset();
  withTenantMock.mockResolvedValue(adminCtx);
  selectMock.mockReset();
  insertMock.mockReset();
  logAuditEventMock.mockReset();
  getOrgConfigSectionMock.mockReset();
  getOrgConfigSectionMock.mockImplementation((_orgId: string, key: string) => {
    if (key === "bookingsConfig") return Promise.resolve(DEFAULT_BOOKINGS_CONFIG);
    if (key === "stageClassification") return Promise.resolve({ overrides: {} });
    throw new Error(`Unexpected config section: ${key}`);
  });
  resolveBulkDealsMock.mockReset();
  resolveBulkDealsMock.mockResolvedValue([]);
});

describe("GET /api/bookings/freeze", () => {
  it("rejects a malformed period", async () => {
    const res = await GET(getRequest("not-a-period"));
    expect(res.status).toBe(400);
  });

  it("rejects a missing period", async () => {
    const res = await GET(getRequest(null));
    expect(res.status).toBe(400);
  });

  // ── Guard 1: backward-compat — an unfrozen period has no snapshot and
  // computes live from resolveBulkDeals exactly as before this table existed.
  it("returns frozen: null and a live total for a period with no snapshot", async () => {
    mockLatestSnapshotLookup([]);
    resolveBulkDealsMock.mockResolvedValue([
      makeDeal({ hubspotId: "1", closeDate: "2026-01-10", dealAmountHomeCurrency: 5000 }),
      makeDeal({ hubspotId: "2", closeDate: "2026-02-01", dealAmountHomeCurrency: 9999 }), // outside period
    ]);

    const res = await GET(getRequest("2026-01"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.frozen).toBeNull();
    expect(body.live.dealCount).toBe(1);
    expect(body.live.totals).toEqual([{ typeId: "new_business", segment: "default", total: 5000 }]);
  });

  it("excludes deals that are not closed-won from the live total", async () => {
    mockLatestSnapshotLookup([]);
    resolveBulkDealsMock.mockResolvedValue([
      makeDeal({ hubspotId: "1", closeDate: "2026-01-10", isClosedWon: false, dealAmountHomeCurrency: 5000 }),
    ]);

    const res = await GET(getRequest("2026-01"));
    const body = await res.json();
    expect(body.live.dealCount).toBe(0);
    expect(body.live.totals).toEqual([]);
  });

  it("returns the latest frozen snapshot alongside the live total", async () => {
    mockLatestSnapshotLookup([
      { id: "snap-1", orgId: "org-1", period: "2026-01", version: 2, totals: [{ typeId: "new_business", segment: "default", total: 4000 }], dealIds: ["1"], frozenBy: "user-1", frozenAt: new Date("2026-02-01") },
    ]);
    resolveBulkDealsMock.mockResolvedValue([
      makeDeal({ hubspotId: "1", closeDate: "2026-01-10", dealAmountHomeCurrency: 5000 }),
    ]);

    const res = await GET(getRequest("2026-01"));
    const body = await res.json();

    expect(body.frozen.version).toBe(2);
    expect(body.frozen.totals).toEqual([{ typeId: "new_business", segment: "default", total: 4000 }]);
    // Live total reflects the CURRENT (edited) deal value — proving the
    // frozen snapshot did not change even though live now differs.
    expect(body.live.totals).toEqual([{ typeId: "new_business", segment: "default", total: 5000 }]);
  });
});

describe("POST /api/bookings/freeze", () => {
  it("rejects non-admin callers", async () => {
    withTenantMock.mockResolvedValue({ ...adminCtx, role: "manager" as const });
    const res = await POST(postRequest({ period: "2026-01" }));
    expect(res.status).toBe(403);
  });

  it("rejects a malformed period", async () => {
    const res = await POST(postRequest({ period: "bad" }));
    expect(res.status).toBe(400);
  });

  it("rejects invalid JSON", async () => {
    const req = new Request("http://localhost/api/bookings/freeze", {
      method: "POST",
      body: "not json",
    }) as never;
    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  // ── Guard 4: audit — every freeze fires logAuditEvent with actor + before/after.
  it("freezes a period, inserts version 1 on first freeze, and audit-logs it", async () => {
    mockLatestSnapshotLookup([]);
    resolveBulkDealsMock.mockResolvedValue([
      makeDeal({ hubspotId: "1", closeDate: "2026-01-10", dealAmountHomeCurrency: 5000 }),
    ]);

    const returningMock = vi.fn().mockResolvedValue([
      { id: "snap-1", orgId: "org-1", period: "2026-01", version: 1, totals: [{ typeId: "new_business", segment: "default", total: 5000 }], dealIds: ["1"], frozenBy: "user-1", frozenAt: new Date() },
    ]);
    const valuesMock = vi.fn().mockReturnValue({ returning: returningMock });
    insertMock.mockReturnValue({ values: valuesMock });

    const res = await POST(postRequest({ period: "2026-01" }));
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(body.version).toBe(1);
    expect(valuesMock).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        period: "2026-01",
        version: 1,
        totals: [{ typeId: "new_business", segment: "default", total: 5000 }],
        dealIds: ["1"],
      })
    );

    expect(logAuditEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        userId: "user-1",
        action: "bookings_period.freeze",
        entityType: "bookings_period_snapshot",
        changes: expect.objectContaining({
          totals: expect.objectContaining({ before: null }),
        }),
      })
    );
  });

  // ── Guard 2: config round-trip / append-only versioning — re-freezing
  // inserts a NEW higher version rather than overwriting the prior one.
  it("re-freezing an already-frozen period inserts version 2, not an overwrite", async () => {
    mockLatestSnapshotLookup([
      { id: "snap-1", orgId: "org-1", period: "2026-01", version: 1, totals: [{ typeId: "new_business", segment: "default", total: 4000 }], dealIds: ["1"], frozenBy: "user-1", frozenAt: new Date() },
    ]);
    resolveBulkDealsMock.mockResolvedValue([
      makeDeal({ hubspotId: "1", closeDate: "2026-01-10", dealAmountHomeCurrency: 5000 }),
    ]);

    const returningMock = vi.fn().mockResolvedValue([
      { id: "snap-2", orgId: "org-1", period: "2026-01", version: 2, totals: [{ typeId: "new_business", segment: "default", total: 5000 }], dealIds: ["1"], frozenBy: "user-1", frozenAt: new Date() },
    ]);
    const valuesMock = vi.fn().mockReturnValue({ returning: returningMock });
    insertMock.mockReturnValue({ values: valuesMock });

    const res = await POST(postRequest({ period: "2026-01" }));
    const body = await res.json();

    expect(body.version).toBe(2);
    expect(valuesMock).toHaveBeenCalledWith(expect.objectContaining({ version: 2 }));
    expect(logAuditEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        changes: expect.objectContaining({
          totals: expect.objectContaining({
            before: [{ typeId: "new_business", segment: "default", total: 4000 }],
            after: [{ typeId: "new_business", segment: "default", total: 5000 }],
          }),
        }),
      })
    );
  });
});
