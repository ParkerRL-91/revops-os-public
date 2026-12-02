import { describe, it, expect, vi, beforeEach } from "vitest";

const withTenantMock = vi.fn();
const clientUnsafeMock = vi.fn();

// Fixture rows served by the mocked `client.unsafe`. Dispatched by query
// shape: the row-level SELECT has an "ORDER BY status ASC, start_date DESC"
// clause and a LIMIT; the stats query has a GROUP BY rrs.status and no LIMIT.
let rowLevelRows: Array<Record<string, unknown>> = [];
let statsRows: Array<{ status: string; booked: number; recognized: number; deferred: number }> = [];

vi.mock("@/lib/auth/with-tenant", () => ({
  withTenant: withTenantMock,
}));

vi.mock("@/lib/db", () => ({
  client: {
    unsafe: clientUnsafeMock,
  },
  // db/schema back the field-visibility lookup in apply-field-visibility.ts;
  // findFirst resolving undefined means "no visibility config" (nothing hidden).
  db: { query: { organizations: { findFirst: vi.fn().mockResolvedValue(undefined) } } },
  schema: { organizations: { id: "organizations.id" } },
}));

const { GET } = await import("./route");

const ctx = {
  orgId: "org-1",
  userId: "user-1",
  hubId: "hub-1",
  role: "admin" as const,
  ownerHubspotId: null,
};

function makeRequest(qs = "") {
  return new Request(`http://localhost/api/rev-rec/schedules${qs}`);
}

beforeEach(() => {
  withTenantMock.mockReset();
  withTenantMock.mockResolvedValue(ctx);
  clientUnsafeMock.mockReset();
  rowLevelRows = [];
  statsRows = [];

  clientUnsafeMock.mockImplementation((sql: string) => {
    if (sql.includes("GROUP BY rrs.status")) {
      return Promise.resolve(statsRows);
    }
    if (sql.includes("ORDER BY status ASC")) {
      return Promise.resolve(rowLevelRows);
    }
    throw new Error(`Unexpected query shape: ${sql}`);
  });
});

describe("GET /api/rev-rec/schedules", () => {
  it("aggregates stats from every matching row, not just the LIMIT-ed page", async () => {
    // Simulate an org with more schedules than the row-level LIMIT: the
    // row-level query only returns 1 row (as if the real LIMIT truncated
    // it), but the stats query (no LIMIT) reports totals across all rows.
    rowLevelRows = [
      {
        id: "s1",
        deal_hubspot_id: "1",
        deal_name: "Deal 1",
        line_item_hubspot_id: null,
        line_item_name: "Product A",
        owner: null,
        company: null,
        total_amount: 1000,
        currency: "USD",
        start_date: "2026-01-01",
        end_date: null,
        duration_months: 12,
        recognition_method: "straight_line",
        monthly_schedule: [{ month: "2026-01", amount: 1000, recognized: true }],
        status: "active",
        created_at: "2026-01-01",
        updated_at: "2026-01-01",
      },
    ];
    statsRows = [
      { status: "active", booked: 50000, recognized: 30000, deferred: 20000 },
    ];

    const res = await GET(makeRequest());
    const body = await res.json();

    expect(body.count).toBe(1); // row-level page still truncated
    expect(body.stats.closed.totalBooked).toBe(50000); // but stats reflect the full set
    expect(body.stats.closed.totalRecognized).toBe(30000);
    expect(body.stats.closed.totalDeferred).toBe(20000);
    expect(body.stats.combined.totalBooked).toBe(50000);
  });

  it("combines closed and projected stats rows correctly", async () => {
    rowLevelRows = [];
    statsRows = [
      { status: "active", booked: 10000, recognized: 4000, deferred: 6000 },
      { status: "projected", booked: 2000, recognized: 500, deferred: 1500 },
    ];

    const res = await GET(makeRequest("?mode=all"));
    const body = await res.json();

    expect(body.stats.closed).toEqual({ totalBooked: 10000, totalRecognized: 4000, totalDeferred: 6000 });
    expect(body.stats.projected).toEqual({ totalBooked: 2000, totalRecognized: 500, totalDeferred: 1500 });
    expect(body.stats.combined).toEqual({ totalBooked: 12000, totalRecognized: 4500, totalDeferred: 7500 });
  });

  it("passes product and country filter params correctly to both queries", async () => {
    rowLevelRows = [];
    statsRows = [];

    let rowLevelParams: unknown[] = [];
    let statsParams: unknown[] = [];
    clientUnsafeMock.mockImplementation((sql: string, params: unknown[]) => {
      if (sql.includes("GROUP BY rrs.status")) {
        statsParams = params;
        expect(sql).toContain("line_item_name IN ($2)");
        expect(sql).toContain("deal_name ILIKE '%' || $3 || '%'");
        return Promise.resolve(statsRows);
      }
      if (sql.includes("ORDER BY status ASC")) {
        rowLevelParams = params;
        expect(sql).toContain("line_item_name IN ($3)");
        expect(sql).toContain("deal_name ILIKE '%' || $4 || '%'");
        return Promise.resolve(rowLevelRows);
      }
      throw new Error(`Unexpected query shape: ${sql}`);
    });

    await GET(makeRequest("?products=Product+A&country=UK"));

    expect(rowLevelParams).toEqual(["org-1", 1000, "Product A", "UK"]);
    expect(statsParams).toEqual(["org-1", "Product A", "UK"]);
  });

  it("scopes the stats query to a from/to month range without touching the row-level page", async () => {
    // regression: applying a year/date filter must keep the headline
    // stats server-sourced (full-table aggregate, no LIMIT), not fall back to
    // client sums over the LIMIT-ed row page. Simulate that truncation: the
    // row page has 1 row worth $1,000 but the range-scoped server aggregate
    // reports $50,000 across the full set.
    rowLevelRows = [
      {
        id: "s1",
        deal_hubspot_id: "1",
        deal_name: "Deal 1",
        total_amount: 1000,
        start_date: "2026-01-01",
        duration_months: 12,
        monthly_schedule: [{ month: "2026-01", amount: 1000, recognized: true }],
        status: "active",
      },
    ];
    statsRows = [
      { status: "active", booked: 50000, recognized: 30000, deferred: 20000 },
    ];

    let statsSql = "";
    let statsParams: unknown[] = [];
    let rowLevelSql = "";
    let rowLevelParams: unknown[] = [];
    clientUnsafeMock.mockImplementation((sql: string, params: unknown[]) => {
      if (sql.includes("GROUP BY rrs.status")) {
        statsSql = sql;
        statsParams = params;
        return Promise.resolve(statsRows);
      }
      if (sql.includes("ORDER BY status ASC")) {
        rowLevelSql = sql;
        rowLevelParams = params;
        return Promise.resolve(rowLevelRows);
      }
      throw new Error(`Unexpected query shape: ${sql}`);
    });

    const res = await GET(makeRequest("?from=2026-01-15&to=2026-12-31"));
    const body = await res.json();

    // Dates are truncated to months and bound as parameters on both the
    // allocation-range filter and the booked start-month condition.
    expect(statsSql).toContain("a->>'month' >= $2");
    expect(statsSql).toContain("a->>'month' <= $3");
    expect(statsSql).toContain("rrs.monthly_schedule->0->>'month' >= $2");
    expect(statsSql).toContain("rrs.monthly_schedule->0->>'month' <= $3");
    expect(statsSql).not.toContain("LIMIT");
    expect(statsParams).toEqual(["org-1", "2026-01", "2026-12"]);

    // Row-level page is unaffected by the date range.
    expect(rowLevelSql).not.toContain("a->>'month'");
    expect(rowLevelParams).toEqual(["org-1", 1000]);

    // Headline stats come from the server aggregate, not the truncated page.
    expect(body.count).toBe(1);
    expect(body.stats.closed.totalBooked).toBe(50000);
    expect(body.stats.closed.totalRecognized).toBe(30000);
    expect(body.stats.closed.totalDeferred).toBe(20000);
  });

  it("offsets product/country placeholders after date params in the stats query", async () => {
    rowLevelRows = [];
    statsRows = [];

    let statsSql = "";
    let statsParams: unknown[] = [];
    clientUnsafeMock.mockImplementation((sql: string, params: unknown[]) => {
      if (sql.includes("GROUP BY rrs.status")) {
        statsSql = sql;
        statsParams = params;
        return Promise.resolve(statsRows);
      }
      if (sql.includes("ORDER BY status ASC")) {
        return Promise.resolve(rowLevelRows);
      }
      throw new Error(`Unexpected query shape: ${sql}`);
    });

    await GET(makeRequest("?from=2025-09-01&to=2026-08-31&products=Product+A&country=UK"));

    expect(statsSql).toContain("line_item_name IN ($4)");
    expect(statsSql).toContain("deal_name ILIKE '%' || $5 || '%'");
    expect(statsParams).toEqual(["org-1", "2025-09", "2026-08", "Product A", "UK"]);
  });

  it("does not multiply booked by the allocation count (per-schedule lateral aggregate)", async () => {
    // An earlier stats query joined jsonb_array_elements directly, so
    // SUM(total_amount) counted each schedule once per monthly allocation
    // (12x for annual deals). The lateral subquery must aggregate allocations
    // per schedule so total_amount appears exactly once.
    rowLevelRows = [];
    statsRows = [];

    let statsSql = "";
    clientUnsafeMock.mockImplementation((sql: string) => {
      if (sql.includes("GROUP BY rrs.status")) {
        statsSql = sql;
        return Promise.resolve(statsRows);
      }
      if (sql.includes("ORDER BY status ASC")) {
        return Promise.resolve(rowLevelRows);
      }
      throw new Error(`Unexpected query shape: ${sql}`);
    });

    await GET(makeRequest());

    expect(statsSql).toContain("SUM(rrs.total_amount) AS booked");
    expect(statsSql).toContain("CROSS JOIN LATERAL (");
    expect(statsSql).not.toContain("jsonb_array_elements(rrs.monthly_schedule) AS alloc ON true");
  });

  it("returns zeroed stats when there are no matching schedules", async () => {
    rowLevelRows = [];
    statsRows = [];

    const res = await GET(makeRequest());
    const body = await res.json();

    expect(body.stats.closed).toEqual({ totalBooked: 0, totalRecognized: 0, totalDeferred: 0 });
    expect(body.stats.combined).toEqual({ totalBooked: 0, totalRecognized: 0, totalDeferred: 0 });
  });
});
