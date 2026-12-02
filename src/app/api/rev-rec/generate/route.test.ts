import { describe, it, expect, vi, beforeEach } from "vitest";

const withTenantMock = vi.fn();
const clientUnsafeMock = vi.fn();
const findFirstMock = vi.fn();

// Fixture tables the mocked `client.unsafe` dispatches against, keyed by
// recognizable substrings of the query text (mirrors the sequence of calls
// generate/route.ts actually issues).
let closedDeals: Array<Record<string, unknown>> = [];
let associations: Array<Record<string, unknown>> = [];
let lineItems: Array<Record<string, unknown>> = [];
let lockedPeriods: Array<{ period: string }> = [];
const upsertedSchedules: Array<{
  dealHubspotId: string;
  lineItemHubspotId: string | null;
  totalAmount: number;
  currency: string;
  durationMonths: number;
  recognitionMethod: string;
  monthlySchedule: Array<{ month: string; amount: number; recognized: boolean }>;
}> = [];

vi.mock("@/lib/auth/with-tenant", () => ({
  withTenant: withTenantMock,
}));

vi.mock("@/lib/db", () => ({
  client: {
    unsafe: clientUnsafeMock,
  },
  db: {
    query: {
      organizations: {
        findFirst: findFirstMock,
      },
    },
  },
  schema: {
    organizations: { id: "id", _name: "organizations" },
  },
}));

const { POST } = await import("./route");

const ctx = {
  orgId: "org-1",
  userId: "user-1",
  hubId: "hub-1",
  role: "admin" as const,
  ownerHubspotId: null,
};

beforeEach(() => {
  withTenantMock.mockReset();
  withTenantMock.mockResolvedValue(ctx);
  findFirstMock.mockReset();
  findFirstMock.mockResolvedValue(undefined); // no org row → default currency fallback
  closedDeals = [];
  associations = [];
  lineItems = [];
  upsertedSchedules.length = 0;

  lockedPeriods = [];

  clientUnsafeMock.mockReset();
  clientUnsafeMock.mockImplementation((sql: string, params: unknown[]) => {
    if (sql.includes("FROM rev_rec_period_locks")) {
      return Promise.resolve(lockedPeriods);
    }
    if (sql.includes("DELETE FROM rev_rec_schedules")) {
      return Promise.resolve([]);
    }
    if (sql.includes("INSERT INTO rev_rec_schedules")) {
      const [
        , // orgId
        dealHubspotId,
        , // dealName
        lineItemHubspotId,
        , // lineItemName
        , // owner
        , // company
        totalAmount,
        currency,
        , // startDate
        , // endDate
        durationMonths,
        recognitionMethod,
        monthlySchedule,
      ] = params as unknown[];
      upsertedSchedules.push({
        dealHubspotId: dealHubspotId as string,
        lineItemHubspotId: lineItemHubspotId as string | null,
        totalAmount: totalAmount as number,
        currency: currency as string,
        durationMonths: durationMonths as number,
        recognitionMethod: recognitionMethod as string,
        monthlySchedule: JSON.parse(monthlySchedule as string),
      });
      return Promise.resolve([]);
    }
    if (sql.includes("FROM crm_associations")) {
      return Promise.resolve(associations);
    }
    if (sql.includes("object_type = 'line_items'")) {
      return Promise.resolve(lineItems);
    }
    if (sql.includes("hs_is_closed_won' = 'true'")) {
      return Promise.resolve(closedDeals);
    }
    throw new Error(`Unexpected query: ${sql}`);
  });
});

function makeRequest(body: unknown = { mode: "closed" }) {
  return new Request("http://localhost/api/rev-rec/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/rev-rec/generate", () => {
  it("rejects non-admin callers", async () => {
    withTenantMock.mockResolvedValue({ ...ctx, role: "viewer" as const });

    const res = await POST(makeRequest());

    expect(res.status).toBe(403);
    expect(upsertedSchedules).toHaveLength(0);
  });

  it("converts a non-EUR deal's line item to home currency before persisting the schedule total", async () => {
    // USD deal: line item ACV = 100,000 USD (transaction currency).
    // hs_closed_amount_in_home_currency = 137,000 EUR for a deal `amount` of
    // 100,000 USD ⇒ derived FX = 1.37. The persisted schedule total must be
    // the home-currency TCV (100,000 × 1.37 = 137,000), not the raw 100,000.
    closedDeals = [
      {
        hubspot_id: "deal-usd-1",
        dealname: "Acme Corp (USD)",
        deal_amount: "100000",
        deal_amount_home_currency: "137000",
        closedate: "2026-01-15",
        owner_id: "owner-1",
        is_closed_won: "true",
        dealstage: "closedwon",
        probability: "100",
        currency_code: "USD",
      },
    ];
    associations = [{ deal_id: "deal-usd-1", li_id: "li-1" }];
    lineItems = [
      {
        hubspot_id: "li-1",
        properties: {
          amount: "100000",
          hs_recurring_billing_period: "P12M",
          name: "Annual Subscription",
        },
      },
    ];

    const res = await POST(makeRequest());
    expect(res.status).toBe(200);

    expect(upsertedSchedules).toHaveLength(1);
    expect(upsertedSchedules[0].totalAmount).toBeCloseTo(137000, 5);
  });

  it("splits a multi-line-item deal's TCV across items without leaking rounding error", async () => {
    // Three line items on one EUR deal (FX = 1) whose ACVs don't divide
    // evenly across a 36-month term, exercising the same rounding path the
    // straight-line schedule uses in production.
    closedDeals = [
      {
        hubspot_id: "deal-multi-1",
        dealname: "Multi-Line Co",
        deal_amount: "100000",
        deal_amount_home_currency: "100000",
        closedate: "2026-01-15",
        owner_id: "owner-1",
        is_closed_won: "true",
        dealstage: "closedwon",
        probability: "100",
        currency_code: "EUR",
      },
    ];
    associations = [
      { deal_id: "deal-multi-1", li_id: "li-a" },
      { deal_id: "deal-multi-1", li_id: "li-b" },
      { deal_id: "deal-multi-1", li_id: "li-c" },
    ];
    lineItems = [
      {
        hubspot_id: "li-a",
        properties: { amount: "10000.33", hs_recurring_billing_period: "P36M", name: "Line A" },
      },
      {
        hubspot_id: "li-b",
        properties: { amount: "5000.33", hs_recurring_billing_period: "P36M", name: "Line B" },
      },
      {
        hubspot_id: "li-c",
        properties: { amount: "2500.34", hs_recurring_billing_period: "P36M", name: "Line C" },
      },
    ];

    const res = await POST(makeRequest());
    const body = await res.json();
    expect(res.status).toBe(200);

    expect(upsertedSchedules).toHaveLength(3);
    const total = upsertedSchedules.reduce((sum, s) => sum + s.totalAmount, 0);
    // TCV per item = ACV × FX × (36/12) = ACV × 3
    const expectedTotal = (10000.33 + 5000.33 + 2500.34) * 3;
    expect(total).toBeCloseTo(expectedTotal, 2);
    expect(body.totalAmount).toBeCloseTo(expectedTotal, 2);
  });

  it("persists an enterprise-scale deal's schedule total without float32 precision loss", async () => {
    // rev_rec_schedules.total_amount is `numeric(14,2)` (previously `real`,
    // which loses more than 1 cent of precision above ~$16.78M). A single
    // line item well above that threshold must round-trip to the exact
    // cent, not get silently coerced to a nearby float32-representable
    // value.
    closedDeals = [
      {
        hubspot_id: "deal-enterprise-1",
        dealname: "Enterprise Co",
        deal_amount: "20000000.33",
        deal_amount_home_currency: "20000000.33",
        closedate: "2026-01-15",
        owner_id: "owner-1",
        is_closed_won: "true",
        dealstage: "closedwon",
        probability: "100",
        currency_code: "EUR",
      },
    ];
    associations = [];
    lineItems = [];

    const res = await POST(makeRequest());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(upsertedSchedules).toHaveLength(1);
    expect(upsertedSchedules[0].totalAmount).toBe(20000000.33);
    expect(body.totalAmount).toBeCloseTo(20000000.33, 2);
  });

  it("does not persist a schedule for a deal with a genuinely missing/zero amount", async () => {
    // A closed-won deal with no line items and a zero deal amount should
    // produce no schedule at all — not a $0 schedule that would mask real
    // "missing schedule" leakage.
    closedDeals = [
      {
        hubspot_id: "deal-zero-1",
        dealname: "Zero Amount Co",
        deal_amount: "0",
        deal_amount_home_currency: "0",
        closedate: "2026-01-15",
        owner_id: "owner-1",
        is_closed_won: "true",
        dealstage: "closedwon",
        probability: "100",
        currency_code: "EUR",
      },
    ];
    associations = [];
    lineItems = [];

    const res = await POST(makeRequest());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.generated).toBe(0);
    expect(upsertedSchedules).toHaveLength(0);
  });

  // ── policy scoping + period close/lock ──

  function makeServicesDeal() {
    closedDeals = [
      {
        hubspot_id: "deal-policy-1",
        dealname: "Policy Co",
        deal_amount: "12000",
        deal_amount_home_currency: "12000",
        closedate: "2026-01-15",
        owner_id: "owner-1",
        is_closed_won: "true",
        dealstage: "closedwon",
        probability: "100",
        currency_code: "EUR",
        dealtype: "services",
      },
    ];
    associations = [{ deal_id: "deal-policy-1", li_id: "li-services-1" }];
    lineItems = [
      {
        hubspot_id: "li-services-1",
        properties: {
          amount: "12000",
          hs_recurring_billing_period: "P12M",
          name: "Services Line",
        },
      },
    ];
  }

  it("applies a policy scoped to a deal field to matching deals and falls back elsewhere", async () => {
    findFirstMock.mockResolvedValue({
      orgConfig: {
        revRec: {
          defaultMethod: "straight_line",
          policies: [
            {
              id: "policy-services",
              name: "Services back-loaded",
              scope: { match: "all", rules: [{ field: "dealtype", operator: "eq", value: "services" }] },
              method: "back_loaded",
            },
          ],
        },
      },
    });
    makeServicesDeal();
    // A second, non-services deal exercises the fallback path.
    closedDeals.push({
      hubspot_id: "deal-fallback-1",
      dealname: "Fallback Co",
      deal_amount: "6000",
      deal_amount_home_currency: "6000",
      closedate: "2026-01-15",
      owner_id: "owner-1",
      is_closed_won: "true",
      dealstage: "closedwon",
      probability: "100",
      currency_code: "EUR",
      dealtype: "newbusiness",
    });

    const res = await POST(makeRequest());
    expect(res.status).toBe(200);

    const servicesSchedule = upsertedSchedules.find((s) => s.dealHubspotId === "deal-policy-1");
    expect(servicesSchedule?.recognitionMethod).toBe("back_loaded");
  });

  it("unset policies (default []) applies the default method to every deal, unchanged", async () => {
    findFirstMock.mockResolvedValue({ orgConfig: { revRec: { defaultMethod: "straight_line" } } });
    makeServicesDeal();

    const res = await POST(makeRequest());
    expect(res.status).toBe(200);
    expect(upsertedSchedules[0].recognitionMethod).toBe("straight_line");
  });

  it("blocks regeneration of a schedule whose allocations fall inside a closed period", async () => {
    // Deal closes 2026-01-15 with no explicit billing start, so the line item's
    // effective start (first-of-next-month) is 2026-02 for 12 months — closing
    // "2026-02" must block this entire schedule from being (re)written.
    makeServicesDeal();
    lockedPeriods = [{ period: "2026-02" }];

    const res = await POST(makeRequest());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(upsertedSchedules).toHaveLength(0);
    expect(body.generated).toBe(0);
    expect(body.blockedByPeriodLock).toBe(1);
  });

  it("does not block a schedule whose allocations fall entirely outside the closed period", async () => {
    makeServicesDeal();
    lockedPeriods = [{ period: "2020-01" }]; // long before this schedule's months

    const res = await POST(makeRequest());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(upsertedSchedules).toHaveLength(1);
    expect(body.blockedByPeriodLock).toBe(0);
  });

  it("with no closed periods (the default), regenerates exactly as before period locks existed", async () => {
    makeServicesDeal();
    lockedPeriods = [];

    const res = await POST(makeRequest());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(upsertedSchedules).toHaveLength(1);
    expect(body.blockedByPeriodLock).toBe(0);
  });
});
