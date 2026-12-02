// @vitest-environment node
/**
 * Starting a play run and driving its enrichment, against a real database
 * with a fake provider that counts what it is asked for.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/gtm/runs/driver.db.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedCrmObjects, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";
import type { GtmProvider, ProviderCompany, ProviderPage } from "../providers/types";

const company = (over: Partial<ProviderCompany>): ProviderCompany => ({
  providerId: null, name: "Anon", domain: null, website: null, industry: null, employeeCount: null, employeeRange: null,
  annualRevenue: null, countryCode: null, region: null, city: null, foundedYear: null, linkedinUrl: null,
  alreadySavedWithProvider: false, raw: {}, ...over,
});

function fakeProvider(found: ProviderCompany[], opts: { failEnrichAfter?: number } = {}) {
  const calls = { search: 0, enrich: 0, enrichedDomains: [] as (string | null | undefined)[] };
  const provider = {
    key: "apollo",
    async searchCompanies(): Promise<ProviderPage<ProviderCompany>> {
      calls.search++;
      return { items: found, nextCursor: null, totalEstimate: found.length, cost: { unit: "credit", quantity: 0 } };
    },
    async enrichCompanies(refs: { domain?: string | null; name?: string | null }[]): Promise<ProviderPage<ProviderCompany>> {
      calls.enrich++;
      if (opts.failEnrichAfter !== undefined && calls.enrich > opts.failEnrichAfter) throw new Error("Apollo 503");
      for (const r of refs) calls.enrichedDomains.push(r.domain);
      // One of every batch is not found by Apollo, and Apollo does not bill for a miss.
      const items = refs.slice(1).map((r) => company({ domain: r.domain ?? null, name: r.name ?? "x" }));
      return { items, nextCursor: null, totalEstimate: items.length, cost: { unit: "credit", quantity: items.length } };
    },
    estimate: (op: { kind: string; count?: number }) => {
      const n = op.kind === "searchCompanies" ? 1 : op.count ?? 0;
      return { unit: "credit", expected: n, min: 0, max: n, verified: true, notes: [] };
    },
  } as unknown as GtmProvider;
  return { provider, calls };
}

describe.skipIf(!hasTestDb)("GTM run starter and driver", { timeout: 60_000 }, () => {
  let t: TestDatabase;
  let appDb: typeof import("@/lib/db");
  let driver: typeof import("./driver");
  let runner: typeof import("../runner");
  let orgId: string;
  let otherOrgId: string;
  let userId: string;
  let playId: string;

  const found = [
    company({ name: "Stark Industries", domain: "starkindustries.example" }),
    ...Array.from({ length: 30 }, (_, i) => company({ name: `Company ${i}`, domain: `company${i}.example`, countryCode: "US" })),
  ];

  beforeAll(async () => {
    t = await createTestDatabase("revops_gtm_driver");
    appDb = await bindAppDb(t.url);
    driver = await import("./driver");
    runner = await import("../runner");
    orgId = await seedOrg(t.sql, { name: "Example Vendor" });
    otherOrgId = await seedOrg(t.sql, { name: "Other" });
    userId = await seedUser(t.sql, orgId);
    await t.sql`INSERT INTO gtm_credit_policies (org_id, provider, monthly_cap) VALUES (${orgId}, 'apollo', 1000)`;
    await seedCrmObjects(t.sql, orgId, "companies", [
      { hubspotId: "hs-customer", properties: { name: "Stark Industries", domain: "starkindustries.example", lifecyclestage: "customer" } },
    ]);
    await seedCrmObjects(t.sql, orgId, "deals", [
      { hubspotId: "d-won", properties: { hs_is_closed_won: "true", hs_is_closed: "true" }, associations: { companies: ["hs-customer"] } },
    ]);
    const [p] = await t.sql`INSERT INTO gtm_plays (org_id, name, config) VALUES (${orgId}, 'Lookalikes', ${t.sql.json({ origin: "lookalike", company: { countries: ["US"] }, output: { maxAccounts: 200 } })}) RETURNING id`;
    playId = String(p.id);
  }, 120_000);

  afterAll(async () => {
    await appDb?.client?.end?.({ timeout: 5 }).catch(() => {});
    await t?.drop();
  });

  beforeEach(async () => {
    await t.sql`DELETE FROM gtm_run_accounts`;
    await t.sql`DELETE FROM gtm_account_matches`;
    await t.sql`DELETE FROM gtm_accounts`;
    await t.sql`DELETE FROM gtm_credit_ledger`;
    await t.sql`DELETE FROM gtm_credit_periods`;
    await t.sql`DELETE FROM gtm_play_runs`;
  });

  const deps = (p: GtmProvider | null) => ({ providerFor: async () => p });

  it("starts a run, discovers at most the requested number, suppresses the customer, and pays only for search", async () => {
    const { provider, calls } = fakeProvider(found);
    const r = await driver.startPlayRun(orgId, playId, { maxAccounts: 12, confirmedSearchCredits: 1 }, deps(provider));
    expect(r).toMatchObject({ status: "awaiting_enrichment", discovered: 12, suppressed: 1, runNumber: 1 });
    expect(calls.enrich).toBe(0);
    const ledger = await t.sql`SELECT DISTINCT operation FROM gtm_credit_ledger`;
    expect(ledger.map((x) => x.operation)).toEqual(["searchCompanies"]);
    // discovering writes exactly one reserve and one settle per search page, nothing else.
    const entries = await t.sql`SELECT entry_type, count(*)::int AS n FROM gtm_credit_ledger WHERE run_id = ${r.runId} GROUP BY entry_type ORDER BY entry_type`;
    expect(entries.map((x) => [x.entry_type, x.n])).toEqual([["reserve", calls.search], ["settle", calls.search]]);
    const [play] = await t.sql`SELECT last_run_status FROM gtm_plays WHERE id = ${playId}`;
    expect(play.last_run_status).toBe("awaiting_enrichment");
  });

  it("refuses another org's play and a run with no Apollo connection", async () => {
    const { provider } = fakeProvider(found);
    await expect(driver.startPlayRun(otherOrgId, playId, {}, deps(provider))).rejects.toThrow(/No such play/);
    await expect(driver.startPlayRun(orgId, playId, {}, deps(null))).rejects.toThrow(/Connect Apollo/);
  });

  it("tallies only the accounts it lists when Apollo returns the same company twice", async () => {
    const twice = [company({ name: "Alpha", domain: "alpha.example", countryCode: "US" }), company({ name: "Alpha Inc", domain: "alpha.example", countryCode: "US" }), company({ name: "Beta", domain: "beta.example", countryCode: "US" })];
    const { provider } = fakeProvider(twice);
    const r = await driver.startPlayRun(orgId, playId, { maxAccounts: 3, confirmedSearchCredits: 1 }, deps(provider));
    const [rows] = await t.sql`SELECT count(*)::int AS n FROM gtm_run_accounts WHERE run_id = ${r.runId}`;
    const [run] = await t.sql`SELECT counts FROM gtm_play_runs WHERE id = ${r.runId}`;
    expect(rows.n).toBe(2);
    expect(run.counts).toMatchObject({ discovered: 3, duplicates: 1, included: 2, suppressed: 0, review: 0 });
    expect(r.included + r.suppressed + r.review).toBe(rows.n);
  });

  it("refuses a start whose search cost was not confirmed, or confirmed too low, before any run exists", async () => {
    const { provider, calls } = fakeProvider(found);
    await expect(driver.startPlayRun(orgId, playId, { maxAccounts: 25 }, deps(provider))).rejects.toMatchObject({ status: 409, searchCreditCeiling: 1 });
    await expect(driver.startPlayRun(orgId, playId, { maxAccounts: 150, confirmedSearchCredits: 1 }, deps(provider))).rejects.toMatchObject({ status: 409, searchCreditCeiling: 2 });
    const [runs] = await t.sql`SELECT count(*)::int AS n FROM gtm_play_runs`;
    const [ledger] = await t.sql`SELECT count(*)::int AS n FROM gtm_credit_ledger`;
    expect([runs.n, ledger.n, calls.search]).toEqual([0, 0, 0]);
  });

  it("never bills more search pages than the confirmed ceiling, even when Apollo has more", async () => {
    let searches = 0;
    const paging = {
      ...fakeProvider(found).provider,
      key: "apollo",
      // Ten companies per page and always another page: only the ceiling can stop discovery.
      async searchCompanies(): Promise<ProviderPage<ProviderCompany>> {
        searches++;
        const items = Array.from({ length: 10 }, (_, i) => company({ name: `P${searches}-${i}`, domain: `p${searches}-${i}.org`, countryCode: "US" }));
        return { items, nextCursor: String(searches + 1), totalEstimate: 10_000, cost: { unit: "credit", quantity: 1 } };
      },
    } as unknown as GtmProvider;
    const r = await driver.startPlayRun(orgId, playId, { maxAccounts: 150, confirmedSearchCredits: 2 }, deps(paging));
    expect(searches).toBe(2);
    expect(r.searchCredits).toBe(2);
    const [settled] = await t.sql`SELECT coalesce(sum(actual), 0)::float AS n FROM gtm_credit_ledger WHERE run_id = ${r.runId} AND entry_type = 'settle'`;
    expect(settled.n).toBe(2);
  });

  async function confirmed(maxAccounts: number) {
    const { provider } = fakeProvider(found);
    const r = await driver.startPlayRun(orgId, playId, { maxAccounts, confirmedSearchCredits: driver.searchCreditCeiling(maxAccounts) }, deps(provider));
    const rows = await t.sql`SELECT account_id FROM gtm_run_accounts WHERE run_id = ${r.runId} AND decision = 'included'`;
    await runner.confirmRun({ provider }, r.runId, { userId, acceptedAccountIds: rows.map((x) => String(x.account_id)), provider: "apollo" });
    return { runId: r.runId, accepted: rows.length };
  }

  it("enriches only confirmed runs and settles the ledger to what was billed", async () => {
    const { runId, accepted } = await confirmed(21); // 20 included after the customer is suppressed
    expect(accepted).toBe(20);
    const { provider, calls } = fakeProvider(found);
    const out = await driver.driveEnrichingRuns(deps(provider));
    expect(out).toEqual([{ runId, status: "ready_for_review", creditsSpent: 18 }]); // two batches of 10, one miss each
    expect(calls.enrichedDomains).not.toContain("starkindustries.example");
    const [run] = await t.sql`SELECT status, confirmed_credits::float AS c, actual_credits::float AS a FROM gtm_play_runs WHERE id = ${runId}`;
    expect(run).toEqual({ status: "ready_for_review", c: 20, a: 18 });
    const [period] = await t.sql`SELECT used::float AS used FROM gtm_credit_periods WHERE org_id = ${orgId}`;
    expect(period.used).toBe(18);
    const [rows] = await t.sql`SELECT sum(credits_spent)::float AS s FROM gtm_run_accounts WHERE run_id = ${runId}`;
    expect(rows.s).toBe(18);
    expect(await driver.driveEnrichingRuns(deps(provider))).toEqual([]); // nothing left to drive
  });

  it("fails a run whose provider breaks mid-way, settles what was billed and releases the rest", async () => {
    const { runId } = await confirmed(21);
    const { provider } = fakeProvider(found, { failEnrichAfter: 1 });
    const out = await driver.driveEnrichingRuns(deps(provider));
    expect(out).toMatchObject([{ runId, status: "failed", creditsSpent: 9 }]);
    const [run] = await t.sql`SELECT status, actual_credits::float AS a, error_message FROM gtm_play_runs WHERE id = ${runId}`;
    expect(run).toMatchObject({ status: "failed", a: 9, error_message: "Apollo 503" });
    const [period] = await t.sql`SELECT used::float AS used FROM gtm_credit_periods WHERE org_id = ${orgId}`;
    expect(period.used).toBe(9);
  });

  it("refuses a second run of a play while one is still in flight, naming the active run", async () => {
    const { provider, calls } = fakeProvider(found);
    const first = await driver.startPlayRun(orgId, playId, { maxAccounts: 5, confirmedSearchCredits: 1 }, deps(provider));
    const searchesBefore = calls.search;
    await expect(driver.startPlayRun(orgId, playId, { maxAccounts: 5, confirmedSearchCredits: 1 }, deps(provider))).rejects.toMatchObject({
      status: 409,
      activeRunId: first.runId,
      activeRunNumber: 1,
    });
    const [runs] = await t.sql`SELECT count(*)::int AS n FROM gtm_play_runs`;
    expect([runs.n, calls.search]).toEqual([1, searchesBefore]);
  });

  it("cancels a run waiting for a decision without touching the ledger", async () => {
    const { provider } = fakeProvider(found);
    const r = await driver.startPlayRun(orgId, playId, { maxAccounts: 5, confirmedSearchCredits: 1 }, deps(provider));
    const [before] = await t.sql`SELECT count(*)::int AS n FROM gtm_credit_ledger`;
    await driver.cancelPlayRun(orgId, r.runId);
    const [run] = await t.sql`SELECT status, actual_credits::float AS a FROM gtm_play_runs WHERE id = ${r.runId}`;
    const [after] = await t.sql`SELECT count(*)::int AS n FROM gtm_credit_ledger`;
    expect(run).toEqual({ status: "cancelled", a: 0 });
    expect(after.n).toBe(before.n);
    await expect(driver.cancelPlayRun(otherOrgId, r.runId)).rejects.toMatchObject({ status: 404 });
    await expect(driver.cancelPlayRun(orgId, r.runId)).rejects.toMatchObject({ status: 409 });
  });

  it("cancels a confirmed run before the sweep: no provider call, the whole reservation comes back", async () => {
    const { runId } = await confirmed(21);
    const [reserved] = await t.sql`SELECT used::float AS used FROM gtm_credit_periods WHERE org_id = ${orgId}`;
    expect(reserved.used).toBe(20);
    await driver.cancelPlayRun(orgId, runId);
    const { provider, calls } = fakeProvider(found);
    expect(await driver.driveEnrichingRuns(deps(provider))).toEqual([]);
    expect(calls.enrich).toBe(0);
    const [run] = await t.sql`SELECT status, actual_credits::float AS a FROM gtm_play_runs WHERE id = ${runId}`;
    const [period] = await t.sql`SELECT used::float AS used FROM gtm_credit_periods WHERE org_id = ${orgId}`;
    expect(run).toEqual({ status: "cancelled", a: 0 });
    expect(period.used).toBe(0);
  });

  it("stops a run cancelled mid-sweep before the next paid batch and settles what was billed", async () => {
    const { runId } = await confirmed(21); // 20 accepted, two batches of 10
    const { provider, calls } = fakeProvider(found);
    const enrich = provider.enrichCompanies!.bind(provider);
    // The user cancels while the first batch is at Apollo.
    provider.enrichCompanies = async (refs) => {
      const page = await enrich(refs);
      await t.sql`UPDATE gtm_play_runs SET status = 'cancelled' WHERE id = ${runId}`;
      return page;
    };
    const out = await driver.driveEnrichingRuns(deps(provider));
    expect(out).toEqual([{ runId, status: "cancelled", creditsSpent: 9 }]);
    expect(calls.enrich).toBe(1);
    const [run] = await t.sql`SELECT status, actual_credits::float AS a FROM gtm_play_runs WHERE id = ${runId}`;
    const [period] = await t.sql`SELECT used::float AS used FROM gtm_credit_periods WHERE org_id = ${orgId}`;
    expect(run).toEqual({ status: "cancelled", a: 9 });
    expect(period.used).toBe(9);
  });

  it("never starts a batch that could take spend past the confirmed reservation", async () => {
    const { runId } = await confirmed(21); // 20 accepted, reserved 20
    // Simulate a reservation smaller than the accepted rows: only one batch of 10 fits.
    await t.sql`UPDATE gtm_play_runs SET confirmed_credits = 15 WHERE id = ${runId}`;
    const { provider, calls } = fakeProvider(found);
    await driver.driveEnrichingRuns(deps(provider));
    const [run] = await t.sql`SELECT status, confirmed_credits::float AS c, actual_credits::float AS a FROM gtm_play_runs WHERE id = ${runId}`;
    expect(calls.enrich).toBe(1);
    expect(run.a).toBeLessThanOrEqual(run.c);
    expect(run).toMatchObject({ status: "ready_for_review", a: 9 });
  });

  it("keeps what enrichment paid for: firmographics land on the accounts that were enriched", async () => {
    const { runId } = await confirmed(6); // 5 included after the customer is suppressed
    const { provider } = fakeProvider(found);
    provider.enrichCompanies = async (refs) => {
      const items = refs.map((r) => company({ domain: r.domain ?? null, name: r.name ?? "x", industry: "Computer Software", employeeCount: 2400, countryCode: "US", city: "Boston" }));
      return { items, nextCursor: null, totalEstimate: items.length, cost: { unit: "credit", quantity: items.length } };
    };
    await driver.driveEnrichingRuns(deps(provider));
    const rows = await t.sql`
      SELECT a.industry, a.employee_count, a.country_code, a.city FROM gtm_run_accounts ra JOIN gtm_accounts a ON a.id = ra.account_id
       WHERE ra.run_id = ${runId} AND ra.human_decision = 'accepted'`;
    expect(rows.length).toBe(5);
    for (const r of rows) expect(r).toEqual({ industry: "Computer Software", employee_count: 2400, country_code: "US", city: "Boston" });
  });

  it("leaves a confirmed run waiting, spending nothing, while Apollo is disconnected", async () => {
    const { runId } = await confirmed(5);
    expect(await driver.driveEnrichingRuns(deps(null))).toEqual([{ runId, status: "waiting_source", creditsSpent: 0, detail: "Apollo is not connected" }]);
    const [run] = await t.sql`SELECT status FROM gtm_play_runs WHERE id = ${runId}`;
    expect(run.status).toBe("enriching");
  });
});
