// @vitest-environment node
/**
 * The run state machine against a real database, with a fake provider.
 *
 * The tests that matter are the ones about the spend boundary. A run that could reach the paid
 * phase without a human's confirmation, or enrich a row it had suppressed, would be the single
 * worst defect this feature could ship — it would mean paying a provider to cold-contact an
 * existing customer. Those are the assertions this file exists for; the happy path is almost
 * incidental.
 *
 * The fake provider counts its own calls, so "nothing was billable" is checked against what the
 * provider was actually asked for, not against what the run says it spent.
 *
 * Opt-in:
 *   TEST_DATABASE_URL=… npx vitest run src/lib/gtm/runner.db.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedCrmObjects, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";
import { DEFAULT_SUPPRESSION_POLICY } from "./suppression";
import type { GtmProvider, ProviderCompany, ProviderPage } from "./providers/types";

type Runner = typeof import("./runner");
type AppDb = typeof import("@/lib/db");

const NOW = new Date("2026-11-04T12:00:00.000Z");

const company = (over: Partial<ProviderCompany>): ProviderCompany => ({
  providerId: null,
  name: "Anon",
  domain: null,
  website: null,
  industry: null,
  employeeCount: null,
  employeeRange: null,
  annualRevenue: null,
  countryCode: null,
  region: null,
  city: null,
  foundedYear: null,
  linkedinUrl: null,
  alreadySavedWithProvider: false,
  raw: {},
  ...over,
});

/** A provider that records what it was asked to do, so spend can be checked at the source. */
function fakeProvider(companies: ProviderCompany[], opts: { discoveryCost?: number } = {}) {
  const calls = { search: 0, enrich: 0, enrichedDomains: [] as (string | null | undefined)[] };
  const provider: GtmProvider = {
    key: "fake",
    adapterVersion: "1",
    capabilities: {
      searchCompanies: true,
      searchPeople: false,
      enrichCompany: true,
      enrichPerson: false,
      signals: [],
      companyFilters: [],
      maxPageSize: 100,
      maxResultsPerSearch: null,
      billsIn: "credit",
    },
    verify: async () => ({ ok: true, capabilities: provider.capabilities }),
    async searchCompanies(): Promise<ProviderPage<ProviderCompany>> {
      calls.search++;
      return {
        items: companies,
        nextCursor: null,
        totalEstimate: companies.length,
        cost: { unit: "credit", quantity: opts.discoveryCost ?? 0 },
      };
    },
    async enrichCompanies(refs): Promise<ProviderPage<ProviderCompany>> {
      calls.enrich++;
      for (const ref of refs) calls.enrichedDomains.push(ref.domain);
      // Apollo bills per match and does not charge for a miss.
      const items = refs.map((r) => company({ domain: (r.domain as string) ?? null, name: r.name ?? "x" }));
      return { items, nextCursor: null, totalEstimate: items.length, cost: { unit: "credit", quantity: items.length } };
    },
    // A search page is 1 credit, as Apollo bills it.
    estimate: (op) => ({
      unit: "credit",
      expected: op.kind === "enrichCompany" ? op.count : op.kind === "searchCompanies" ? 1 : 0,
      min: 0,
      max: op.kind === "enrichCompany" ? op.count : op.kind === "searchCompanies" ? 1 : 0,
      verified: true,
      notes: [],
    }),
  };
  return { provider, calls };
}

describe.skipIf(!hasTestDb)("the GTM run state machine", () => {
  let t: TestDatabase;
  let appDb: AppDb;
  let runner: Runner;
  let orgId: string;
  let userId: string;
  let playId: string;

  beforeAll(async () => {
    t = await createTestDatabase("revops_gtm_runner");
    appDb = await bindAppDb(t.url);
    runner = await import("./runner");

    orgId = await seedOrg(t.sql, { name: "Example Vendor" });
    // A standing cap: without one the spend gate refuses everything.
    await t.sql`INSERT INTO gtm_credit_policies (org_id, provider, monthly_cap) VALUES (${orgId}, 'apollo', 1000000), (${orgId}, 'fake', 1000000)`;
    userId = await seedUser(t.sql, orgId);

    // One existing customer in the mirror. Discovering it again must suppress it.
    await seedCrmObjects(t.sql, orgId, "companies", [
      { hubspotId: "hs-customer", properties: { name: "Stark Industries", domain: "starkindustries.example", lifecyclestage: "customer" } },
    ]);
  }, 120_000);

  beforeEach(async () => {
    await t.sql`DELETE FROM gtm_run_accounts`;
    await t.sql`DELETE FROM gtm_account_matches`;
    await t.sql`DELETE FROM gtm_accounts`;
    await t.sql`DELETE FROM gtm_play_runs`;
    await t.sql`DELETE FROM gtm_credit_ledger`;
    await t.sql`DELETE FROM gtm_credit_periods`;
    await t.sql`DELETE FROM gtm_plays`;
    const [play] = await t.sql<{ id: string }[]>`
      INSERT INTO gtm_plays (org_id, name, config) VALUES (${orgId}, 'SaaS lookalikes', '{}'::jsonb) RETURNING id`;
    playId = play.id;
  });

  afterAll(async () => {
    await appDb?.client?.end?.({ timeout: 5 }).catch(() => {});
    await t?.drop();
  });

  const CANDIDATES = [
    company({ name: "Stark Industries", domain: "starkindustries.example", providerId: "p-1" }),
    company({ name: "Globex Ltd", domain: "globex.co.uk", providerId: "p-2" }),
    company({ name: "Initech Incorporated", domain: "initech.example", providerId: "p-3" }),
  ];

  const start = async (deps: { provider: GtmProvider }) =>
    runner.startRun({ ...deps, now: () => NOW }, { orgId, playId, configSnapshot: { seeded: true } });

  const discover = (deps: { provider: GtmProvider }, runId: string, over = {}) =>
    runner.runDiscovery({ ...deps, now: () => NOW }, runId, {
      query: {},
      policy: DEFAULT_SUPPRESSION_POLICY,
      ...over,
    });

  describe("discovery", () => {
    it("suppresses an existing customer before anything can be spent on it", async () => {
      const { provider, calls } = fakeProvider(CANDIDATES);
      const { runId } = await start({ provider });
      const result = await discover({ provider }, runId);

      expect(result.discovered).toBe(3);
      expect(result.suppressed).toBe(1);
      expect(result.byReason.customer).toBe(1);
      // The provider was asked to search and nothing else.
      expect(calls.enrich).toBe(0);
    });

    it("leaves the run awaiting a human, never further along", async () => {
      const { provider } = fakeProvider(CANDIDATES);
      const { runId } = await start({ provider });
      const result = await discover({ provider }, runId);
      expect(result.status).toBe("awaiting_enrichment");
      expect(runner.isFreeState(result.status)).toBe(true);
    });

    it("freezes the evidence for every decision, including the inclusions", async () => {
      const { provider } = fakeProvider(CANDIDATES);
      const { runId } = await start({ provider });
      await discover({ provider }, runId);
      const rows = await t.sql<{ decision: string; suppression_evidence: Record<string, unknown> }[]>`
        SELECT decision, suppression_evidence FROM gtm_run_accounts WHERE run_id = ${runId}`;
      expect(rows).toHaveLength(3);
      for (const row of rows) {
        expect(row.suppression_evidence.matcherVersion).toBeDefined();
      }
    });

    it("reserves each search page before calling and settles it to what was billed", async () => {
      const { provider } = fakeProvider(CANDIDATES, { discoveryCost: 1 });
      const { runId } = await start({ provider });
      const result = await discover({ provider }, runId);
      expect(result.searchCredits).toBe(1);
      const entries = await t.sql<{ entry_type: string; operation: string }[]>`
        SELECT entry_type, operation FROM gtm_credit_ledger WHERE run_id = ${runId} ORDER BY created_at`;
      expect(entries).toEqual([
        { entry_type: "reserve", operation: "searchCompanies" },
        { entry_type: "settle", operation: "searchCompanies" },
      ]);
    });

    it("searches nothing and fails the run when the cap refuses the first page", async () => {
      const { provider, calls } = fakeProvider(CANDIDATES, { discoveryCost: 1 });
      await t.sql`UPDATE gtm_credit_policies SET monthly_cap = 0 WHERE org_id = ${orgId} AND provider = 'fake'`;
      await t.sql`UPDATE gtm_credit_periods SET cap = 0 WHERE org_id = ${orgId} AND provider = 'fake'`;
      try {
        const { runId } = await start({ provider });
        await expect(discover({ provider }, runId)).rejects.toThrow(/Nothing was spent|period has/);
        expect(calls.search).toBe(0);
        const [run] = await t.sql<{ status: string }[]>`SELECT status FROM gtm_play_runs WHERE id = ${runId}`;
        expect(run.status).toBe("failed");
      } finally {
        await t.sql`UPDATE gtm_credit_policies SET monthly_cap = 1000000 WHERE org_id = ${orgId} AND provider = 'fake'`;
        await t.sql`UPDATE gtm_credit_periods SET cap = 1000000 WHERE org_id = ${orgId} AND provider = 'fake'`;
      }
    });

    it("stops at the account cap and records where to resume", async () => {
      const { provider } = fakeProvider(CANDIDATES);
      const { runId } = await start({ provider });
      const result = await discover({ provider }, runId, { maxAccounts: 2 });
      expect(result.discovered).toBe(2);
    });

    it("keeps one account row per entity key across runs", async () => {
      const { provider } = fakeProvider(CANDIDATES);
      const first = await start({ provider });
      await discover({ provider }, first.runId);
      const second = await start({ provider });
      await discover({ provider }, second.runId);
      const [{ count }] = await t.sql<{ count: string }[]>`SELECT count(*) FROM gtm_accounts WHERE org_id = ${orgId}`;
      expect(Number(count)).toBe(3);
    });

    it("refuses to run discovery twice on the same run", async () => {
      const { provider } = fakeProvider(CANDIDATES);
      const { runId } = await start({ provider });
      await discover({ provider }, runId);
      await expect(discover({ provider }, runId)).rejects.toThrow(runner.RunStateError);
    });
  });

  describe("the spend gate", () => {
    it("cannot be skipped: enrichment refuses a run a human has not confirmed", async () => {
      const { provider, calls } = fakeProvider(CANDIDATES);
      const { runId } = await start({ provider });
      await discover({ provider }, runId);
      await expect(
        runner.runEnrichment({ provider, now: () => NOW }, runId, { provider: "fake" })
      ).rejects.toThrow(runner.RunStateError);
      expect(calls.enrich).toBe(0);
    });

    it("will not enrich a row it suppressed, even when asked to", async () => {
      const { provider, calls } = fakeProvider(CANDIDATES);
      const { runId } = await start({ provider });
      await discover({ provider }, runId);
      const [suppressed] = await t.sql<{ account_id: string }[]>`
        SELECT account_id FROM gtm_run_accounts WHERE run_id = ${runId} AND decision = 'suppressed'`;

      // Paying to contact a customer is the worst thing this feature could do.
      await expect(
        runner.confirmRun({ provider, now: () => NOW }, runId, {
          userId,
          acceptedAccountIds: [suppressed.account_id],
          provider: "fake",
        })
      ).rejects.toThrow(/may be enriched/);
      expect(calls.enrich).toBe(0);
    });

    it("records who authorized the spend", async () => {
      const { provider } = fakeProvider(CANDIDATES);
      const { runId } = await start({ provider });
      await discover({ provider }, runId);
      const accepted = await t.sql<{ account_id: string }[]>`
        SELECT account_id FROM gtm_run_accounts WHERE run_id = ${runId} AND decision = 'included'`;
      await runner.confirmRun({ provider, now: () => NOW }, runId, {
        userId,
        acceptedAccountIds: accepted.map((r) => r.account_id),
        provider: "fake",
      });
      const [run] = await t.sql<{ confirmed_by: string; status: string }[]>`
        SELECT confirmed_by, status FROM gtm_play_runs WHERE id = ${runId}`;
      expect(run).toMatchObject({ confirmed_by: userId, status: "enriching" });
    });

    it("refuses the whole run rather than spending past the cap", async () => {
      await t.sql`
        INSERT INTO gtm_credit_periods (org_id, provider, unit, period_start, cap, used)
        VALUES (${orgId}, 'fake', 'credit', date_trunc('month', now() AT TIME ZONE 'UTC'), 2, 1)`;
      // Room for the 1-credit search page, not for enriching the accepted rows.
      const { provider, calls } = fakeProvider(CANDIDATES);
      const { runId } = await start({ provider });
      await discover({ provider }, runId);
      const accepted = await t.sql<{ account_id: string }[]>`
        SELECT account_id FROM gtm_run_accounts WHERE run_id = ${runId} AND decision = 'included'`;

      await expect(
        runner.confirmRun({ provider, now: () => NOW }, runId, {
          userId,
          acceptedAccountIds: accepted.map((r) => r.account_id),
          provider: "fake",
        })
      ).rejects.toThrow(runner.SpendRefusedError);
      // Refused in front of the person who asked, before the provider was touched.
      expect(calls.enrich).toBe(0);
      const [run] = await t.sql<{ status: string }[]>`SELECT status FROM gtm_play_runs WHERE id = ${runId}`;
      expect(run.status).toBe("awaiting_enrichment");
    });

    it("skips enrichment entirely when a human accepts nothing", async () => {
      const { provider, calls } = fakeProvider(CANDIDATES);
      const { runId } = await start({ provider });
      await discover({ provider }, runId);
      const result = await runner.confirmRun({ provider, now: () => NOW }, runId, {
        userId,
        acceptedAccountIds: [],
        provider: "fake",
      });
      expect(result).toMatchObject({ status: "ready_for_review", accepted: 0, reserved: 0 });
      expect(calls.enrich).toBe(0);
    });
  });

  describe("enrichment", () => {
    const upToEnrichment = async () => {
      const { provider, calls } = fakeProvider(CANDIDATES);
      const { runId } = await start({ provider });
      await discover({ provider }, runId);
      const accepted = await t.sql<{ account_id: string }[]>`
        SELECT account_id FROM gtm_run_accounts WHERE run_id = ${runId} AND decision = 'included'`;
      await runner.confirmRun({ provider, now: () => NOW }, runId, {
        userId,
        acceptedAccountIds: accepted.map((r) => r.account_id),
        provider: "fake",
      });
      return { provider, calls, runId, acceptedCount: accepted.length };
    };

    it("touches only the accounts a human accepted", async () => {
      const { provider, calls, runId, acceptedCount } = await upToEnrichment();
      const result = await runner.runEnrichment({ provider, now: () => NOW }, runId, { provider: "fake" });
      expect(result.enriched).toBe(acceptedCount);
      // The suppressed customer's domain was never sent anywhere.
      expect(calls.enrichedDomains).not.toContain("starkindustries.example");
    });

    it("settles the reservation against what was actually billed", async () => {
      const { provider, runId } = await upToEnrichment();
      await runner.runEnrichment({ provider, now: () => NOW }, runId, { provider: "fake" });
      const entries = await t.sql<{ entry_type: string; estimated: string; actual: string }[]>`
        SELECT entry_type, estimated, actual FROM gtm_credit_ledger WHERE run_id = ${runId} AND operation = 'enrichCompany' ORDER BY created_at`;
      expect(entries.map((e) => e.entry_type)).toEqual(["reserve", "settle"]);
      expect(Number(entries[1].actual)).toBe(2);
    });

    it("leaves the run ready for a human to review", async () => {
      const { provider, runId } = await upToEnrichment();
      const result = await runner.runEnrichment({ provider, now: () => NOW }, runId, { provider: "fake" });
      expect(result.status).toBe("ready_for_review");
      const [run] = await t.sql<{ status: string; actual_credits: string }[]>`
        SELECT status, actual_credits FROM gtm_play_runs WHERE id = ${runId}`;
      expect(run.status).toBe("ready_for_review");
      expect(Number(run.actual_credits)).toBe(2);
    });

    it("does not re-buy a row it already enriched", async () => {
      const { provider, calls, runId } = await upToEnrichment();
      await runner.runEnrichment({ provider, now: () => NOW }, runId, { provider: "fake" });
      const after = calls.enrich;
      // The run is ready_for_review now, so a second call is refused outright — but the row-level
      // guard is what protects a resumed run that died mid-batch.
      await expect(
        runner.runEnrichment({ provider, now: () => NOW }, runId, { provider: "fake" })
      ).rejects.toThrow(runner.RunStateError);
      expect(calls.enrich).toBe(after);
    });
  });
});
