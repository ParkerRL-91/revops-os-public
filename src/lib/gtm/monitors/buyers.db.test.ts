// @vitest-environment node
/**
 * "Monitor our buyers" and move signals against a real database.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/gtm/monitors/buyers.db.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedCrmObjects, seedOrg, type TestDatabase } from "@/test/test-db";
import type { GtmProvider, PersonRef, ProviderPerson } from "../providers/types";

const NOW = new Date("2026-11-06T12:00:00.000Z");

describe.skipIf(!hasTestDb)("buyer move tracking", () => {
  let t: TestDatabase;
  let appDb: typeof import("@/lib/db");
  let buyers: typeof import("./buyers");
  let engine: typeof import("./engine");
  let orgId: string;
  let noTitlesOrg: string;

  beforeAll(async () => {
    t = await createTestDatabase("revops_gtm_buyers");
    appDb = await bindAppDb(t.url);
    buyers = await import("./buyers");
    engine = await import("./engine");
    orgId = await seedOrg(t.sql, { name: "Buyers Org" });
    noTitlesOrg = await seedOrg(t.sql, { name: "No Titles Org" });

    await seedCrmObjects(t.sql, orgId, "companies", [
      { hubspotId: "co-cust", properties: { name: "Acme Corp", domain: "acme.example" } },
      { hubspotId: "co-open", properties: { name: "Globex", domain: "globex.example" } },
      { hubspotId: "co-cold", properties: { name: "Initech", domain: "initech.example" } },
    ]);
    await seedCrmObjects(t.sql, orgId, "contacts", [
      { hubspotId: "b-1", properties: { email: "ada@acme.example", firstname: "Ada", lastname: "Lane", jobtitle: "Sales Director" }, associations: { companies: ["co-cust"] } },
      { hubspotId: "b-2", properties: { email: "bo@acme.example", firstname: "Bo", lastname: "Bench", jobtitle: "Sales Assistant" }, associations: { companies: ["co-cust"] } },
      { hubspotId: "b-3", properties: { email: "", firstname: "Cy", lastname: "NoEmail", jobtitle: "Head of Revenue" }, associations: { companies: ["co-cust"] } },
      { hubspotId: "b-4", properties: { email: "dee@old.example", firstname: "Dee", lastname: "Old", jobtitle: "Chief Revenue Officer" }, associations: { companies: ["co-cust"] } },
    ]);
    await seedCrmObjects(t.sql, orgId, "deals", [
      { hubspotId: "d-won", properties: { hs_is_closed: "true", hs_is_closed_won: "true", closedate: "2026-03-01T00:00:00Z" }, associations: { companies: ["co-cust"], contacts: ["b-1", "b-2", "b-3"] } },
      { hubspotId: "d-old", properties: { hs_is_closed: "true", hs_is_closed_won: "true", closedate: "2020-01-01T00:00:00Z" }, associations: { companies: ["co-cust"], contacts: ["b-4"] } },
      { hubspotId: "d-open", properties: { hs_is_closed: "false", hs_is_closed_won: "false" }, associations: { companies: ["co-open"] } },
    ]);

    await seedCrmObjects(t.sql, noTitlesOrg, "contacts", [{ hubspotId: "n-1", properties: { email: "x@y.example" } }]);
    await seedCrmObjects(t.sql, noTitlesOrg, "deals", [
      { hubspotId: "nd", properties: { hs_is_closed_won: "true", closedate: "2026-01-01T00:00:00Z" }, associations: { contacts: ["n-1"] } },
    ]);
  }, 120_000);

  afterAll(async () => {
    await appDb?.client?.end?.({ timeout: 5 }).catch(() => {});
    await t?.drop();
  });

  beforeEach(async () => {
    await t.sql`DELETE FROM gtm_signals`;
    await t.sql`DELETE FROM gtm_lists`;
    await t.sql`DELETE FROM gtm_credit_ledger`;
    await t.sql`DELETE FROM gtm_credit_budget_periods`;
    await t.sql`DELETE FROM gtm_credit_budgets`;
    await t.sql`DELETE FROM gtm_credit_periods`;
    await t.sql`DELETE FROM gtm_credit_policies`;
    await t.sql`INSERT INTO gtm_credit_policies (org_id, provider, monthly_cap) VALUES (${orgId}, 'apollo', 1000)`;
  });

  const seniority = { wonWithinYears: null, titleKeywords: ["director", "head", "chief"] };

  it("shows each filter's count and only charges for buyers with an email", async () => {
    const p = await buyers.previewBuyers(orgId, seniority, "monthly", NOW);
    expect(p).toMatchObject({ allBuyers: 4, withTitles: 4, titleFilterApplied: true, afterTitleFilter: 3, afterRecencyFilter: 3, selected: 2, note: null });
    expect(p.perCheck.max).toBe(2);
    const recent = await buyers.previewBuyers(orgId, { ...seniority, wonWithinYears: 2 }, "weekly", NOW);
    expect(recent).toMatchObject({ afterRecencyFilter: 2, selected: 1, perMonthMax: 5 });
  });

  it("counts a Leader title as senior under the default keywords", async () => {
    await seedCrmObjects(t.sql, noTitlesOrg, "contacts", [{ hubspotId: "n-2", properties: { email: "l@y.example", jobtitle: "Sales Leader" } }]);
    await seedCrmObjects(t.sql, noTitlesOrg, "deals", [{ hubspotId: "nd2", properties: { hs_is_closed_won: "true", closedate: "2026-02-01T00:00:00Z" }, associations: { contacts: ["n-2"] } }]);
    const p = await buyers.previewBuyers(noTitlesOrg, { wonWithinYears: null, titleKeywords: buyers.DEFAULT_SENIORITY_KEYWORDS }, "monthly", NOW);
    expect(p).toMatchObject({ withTitles: 1, afterTitleFilter: 1 });
    await t.sql`DELETE FROM crm_objects WHERE org_id = ${noTitlesOrg} AND hubspot_id IN ('n-2', 'nd2')`;
  });

  it("says plainly when titles are not synced, instead of filtering everyone out ", async () => {
    const p = await buyers.previewBuyers(noTitlesOrg, seniority, "monthly", NOW);
    expect(p).toMatchObject({ allBuyers: 1, withTitles: 0, titleFilterApplied: false, selected: 1 });
    expect(p.note).toMatch(/not synced from HubSpot/);
  });

  it("creates the buyer list and a paid monitor with its budget in one step", async () => {
    const r = await buyers.createBuyerMonitor({ orgId, userId: null, filter: seniority, cadence: "monthly", monthlyBudget: 20, now: NOW });
    expect(r.members).toBe(2);
    const [m] = await t.sql`SELECT kind, name FROM gtm_monitors WHERE id = ${r.monitorId}`;
    expect(m).toEqual({ kind: "job_changes", name: "Buyer moves" });
    const [b] = await t.sql`SELECT monthly_budget::float AS b FROM gtm_credit_budgets WHERE scope_id = ${r.monitorId}`;
    expect(b.b).toBe(20);
    expect((await t.sql`SELECT hubspot_contact_id FROM gtm_list_members WHERE list_id = ${r.listId} ORDER BY 1`).map((x) => x.hubspot_contact_id)).toEqual(["b-1", "b-4"]);
  });

  describe("move signals", () => {
    function provider(jobs: Map<string, { domain: string; name: string; title: string }>) {
      return {
        async enrichPeople(refs: PersonRef[]) {
          const j = jobs.get(refs[0].email ?? "");
          const items: ProviderPerson[] = j
            ? [{ providerId: `m-${refs[0].email}`, firstName: "Apollo", lastName: "Name", fullName: "Apollo Name", title: j.title, seniority: null, department: null, email: null, emailStatus: "not_revealed", linkedinUrl: null, countryCode: "NL", companyDomain: j.domain, companyName: j.name, raw: {} }]
            : [];
          return { items, nextCursor: null, totalEstimate: items.length, cost: { unit: "credit" as const, quantity: items.length } };
        },
      } as unknown as GtmProvider;
    }

    async function runTwice(second: Map<string, { domain: string; name: string; title: string }>) {
      const r = await buyers.createBuyerMonitor({ orgId, userId: null, filter: seniority, cadence: "monthly", monthlyBudget: 50, now: NOW });
      const first = new Map([
        ["ada@acme.example", { domain: "acme.example", name: "Acme Corp", title: "Sales Director" }],
        ["dee@old.example", { domain: "old.example", name: "Old Org", title: "Chief Revenue Officer" }],
      ]);
      const deps = (jobs: typeof first) => ({ now: () => NOW, providerFor: async () => provider(jobs), maxMembers: 100 });
      await engine.stepMonitor(r.monitorId, deps(first));
      await t.sql`UPDATE gtm_monitors SET next_check_at = ${NOW} WHERE id = ${r.monitorId}`;
      await engine.stepMonitor(r.monitorId, deps(second));
      return t.sql`SELECT type, subject, evidence, hubspot_company_id FROM gtm_signals ORDER BY created_at`;
    }

    it("labels a move to an unknown organization a new prospect and says no HubSpot company was found", async () => {
      const sig = await runTwice(
        new Map([
          ["ada@acme.example", { domain: "newco.example", name: "Newco", title: "Director of Revenue" }],
          ["dee@old.example", { domain: "old.example", name: "Old Org", title: "Chief Revenue Officer" }],
        ])
      );
      expect(sig).toHaveLength(1);
      expect(sig[0].subject).toMatchObject({
        personName: "Ada Lane",
        from: { employerName: "Acme Corp" },
        to: { employerName: "Newco", title: "Director of Revenue" },
        prospect: { label: "new_prospect", inHubSpot: false },
      });
      expect(sig[0].evidence.match).toEqual({ found: false, method: null, note: "No HubSpot company found for newco.example" });
      expect(sig[0].evidence.observedAt).toBe(NOW.toISOString());
    });

    it("labels a move to an account with an open deal as an existing account and names it", async () => {
      const sig = await runTwice(
        new Map([
          ["ada@acme.example", { domain: "globex.example", name: "Globex Berlin", title: "Sales Director" }],
          ["dee@old.example", { domain: "old.example", name: "Old Org", title: "Chief Revenue Officer" }],
        ])
      );
      expect(sig[0].subject.prospect).toMatchObject({ label: "existing_account", accountName: "Globex", hasOpenDeal: true, hubspotCompanyId: "co-open" });
      expect(sig[0].evidence.match).toMatchObject({ found: true, method: "domain" });
      expect(sig[0].hubspot_company_id).toBe("co-open");
    });

    it("calls a move to a known account with no relationship a new prospect that is already in HubSpot", async () => {
      const sig = await runTwice(
        new Map([
          ["ada@acme.example", { domain: "initech.example", name: "Initech Incorporated", title: "Sales Director" }],
          ["dee@old.example", { domain: "old.example", name: "Old Org", title: "Chief Revenue Officer" }],
        ])
      );
      expect(sig[0].subject.prospect).toMatchObject({ label: "new_prospect", inHubSpot: true, accountName: "Initech" });
    });
  });

  it("stores buyer snapshots keyed to the HubSpot contact, with no contact details", async () => {
    const r = await buyers.createBuyerMonitor({ orgId, userId: null, filter: seniority, cadence: "monthly", monthlyBudget: 50, now: NOW });
    const prov = { async enrichPeople() { return { items: [{ providerId: "x", firstName: null, lastName: null, fullName: null, title: "T", seniority: null, department: null, email: "leak@example.org", emailStatus: "verified", linkedinUrl: "https://linkedin.example/x", countryCode: "US", companyDomain: "a.org", companyName: "A", raw: {} }], nextCursor: null, totalEstimate: 1, cost: { unit: "credit", quantity: 1 } }; } } as unknown as GtmProvider;
    await engine.stepMonitor(r.monitorId, { now: () => NOW, providerFor: async () => prov, maxMembers: 100 });
    const snaps = await t.sql`SELECT member_key, state FROM gtm_monitor_snapshots WHERE monitor_id = ${r.monitorId}`;
    expect(snaps.map((s) => s.member_key).sort()).toEqual(["contact:b-1", "contact:b-4"]);
    expect(JSON.stringify(snaps)).not.toMatch(/leak@example\.org|linkedin/);
  });
});
