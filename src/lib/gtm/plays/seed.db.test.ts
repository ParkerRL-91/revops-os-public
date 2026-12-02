// @vitest-environment node
/**
 * The lookalike deriver against a real mirror.
 *
 * The tests worth having are the ones about restraint: a profile that confidently targets the
 * industry of a single seed is worse than one that says it could not tell, because the first
 * gets acted on. So most of these check that a weak pattern produces no filter and a visible
 * note rather than a confident wrong answer.
 *
 * Opt-in:
 *   TEST_DATABASE_URL=… npx vitest run src/lib/gtm/plays
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedCrmObjects, seedOrg, type TestDatabase } from "@/test/test-db";

type Seed = typeof import("./seed");

describe.skipIf(!hasTestDb)("deriving a lookalike profile", () => {
  let t: TestDatabase;
  let seed: Seed;
  let orgId: string;
  let otherOrgId: string;

  beforeAll(async () => {
    t = await createTestDatabase("revops_gtm_seed");
    await bindAppDb(t.url);
    seed = await import("./seed");

    orgId = await seedOrg(t.sql, { name: "Example Vendor" });
    otherOrgId = await seedOrg(t.sql, { name: "Someone Else" });

    // Five won deals. Four are UK software companies; one is Australian, so country agrees at
    // 4/5 and industry at 5/5.
    await seedCrmObjects(t.sql, orgId, "companies", [
      { hubspotId: "co-1", properties: { name: "Umbrella Ltd", domain: "umbrella.co.uk", industry: "Computer Software", country: "United Kingdom", numberofemployees: "18000" } },
      { hubspotId: "co-2", properties: { name: "Globex Ltd", domain: "globex.co.uk", industry: "Computer Software", country: "United Kingdom", numberofemployees: "17000" } },
      { hubspotId: "co-3", properties: { name: "Initrode Ltd", domain: "initrode.co.uk", industry: "Computer Software", country: "United Kingdom", numberofemployees: "14000" } },
      { hubspotId: "co-4", properties: { name: "Hooli Ltd", domain: "hooli.co.uk", industry: "Computer Software", country: "United Kingdom", numberofemployees: "12000" } },
      { hubspotId: "co-5", properties: { name: "Wayne Pty", domain: "wayne.com.au", industry: "Computer Software", country: "Australia", numberofemployees: "900" } },
      // Never seeded; must not influence anything.
      { hubspotId: "co-noise", properties: { name: "Noise Ltd", industry: "Software", country: "Germany", numberofemployees: "20" } },
    ]);

    await seedCrmObjects(t.sql, orgId, "contacts", [
      { hubspotId: "p-1", properties: { jobtitle: "Director of Revenue Operations" } },
      { hubspotId: "p-2", properties: { jobtitle: "Director of Revenue Operations" } },
      { hubspotId: "p-3", properties: { jobtitle: "Lead Account Executive" } },
      { hubspotId: "p-4", properties: { jobtitle: "" } },
      { hubspotId: "p-unlabelled", properties: { jobtitle: "Procurement Officer" } },
    ]);

    const won = (id: string, companyId: string) => ({
      hubspotId: id,
      properties: { dealname: id, hs_is_closed: "true", hs_is_closed_won: "true" },
      associations: { companies: [companyId] },
    });
    await seedCrmObjects(t.sql, orgId, "deals", [
      won("d-1", "co-1"),
      won("d-2", "co-2"),
      won("d-3", "co-3"),
      won("d-4", "co-4"),
      won("d-5", "co-5"),
      { hubspotId: "d-nocompany", properties: { dealname: "No company" }, associations: {} },
    ]);

    // Another org with an identically-named deal id, to prove scoping.
    await seedCrmObjects(t.sql, otherOrgId, "companies", [
      { hubspotId: "co-1", properties: { name: "Other Org Co", industry: "Mining", country: "Chile", numberofemployees: "5000" } },
    ]);
    await seedCrmObjects(t.sql, otherOrgId, "deals", [won("d-1", "co-1")]);
  }, 120_000);

  afterAll(async () => {
    await t?.drop();
  });

  const derive = (ids: string[], opts = {}) => seed.deriveLookalikeProfile(orgId, ids, { sql: t.sql, ...opts });
  const ALL = ["d-1", "d-2", "d-3", "d-4", "d-5"];

  describe("firmographics", () => {
    it("takes the industry every seed agrees on", async () => {
      const profile = await derive(ALL);
      expect(profile.company.industries).toEqual(["Computer Software"]);
      expect(profile.seedCount).toBe(5);
    });

    it("takes a country four of five seeds share, and says so", async () => {
      const profile = await derive(ALL);
      expect(profile.company.countries).toEqual(["United Kingdom"]);
      const term = profile.terms.find((t) => t.field === "country");
      expect(term).toMatchObject({ value: "United Kingdom", seeds: 4, stated: 5 });
      expect(term!.share).toBeCloseTo(0.8);
    });

    it("drops a pattern too weak to be one, and says what it dropped", async () => {
      // Two UK and one Australian: 2/3 is above the line, so narrow it further to one each.
      const profile = await derive(["d-1", "d-5"]);
      expect(profile.company.countries).toBeUndefined();
      expect(profile.notes.some((n) => n.includes("country"))).toBe(true);
    });

    it("buckets headcount before comparing, so near-identical sizes agree", async () => {
      // 18000, 17000, 14000 and 12000 are four different numbers in one band.
      const profile = await derive(["d-1", "d-2", "d-3", "d-4"]);
      expect(profile.company.employeeRanges).toEqual(["10001,1000000"]);
    });

    it("ignores a field nobody stated rather than letting blanks veto the others", async () => {
      await seedCrmObjects(t.sql, orgId, "companies", [
        { hubspotId: "co-blank", properties: { name: "Blank Co", industry: "Computer Software", country: "" } },
      ]);
      await seedCrmObjects(t.sql, orgId, "deals", [
        { hubspotId: "d-blank", properties: { dealname: "Blank" }, associations: { companies: ["co-blank"] } },
      ]);
      const profile = await derive([...ALL, "d-blank"]);
      // Five of five that stated a country said United Kingdom... minus the Australian: 4 of 5.
      expect(profile.company.countries).toEqual(["United Kingdom"]);
      expect(profile.terms.find((t) => t.field === "country")?.stated).toBe(5);
    });

    it("honors a different agreement threshold", async () => {
      expect((await derive(ALL, { threshold: 0.9 })).company.countries).toBeUndefined();
      expect((await derive(ALL, { threshold: 0.1 })).company.countries).toContain("Australia");
    });
  });

  describe("the won-deal picker", () => {
    it("lists this org's closed-won deals with their primary company, and nothing else", async () => {
      const deals = await seed.listWonDeals(orgId);
      expect(deals.map((d) => d.hubspotId).sort()).toEqual(["d-1", "d-2", "d-3", "d-4", "d-5"]);
      expect(deals.find((d) => d.hubspotId === "d-1")?.companyName).toBe("Umbrella Ltd");
    });

    it("keeps each amount in its own currency rather than converting it", async () => {
      await seedCrmObjects(t.sql, orgId, "deals", [
        { hubspotId: "d-eur", properties: { dealname: "EUR deal", hs_is_closed_won: "true", amount: "120000", deal_currency_code: "EUR", closedate: "2026-05-01T00:00:00Z" } },
      ]);
      const [first] = await seed.listWonDeals(orgId);
      expect(first).toMatchObject({ hubspotId: "d-eur", amount: 120000, currency: "EUR", closeDate: "2026-05-01" });
    });
  });

  describe("personas", () => {
    // RevOps OS does not sync HubSpot association labels yet, so no deal has a
    // labeled buying committee and the seeder must say so instead of guessing personas.
    it("suggests no personas and explains that association labels are not synced", async () => {
      const profile = await derive(ALL);
      expect(profile.people.titles).toBeUndefined();
      expect(profile.terms.some((t) => t.field === "personaTitle")).toBe(false);
      expect(profile.notes.some((n) => n.includes("does not sync HubSpot deal-contact association labels"))).toBe(true);
    });
  });

  describe("restraint and honesty", () => {
    it("warns that a two-seed profile is barely evidence", async () => {
      const profile = await derive(["d-1", "d-2"]);
      expect(profile.notes.some((n) => n.includes("starting point rather than a finding"))).toBe(true);
    });

    it("carries the evidence for every filter it emits", async () => {
      const profile = await derive(ALL);
      for (const term of profile.terms) {
        expect(term.seeds).toBeGreaterThan(0);
        expect(term.stated).toBeGreaterThanOrEqual(term.seeds);
        expect(term.share).toBeGreaterThan(0);
      }
      expect(profile.terms.some((t) => t.field === "industry")).toBe(true);
    });

    it("reports a deal with no company instead of silently dropping it", async () => {
      const profile = await derive(["d-1", "d-nocompany"]);
      expect(profile.seedCount).toBe(1);
      expect(profile.notes.some((n) => n.includes("no associated company"))).toBe(true);
    });

    it("reports seed ids that are not in the mirror", async () => {
      const profile = await derive(["d-1", "d-ghost"]);
      expect(profile.notes.some((n) => n.includes("not in the mirror"))).toBe(true);
    });

    it("returns an empty profile for no seeds rather than failing", async () => {
      const profile = await derive([]);
      expect(profile).toMatchObject({ seedCount: 0, company: {}, people: {} });
      expect(profile.notes).toEqual(["No seed deals were given."]);
    });

    it("spends nothing: it reads the mirror and calls no provider", async () => {
      // src/test/setup.ts throws on any real fetch, so a provider call here would fail the test.
      await expect(derive(ALL)).resolves.toBeDefined();
    });
  });

  describe("isolation", () => {
    it("never derives one org's profile from another org's deals", async () => {
      // Both orgs have a deal d-1 pointing at a company co-1. They are different companies.
      const mine = await derive(["d-1"]);
      const theirs = await seed.deriveLookalikeProfile(otherOrgId, ["d-1"], { sql: t.sql });
      expect(mine.companies[0].name).toBe("Umbrella Ltd");
      expect(theirs.companies[0].name).toBe("Other Org Co");
      expect(theirs.company.industries).toEqual(["Mining"]);
    });
  });
});
