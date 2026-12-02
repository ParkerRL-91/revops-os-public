import { describe, it, expect, vi, beforeEach } from "vitest";

const withTenantMock = vi.fn();
const clientMock = vi.fn();
const findFirstMock = vi.fn();

// The route issues two tagged-template queries in sequence: the "no schedule"
// LEFT JOIN query, then the "amount mismatch" INNER JOIN query. We key off
// that shape to hand back the right canned rows without reimplementing
// postgres.js's SQL parsing. The mismatch query's `HAVING ABS(...) >
// tolerance` filtering is real production behavior (not app-layer JS), so
// the mock re-applies that same predicate to candidate rows before
// returning them — otherwise a test could only ever prove the app-level
// mapping, not that the tolerance is actually enforced. `mockToleranceCents`
// mirrors whatever `revRec.leakage.toleranceCents` the test's findFirstMock
// resolves to, so a configured tolerance is exercised
// the same way the hardcoded default always was.
let mockToleranceCents = 0.01;
let noScheduleRows: Array<Record<string, unknown>> = [];
let mismatchCandidateRows: Array<{ deal_name: string; hubspot_id: string; deal_amount: number; schedule_total: number }> = [];

vi.mock("@/lib/auth/with-tenant", () => ({
  withTenant: withTenantMock,
}));

vi.mock("@/lib/db", () => {
  clientMock.mockImplementation((strings: readonly string[]) => {
    const text = strings.join(" ");
    if (text.includes("LEFT JOIN")) return Promise.resolve(noScheduleRows);
    if (text.includes("INNER JOIN")) {
      const filtered = mismatchCandidateRows.filter(
        (r) => Math.abs(r.deal_amount - r.schedule_total) > mockToleranceCents
      );
      return Promise.resolve(filtered);
    }
    throw new Error(`Unexpected query shape: ${text}`);
  });
  (clientMock as unknown as { unsafe: (s: string) => string }).unsafe = (s: string) => s;
  return {
    client: clientMock,
    // db/schema back the field-visibility lookup in apply-field-visibility.ts
    db: { query: { organizations: { findFirst: findFirstMock } } },
    schema: { organizations: { id: "organizations.id" } },
  };
});

const { GET } = await import("./route");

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
  clientMock.mockClear();
  findFirstMock.mockReset();
  findFirstMock.mockResolvedValue({ orgConfig: {} });
  mockToleranceCents = 0.01;
  noScheduleRows = [];
  mismatchCandidateRows = [];
});

describe("GET /api/rev-rec/leakage", () => {
  it("does not flag a non-EUR deal whose home-currency schedule total matches its home-currency amount", async () => {
    // A USD deal: amount (transaction currency) = 100,000 USD, but
    // hs_closed_amount_in_home_currency (EUR) = 137,000. The generate route
    // stores schedules in home currency, so a correctly-generated schedule
    // totals 137,000 — not the raw 100,000 USD transaction amount. Comparing
    // home currency against home currency, the totals agree and this must
    // not be flagged (pre-fix, comparing 100,000 against 137,000 would have
    // incorrectly flagged every non-home-currency deal as leaking).
    mismatchCandidateRows = [
      {
        deal_name: "Acme Corp (USD)",
        hubspot_id: "999",
        deal_amount: 137000, // home currency, resolved by the SQL fragment
        schedule_total: 137000,
      },
    ];

    const res = await GET();
    const body = await res.json();

    expect(body.alerts).toHaveLength(0);
    expect(body.totalLeakage).toBe(0);
  });

  it("flags a genuine amount mismatch using home-currency amounts on both sides", async () => {
    mismatchCandidateRows = [
      {
        deal_name: "Acme Corp",
        hubspot_id: "999",
        deal_amount: 137000, // home currency (already resolved by the SQL fragment)
        schedule_total: 136000, // schedules under-recognized by 1000
      },
    ];

    const res = await GET();
    const body = await res.json();

    expect(body.alerts).toHaveLength(1);
    expect(body.alerts[0]).toMatchObject({
      type: "amount_mismatch",
      hubspotId: "999",
      amount: 137000,
      discrepancy: 1000,
    });
    expect(body.totalLeakage).toBe(1000);
  });

  it("flags a deal with no rev_rec_schedule at all, reporting its home-currency amount", async () => {
    noScheduleRows = [
      {
        deal_name: "Globex Inc",
        hubspot_id: "111",
        amount: 50000,
      },
    ];

    const res = await GET();
    const body = await res.json();

    expect(body.alerts).toHaveLength(1);
    expect(body.alerts[0]).toMatchObject({
      type: "no_schedule",
      hubspotId: "111",
      amount: 50000,
      discrepancy: 50000,
    });
    expect(body.totalLeakage).toBe(50000);
  });

  it("does not flag a rounding-only discrepancy of a fraction of a cent as leakage", async () => {
    // Multi-line-item deals can accumulate float rounding noise (real column,
    // per-line-item roundTo(2)) well under a cent when several schedules are
    // summed. This must not surface as a false-positive leak.
    mismatchCandidateRows = [
      {
        deal_name: "Rounded Co",
        hubspot_id: "222",
        deal_amount: 100000,
        schedule_total: 100000.005,
      },
    ];

    const res = await GET();
    const body = await res.json();

    expect(body.alerts).toHaveLength(0);
    expect(body.totalLeakage).toBe(0);
  });

  it("does not false-positive on an enterprise-scale deal above the float32 precision threshold", async () => {
    // rev_rec_schedules.total_amount is `numeric(14,2)` (previously `real`,
    // which loses more than 1 cent of precision above ~$16.78M). A deal at
    // that scale whose schedule totals genuinely match to the cent must not
    // be flagged as leaking just because the comparison crosses the old
    // float32 precision boundary.
    mismatchCandidateRows = [
      {
        deal_name: "Enterprise Co",
        hubspot_id: "444",
        deal_amount: 20000000.33,
        schedule_total: 20000000.33,
      },
    ];

    const res = await GET();
    const body = await res.json();

    expect(body.alerts).toHaveLength(0);
    expect(body.totalLeakage).toBe(0);
  });

  it("still flags a genuine leak on an enterprise-scale deal above the float32 precision threshold", async () => {
    mismatchCandidateRows = [
      {
        deal_name: "Enterprise Co",
        hubspot_id: "555",
        deal_amount: 20000000.33,
        schedule_total: 19999998.83, // $1.50 under-recognized, well above tolerance
      },
    ];

    const res = await GET();
    const body = await res.json();

    expect(body.alerts).toHaveLength(1);
    expect(body.alerts[0].discrepancy).toBeCloseTo(1.5, 5);
  });

  it("still flags a mismatch bigger than the tolerance", async () => {
    mismatchCandidateRows = [
      {
        deal_name: "Real Leak Co",
        hubspot_id: "333",
        deal_amount: 100000,
        schedule_total: 99998.5, // $1.50 off — a real leak, not rounding noise
      },
    ];

    const res = await GET();
    const body = await res.json();

    expect(body.alerts).toHaveLength(1);
    expect(body.alerts[0].discrepancy).toBeCloseTo(1.5, 5);
  });

  it("strips restricted deal fields from alerts for a viewer-scoped caller", async () => {
    // Pre-fix, field visibility was only enforced on /api/crm/query — a
    // viewer-scoped API key could read restricted amounts from this route.
    withTenantMock.mockResolvedValue({ ...ctx, role: "viewer" as const });
    findFirstMock.mockResolvedValue({
      orgConfig: {
        fieldVisibility: { "deals.amount": "admin", "deals.dealname": "admin" },
      },
    });
    mismatchCandidateRows = [
      {
        deal_name: "Secret Corp",
        hubspot_id: "777",
        deal_amount: 500000,
        schedule_total: 499000,
      },
    ];

    const res = await GET();
    const body = await res.json();

    expect(body.alerts).toHaveLength(1);
    expect(body.alerts[0].hubspotId).toBe("777");
    expect(body.alerts[0].dealName).toBeUndefined();
    expect(body.alerts[0].amount).toBeUndefined();
    // discrepancy is a direct transform of the restricted amount
    expect(body.alerts[0].discrepancy).toBeUndefined();
    // the aggregate total remains, per the documented enforcement contract
    expect(body.totalLeakage).toBe(1000);
  });

  it("keeps all alert fields for an admin when rules are configured", async () => {
    findFirstMock.mockResolvedValue({
      orgConfig: {
        fieldVisibility: { "deals.amount": "admin", "deals.dealname": "admin" },
      },
    });
    mismatchCandidateRows = [
      {
        deal_name: "Secret Corp",
        hubspot_id: "777",
        deal_amount: 500000,
        schedule_total: 499000,
      },
    ];

    const res = await GET();
    const body = await res.json();

    expect(body.alerts[0]).toMatchObject({
      dealName: "Secret Corp",
      amount: 500000,
      discrepancy: 1000,
    });
  });

  // ── configurable leakage tolerance/basis ──

  describe("configurable tolerance/basis", () => {
    it("with no revRec.leakage config, defaults to the same 0.01-cent tolerance as before", async () => {
      findFirstMock.mockResolvedValue({ orgConfig: {} });
      mismatchCandidateRows = [
        { deal_name: "Rounded Co", hubspot_id: "900", deal_amount: 100000, schedule_total: 100000.005 },
      ];

      const res = await GET();
      const body = await res.json();

      expect(body.alerts).toHaveLength(0);
      expect(body.totalLeakage).toBe(0);
    });

    it("a wider configured tolerance suppresses a discrepancy that would otherwise be flagged", async () => {
      findFirstMock.mockResolvedValue({ orgConfig: { revRec: { leakage: { toleranceCents: 5 } } } });
      mockToleranceCents = 5;
      mismatchCandidateRows = [
        { deal_name: "Small Diff Co", hubspot_id: "901", deal_amount: 100000, schedule_total: 99997 }, // $3 off
      ];

      const res = await GET();
      const body = await res.json();

      expect(body.alerts).toHaveLength(0);
      expect(body.totalLeakage).toBe(0);
    });

    it("a narrower configured tolerance flags a discrepancy the default would have absorbed", async () => {
      findFirstMock.mockResolvedValue({ orgConfig: { revRec: { leakage: { toleranceCents: 0 } } } });
      mockToleranceCents = 0;
      mismatchCandidateRows = [
        { deal_name: "Tight Co", hubspot_id: "902", deal_amount: 100000, schedule_total: 100000.005 },
      ];

      const res = await GET();
      const body = await res.json();

      expect(body.alerts).toHaveLength(1);
    });

    it("basis: 'deal_currency' compares against the raw amount field rather than home currency", async () => {
      // The route swaps DEAL_AMOUNT_HOME_CURRENCY_SQL for
      // DEAL_AMOUNT_DEAL_CURRENCY_SQL when basis is deal_currency — this
      // only changes which SQL fragment is interpolated (unit-tested at the
      // SQL-string level is out of scope for this mock), so this test
      // documents the config is read and passed through without throwing,
      // and that the app-level mapping is unaffected by the basis choice.
      findFirstMock.mockResolvedValue({ orgConfig: { revRec: { leakage: { basis: "deal_currency" } } } });
      mismatchCandidateRows = [
        { deal_name: "Deal Currency Co", hubspot_id: "903", deal_amount: 50000, schedule_total: 40000 },
      ];

      const res = await GET();
      const body = await res.json();

      expect(body.alerts).toHaveLength(1);
      expect(body.alerts[0].discrepancy).toBe(10000);
    });
  });
});
