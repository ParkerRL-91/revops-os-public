import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const withTenantMock = vi.fn();
const getOrgConfigSectionMock = vi.fn();
const limitMock = vi.fn();
const whereMock = vi.fn(() => ({ limit: limitMock }));
const fromMock = vi.fn(() => ({ where: whereMock }));
const selectMock = vi.fn(() => ({ from: fromMock }));

vi.mock("@/lib/auth/with-tenant", () => ({
  withTenant: withTenantMock,
}));

vi.mock("@/lib/db", () => ({
  db: { select: selectMock },
  schema: {
    crmObjects: { orgId: "org_id", objectType: "object_type", properties: "properties", _name: "crm_objects" },
  },
}));

vi.mock("@/lib/config/registry", () => ({
  getOrgConfigSection: getOrgConfigSectionMock,
}));

const { POST } = await import("./route");

const ctx = {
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
    {
      id: "legacy_renewal_substring",
      typeId: "renewal",
      scope: { match: "all" as const, rules: [{ field: "dealtype", operator: "contains" as const, value: "renewal" }] },
    },
  ],
  fallbackTypeId: "new_business",
  measure: "tcv" as const,
  recognitionTiming: "close_month" as const,
  pipelineWeightingSource: "deal_probability" as const,
  renewalDealTypeValue: "existingbusiness",
};

function makeRequest(body: unknown) {
  return new NextRequest("http://localhost/api/bookings/classify-preview", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  withTenantMock.mockReset().mockResolvedValue(ctx);
  getOrgConfigSectionMock.mockReset().mockResolvedValue(DEFAULT_BOOKINGS_CONFIG);
  limitMock.mockReset();
});

describe("POST /api/bookings/classify-preview — backward-compat (no candidate rules)", () => {
  it("classifies live deals using the currently-saved bookingsConfig when no rules override is supplied", async () => {
    limitMock.mockResolvedValue([
      { properties: { dealtype: "New Business" } },
      { properties: { dealtype: "Annual Renewal" } },
      { properties: { dealtype: "New Business" } },
    ]);

    const res = await POST(makeRequest({}));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.totalDeals).toBe(3);
    expect(body.results).toEqual(
      expect.arrayContaining([
        { typeId: "new_business", name: "New Business", count: 2 },
        { typeId: "renewal", name: "Renewal", count: 1 },
      ])
    );
  });
});

describe("POST /api/bookings/classify-preview — candidate rules preview", () => {
  it("previews a not-yet-saved rule set without persisting anything", async () => {
    limitMock.mockResolvedValue([
      { properties: { dealtype: "expansion" } },
      { properties: { dealtype: "expansion" } },
      { properties: { dealtype: "new" } },
    ]);

    const res = await POST(
      makeRequest({
        rules: [
          {
            id: "expansion_rule",
            typeId: "renewal",
            scope: { match: "all", rules: [{ field: "dealtype", operator: "eq", value: "expansion" }] },
          },
        ],
        fallbackTypeId: "new_business",
      })
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.results).toEqual(
      expect.arrayContaining([
        { typeId: "renewal", name: "Renewal", count: 2 },
        { typeId: "new_business", name: "New Business", count: 1 },
      ])
    );
  });
});

describe("POST /api/bookings/classify-preview — validation guard", () => {
  it("rejects a candidate rule whose scope is not a valid FilterGroup", async () => {
    const res = await POST(
      makeRequest({
        rules: [{ id: "bad", typeId: "renewal", scope: { match: "all", rules: [{ field: "dealtype", operator: "not_a_real_operator", value: "x" }] } }],
      })
    );
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error).toBeTruthy();
    expect(limitMock).not.toHaveBeenCalled();
  });

  it("rejects a non-object request body", async () => {
    const res = await POST(makeRequest([1, 2, 3]));
    expect(res.status).toBe(400);
  });
});

describe("POST /api/bookings/classify-preview — never writes", () => {
  it("never calls db.insert/update — this endpoint is read-only", async () => {
    limitMock.mockResolvedValue([]);
    await POST(makeRequest({}));
    // Only select() is mocked/available on db — an update/insert call would
    // throw (undefined is not a function), which vitest would surface as a
    // test failure, proving no write path exists in this route.
    expect(selectMock).toHaveBeenCalled();
  });
});
