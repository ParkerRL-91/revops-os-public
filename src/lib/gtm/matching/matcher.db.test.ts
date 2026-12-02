// @vitest-environment node
/**
 * The matcher against a real mirror.
 *
 * These tests are written around one question: would this have cold-emailed a customer? So the
 * fixtures are the shapes that actually break matching on a real portal — companies sharing a
 * multi-part suffix or a free-mail host, a company whose only usable identifier is a contact's email domain, a subsidiary on its
 * own domain whose parent is a customer — and every assertion is about the decision a human would
 * have to defend afterwards.
 *
 * Opt-in:
 *   TEST_DATABASE_URL=postgres://postgres@localhost:5432/postgres npx vitest run src/lib/gtm/matching
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedCrmObjects, seedOrg, type TestDatabase } from "@/test/test-db";
import { accountIdentity } from "./normalize";
import { DEFAULT_SUPPRESSION_POLICY, decideSuppression } from "../suppression";
import type { CompanyIndex } from "./matcher";

type Matcher = typeof import("./matcher");

const NOW = new Date("2026-11-04T12:00:00.000Z");

describe.skipIf(!hasTestDb)("matching discovered companies against the HubSpot mirror", () => {
  let t: TestDatabase;
  let matcher: Matcher;
  let orgId: string;
  let otherOrgId: string;
  let index: CompanyIndex;

  beforeAll(async () => {
    t = await createTestDatabase("revops_gtm_matcher");
    await bindAppDb(t.url);
    matcher = await import("./matcher");

    orgId = await seedOrg(t.sql, { name: "Example Vendor" });
    otherOrgId = await seedOrg(t.sql, { name: "Someone Else" });

    await seedCrmObjects(t.sql, orgId, "companies", [
      // An outright customer on its own domain.
      { hubspotId: "c-stark", properties: { name: "Stark Industries", domain: "starkindustries.co.uk", country: "gb", lifecyclestage: "customer", hubspot_owner_id: "owner-1" } },
      // Not flagged customer in HubSpot, but carries a won deal.
      { hubspotId: "c-wonka", properties: { name: "Wonka Confectionery", domain: "wonka.nl", country: "nl", lifecyclestage: "opportunity", hubspot_owner_id: "owner-2" } },
      // Open deal, owned by another rep.
      { hubspotId: "c-tyrell", properties: { name: "Tyrell Berlin", domain: "tyrell.de", country: "de", lifecyclestage: "opportunity", hubspot_owner_id: "owner-2" } },
      // Two companies on their own subdomains of co.uk. The suffix list makes these separate
      // registrable domains, so they need no special handling — that is the point of listing it.
      { hubspotId: "c-acme", properties: { name: "Acme Ltd", domain: "acme.co.uk", country: "gb", lifecyclestage: "customer" } },
      { hubspotId: "c-globex", properties: { name: "Globex Ltd", domain: "globex.co.uk", country: "gb", lifecyclestage: "lead" } },
      // No domain at all: identity is name plus country.
      { hubspotId: "c-nodomain", properties: { name: "Soylent", domain: "", country: "fr", lifecyclestage: "lead" } },
      // Domain blank, website populated — the mirror is inconsistent about which field is filled.
      { hubspotId: "c-website", properties: { name: "Wayne Enterprises", website: "https://www.wayne.com.au/about", country: "au", lifecyclestage: "lead" } },
      // Reachable only through a contact's email domain.
      { hubspotId: "c-viacontact", properties: { name: "Cyberdyne", country: "us", lifecyclestage: "lead" } },
      { hubspotId: "c-viaassoc", properties: { name: "Hooli", country: "us", lifecyclestage: "lead" } },
      // A deliberate duplicate pair sharing one domain: HubSpot hygiene is never perfect.
      { hubspotId: "c-dup-a", properties: { name: "Umbrella Group", domain: "umbrella.nl", country: "nl" } },
      { hubspotId: "c-dup-b", properties: { name: "Umbrella Group Holdings", domain: "umbrella.nl", country: "nl" } },
      // Two companies whose domain field was filled in from a contact's email, so both read
      // outlook.com: one registrable domain, two unrelated buyers. This is the shared-host case.
      { hubspotId: "c-shared-a", properties: { name: "Riverside Plumbing", domain: "outlook.com", country: "gb", lifecyclestage: "customer" } },
      { hubspotId: "c-shared-b", properties: { name: "Hilltop Bakery", domain: "outlook.com", country: "gb", lifecyclestage: "lead" } },
      // Name only: no domain and no country either, which the mirror is full of.
      { hubspotId: "c-nocountry", properties: { name: "Massive Dynamic" } },
      // A closed-lost account, for the optional recent-loss window.
      { hubspotId: "c-lost", properties: { name: "Initech Organisation", domain: "initech.se", country: "se", lifecyclestage: "other" } },
    ]);

    await seedCrmObjects(t.sql, orgId, "deals", [
      { hubspotId: "d-won", properties: { hs_is_closed: "true", hs_is_closed_won: "true", closedate: "2025-04-01T00:00:00Z" }, associations: { companies: ["c-wonka"] } },
      { hubspotId: "d-open-1", properties: { hs_is_closed: "false", hs_is_closed_won: "false" }, associations: { companies: ["c-tyrell"] } },
      { hubspotId: "d-open-2", properties: { hs_is_closed: "false", hs_is_closed_won: "false" }, associations: { companies: ["c-tyrell"] } },
      { hubspotId: "d-lost-old", properties: { hs_is_closed: "true", hs_is_closed_won: "false", closedate: "2023-02-01T00:00:00Z" }, associations: { companies: ["c-lost"] } },
      { hubspotId: "d-lost-recent", properties: { hs_is_closed: "true", hs_is_closed_won: "false", closedate: "2026-09-01T00:00:00Z" }, associations: { companies: ["c-lost"] } },
      // Points at a company that is not in the mirror: must be ignored, not crash the load.
      { hubspotId: "d-orphan", properties: { hs_is_closed: "false", hs_is_closed_won: "false" }, associations: { companies: ["c-missing"] } },
    ]);

    await seedCrmObjects(t.sql, orgId, "contacts", [
      { hubspotId: "p-1", properties: { email: "someone@cyberdyne.example", associatedcompanyid: "c-viacontact" } },
      { hubspotId: "p-2", properties: { email: "", associatedcompanyid: "c-viacontact" } },
      { hubspotId: "p-3", properties: { email: "owner@outlook.com", associatedcompanyid: "c-shared-a" } },
      // The CRM sync stores the contact-company link only in associations.
      { hubspotId: "p-4", properties: { email: "jane@hooli.example" }, associations: { companies: ["c-viaassoc"] } },
    ]);

    // Another org's customer, on a domain this org has never heard of.
    await seedCrmObjects(t.sql, otherOrgId, "companies", [
      { hubspotId: "x-1", properties: { name: "Aperture Science", domain: "aperture.example", lifecyclestage: "customer" } },
    ]);

    await t.sql`
      INSERT INTO sync_cursors (org_id, object_type, status, last_sync_completed)
      VALUES (${orgId}, 'companies', 'idle', '2026-11-04T06:00:00'),
             (${orgId}, 'deals',     'idle', '2026-11-04T07:00:00')`;

    index = await matcher.loadCompanyIndex(orgId, t.sql);
  }, 120_000);

  afterAll(async () => {
    await t?.drop();
  });

  const find = (company: Parameters<typeof accountIdentity>[0]) =>
    matcher.matchAccount(accountIdentity(company), index);

  const ctx = (over: Record<string, unknown> = {}) => ({
    policy: DEFAULT_SUPPRESSION_POLICY,
    now: NOW,
    matcherVersion: matcher.MATCHER_VERSION,
    dataSyncedAt: index.dataSyncedAt,
    ...over,
  });

  describe("the index", () => {
    it("loads only this org's companies", () => {
      expect(index.records).toHaveLength(15);
      expect(index.records.some((r) => r.name === "Aperture Science")).toBe(false);
    });

    it("carries the mirror's freshness, taking the oldest cursor as the honest answer", () => {
      expect(index.dataSyncedAt).toBe("2026-11-04T06:00:00.000Z");
    });

    it("reads a customer both from the lifecycle stage and from a won deal", () => {
      expect(index.dealState.get("c-stark")?.isCustomer).toBe(true);
      expect(index.dealState.get("c-wonka")?.isCustomer).toBe(true);
    });

    it("collects every open deal on an account, and ignores a deal whose company is gone", () => {
      const tyrell = index.dealState.get("c-tyrell");
      expect(tyrell?.hasOpenDeal).toBe(true);
      expect(tyrell?.openDealIds.sort()).toEqual(["d-open-1", "d-open-2"]);
      expect(index.dealState.has("c-missing")).toBe(false);
    });

    it("keeps the most recent loss, not the first one it saw", () => {
      expect(index.dealState.get("c-lost")?.lastClosedLostAt).toBe("2026-09-01T00:00:00.000Z");
      expect(index.dealState.get("c-lost")?.isCustomer).toBe(false);
    });
  });

  describe("finding an account we already know", () => {
    it("matches on the domain, however the provider dressed it up", () => {
      for (const domain of ["starkindustries.co.uk", "WWW.StarkIndustries.co.uk", "https://starkindustries.co.uk/about?x=1"]) {
        const m = find({ domain, name: "Stark Industries" });
        expect(m, domain).toMatchObject({ matchStatus: "matched", hubspotCompanyId: "c-stark", matchMethod: "domain", confidence: "high" });
      }
    });

    it("carries the account's commercial state onto the match, which is what suppression reads", () => {
      const m = find({ domain: "tyrell.de", name: "Tyrell" });
      expect(m).toMatchObject({ hubspotCompanyId: "c-tyrell", isCustomer: false, hasOpenDeal: true, ownerHubspotId: "owner-2" });
      expect(m.openDealIds.sort()).toEqual(["d-open-1", "d-open-2"]);
    });

    it("matches a company whose mirror row only has a website", () => {
      const m = find({ domain: "wayne.com.au", name: "Wayne Enterprises" });
      expect(m).toMatchObject({ matchStatus: "matched", hubspotCompanyId: "c-website", matchMethod: "website_domain" });
    });

    it("bridges an unknown domain through a contact's email address", () => {
      const m = find({ domain: "cyberdyne.example", name: "Cyberdyne Systems" });
      expect(m).toMatchObject({ matchStatus: "matched", hubspotCompanyId: "c-viacontact", matchMethod: "contact_email_domain", confidence: "medium" });
    });

    it("bridges through a contact whose company link is only in associations", () => {
      const m = find({ domain: "hooli.example", name: "Hooli XYZ" });
      expect(m).toMatchObject({ matchStatus: "matched", hubspotCompanyId: "c-viaassoc", matchMethod: "contact_email_domain" });
    });

    it("matches a domainless company on name and country", () => {
      const m = find({ name: "Soylent", countryCode: "FR" });
      expect(m).toMatchObject({ matchStatus: "matched", hubspotCompanyId: "c-nodomain", matchMethod: "name_and_country", confidence: "medium" });
    });

    it("records what it compared, so the decision can be re-read later", () => {
      const m = find({ domain: "starkindustries.co.uk", name: "Stark Industries Ltd." });
      expect(m.comparedDomain).toBe("starkindustries.co.uk");
      expect(m.comparedName).toBe("stark-industries");
    });
  });

  describe("shared suffixes and shared hosts", () => {
    it("keeps two companies on co.uk apart, because the suffix list makes them separate domains", () => {
      const acme = find({ domain: "acme.co.uk", name: "Acme Ltd" });
      const globex = find({ domain: "globex.co.uk", name: "Globex Ltd" });
      expect(acme).toMatchObject({ hubspotCompanyId: "c-acme", matchMethod: "domain", confidence: "high" });
      expect(globex).toMatchObject({ hubspotCompanyId: "c-globex", matchMethod: "domain", confidence: "high" });
    });

    it("uses the name as the identity when two companies really do share one host", () => {
      const m = find({ domain: "outlook.com", name: "Riverside Plumbing" });
      expect(m).toMatchObject({ matchStatus: "matched", hubspotCompanyId: "c-shared-a", matchMethod: "shared_domain_and_name" });
    });

    it("refuses to pick a company off a shared host by domain alone", () => {
      const m = find({ domain: "outlook.com", name: "Lakeside Florist" });
      expect(m.matchStatus).toBe("ambiguous");
      expect([...m.candidateIds].sort()).toEqual(["c-shared-a", "c-shared-b"]);
      // c-shared-a is a customer. Ambiguity must not inherit that and suppress a real prospect.
      expect(decideSuppression(m, ctx()).decision).toBe("review");
    });

    it("never bridges through a contact on a shared mail host", () => {
      expect(index.byContactEmailDomain.has("outlook.com")).toBe(false);
    });
  });

  describe("the cases it refuses to guess", () => {
    it("reports duplicates as ambiguous and names both, rather than picking one", () => {
      const m = find({ domain: "umbrella.nl", name: "Umbrella International" });
      expect(m.matchStatus).toBe("ambiguous");
      expect([...m.candidateIds].sort()).toEqual(["c-dup-a", "c-dup-b"]);
    });

    it("resolves the duplicate when the name agrees with exactly one of them", () => {
      const m = find({ domain: "umbrella.nl", name: "Umbrella Group" });
      expect(m).toMatchObject({ matchStatus: "matched", hubspotCompanyId: "c-dup-a" });
    });

    it("never judges an account by name when identity rests on a provider id alone", () => {
      const m = find({ provider: "apollo", providerId: "abc123" });
      expect(m.matchStatus).toBe("review_required");
    });

    it("flags a spelling variant as ambiguous, never as a match and never as nothing", () => {
      // "Organization" is one letter from "Organisation": a token measure scores this 0.33 and the
      // account sails through as new. That is the miss that cold-mails a customer.
      const m = find({ name: "Initech Organization", countryCode: "se" });
      expect(m).toMatchObject({ matchStatus: "ambiguous", matchMethod: "name_fuzzy" });
      expect(m.candidateIds).toEqual(["c-lost"]);
    });

    it("leaves two genuinely different companies apart", () => {
      expect(find({ name: "Bluth Frozen Bananas", countryCode: "gb" }).matchStatus).toBe("no_match");
    });
  });

  describe("accounts it correctly leaves alone", () => {
    it("does not claim a subsidiary on its own domain because its parent is a customer", () => {
      const m = find({ domain: "starkindustries-labs.co.uk", name: "Stark Industries Laboratories" });
      expect(m.matchStatus).toBe("no_match");
      expect(m.hubspotCompanyId).toBeNull();
    });

    it("asks rather than matches when the only candidate states a different country", () => {
      const m = find({ name: "Soylent", countryCode: "ca" });
      expect(m).toMatchObject({ matchStatus: "ambiguous", matchMethod: "name_and_country" });
      expect(m.candidateIds).toEqual(["c-nodomain"]);
    });

    it("still matches a silent mirror record, at a confidence that says so", () => {
      const m = find({ name: "Massive Dynamic", countryCode: "gb" });
      expect(m).toMatchObject({ matchStatus: "matched", hubspotCompanyId: "c-nocountry", confidence: "low" });
    });

    it("finds nothing for a company nobody in this org has ever touched", () => {
      expect(find({ domain: "aperture.example", name: "Aperture Science" }).matchStatus).toBe("no_match");
    });
  });

  describe("end to end: matcher into suppression", () => {
    it("suppresses the customer, the won account and the open deal, and keeps the rest", () => {
      const decide = (c: Parameters<typeof accountIdentity>[0]) => decideSuppression(find(c), ctx());

      expect(decide({ domain: "starkindustries.co.uk", name: "Stark Industries" })).toMatchObject({ decision: "suppressed", reason: "customer" });
      expect(decide({ domain: "wonka.nl", name: "Wonka Confectionery" })).toMatchObject({ decision: "suppressed", reason: "customer" });
      expect(decide({ domain: "tyrell.de", name: "Tyrell" })).toMatchObject({ decision: "suppressed", reason: "open_deal" });
      expect(decide({ domain: "acme.co.uk", name: "Acme Ltd" })).toMatchObject({ decision: "suppressed", reason: "customer" });

      // A company we have merely heard of is fair game; hiding it would gut the feature.
      expect(decide({ domain: "globex.co.uk", name: "Globex Ltd" }).decision).toBe("included");
      expect(decide({ domain: "aperture.example", name: "Aperture Science" }).decision).toBe("included");
    });

    it("suppresses the recent loss only once the window is switched on, and reads the real close date", () => {
      const m = find({ domain: "initech.se", name: "Initech Organisation" });
      expect(decideSuppression(m, ctx()).decision).toBe("included");
      const windowed = ctx({ policy: { ...DEFAULT_SUPPRESSION_POLICY, suppressRecentLossDays: 180 } });
      expect(decideSuppression(m, windowed)).toMatchObject({ decision: "suppressed", reason: "recent_loss" });
    });

    it("stamps the matcher version and the mirror's age on the evidence", () => {
      const d = decideSuppression(find({ domain: "starkindustries.co.uk", name: "Stark Industries" }), ctx());
      expect(d.evidence).toMatchObject({
        matchedHubspotCompanyId: "c-stark",
        matcherVersion: matcher.MATCHER_VERSION,
        dataSyncedAt: "2026-11-04T06:00:00.000Z",
      });
    });
  });
});
