/**
 * The estimator is what stands between a play and a five-figure bill, so these tests are about
 * the two ways it could fail a user: quoting a number it cannot stand behind, and quoting one
 * that is too low.
 */
import { describe, expect, it } from "vitest";
import {
  APOLLO_ENRICH_BATCH_SIZE,
  APOLLO_MAX_SEARCH_RESULTS,
  APOLLO_RATES,
  estimateApollo,
  unverifiedRates,
  type ApolloRateKey,
} from "./costs";

describe("the rate table", () => {
  it("never states a rate as a point when Apollo describes it as a range", () => {
    for (const key of Object.keys(APOLLO_RATES) as ApolloRateKey[]) {
      const rate = APOLLO_RATES[key];
      expect(rate.min, key).toBeLessThanOrEqual(rate.max);
      if (rate.min !== rate.max) expect(rate.confidence, key).toBe("assumed");
    }
  });

  it("holds the free/paid boundary: people search free, company search and enrichment paid", () => {
    expect(APOLLO_RATES.peopleSearch.max).toBe(0);
    expect(APOLLO_RATES.companiesSearch).toMatchObject({ min: 1, max: 1, billedPer: "request", confidence: "verified" });
    expect(APOLLO_RATES.companyEnrich.max).toBeGreaterThan(0);
  });

  it("names the rates still resting on our own reading, rather than burying them", () => {
    const keys = unverifiedRates().map((r) => r.key);
    expect(keys).toContain("personMatch");
    expect(keys).toContain("phoneReveal");
    expect(keys).not.toContain("companyEnrich");
    for (const { rate } of unverifiedRates()) expect(rate.note.length).toBeGreaterThan(20);
  });
});

describe("discovery", () => {
  it("costs 1 credit per page of up to 100 companies", () => {
    expect(estimateApollo({ kind: "searchCompanies", expectedResults: 25, perPage: 25 })).toMatchObject({ max: 1, verified: true });
    expect(estimateApollo({ kind: "searchCompanies", expectedResults: 5_000 })).toMatchObject({ max: 50 });
  });

  it("costs nothing to find people either, because no contact details come back", () => {
    expect(estimateApollo({ kind: "searchPeople", expectedResults: 2_000 }).max).toBe(0);
  });

  it("charges per page once full detail is asked for", () => {
    expect(estimateApollo({ kind: "searchCompanies", expectedResults: 250, perPage: 100, fullDetail: true })).toMatchObject({
      expected: 3,
      min: 0,
      max: 3,
      verified: true,
    });
  });

  it("does not let a small page size quietly multiply the bill unnoticed", () => {
    const e = estimateApollo({ kind: "searchCompanies", expectedResults: 250, perPage: 10, fullDetail: true });
    expect(e.max).toBe(25);
    expect(e.notes[0]).toContain("25 pages");
  });

  it("says so when a play asks for more than Apollo will ever paginate through", () => {
    const e = estimateApollo({ kind: "searchCompanies", expectedResults: APOLLO_MAX_SEARCH_RESULTS + 1, fullDetail: true });
    expect(e.notes.some((n) => n.includes("Narrow it"))).toBe(true);
    expect(e.max).toBe(APOLLO_MAX_SEARCH_RESULTS / 100);
  });
});

describe("enrichment", () => {
  it("reserves one credit per company and says how many calls that is", () => {
    const e = estimateApollo({ kind: "enrichCompany", count: 23 });
    expect(e).toMatchObject({ expected: 23, min: 0, max: 23, verified: true });
    expect(e.notes[0]).toContain(`${Math.ceil(23 / APOLLO_ENRICH_BATCH_SIZE)} calls`);
  });

  it("reserves the maximum, not the likely case, because the cap is what it protects", () => {
    // Two runs each reserving an optimistic figure is exactly how a cap gets passed.
    expect(estimateApollo({ kind: "enrichCompany", count: 100 }).expected).toBe(100);
  });

  it("refuses to call a person estimate verified while the per-person rate is our own reading", () => {
    const e = estimateApollo({ kind: "enrichPerson", count: 40 });
    expect(e.max).toBe(40);
    expect(e.verified).toBe(false);
  });

  it("prices a phone reveal at its worst case and says the rate is not Apollo's to quote", () => {
    const e = estimateApollo({ kind: "enrichPerson", count: 10, revealPhone: true });
    expect(e.max).toBe(10 * (APOLLO_RATES.personMatch.max + APOLLO_RATES.phoneReveal.max));
    expect(e.notes.some((n) => n.includes("separately regulated"))).toBe(true);
  });

  it("handles an empty operation without producing a charge", () => {
    expect(estimateApollo({ kind: "enrichCompany", count: 0 }).max).toBe(0);
    expect(estimateApollo({ kind: "searchCompanies", expectedResults: 0, fullDetail: true }).max).toBe(0);
  });
});

describe("signals", () => {
  it("is pessimistic while the rate is unconfirmed, so nobody plans a sweep on it", () => {
    const e = estimateApollo({ kind: "fetchSignals", count: 200, types: ["job_posting"] });
    expect(e.max).toBe(200);
    expect(e.verified).toBe(false);
  });
});

describe("the worst case the whole design is built around", () => {
  it("is dozens of credits, not tens of thousands", () => {
    // 500 accounts discovered in 5 pages, suppressed down to 40 a human ticked, each enriched,
    // with two contacts apiece revealed by email only.
    const discovery = estimateApollo({ kind: "searchCompanies", expectedResults: 500 });
    const companies = estimateApollo({ kind: "enrichCompany", count: 40 });
    const people = estimateApollo({ kind: "enrichPerson", count: 80 });
    expect(discovery.max + companies.max + people.max).toBe(125);
  });
});
